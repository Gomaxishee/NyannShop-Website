/* Nyan Perfumerie — Cloudflare Worker

   Shop routes:
     GET  /api/products            -> product list with price + stock (from D1)
     POST /api/order               -> take stock, save order, send it to Telegram

   Admin routes (need the admin password in the x-admin-pass header):
     GET  /api/admin/orders              -> recent orders + sales summary
     PUT  /api/admin/orders/:no          -> change order status
     GET  /api/admin/products            -> every product (also hidden ones)
     POST /api/admin/products            -> add a new product
     PUT  /api/admin/products/:id        -> change price / stock / photo / hidden

   Bindings / secrets:
     ASSETS              static shop files
     DB                  Cloudflare D1 database (tables: products, orders, admin_login)
     TELEGRAM_BOT_TOKEN  bot token from @BotFather
     TELEGRAM_CHAT_ID    chat id of the shop owner
     ADMIN_PASSWORD      password for the admin page
*/

const DELIVERY_FEE = 3000;
const FREE_FROM = 100000;
const MAX_BODY = 200000; // photos are sent inside the JSON body
const MAX_QTY = 20;
const LOW_STOCK = 2; // show a warning at or below this stock
const MAX_LOGIN_FAILS = 5;
const LOGIN_LOCK_MIN = 15;
const ORDER_STATUSES = ['new', 'shipped', 'done', 'cancelled'];
const CATS = { floral: 'Floral', fresh: 'Fresh', woody: 'Woody', gift: 'Gift Set' };
const MAX_IMG = 90000; // data URL length limit for an uploaded photo
const YANGON_SHIFT_MS = 6.5 * 3600 * 1000; // Myanmar time is UTC + 6:30

/* ---------- small helpers ---------- */

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const fail = (error, status, extra) => json({ ok: false, error, ...extra }, status);

const money = (n) => Number(n).toLocaleString('en-US') + ' Ks';

// keep text short, on one line, and safe to show in Telegram
const clean = (value, max) =>
  String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

