/* Nyan Perfumerie — Cloudflare Worker

   Shop routes:
     GET  /api/products            -> product list with price + stock (from D1)
     GET  /api/delivery            -> delivery zones + fees and the free delivery amount
     POST /api/order               -> take stock, save order, send it to Telegram

   Admin routes (need the signed-in session token in the x-admin-session header):
     GET  /api/admin/config              -> Google client id for the sign-in button
     POST /api/admin/session             -> check the Google token, give a session token
     GET  /api/admin/orders              -> recent orders + sales summary
     PUT  /api/admin/orders/:no          -> change order status
     GET  /api/admin/products            -> every product (also hidden ones)
     POST /api/admin/products            -> add a new product
     PUT  /api/admin/products/:id        -> change price / stock / photo / hidden
     GET  /api/admin/delivery            -> every delivery zone + free delivery amount
     POST /api/admin/delivery            -> add a delivery zone
     PUT  /api/admin/delivery/:id        -> change a zone (name / fee / townships / hidden)
     DELETE /api/admin/delivery/:id      -> remove a zone
     PUT  /api/admin/delivery/settings   -> change the free delivery amount

   Bindings / secrets:
     ASSETS              static shop files
     DB                  Cloudflare D1 database (tables: products, orders, delivery_zones, settings, admin_login)
     TELEGRAM_BOT_TOKEN  bot token from @BotFather
     TELEGRAM_CHAT_ID    chat id of the shop owner
     GOOGLE_CLIENT_ID    Google OAuth client id (for "Sign in with Google")
     ADMIN_EMAIL         the only Gmail address allowed into the admin page
*/

const FREE_FROM = 200000; // default: free delivery at or above this item subtotal
const MAX_BODY = 200000; // photos are sent inside the JSON body
const MAX_QTY = 20;
const LOW_STOCK = 2; // show a warning at or below this stock
const MAX_LOGIN_FAILS = 5;
const LOGIN_LOCK_MIN = 15;
const SESSION_HOURS = 12; // how long an admin sign-in lasts
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ORDER_LIMIT = 5; // max orders from one IP ...
const ORDER_WINDOW_MIN = 10; // ... in this many minutes
const ORDER_STATUSES = ['new', 'shipped', 'done', 'cancelled'];
const CATS = { floral: 'Floral', fresh: 'Fresh', woody: 'Woody', gift: 'Gift Set' };
const MAX_IMG = 90000; // data URL length limit for an uploaded photo
const YANGON_SHIFT_MS = 6.5 * 3600 * 1000; // Myanmar time is UTC + 6:30

/* ---------- security headers ---------- */

// 'unsafe-inline' for script/style is needed: the pages use inline <style> and
// inline <script>, and Cloudflare adds its bot-check script to the HTML.
// Cloudflare Web Analytics is the only outside script that may load.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://accounts.google.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://accounts.google.com",
  "connect-src 'self' https://cloudflareinsights.com https://accounts.google.com",
  "frame-src 'self' https://accounts.google.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
};

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const key of Object.keys(SECURITY_HEADERS)) headers.set(key, SECURITY_HEADERS[key]);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// the ASSETS binding can return a file without a content-type; set it from the file name
const FILE_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

async function serveAsset(request, env, pathname) {
  const res = await env.ASSETS.fetch(request);
  const headers = new Headers(res.headers);
  if (!headers.has('content-type')) {
    const m = pathname.match(/\.[A-Za-z0-9]+$/);
    headers.set('content-type', m ? (FILE_TYPES[m[0].toLowerCase()] || 'application/octet-stream') : 'text/html; charset=utf-8');
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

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
  salePrice: r.sale_price == null ? null : r.sale_price,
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
  township: r.region,
  zone: r.zone || '',
  address: r.address,
  note: r.note || '',
  items: JSON.parse(r.items_json || '[]'),
  subtotal: r.subtotal,
  delivery: r.delivery,
  total: r.total,
  telegramSent: !!r.telegram_sent,
});