async function readJson(request) {
  try {
    const raw = await request.text();
    if (!raw || raw.length > MAX_BODY) return null;
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

const rowToProduct = (r) => ({
  id: r.id,
  name: r.name,
  cat: r.cat,
  catLabel: r.cat_label,
  price: r.price,
  size: r.size,
  type: r.type,
  long: r.longevity,
  notes: r.notes,
  desc: r.description,
  img: r.img,
  stock: r.stock,
  active: !!r.active,
});

const rowToOrder = (r) => ({
  orderNo: r.order_no,
  createdAt: r.created_at.replace(' ', 'T') + 'Z',
  status: r.status,
  pay: r.pay,
  name: r.name,
  phone: r.phone,
  region: r.region,
  address: r.address,
  note: r.note || '',
  items: JSON.parse(r.items_json || '[]'),
  subtotal: r.subtotal,
  delivery: r.delivery,
  total: r.total,
  telegramSent: !!r.telegram_sent,
});

/* ---------- products in D1 ---------- */

async function listProducts(env, includeHidden) {
  const sql = includeHidden
    ? 'SELECT * FROM products ORDER BY sort'
    : 'SELECT * FROM products WHERE active = 1 ORDER BY sort';
  const { results } = await env.DB.prepare(sql).all();
  return (results || []).map(rowToProduct);
}

async function productsByIds(env, ids) {
  const marks = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare('SELECT * FROM products WHERE id IN (' + marks + ')')
    .bind(...ids)
    .all();
  return results || [];
}

// take stock for every item. If one item is short, give back what was taken.
async function takeStock(env, items) {
  const results = await env.DB.batch(
    items.map((it) =>
      env.DB.prepare(
        "UPDATE products SET stock = stock - ?, updated_at = datetime('now') WHERE id = ? AND stock >= ?"
      ).bind(it.qty, it.id, it.qty)
    )
  );
  const taken = items.filter((_, i) => results[i] && results[i].meta && results[i].meta.changes === 1);
  if (taken.length === items.length) return true;
  await giveBackStock(env, taken);
  return false;
}

async function giveBackStock(env, items) {
  if (!items.length) return;
  await env.DB.batch(
    items.map((it) => env.DB.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').bind(it.qty, it.id))
  );
}

// lines for the Telegram message, for items that are now low or sold out
async function lowStockLines(env, items) {
  const rows = await productsByIds(env, items.map((it) => it.id));
  const lines = [];
  for (const r of rows) {
    if (r.stock <= 0) lines.push('⚠ ' + r.name + ' — sold out');
    else if (r.stock <= LOW_STOCK) lines.push('⚠ ' + r.name + ' — only ' + r.stock + ' left');
  }
  return lines;
}

/* ---------- orders in D1 ---------- */

async function getOrder(env, orderNo) {
  const row = await env.DB.prepare('SELECT * FROM orders WHERE order_no = ?').bind(orderNo).first();
  return row ? rowToOrder(row) : null;
}

async function listOrders(env) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM orders ORDER BY created_at DESC, order_no DESC LIMIT 200'
  ).all();
  return (results || []).map(rowToOrder);
}

// invoice number: INV-DDMMYY-NNNN, counting from 0001 each day (Myanmar time)
async function nextInvoiceNo(env) {
  const day = yangonDay(Date.now()); // YYYY-MM-DD in Myanmar time
  const prefix = 'INV-' + day.slice(8, 10) + day.slice(5, 7) + day.slice(2, 4) + '-';
  const row = await env.DB.prepare(
    'SELECT order_no FROM orders WHERE order_no LIKE ? ORDER BY length(order_no) DESC, order_no DESC LIMIT 1'
  )
    .bind(prefix + '%')
    .first();
  let seq = 1;
  if (row) {
    const n = parseInt(String(row.order_no).slice(prefix.length), 10);
    if (n > 0) seq = n + 1;
  }
  return prefix + String(seq).padStart(4, '0');
}

// save a new order; if the invoice number is already used, take the next one
async function saveOrder(env, order) {
  for (let tryNo = 0; tryNo < 5; tryNo++) {
    const orderNo = tryNo === 0 ? order.orderNo : await nextInvoiceNo(env);
    try {
      await env.DB.prepare(
        "INSERT INTO orders (order_no, status, pay, name, phone, region, address, note, items_json, subtotal, delivery, total, telegram_sent) " +
          "VALUES (?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)"
      )
        .bind(
          orderNo,
          order.pay,
          order.customer.name,
          order.customer.phone,
          order.customer.region,
          order.customer.address,
          order.customer.note,
          JSON.stringify(order.items),
          order.subtotal,
          order.delivery,
          order.total
        )
        .run();
      return orderNo;
    } catch (e) {
      // order number taken; try again with a suffix
    }
  }
  throw new Error('could not save order');
}

const randomCode = (len) => Math.random().toString(36).slice(2, 2 + len).toUpperCase().padEnd(len, '0');

// change status; cancelling gives the stock back (only once)
async function changeOrderStatus(env, orderNo, status) {
  const order = await getOrder(env, orderNo);
  if (!order) return { error: 'not_found', status: 404 };
  if (order.status === status) return { order };
  if (order.status === 'cancelled') return { error: 'order_cancelled', status: 409 };

  if (status === 'cancelled') {
    await giveBackStock(env, order.items.map((it) => ({ id: it.id, qty: it.qty })));
    await env.DB.prepare(
      "UPDATE orders SET status = 'cancelled', stock_returned = 1, updated_at = datetime('now') WHERE order_no = ?"
    )
      .bind(orderNo)
      .run();
  } else {
    await env.DB.prepare("UPDATE orders SET status = ?, updated_at = datetime('now') WHERE order_no = ?")
      .bind(status, orderNo)
      .run();
  }
  return { order: await getOrder(env, orderNo) };
}

// sales summary for today, this week (from Monday) and this month, in Myanmar time
const yangonDay = (ms) => new Date(ms + YANGON_SHIFT_MS).toISOString().slice(0, 10);

async function salesStats(env) {
  const { results } = await env.DB.prepare(
    "SELECT created_at, total FROM orders WHERE status != 'cancelled'"
  ).all();
  const now = Date.now();
  const today = yangonDay(now);
  const daysFromMonday = (new Date(now + YANGON_SHIFT_MS).getUTCDay() + 6) % 7;
  const weekStart = yangonDay(now - daysFromMonday * 86400000);
  const monthStart = today.slice(0, 8) + '01';

  const stats = { today: { count: 0, total: 0 }, week: { count: 0, total: 0 }, month: { count: 0, total: 0 } };
  const add = (bucket, total) => {
    bucket.count += 1;
    bucket.total += total;
  };
  for (const r of results || []) {
    const day = yangonDay(Date.parse(r.created_at.replace(' ', 'T') + 'Z'));
    if (day === today) add(stats.today, r.total);
    if (day >= weekStart) add(stats.week, r.total);
    if (day >= monthStart) add(stats.month, r.total);
  }
  return stats;
}

/* ---------- Telegram ---------- */

function orderMessage(order, picked, lowStock) {
  const c = order.customer;
  const lines = [
    '🧾 New Order — ' + order.orderNo,
    '',
    'Items:',
    ...picked.lines,
    '',
    'Subtotal: ' + money(picked.subtotal),
    'Delivery: ' + (picked.delivery === 0 ? 'Free' : money(picked.delivery)),
    'Total: ' + money(picked.total),
    'Payment: ' + order.pay,
    '',
    'Name: ' + c.name,
    'Phone: ' + c.phone,
    'City: ' + c.region,
    'Address: ' + c.address,
  ];
  if (c.note) lines.push('Note: ' + c.note);
  if (lowStock.length) {
    lines.push('', 'Stock warning:', ...lowStock);
  }
  return lines.join('\n');
}

async function sendTelegram(env, text) {
  try {
    const res = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
    });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.ok === true;
  } catch (e) {
    return false;
  }
}

/* ---------- place order ---------- */

function readCustomer(body) {
  const customer = {
    name: clean(body.name, 80),
    phone: clean(body.phone, 30),
    region: clean(body.region, 50),
    address: clean(body.address, 300),
    note: clean(body.note, 200),
  };
  const ok =
    customer.name.length >= 2 &&
    customer.phone.replace(/\D/g, '').length >= 7 &&
    customer.region.length > 0 &&
    customer.address.length >= 6;
  return ok ? customer : null;
}

// items from the browser are [{ id, qty }]; combine repeated ids
function readItems(rawItems) {
  if (!Array.isArray(rawItems) || !rawItems.length) return null;
  const wanted = new Map();
  for (const raw of rawItems.slice(0, 30)) {
    const id = clean(raw && raw.id, 20);
    const qty = Math.floor(Number(raw && raw.qty));
    if (!id || !(qty >= 1 && qty <= MAX_QTY)) return null;
    const total = (wanted.get(id) || 0) + qty;
    if (total > MAX_QTY) return null;
    wanted.set(id, total);
  }
  return wanted;
}

// look up price + stock in D1 and build the receipt lines.
// returns { error, ... } when an item is missing or short.
async function pickItems(env, wanted) {
  const rows = await productsByIds(env, [...wanted.keys()]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const items = [];
  const lines = [];
  let subtotal = 0;

  for (const [id, qty] of wanted) {
    const p = byId.get(id);
    if (!p || !p.active) return { error: 'invalid_item' };
    if (p.stock < qty) return { error: 'out_of_stock', product: p.name, available: p.stock };
    subtotal += p.price * qty;
    items.push({ id, qty, name: p.name, price: p.price });
    lines.push('• ' + qty + ' × ' + p.name + ' — ' + money(p.price * qty));
  }

  const delivery = subtotal >= FREE_FROM ? 0 : DELIVERY_FEE;
  return { items, lines, subtotal, delivery, total: subtotal + delivery };
}

async function handleOrder(request, env) {
  const body = await readJson(request);
  if (!body) return fail('bad_request', 400);

  const customer = readCustomer(body);
  const wanted = readItems(body.items);
  if (!customer || !wanted) return fail('invalid_order', 400);

  const picked = await pickItems(env, wanted);
  if (picked.error === 'out_of_stock') {
    return fail('out_of_stock', 409, { product: picked.product, available: picked.available });
  }
  if (picked.error) return fail('invalid_item', 400);

  if (!(await takeStock(env, picked.items))) return fail('out_of_stock', 409);

  const pay = clean(body.pay, 40) || 'Cash on Delivery';
  let orderNo;
  try {
    orderNo = await saveOrder(env, {
      orderNo: await nextInvoiceNo(env),
      pay,
      customer,
      items: picked.items,
      subtotal: picked.subtotal,
      delivery: picked.delivery,
      total: picked.total,
    });
  } catch (e) {
    await giveBackStock(env, picked.items);
    return fail('db_error', 500);
  }

  // The order is saved now. Telegram is only a notice; if it fails,
  // the owner still sees the order in the admin page.
  const lowStock = await lowStockLines(env, picked.items);
  const sent = await sendTelegram(env, orderMessage({ orderNo, pay, customer }, picked, lowStock));
  if (sent) {
    await env.DB.prepare('UPDATE orders SET telegram_sent = 1 WHERE order_no = ?').bind(orderNo).run();
  }

  return json({ ok: true, orderNo, total: picked.total });
}

/* ---------- admin login guard ---------- */

// The admin page sends the password as encodeURIComponent(pass),
// because HTTP headers cannot hold characters like Burmese.
function readAdminPass(request) {
  const raw = request.headers.get('x-admin-pass') || '';
  try {
    return decodeURIComponent(raw);
  } catch (e) {
    return raw;
  }
}

// returns null when the password is right.
// After too many wrong tries from one IP, it locks for a short time.
async function adminBlocked(request, env) {
  if (!env.ADMIN_PASSWORD) return fail('admin_not_configured', 503);

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare('SELECT fails, locked_until FROM admin_login WHERE ip = ?').bind(ip).first();

  if (row && row.locked_until > now) {
    return fail('too_many_attempts', 429, { retryAfterMin: Math.ceil((row.locked_until - now) / 60) });
  }

  if (readAdminPass(request) === env.ADMIN_PASSWORD) {
    if (row) await env.DB.prepare('DELETE FROM admin_login WHERE ip = ?').bind(ip).run();
    return null;
  }

  // start again after an old lock has ended
  const lockEnded = row && row.locked_until > 0 && row.locked_until <= now;
  const fails = (row && !lockEnded ? row.fails : 0) + 1;
  if (fails >= MAX_LOGIN_FAILS) {
    await env.DB.prepare(
      'INSERT INTO admin_login (ip, fails, locked_until) VALUES (?, ?, ?) ' +
        'ON CONFLICT(ip) DO UPDATE SET fails = excluded.fails, locked_until = excluded.locked_until'
    )
      .bind(ip, fails, now + LOGIN_LOCK_MIN * 60)
      .run();
    return fail('too_many_attempts', 429, { retryAfterMin: LOGIN_LOCK_MIN });
  }
  await env.DB.prepare(
    'INSERT INTO admin_login (ip, fails, locked_until) VALUES (?, ?, 0) ' +
      'ON CONFLICT(ip) DO UPDATE SET fails = ?, locked_until = 0'
  )
    .bind(ip, fails, fails)
    .run();
  return fail('unauthorized', 401);
}

/* ---------- admin: orders ---------- */

async function handleAdminOrders(request, env) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;
  const [orders, stats] = await Promise.all([listOrders(env), salesStats(env)]);
  return json({ ok: true, orders, stats });
}