/* ---------- promotion (sale price) ---------- */

// a sale price only counts while the promotion is running: it needs a title, and an end time
// that is still in the future (an empty end time means the sale runs until it is ended by hand)
async function getSettingText(env, key, fallback) {
  try {
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
    return row ? String(row.value) : fallback;
  } catch (e) {
    return fallback;
  }
}

async function setSettingText(env, key, value) {
  await env.DB.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  )
    .bind(key, String(value))
    .run();
}

async function promoInfo(env) {
  const [titleRaw, endsRaw] = await Promise.all([
    getSettingText(env, 'promo_title', ''),
    getSettingText(env, 'promo_ends', ''),
  ]);
  const title = clean(titleRaw, 60);
  const ends = String(endsRaw || '');
  const endMs = ends ? Date.parse(ends) : NaN;
  const active = title.length > 0 && (!ends || (Number.isFinite(endMs) && Date.now() < endMs));
  return { active, title, ends };
}

// the price a customer pays for one product right now
function effectivePrice(p, promo) {
  const sale = p.salePrice;
  if (promo && promo.active && sale != null && sale > 0 && sale < p.price) return sale;
  return p.price;
}

// customer view: price is what they pay now, originalPrice is the old price during a sale
function publicProduct(p, promo) {
  const price = effectivePrice(p, promo);
  return price === p.price
    ? { ...p, originalPrice: null, salePrice: null }
    : { ...p, price, originalPrice: p.price };
}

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

/* ---------- delivery zones in D1 ---------- */

// a township list can come as an array or as text (one name per line, or comma separated)
function townshipList(value) {
  const raw = Array.isArray(value) ? value : String(value == null ? '' : value).split(/[\n,;]+/);
  const seen = [];
  for (const item of raw.slice(0, 400)) {
    const name = clean(item, 40);
    if (name && !seen.some((s) => s.toLowerCase() === name.toLowerCase())) seen.push(name);
  }
  return seen.slice(0, 200);
}

function rowToZone(r) {
  let townships = [];
  try {
    const list = JSON.parse(r.townships || '[]');
    if (Array.isArray(list)) townships = list.map(String);
  } catch (e) {
    townships = townshipList(r.townships);
  }
  return { id: r.id, name: r.name, fee: r.fee, townships, sort: r.sort, active: !!r.active };
}

async function listZones(env, includeHidden) {
  const sql = includeHidden
    ? 'SELECT * FROM delivery_zones ORDER BY sort'
    : 'SELECT * FROM delivery_zones WHERE active = 1 ORDER BY sort';
  const { results } = await env.DB.prepare(sql).all();
  return (results || []).map(rowToZone);
}

async function getSetting(env, key, fallback) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  const n = row ? parseInt(row.value, 10) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

async function setSetting(env, key, value) {
  await env.DB.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  )
    .bind(key, String(value))
    .run();
}

async function deliveryConfig(env) {
  const [freeOver, zones] = await Promise.all([
    getSetting(env, 'free_over', FREE_FROM).catch(() => FREE_FROM),
    listZones(env, false).catch(() => []),
  ]);
  return { freeOver, zones };
}