async function handleAdminOrderUpdate(request, env, orderNo) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;

  const body = await readJson(request);
  const status = clean(body && body.status, 20);
  if (!ORDER_STATUSES.includes(status)) return fail('invalid_status', 400);

  const result = await changeOrderStatus(env, orderNo, status);
  if (result.error) return fail(result.error, result.status);
  return json({ ok: true, order: result.order });
}

/* ---------- admin: products ---------- */

async function handleAdminList(request, env) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;
  return json({ ok: true, products: await listProducts(env, true) });
}

// a product photo is either a shop asset path or an uploaded data URL
function readImage(value) {
  const img = String(value == null ? '' : value).trim();
  if (/^assets\/[A-Za-z0-9_.-]+$/.test(img)) return img;
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(img)) return null;
  if (img.length > MAX_IMG) return null;
  return img;
}

async function handleAdminCreate(request, env) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;

  const body = await readJson(request);
  if (!body) return fail('bad_request', 400);

  const name = clean(body.name, 80);
  const cat = clean(body.cat, 20);
  const price = Math.floor(Number(body.price));
  const stock = Math.floor(Number(body.stock));
  if (name.length < 2 || !CATS[cat]) return fail('invalid_values', 400);
  if (!(price >= 0 && price <= 100000000) || !(stock >= 0 && stock <= 100000)) {
    return fail('invalid_values', 400);
  }
  const img = readImage(body.img);
  if (!img) return fail('invalid_image', 400);

  const top = await env.DB.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM products').first();
  const sort = ((top && top.m) || 0) + 1;
  for (let tryNo = 0; tryNo < 5; tryNo++) {
    const id = 'p' + randomCode(6).toLowerCase();
    try {
      await env.DB.prepare(
        'INSERT INTO products (id, sort, name, cat, cat_label, price, size, type, longevity, notes, description, img, stock, active, updated_at) ' +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))"
      )
        .bind(
          id,
          sort,
          name,
          cat,
          CATS[cat],
          price,
          clean(body.size, 30),
          clean(body.type, 60),
          clean(body.long, 40),
          clean(body.notes, 200),
          clean(body.desc, 1000),
          img,
          stock
        )
        .run();
      const created = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
      return json({ ok: true, product: rowToProduct(created) });
    } catch (e) {
      // id already used; try another one
    }
  }
  return fail('db_error', 500);
}