// find the zone for the chosen township (or the zone name itself when it has no list)
function findZone(zones, township) {
  const want = String(township || '').trim().toLowerCase();
  if (!want) return null;
  for (const z of zones) {
    if (z.townships.some((t) => t.toLowerCase() === want)) return z;
  }
  for (const z of zones) {
    if (!z.townships.length && z.name.toLowerCase() === want) return z;
  }
  // any region other than Yangon goes to the zone with no township list ("Other regions")
  const other = zones.find((z) => !z.townships.length && /other/i.test(z.name));
  return other || null;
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
        "INSERT INTO orders (order_no, status, pay, name, phone, region, zone, address, note, items_json, subtotal, delivery, total, telegram_sent) " +
          "VALUES (?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)"
      )
        .bind(
          orderNo,
          order.pay,
          order.customer.name,
          order.customer.phone,
          order.customer.township,
          order.zone,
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
    'Delivery: ' + (picked.delivery === 0 ? 'Free' : money(picked.delivery) + ' · ' + order.zone),
    'Total: ' + money(picked.total),
    'Payment: ' + order.pay,
    '',
    'Name: ' + c.name,
    'Phone: ' + c.phone,
    'Township: ' + c.township + (order.zone ? ' (' + order.zone + ')' : ''),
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
    township: clean(body.township != null ? body.township : body.region, 60),
    address: clean(body.address, 300),
    note: clean(body.note, 200),
  };
  const ok =
    customer.name.length >= 2 &&
    customer.phone.replace(/\D/g, '').length >= 7 &&
    customer.township.length > 0 &&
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
async function pickItems(env, wanted, promo) {
  const rows = await productsByIds(env, [...wanted.keys()]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const items = [];
  const lines = [];
  let subtotal = 0;

  for (const [id, qty] of wanted) {
    const p = byId.get(id);
    if (!p || !p.active) return { error: 'invalid_item' };
    if (p.stock < qty) return { error: 'out_of_stock', product: p.name, available: p.stock };
    const price = effectivePrice({ price: p.price, salePrice: p.sale_price == null ? null : p.sale_price }, promo);
    subtotal += price * qty;
    items.push({ id, qty, name: p.name, price });
    lines.push('• ' + qty + ' × ' + p.name + ' — ' + money(price * qty));
  }

  return { items, lines, subtotal };
}

// one IP can place up to ORDER_LIMIT orders in ORDER_WINDOW_MIN minutes
async function orderRateCheck(env, ip) {
  const now = Date.now();
  const windowMs = ORDER_WINDOW_MIN * 60 * 1000;
  await env.DB.prepare('DELETE FROM order_rate WHERE window_start < ?').bind(now - 24 * 3600 * 1000).run();
  const row = await env.DB.prepare('SELECT window_start, count FROM order_rate WHERE ip = ?').bind(ip).first();
  const live = row && now - row.window_start < windowMs;
  if (live && row.count >= ORDER_LIMIT) {
    return { blocked: true, retryAfterMin: Math.max(1, Math.ceil((row.window_start + windowMs - now) / 60000)) };
  }
  const windowStart = live ? row.window_start : now;
  await env.DB.prepare(
    'INSERT INTO order_rate (ip, window_start, count) VALUES (?, ?, 1) ' +
      'ON CONFLICT(ip) DO UPDATE SET window_start = excluded.window_start, ' +
      'count = CASE WHEN order_rate.window_start = excluded.window_start THEN order_rate.count + 1 ELSE 1 END'
  )
    .bind(ip, windowStart)
    .run();
  return { blocked: false };
}

async function handleOrder(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const limit = await orderRateCheck(env, ip);
  if (limit.blocked) return fail('rate_limited', 429, { retryAfterMin: limit.retryAfterMin });

  const body = await readJson(request);
  if (!body) return fail('bad_request', 400);

  const customer = readCustomer(body);
  const wanted = readItems(body.items);
  if (!customer || !wanted) return fail('invalid_order', 400);

  const promo = await promoInfo(env);
  const picked = await pickItems(env, wanted, promo);
  if (picked.error === 'out_of_stock') {
    return fail('out_of_stock', 409, { product: picked.product, available: picked.available });
  }
  if (picked.error) return fail('invalid_item', 400);

  // the delivery fee always comes from the database, never from the browser
  const cfg = await deliveryConfig(env);
  const zone = findZone(cfg.zones, customer.township);
  if (!zone) return fail('invalid_delivery', 400);
  picked.zone = zone;
  picked.delivery = picked.subtotal >= cfg.freeOver ? 0 : zone.fee;
  picked.total = picked.subtotal + picked.delivery;

  if (!(await takeStock(env, picked.items))) return fail('out_of_stock', 409);

  const pay = clean(body.pay, 40) || 'Cash on Delivery';
  let orderNo;
  try {
    orderNo = await saveOrder(env, {
      orderNo: await nextInvoiceNo(env),
      pay,
      customer,
      zone: zone.name,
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
  const sent = await sendTelegram(env, orderMessage({ orderNo, pay, customer, zone: zone.name }, picked, lowStock));
  if (sent) {
    await env.DB.prepare('UPDATE orders SET telegram_sent = 1 WHERE order_no = ?').bind(orderNo).run();
  }

  return json({ ok: true, orderNo, total: picked.total });
}

/* ---------- admin sign-in (Google) ---------- */

// base64url helpers (no Buffer in Workers)
function b64urlToBytes(text) {
  let s = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const adminReady = (env) => !!(env.GOOGLE_CLIENT_ID && env.ADMIN_EMAIL);

let googleCerts = { keys: {}, until: 0 };

async function googleCert(kid, force) {
  const now = Date.now();
  if (force || googleCerts.until < now || !googleCerts.keys[kid]) {
    const res = await fetch(GOOGLE_CERTS_URL);
    if (!res.ok) return null;
    const data = await res.json();
    const keys = {};
    for (const k of data.keys || []) keys[k.kid] = k;
    googleCerts = { keys, until: now + 3600 * 1000 };
  }
  return googleCerts.keys[kid] || null;
}

// check the Google ID token: signature, issuer, audience, expiry, email
async function verifyGoogleToken(env, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let head, payload;
  try {
    head = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch (e) {
    return null;
  }
  if (!head || head.alg !== 'RS256' || !head.kid) return null;
  let jwk = await googleCert(head.kid, false);
  if (!jwk) jwk = await googleCert(head.kid, true);
  if (!jwk) return null;
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: jwk.kty, n: jwk.n, e: jwk.e },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      b64urlToBytes(parts[2]),
      new TextEncoder().encode(parts[0] + '.' + parts[1])
    );
    if (!ok) return null;
  } catch (e) {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  const iss = payload.iss;
  const aud = payload.aud;
  const audOk = Array.isArray(aud) ? aud.includes(env.GOOGLE_CLIENT_ID) : aud === env.GOOGLE_CLIENT_ID;
  if ((iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com') || !audOk) return null;
  if (!(typeof payload.exp === 'number' && payload.exp > now)) return null;
  if (payload.email_verified !== true && payload.email_verified !== 'true') return null;
  const email = String(payload.email || '').toLowerCase();
  if (!email || email !== String(env.ADMIN_EMAIL).trim().toLowerCase()) return null;
  return { email };
}

// random secret for signing session tokens, kept in the settings table
async function adminSessionSecret(env) {
  let secret = await getSettingText(env, 'admin_session_secret', '');
  if (secret) return secret;
  const fresh = bytesToB64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('admin_session_secret', ?)").bind(fresh).run();
  secret = await getSettingText(env, 'admin_session_secret', '');
  return secret || fresh;
}

async function hmacKey(env) {
  const secret = await adminSessionSecret(env);
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function makeSession(env, email) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600;
  const body = bytesToB64url(new TextEncoder().encode(JSON.stringify({ email, exp })));
  const key = await hmacKey(env);
  const sig = bytesToB64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))));
  return body + '.' + sig;
}

async function readSession(env, request) {
  const parts = String(request.headers.get('x-admin-session') || '').split('.');
  if (parts.length !== 2) return null;
  try {
    const key = await hmacKey(env);
    const ok = await crypto.subtle.verify('HMAC', key, b64urlToBytes(parts[1]), new TextEncoder().encode(parts[0]));
    if (!ok) return null;
    const data = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    if (!data || typeof data.exp !== 'number' || data.exp <= Math.floor(Date.now() / 1000)) return null;
    if (String(data.email || '').toLowerCase() !== String(env.ADMIN_EMAIL).trim().toLowerCase()) return null;
    return data;
  } catch (e) {
    return null;
  }
}

// returns null when the session token is right.
async function adminBlocked(request, env) {
  if (!adminReady(env)) return fail('admin_not_configured', 503);
  const session = await readSession(env, request);
  if (!session) return fail('unauthorized', 401);
  return null;
}

// after too many wrong sign-in tries from one IP, lock for a short time
async function loginLocked(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare('SELECT fails, locked_until FROM admin_login WHERE ip = ?').bind(ip).first();
  if (row && row.locked_until > now) {
    return { locked: fail('too_many_attempts', 429, { retryAfterMin: Math.ceil((row.locked_until - now) / 60) }) };
  }
  return { ip, now, row };
}

async function recordLoginFail(state, env) {
  const lockEnded = state.row && state.row.locked_until > 0 && state.row.locked_until <= state.now;
  const fails = (state.row && !lockEnded ? state.row.fails : 0) + 1;
  if (fails >= MAX_LOGIN_FAILS) {
    await env.DB.prepare(
      'INSERT INTO admin_login (ip, fails, locked_until) VALUES (?, ?, ?) ' +
        'ON CONFLICT(ip) DO UPDATE SET fails = excluded.fails, locked_until = excluded.locked_until'
    )
      .bind(state.ip, fails, state.now + LOGIN_LOCK_MIN * 60)
      .run();
    return fail('too_many_attempts', 429, { retryAfterMin: LOGIN_LOCK_MIN });
  }
  await env.DB.prepare(
    'INSERT INTO admin_login (ip, fails, locked_until) VALUES (?, ?, 0) ' +
      'ON CONFLICT(ip) DO UPDATE SET fails = ?, locked_until = 0'
  )
    .bind(state.ip, fails, fails)
    .run();
  return fail('unauthorized', 401);
}

async function handleAdminConfig(request, env) {
  if (!adminReady(env)) return fail('admin_not_configured', 503);
  return json({ ok: true, googleClientId: env.GOOGLE_CLIENT_ID });
}

async function handleAdminSession(request, env) {
  if (!adminReady(env)) return fail('admin_not_configured', 503);
  const state = await loginLocked(request, env);
  if (state.locked) return state.locked;
  const body = await readJson(request);
  const info = await verifyGoogleToken(env, body && body.credential);
  if (!info) return recordLoginFail(state, env);
  if (state.row) await env.DB.prepare('DELETE FROM admin_login WHERE ip = ?').bind(state.ip).run();
  const token = await makeSession(env, info.email);
  return json({ ok: true, email: info.email, expiresInMin: SESSION_HOURS * 60, token });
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
  const [products, promo] = await Promise.all([listProducts(env, true), promoInfo(env)]);
  return json({ ok: true, products, promo });
}

async function handleAdminPromoSave(request, env) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;
  const body = await readJson(request);
  if (!body) return fail('bad_request', 400);
  const title = clean(body.title, 60);
  if (title.length < 2) return fail('invalid_values', 400);
  let ends = '';
  if (body.ends) {
    const t = Date.parse(body.ends);
    if (!Number.isFinite(t)) return fail('invalid_values', 400);
    ends = new Date(t).toISOString();
  }
  await setSettingText(env, 'promo_title', title);
  await setSettingText(env, 'promo_ends', ends);
  return json({ ok: true, promo: await promoInfo(env) });
}

// end the sale at once: every product goes back to its normal price and the banner goes away
async function handleAdminPromoEnd(request, env) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;
  await env.DB.prepare("UPDATE products SET sale_price = NULL, updated_at = datetime('now')").run();
  await setSettingText(env, 'promo_title', '');
  await setSettingText(env, 'promo_ends', '');
  return json({ ok: true, promo: await promoInfo(env) });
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

  const row = await env.DB.prepare('SELECT id, price FROM products WHERE id = ?').bind(id).first();
  if (!row) return fail('not_found', 404);

  const sets = [];
  const vals = [];
  let finalPrice = row.price;
  if (body.price !== undefined) {
    const price = Math.floor(Number(body.price));
    if (!(price >= 0 && price <= 100000000)) return fail('invalid_values', 400);
    sets.push('price = ?');
    vals.push(price);
    finalPrice = price;
  }
  if (body.salePrice !== undefined) {
    if (body.salePrice === null || body.salePrice === '') {
      sets.push('sale_price = NULL');
    } else {
      const sale = Math.floor(Number(body.salePrice));
      if (!(sale > 0 && sale <= 100000000)) return fail('invalid_values', 400);
      if (finalPrice > 0 && sale >= finalPrice) return fail('invalid_values', 400);
      sets.push('sale_price = ?');
      vals.push(sale);
    }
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

/* ---------- admin: delivery zones ---------- */

// read and check the fields that are in the body. Returns null when a value is bad.
function readZoneValues(body) {
  const out = {};
  if (body.name !== undefined) {
    const name = clean(body.name, 40);
    if (name.length < 2) return null;
    out.name = name;
  }
  if (body.fee !== undefined) {
    const fee = Math.floor(Number(body.fee));
    if (!(fee >= 0 && fee <= 200000)) return null;
    out.fee = fee;
  }
  if (body.townships !== undefined) {
    const list = townshipList(body.townships);
    if (list.reduce((n, t) => n + t.length + 1, 0) > 6000) return null;
    out.townships = list;
  }
  if (body.active !== undefined) out.active = Number(body.active) ? 1 : 0;
  return out;
}

async function handleAdminDeliveryList(request, env) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;
  const [freeOver, zones] = await Promise.all([getSetting(env, 'free_over', FREE_FROM), listZones(env, true)]);
  return json({ ok: true, freeOver, zones });
}

async function handleAdminDeliveryCreate(request, env) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;

  const body = await readJson(request);
  if (!body) return fail('bad_request', 400);
  const vals = readZoneValues({ name: body.name, fee: body.fee, townships: body.townships || '' });
  if (!vals || vals.name === undefined || vals.fee === undefined) return fail('invalid_values', 400);

  const top = await env.DB.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM delivery_zones').first();
  const sort = ((top && top.m) || 0) + 1;
  for (let tryNo = 0; tryNo < 5; tryNo++) {
    const id = 'z' + randomCode(5).toLowerCase();
    try {
      await env.DB.prepare(
        'INSERT INTO delivery_zones (id, name, fee, townships, sort, active) VALUES (?, ?, ?, ?, ?, 1)'
      )
        .bind(id, vals.name, vals.fee, JSON.stringify(vals.townships), sort)
        .run();
      const created = await env.DB.prepare('SELECT * FROM delivery_zones WHERE id = ?').bind(id).first();
      return json({ ok: true, zone: rowToZone(created) });
    } catch (e) {
      // id already used; try another one
    }
  }
  return fail('db_error', 500);
}