// change only the fields that are in the body: price, stock, img, active
async function handleAdminUpdate(request, env, id) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;

  const body = await readJson(request);
  if (!body) return fail('bad_request', 400);

  const row = await env.DB.prepare('SELECT id FROM products WHERE id = ?').bind(id).first();
  if (!row) return fail('not_found', 404);

  const sets = [];
  const vals = [];
  if (body.price !== undefined) {
    const price = Math.floor(Number(body.price));
    if (!(price >= 0 && price <= 100000000)) return fail('invalid_values', 400);
    sets.push('price = ?');
    vals.push(price);
  }
  if (body.stock !== undefined) {
    const stock = Math.floor(Number(body.stock));
    if (!(stock >= 0 && stock <= 100000)) return fail('invalid_values', 400);
    sets.push('stock = ?');
    vals.push(stock);
  }
  if (body.img !== undefined) {
    const img = readImage(body.img);
    if (!img) return fail('invalid_image', 400);
    sets.push('img = ?');
    vals.push(img);
  }
  if (body.active !== undefined) {
    sets.push('active = ?');
    vals.push(Number(body.active) ? 1 : 0);
  }
  if (!sets.length) return fail('invalid_values', 400);

  await env.DB.prepare(
    "UPDATE products SET " + sets.join(', ') + ", updated_at = datetime('now') WHERE id = ?"
  )
    .bind(...vals, id)
    .run();

  const updated = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
  return json({ ok: true, product: rowToProduct(updated) });
}

/* ---------- router ---------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      if (path === '/api/products') {
        if (method !== 'GET') return fail('method_not_allowed', 405);
        return json({ ok: true, products: await listProducts(env, false) });
      }
      if (path === '/api/order') {
        if (method !== 'POST') return fail('method_not_allowed', 405);
        return await handleOrder(request, env);
      }
      if (path === '/api/admin/orders') {
        if (method !== 'GET') return fail('method_not_allowed', 405);
        return await handleAdminOrders(request, env);
      }
      const orderMatch = path.match(/^\/api\/admin\/orders\/([A-Za-z0-9_-]+)$/);
      if (orderMatch) {
        if (method !== 'PUT') return fail('method_not_allowed', 405);
        return await handleAdminOrderUpdate(request, env, orderMatch[1]);
      }
      if (path === '/api/admin/products') {
        if (method === 'GET') return await handleAdminList(request, env);
        if (method === 'POST') return await handleAdminCreate(request, env);
        return fail('method_not_allowed', 405);
      }
      const productMatch = path.match(/^\/api\/admin\/products\/([A-Za-z0-9_-]+)$/);
      if (productMatch) {
        if (method !== 'PUT') return fail('method_not_allowed', 405);
        return await handleAdminUpdate(request, env, productMatch[1]);
      }
      if (path.startsWith('/api/')) return fail('not_found', 404);
    } catch (e) {
      return fail('server_error', 500);
    }

    return env.ASSETS.fetch(request);
  },
};