async function handleAdminDeliveryUpdate(request, env, id) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;

  const body = await readJson(request);
  if (!body) return fail('bad_request', 400);
  const row = await env.DB.prepare('SELECT id FROM delivery_zones WHERE id = ?').bind(id).first();
  if (!row) return fail('not_found', 404);

  const vals = readZoneValues(body);
  if (!vals) return fail('invalid_values', 400);
  const sets = [];
  const args = [];
  if (vals.name !== undefined) { sets.push('name = ?'); args.push(vals.name); }
  if (vals.fee !== undefined) { sets.push('fee = ?'); args.push(vals.fee); }
  if (vals.townships !== undefined) { sets.push('townships = ?'); args.push(JSON.stringify(vals.townships)); }
  if (vals.active !== undefined) { sets.push('active = ?'); args.push(vals.active); }
  if (!sets.length) return fail('invalid_values', 400);

  await env.DB.prepare('UPDATE delivery_zones SET ' + sets.join(', ') + ' WHERE id = ?').bind(...args, id).run();
  const updated = await env.DB.prepare('SELECT * FROM delivery_zones WHERE id = ?').bind(id).first();
  return json({ ok: true, zone: rowToZone(updated) });
}

async function handleAdminDeliveryDelete(request, env, id) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;
  const row = await env.DB.prepare('SELECT id FROM delivery_zones WHERE id = ?').bind(id).first();
  if (!row) return fail('not_found', 404);
  await env.DB.prepare('DELETE FROM delivery_zones WHERE id = ?').bind(id).run();
  return json({ ok: true });
}

async function handleAdminDeliverySettings(request, env) {
  const blocked = await adminBlocked(request, env);
  if (blocked) return blocked;
  const body = await readJson(request);
  if (!body) return fail('bad_request', 400);
  const freeOver = Math.floor(Number(body.freeOver));
  if (!(freeOver >= 0 && freeOver <= 100000000)) return fail('invalid_values', 400);
  await setSetting(env, 'free_over', freeOver);
  return json({ ok: true, freeOver });
}

/* ---------- router ---------- */

async function route(request, env) {
  const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      if (path === '/api/products') {
        if (method !== 'GET') return fail('method_not_allowed', 405);
        const promo = await promoInfo(env);
        const products = (await listProducts(env, false)).map((p) => publicProduct(p, promo));
        return json({ ok: true, promo, products });
      }
      if (path === '/api/order') {
        if (method !== 'POST') return fail('method_not_allowed', 405);
        return await handleOrder(request, env);
      }
      if (path === '/api/delivery') {
        if (method !== 'GET') return fail('method_not_allowed', 405);
        return json({ ok: true, ...(await deliveryConfig(env)) });
      }
      if (path === '/api/admin/config') {
        if (method !== 'GET') return fail('method_not_allowed', 405);
        return await handleAdminConfig(request, env);
      }
      if (path === '/api/admin/session') {
        if (method !== 'POST') return fail('method_not_allowed', 405);
        return await handleAdminSession(request, env);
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
      if (path === '/api/admin/promo') {
        if (method !== 'PUT') return fail('method_not_allowed', 405);
        return await handleAdminPromoSave(request, env);
      }
      if (path === '/api/admin/promo/end') {
        if (method !== 'PUT' && method !== 'POST') return fail('method_not_allowed', 405);
        return await handleAdminPromoEnd(request, env);
      }
      if (path === '/api/admin/delivery') {
        if (method === 'GET') return await handleAdminDeliveryList(request, env);
        if (method === 'POST') return await handleAdminDeliveryCreate(request, env);
        return fail('method_not_allowed', 405);
      }
      if (path === '/api/admin/delivery/settings') {
        if (method !== 'PUT') return fail('method_not_allowed', 405);
        return await handleAdminDeliverySettings(request, env);
      }
      const zoneMatch = path.match(/^\/api\/admin\/delivery\/([A-Za-z0-9_-]+)$/);
      if (zoneMatch) {
        if (method === 'PUT') return await handleAdminDeliveryUpdate(request, env, zoneMatch[1]);
        if (method === 'DELETE') return await handleAdminDeliveryDelete(request, env, zoneMatch[1]);
        return fail('method_not_allowed', 405);
      }
      if (path.startsWith('/api/')) return fail('not_found', 404);
    } catch (e) {
      return fail('server_error', 500);
    }

    return serveAsset(request, env, path);
}

export default {
  async fetch(request, env) {
    let response;
    try {
      response = await route(request, env);
    } catch (e) {
      response = fail('server_error', 500);
    }
    return withSecurityHeaders(response);
  },
};
