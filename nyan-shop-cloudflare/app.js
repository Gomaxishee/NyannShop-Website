/* ==========================================================
   Nyan Perfumerie — shop logic (vanilla JS)
   ========================================================== */
'use strict';

const PRODUCTS = [
  {
    id: 'p1', name: 'Lune', cat: 'floral', catLabel: 'Floral',
    price: 45000, size: '50 ml', type: 'Eau de Parfum', long: '6–8 hours',
    notes: 'White Musk · Jasmine · Soft Amber',
    desc: 'A soft, powdery glow for everyday wear. Lune opens with airy white flowers, then settles into warm musk and a trace of amber — calm, clean and quietly memorable.',
    img: 'assets/p1.jpg'
  },
  {
    id: 'p2', name: 'Elorea GIT', cat: 'floral', catLabel: 'Floral',
    price: 62000, size: '50 ml', type: 'Eau de Parfum', long: '7–9 hours',
    notes: 'Peony · Rose · Sandalwood',
    desc: 'A full bouquet of pink peony and rose carried on creamy sandalwood. Romantic and bright at first, then smooth and elegant for the rest of the day.',
    img: 'assets/p2.jpg'
  },
  {
    id: 'p3', name: 'Golden Bloom', cat: 'floral', catLabel: 'Floral',
    price: 85000, size: '50 ml', type: 'Extrait de Parfum', long: '10–12 hours',
    notes: 'White Floral · Honey · Vanilla',
    desc: 'A jewel-like bottle for a jewel-like scent. Rich white florals melt into golden honey and soft vanilla — sweet, luxurious and long-lasting for special evenings.',
    img: 'assets/p3.jpg'
  },
  {
    id: 'p4', name: 'Maison Oud Set', cat: 'gift', catLabel: 'Gift Set',
    price: 190000, size: '4 × 35 ml', type: 'Gift Set', long: '8–12 hours',
    notes: 'Oud · Saffron · Rose · Amber',
    desc: 'Four signature scents in one gift box: smoky Oud, warm Saffron, velvet Rose and golden Amber. A ready-to-give set for someone who loves to change their mood with a scent.',
    img: 'assets/p4.jpg'
  },
  {
    id: 'p5', name: 'Froid Tranchant', cat: 'fresh', catLabel: 'Fresh',
    price: 98000, size: '100 ml', type: 'Eau de Parfum', long: '8–10 hours',
    notes: 'Bergamot · Sea Salt · Vetiver',
    desc: 'Cool, crisp and sharp like winter air. Bright bergamot and sea salt sparkle over dry vetiver — a clean, confident scent for hot days and busy offices.',
    img: 'assets/p5.jpg'
  },
  {
    id: 'p6', name: 'Emerald Royale', cat: 'woody', catLabel: 'Woody',
    price: 115000, size: '75 ml', type: 'Extrait de Parfum', long: '12+ hours',
    notes: 'Oud · Patchouli · Green Amber',
    desc: 'Our deepest scent. Dark oud and earthy patchouli are wrapped in green amber for a bold, regal trail. One or two sprays are enough for the whole day.',
    img: 'assets/p6.jpg'
  }
];

const state = {
  cart: loadCart(),
  filter: 'all',
  query: '',
  detailId: null,
  detailQty: 1,
  pay: '',
  promo: { active: false, title: '', ends: '' },
  delivery: { freeOver: 200000, zones: [], region: '', township: '', zone: null }
};

// used only when /api/delivery cannot be reached
const FALLBACK_ZONES = [{ id: 'z1', name: 'Yangon', fee: 3000, townships: [] }];

/* ---------- helpers ---------- */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const money = (n) => n.toLocaleString('en-US') + ' Ks';
const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const findProduct = (id) => PRODUCTS.find((p) => p.id === id);
const stockOf = (p) => (typeof p.stock === 'number' ? p.stock : 20);
const maxQtyFor = (p) => Math.max(0, Math.min(20, stockOf(p)));

async function loadProducts() {
  try {
    const res = await fetch('/api/products', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.ok || !Array.isArray(data.products) || !data.products.length) return;
    if (data.promo && typeof data.promo === 'object') {
      state.promo = { active: !!data.promo.active, title: String(data.promo.title || ''), ends: String(data.promo.ends || '') };
    }
    PRODUCTS.splice(0, PRODUCTS.length, ...data.products);
    // drop items that are sold out, and clamp quantities to stock
    Object.keys(state.cart).forEach((id) => {
      const p = findProduct(id);
      if (!p || maxQtyFor(p) < 1) { delete state.cart[id]; return; }
      if (state.cart[id] > maxQtyFor(p)) state.cart[id] = maxQtyFor(p);
    });
    saveCart();
  } catch (e) { /* keep the built-in list */ }
  renderPromo();
}

// the sale strip under the header. It only shows when the sale is running and a product has a sale price.
function hasSale() {
  return PRODUCTS.some((p) => p.originalPrice && p.originalPrice > p.price);
}
function promoRunning() {
  return !!(state.promo && state.promo.active && state.promo.title && hasSale());
}
function renderPromo() {
  const bar = $('#promoBar');
  if (!bar) return;
  const on = promoRunning();
  bar.hidden = !on;
  if (!on) return;
  $('#promoTitle').textContent = state.promo.title;
  const note = $('#promoNote');
  if (state.promo.ends) {
    const d = new Date(state.promo.ends);
    note.textContent = isNaN(d.getTime()) ? '' : '· Ends ' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Yangon' });
  } else {
    note.textContent = '· Limited time';
  }
}

function loadCart() {
  try {
    const raw = JSON.parse(localStorage.getItem('nyan-cart') || '{}');
    const clean = {};
    Object.keys(raw).forEach((id) => {
      if (findProduct(id) && raw[id] > 0) clean[id] = Math.min(20, Math.floor(raw[id]));
    });
    return clean;
  } catch (e) { return {}; }
}
function saveCart() {
  try { localStorage.setItem('nyan-cart', JSON.stringify(state.cart)); } catch (e) {}
}
function cartCount() {
  return Object.values(state.cart).reduce((a, b) => a + b, 0);
}
function cartSubtotal() {
  return Object.entries(state.cart).reduce((sum, [id, qty]) => sum + findProduct(id).price * qty, 0);
}
function deliveryInfo() {
  const sub = cartSubtotal();
  if (sub <= 0) return { sub: 0, fee: 0, known: true, free: false };
  if (sub >= state.delivery.freeOver) return { sub, fee: 0, known: true, free: true };
  const zone = state.delivery.zone;
  if (zone) return { sub, fee: zone.fee, known: true, free: false };
  return { sub, fee: null, known: false, free: false };
}

function feeLabel(info) {
  if (info.sub <= 0) return money(0);
  if (info.free) return 'Free';
  if (!info.known) return 'At checkout';
  return money(info.fee);
}

async function loadDelivery() {
  try {
    const res = await fetch('/api/delivery', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data.ok) {
        if (Array.isArray(data.zones) && data.zones.length) state.delivery.zones = data.zones;
        if (typeof data.freeOver === 'number') state.delivery.freeOver = data.freeOver;
      }
    }
  } catch (e) { /* keep the fallback zone */ }
  if (!state.delivery.zones.length) state.delivery.zones = FALLBACK_ZONES;
  fillRegionSelect();
}

// all regions and states of Myanmar. Only Yangon has a township list.
const MYANMAR_REGIONS = ['Yangon', 'Mandalay', 'Naypyidaw', 'Bago', 'Ayeyarwady', 'Magway', 'Sagaing', 'Shan', 'Kayah', 'Kayin', 'Mon', 'Rakhine', 'Chin', 'Tanintharyi'];

// Yangon uses the zones that have a township list. Every other region uses the zone
// with no township list (for example "Other regions") and its fee.
function regionZones(name) {
  if (!name) return [];
  const zones = state.delivery.zones;
  if (name === 'Yangon') {
    const list = zones.filter((z) => z.townships.length);
    return list.length ? list : zones.filter((z) => z.name.toLowerCase() === 'yangon');
  }
  return zones.filter((z) => !z.townships.length && z.name.toLowerCase() !== 'yangon').slice(0, 1);
}

function fillRegionSelect() {
  const sel = $('#fRegion');
  if (!sel) return;
  const keep = state.delivery.region;
  sel.innerHTML = '<option value="">Choose your region</option>' +
    MYANMAR_REGIONS.map((r) => `<option value="${escHtml(r)}">${escHtml(r)}</option>`).join('');
  if (keep && MYANMAR_REGIONS.includes(keep)) sel.value = keep;
  else { sel.value = ''; state.delivery.region = ''; }
  fillTownshipSelect();
}

function fillTownshipSelect() {
  const sel = $('#fTownship');
  if (!sel) return;
  const zones = regionZones(state.delivery.region);
  const hasTownships = zones.some((z) => z.townships.length);
  if (!state.delivery.region) {
    sel.innerHTML = '<option value="">Choose region first</option>';
    sel.disabled = true;
    sel.classList.remove('invalid');
    state.delivery.township = '';
    state.delivery.zone = null;
  } else if (!hasTownships) {
    // a region other than Yangon: township stays locked and the other-region fee applies
    const region = state.delivery.region;
    const z = zones[0] || null;
    sel.innerHTML = `<option value="${escHtml(region)}">${escHtml(region)}</option>`;
    sel.value = region;
    sel.disabled = true;
    sel.classList.remove('invalid');
    state.delivery.township = region;
    state.delivery.zone = z;
  } else {
    const keep = state.delivery.township;
    sel.disabled = false;
    sel.innerHTML = '<option value="">Choose your township</option>' + zones.map((z) => {
      const opts = z.townships.map((t) => `<option value="${escHtml(t)}">${escHtml(t)} — ${money(z.fee)}</option>`).join('');
      return `<optgroup label="${escHtml(z.name)} · ${money(z.fee)}">${opts}</optgroup>`;
    }).join('');
    const names = zones.reduce((all, z) => all.concat(z.townships), []);
    if (keep && names.includes(keep)) sel.value = keep;
    else { sel.value = ''; state.delivery.township = ''; state.delivery.zone = null; }
  }
  updateCart();
}

function setRegion(key) {
  state.delivery.region = key;
  fillTownshipSelect();
}

function setTownship(value) {
  state.delivery.township = value;
  const want = String(value || '').toLowerCase();
  state.delivery.zone = regionZones(state.delivery.region).find((z) => {
    if (!want) return false;
    return z.townships.some((t) => t.toLowerCase() === want);
  }) || null;
  updateCart();
}

// the delivery calculator card in the address panel
function renderCalc() {
  const calc = $('#delivCalc');
  if (!calc) return;
  const info = deliveryInfo();
  const zone = state.delivery.zone;
  const freeOver = state.delivery.freeOver;

  $('#calcFree').textContent = `Free over ${money(freeOver)}`;
  $('#calcItems').textContent = money(info.sub);
  const feeEl = $('#calcFee');
  feeEl.textContent = feeLabel(info);
  feeEl.classList.toggle('free', info.free);
  $('#calcZone').textContent = zone
    ? (zone.townships.length ? `${zone.name} · ${state.delivery.township}` : (state.delivery.region || zone.name))
    : 'Delivery calculator';
  $('#calcTotal').textContent = money(info.sub + (info.known ? info.fee : 0));
  calc.classList.toggle('is-free', info.free);
  calc.classList.toggle('has-zone', !!zone || info.free);

  const pct = freeOver > 0 ? Math.max(0, Math.min(1, info.sub / freeOver)) : 1;
  $('#calcBar').style.width = info.sub > 0 ? Math.max(pct * 100, 4) + '%' : '0%';
  const note = $('#calcNote');
  if (info.sub <= 0) note.textContent = `Free delivery on orders over ${money(freeOver)}`;
  else if (info.free) note.textContent = 'You get free delivery ✦';
  else note.textContent = `Add ${money(freeOver - info.sub)} more for free delivery`;

  const totalEl = $('#calcTotal');
  totalEl.classList.remove('pop');
  void totalEl.offsetWidth;
  totalEl.classList.add('pop');
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function lockScroll() {
  const anyOpen = !$('#productModal').hidden || $('#cartDrawer').classList.contains('open') || !$('#checkout').hidden;
  document.body.classList.toggle('locked', anyOpen);
}

/* ==========================================================
   PRODUCT GRID + SEARCH
   ========================================================== */
function filteredProducts() {
  const q = state.query;
  return PRODUCTS.filter((p) => {
    const catOk = state.filter === 'all' || p.cat === state.filter;
    if (!catOk) return false;
    if (!q) return true;
    const hay = [p.name, p.catLabel, p.notes, p.type, p.desc, 'nyan'].join(' ').toLowerCase();
    return q.split(/\s+/).filter(Boolean).every((word) => hay.includes(word));
  });
}

function renderProducts(animate) {
  const grid = $('#productGrid');
  const list = filteredProducts();
  const empty = $('#emptyState');
  grid.innerHTML = list.map((p, i) => {
    const sale = !!(p.originalPrice && p.originalPrice > p.price);
    const off = sale ? Math.round((1 - p.price / p.originalPrice) * 100) : 0;
    return `
    <article class="product-card${maxQtyFor(p) < 1 ? ' sold-out' : ''}${sale ? ' on-sale' : ''}" data-id="${p.id}" tabindex="0" role="button" aria-label="View ${p.name}" style="--sd:${Math.min(i * 55, 400)}ms">
      <div class="card-media">
        <img src="${p.img}" alt="${p.name} perfume bottle" loading="lazy" />
        <span class="card-badge">${p.catLabel}</span>
        ${sale ? `<span class="sale-tag">-${off}%</span>` : ''}
        ${maxQtyFor(p) < 1
          ? '<span class="sold-tag">Sold out</span>'
          : `<button class="card-quick" type="button" data-add="${p.id}" aria-label="Add ${p.name} to order">+</button>`}
      </div>
      <div class="card-body">
        <div class="card-top">
          <h3>${p.name}</h3>
          <span class="card-price${sale ? ' on-sale' : ''}">${sale ? `<s>${money(p.originalPrice)}</s>` : ''}${money(p.price)}</span>
        </div>
        <p class="card-notes">${p.notes}</p>
        <p class="card-size">${p.type} · ${p.size}</p>
      </div>
    </article>
  `;
  }).join('');
  empty.hidden = list.length > 0;
  if (animate) {
    grid.querySelectorAll('.product-card').forEach((card) => {
      card.addEventListener('animationend', () => { card.style.animation = 'none'; }, { once: true });
    });
  }
}

function handleSearch(value) {
  state.query = value.trim().toLowerCase();
  const wrap = $('#searchWrap');
  const clearBtn = $('#searchClear');
  clearBtn.hidden = value.length === 0;
  wrap.classList.remove('searching');
  void wrap.offsetWidth;
  wrap.classList.add('searching');
  renderProducts(true);
}

/* ==========================================================
   PRODUCT DETAIL
   ========================================================== */
function openDetail(id) {
  const p = findProduct(id);
  if (!p) return;
  state.detailId = id;
  state.detailQty = maxQtyFor(p) < 1 ? 0 : 1;
  $('#detailImg').src = p.img;
  $('#detailImg').alt = p.name + ' perfume bottle';
  $('#detailCat').textContent = p.catLabel;
  $('#detailCat2').textContent = p.catLabel;
  $('#detailName').textContent = p.name;
  $('#detailNotes').textContent = p.notes;
  $('#detailDesc').textContent = p.desc;
  $('#detailSize').textContent = p.size;
  $('#detailType').textContent = p.type;
  $('#detailLong').textContent = p.long;
  const addBtn = $('#detailAdd');
  const soldOut = maxQtyFor(p) < 1;
  addBtn.disabled = soldOut;
  addBtn.textContent = soldOut ? 'Sold out' : 'Add to Order';
  const hint = document.querySelector('.detail-hint');
  if (hint) {
    const left = maxQtyFor(p);
    hint.textContent = soldOut
      ? 'Sold out for now.'
      : left <= 3 ? `Only ${left} left · Cash on Delivery at checkout.` : 'Cash on Delivery at checkout.';
  }
  updateDetailQty();
  const modal = $('#productModal');
  modal.hidden = false;
  const card = modal.querySelector('.detail-card');
  card.style.animation = 'none';
  void card.offsetWidth;
  card.style.animation = '';
  lockScroll();
}
function closeDetail() {
  $('#productModal').hidden = true;
  state.detailId = null;
  lockScroll();
}
function updateDetailQty() {
  const p = findProduct(state.detailId);
  if (!p) return;
  const max = maxQtyFor(p);
  state.detailQty = Math.max(0, Math.min(max, state.detailQty));
  $('#dQty').textContent = state.detailQty;
  const sale = !!(p.originalPrice && p.originalPrice > p.price);
  $('#detailPrice').innerHTML = (sale ? `<s>${money(p.originalPrice * state.detailQty)}</s>` : '') + money(p.price * state.detailQty);
  $('#dQtyMinus').disabled = state.detailQty <= 1;
  $('#dQtyPlus').disabled = state.detailQty >= max;
}

/* ==========================================================
   CART
   ========================================================== */
function addToCart(id, qty) {
  const p = findProduct(id);
  if (!p) return;
  const max = maxQtyFor(p);
  if (max < 1) { toast(`${p.name} is sold out`); return; }
  const want = Math.min(max, (state.cart[id] || 0) + qty);
  const added = want - (state.cart[id] || 0);
  if (added < 1) { toast(`Only ${max} of ${p.name} left`); return; }
  state.cart[id] = want;
  saveCart();
  updateCart();
  const badge = $('#cartCount');
  badge.classList.remove('bump');
  void badge.offsetWidth;
  badge.classList.add('bump');
  toast(`${added} × ${p.name} added to your order`);
}
function setQty(id, qty) {
  if (qty <= 0) { delete state.cart[id]; }
  else {
    const p = findProduct(id);
    const max = p ? maxQtyFor(p) : 20;
    if (max < 1) delete state.cart[id];
    else state.cart[id] = Math.min(max, qty);
  }
  saveCart();
  updateCart();
}

function updateCart() {
  const items = Object.entries(state.cart).map(([id, qty]) => ({ p: findProduct(id), qty }));
  const count = cartCount();
  $('#cartCount').textContent = count;

  const listEl = $('#cartItems');
  const emptyEl = $('#cartEmpty');
  const footEl = $('#cartFoot');
  const hasItems = items.length > 0;

  emptyEl.hidden = hasItems;
  footEl.style.display = hasItems ? '' : 'none';
  listEl.style.display = hasItems ? '' : 'none';

  listEl.innerHTML = items.map(({ p, qty }) => `
    <div class="cart-item" data-id="${p.id}">
      <img src="${p.img}" alt="${p.name}" />
      <div class="ci-info">
        <h4>${p.name}</h4>
        <p>${qty} × ${money(p.price)}</p>
      </div>
      <div class="ci-side">
        <button class="ci-remove" type="button" data-del="${p.id}" aria-label="Remove ${p.name}">×</button>
        <div class="qty small">
          <button type="button" data-dec="${p.id}" aria-label="Less ${p.name}">−</button>
          <span>${qty}</span>
          <button type="button" data-inc="${p.id}" aria-label="More ${p.name}">+</button>
        </div>
      </div>
    </div>
  `).join('');

  const sub = cartSubtotal();
  const info = deliveryInfo();
  $('#cartSubtotal').textContent = money(sub);
  $('#cartDelivery').textContent = feeLabel(info);
  $('#cartTotal').textContent = money(sub + (info.known ? info.fee : 0));
  const tip = $('#cartTip');
  if (sub > 0 && sub < state.delivery.freeOver) {
    tip.textContent = `Add ${money(state.delivery.freeOver - sub)} more for free delivery`;
    tip.classList.remove('free');
  } else if (info.free) {
    tip.textContent = 'You get free delivery ✦';
    tip.classList.add('free');
  } else {
    tip.textContent = `Free delivery on orders over ${money(state.delivery.freeOver)}`;
    tip.classList.remove('free');
  }
  $('#toCheckout').disabled = !hasItems;
  renderReceipt();
  renderCalc();
}

function openCart() {
  $('#cartDrawer').classList.add('open');
  $('#cartDrawer').setAttribute('aria-hidden', 'false');
  $('#drawerBackdrop').classList.add('open');
  lockScroll();
}
function closeCart() {
  $('#cartDrawer').classList.remove('open');
  $('#cartDrawer').setAttribute('aria-hidden', 'true');
  $('#drawerBackdrop').classList.remove('open');
  lockScroll();
}

/* ==========================================================
   RECEIPT (order summary)
   ========================================================== */
function selectedPaymentLabel() {
  if (state.pay === 'cod') return 'Cash on Delivery';
  return '';
}

function receiptDate() {
  const d = new Date();
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function renderReceipt() {
  const items = Object.entries(state.cart).map(([id, qty]) => ({ p: findProduct(id), qty }));
  const info = deliveryInfo();
  const total = info.sub + (info.known ? info.fee : 0);

  $('#receiptItems').innerHTML = items.length
    ? items.map(({ p, qty }) => `
        <div class="receipt-line">
          <span class="rl-name">${qty} × ${p.name}</span>
          <span class="rl-amt">${money(p.price * qty)}</span>
        </div>`).join('')
    : '<div class="receipt-line"><span class="rl-name">Your bag is empty</span></div>';

  $('#receiptSubtotal').textContent = money(info.sub);
  $('#receiptDelivery').textContent = feeLabel(info);
  $('#receiptTotal').textContent = money(total);
  $('#receiptDate').textContent = receiptDate();

  const payLabel = selectedPaymentLabel();
  $('#receiptPay').textContent = payLabel ? `Payment: ${payLabel}` : 'Payment: choose below';
  $('#codAmount').textContent = money(total);
}

/* ==========================================================
   CHECKOUT
   ========================================================== */
function openCheckout() {
  if (cartCount() === 0) return;
  closeCart();
  const co = $('#checkout');
  co.hidden = false;
  $('#checkoutGrid').hidden = false;
  $('#confirm').hidden = true;
  $('#checkoutBack').textContent = '← Back to order bag';
  $('#stepDetails').classList.add('active');
  $('#stepConfirm').classList.remove('active');
  co.scrollTop = 0;
  renderReceipt();
  lockScroll();
}
function closeCheckout() {
  $('#checkout').hidden = true;
  lockScroll();
}
function backToCart() {
  if (!$('#confirm').hidden) {
    // from the confirmed view, go back to the shop
    closeCheckout();
    return;
  }
  closeCheckout();
  openCart();
}

function selectPay(value) {
  state.pay = value;
  $$('.pay-card').forEach((card) => {
    const on = card.dataset.pay === value;
    card.classList.toggle('selected', on);
    const radio = card.querySelector('input');
    if (radio) radio.checked = on;
  });
  const cod = $('#payCod');
  cod.hidden = value !== 'cod';
  // restart the little entrance animation
  [cod].forEach((el) => { el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; });
  renderReceipt();
}

function validateOrder() {
  const fields = [
    { el: $('#fName'), ok: (v) => v.trim().length >= 2, msg: 'Please enter your full name.' },
    { el: $('#fPhone'), ok: (v) => v.replace(/\D/g, '').length >= 7, msg: 'Please enter a valid phone number.' },
    { el: $('#fRegion'), ok: (v) => v.trim() !== '', msg: 'Please choose your region.' },
    { el: $('#fTownship'), ok: (v) => v.trim() !== '', msg: 'Please choose your township.' },
    { el: $('#fAddress'), ok: (v) => v.trim().length >= 6, msg: 'Please enter your street address.' }
  ];
  let firstBad = null;
  fields.forEach((f) => {
    const good = f.ok(f.el.value);
    f.el.classList.toggle('invalid', !good);
    if (!good && !firstBad) firstBad = f;
  });
  const err = $('#formError');
  if (firstBad) {
    err.textContent = firstBad.msg;
    err.hidden = false;
    firstBad.el.focus({ preventScroll: false });
    firstBad.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return false;
  }
  if (!state.pay) {
    err.textContent = 'Please choose a payment method — Cash on Delivery.';
    err.hidden = false;
    return false;
  }
  err.hidden = true;
  return true;
}

let placingOrder = false;
async function placeOrder() {
  if (placingOrder) return;
  if (!validateOrder()) return;

  const items = Object.entries(state.cart).map(([id, qty]) => ({ id, qty }));
  const info = deliveryInfo();
  const total = info.sub + (info.known ? info.fee : 0);
  const payLabel = selectedPaymentLabel();
  const name = $('#fName').value.trim().split(/\s+/)[0] || 'friend';

  const btn = $('#placeOrder');
  const err = $('#formError');
  const oldLabel = btn.innerHTML;
  placingOrder = true;
  btn.disabled = true;
  btn.innerHTML = 'Sending order…';
  err.hidden = true;

  let sent = false;
  let failData = null;
  let invoiceNo = '';
  let serverTotal = total;
  try {
    const res = await fetch('/api/order', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items,
        pay: payLabel,
        name: $('#fName').value.trim(),
        phone: $('#fPhone').value.trim(),
        township: state.delivery.township,
        address: $('#fAddress').value.trim(),
        note: $('#fNote').value.trim()
      })
    });
    const data = await res.json().catch(() => ({}));
    sent = res.ok && data.ok === true;
    invoiceNo = data.orderNo || '';
    if (typeof data.total === 'number') serverTotal = data.total;
    if (!sent) failData = data;
  } catch (e) { sent = false; }

  placingOrder = false;
  btn.disabled = false;
  btn.innerHTML = oldLabel;

  if (!sent) {
    if (failData && failData.error === 'out_of_stock') {
      err.textContent = failData.product
        ? `${failData.product} — only ${failData.available} left. Please update your order bag.`
        : 'Some items are sold out. Please update your order bag.';
      await loadProducts();
      updateCart();
      renderProducts(true);
    } else if (failData && failData.error === 'invalid_delivery') {
      err.textContent = 'The delivery fee for this township changed. Please choose your township again.';
    } else if (failData && failData.error === 'rate_limited') {
      const mins = failData.retryAfterMin || 10;
      err.textContent = `Too many orders from your connection. Please try again in ${mins} minutes, or contact us on Telegram @Wiy or Viber 0987654325.`;
    } else {
      err.textContent = 'Your order could not be sent. Please check your internet and try again, or contact us on Telegram @Wiy or Viber 0987654325.';
    }
    err.hidden = false;
    err.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  // fill the invoice preview
  const fullName = $('#fName').value.trim();
  const phone = $('#fPhone').value.trim();
  const address = $('#fAddress').value.trim();
  const township = state.delivery.township;
  const zoneName = state.delivery.zone ? state.delivery.zone.name : '';
  const delFee = Math.max(0, serverTotal - info.sub);
  $('#orderNo').textContent = invoiceNo || '—';
  $('#invName').textContent = fullName || '—';
  $('#invPhone').textContent = phone;
  $('#invAddress').textContent = address + (township ? ', ' + township : '');
  $('#invDate').textContent = receiptDate();
  $('#invPay').textContent = payLabel || 'Cash on Delivery';
  const zoneHasTowns = state.delivery.zone && state.delivery.zone.townships.length;
  $('#invZone').textContent = zoneName
    ? (zoneHasTowns ? township + ' · ' + zoneName : (state.delivery.region || zoneName))
    : township;
  $('#invItems').innerHTML = items.map(({ id, qty }) => {
    const p = findProduct(id) || { name: 'Item', price: 0 };
    return `<div class="inv-line"><span class="inv-qty">${qty}</span><span class="inv-item">${escHtml(p.name)}<small>${money(p.price)} each</small></span><span class="inv-amt">${money(p.price * qty)}</span></div>`;
  }).join('');
  $('#invSub').textContent = money(info.sub);
  $('#invDel').textContent = delFee === 0 ? 'Free' : money(delFee);
  $('#invTotal').textContent = money(serverTotal);
  $('#confirmMsg').textContent = `Thank you, ${name}! Please keep ${money(serverTotal)} ready in cash. Your parcel is packed with care.`;

  // switch view
  $('#checkoutGrid').hidden = true;
  const confirm = $('#confirm');
  confirm.hidden = false;
  $('#checkoutBack').textContent = '← Back to shop';
  $('#stepDetails').classList.remove('active');
  $('#stepConfirm').classList.add('active');
  $('#checkout').scrollTo({ top: 0, behavior: 'smooth' });

  // reset the cart, keep the form details for the next order
  state.cart = {};
  saveCart();
  updateCart();
}

function continueShopping() {
  closeCheckout();
  document.getElementById('shop').scrollIntoView({ behavior: 'smooth' });
}

/* ==========================================================
   ABOUT counters
   ========================================================== */
function animateCounter(el) {
  if (el.dataset.done) return;
  el.dataset.done = '1';
  const target = Number(el.dataset.count || 0);
  const suffix = el.dataset.suffix || '';
  const start = performance.now();
  const dur = 1500;
  function step(now) {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = Math.round(target * eased) + suffix;
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

/* ==========================================================
   EVENT WIRING
   ========================================================== */
async function init() {
  // year
  $('#year').textContent = new Date().getFullYear();

  // load products (price + stock) and delivery zones from the database
  await Promise.all([loadProducts(), loadDelivery()]);

  // initial render
  renderProducts(true);
  updateCart();

  // sticky header state
  const topbar = $('#topbar');
  const onScroll = () => topbar.classList.toggle('scrolled', window.scrollY > 24);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // reveal on scroll
  const revealObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add('in');
        entry.target.querySelectorAll('.proof-num').forEach(animateCounter);
        revealObserver.unobserve(entry.target);
      }
    });
  }, { threshold: 0.14 });
  $$('.reveal').forEach((el) => revealObserver.observe(el));
  $$('.proof-num').forEach((el) => {
    // if already on screen without a reveal parent, still count
    const r = el.getBoundingClientRect();
    if (r.top < window.innerHeight && r.bottom > 0) animateCounter(el);
  });

  // search
  const searchInput = $('#searchInput');
  searchInput.addEventListener('input', (e) => handleSearch(e.target.value));
  $('#searchClear').addEventListener('click', () => {
    searchInput.value = '';
    handleSearch('');
    searchInput.focus();
  });
  $('#resetSearch').addEventListener('click', () => {
    searchInput.value = '';
    state.filter = 'all';
    $$('.chip').forEach((c) => c.classList.toggle('active', c.dataset.cat === 'all'));
    handleSearch('');
  });

  // category chips
  $('#chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.filter = chip.dataset.cat;
    $$('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderProducts(true);
  });

  // product grid: quick add + open detail
  $('#productGrid').addEventListener('click', (e) => {
    const addBtn = e.target.closest('[data-add]');
    if (addBtn) {
      e.stopPropagation();
      addToCart(addBtn.dataset.add, 1);
      return;
    }
    const card = e.target.closest('.product-card');
    if (card) openDetail(card.dataset.id);
  });
  $('#productGrid').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const card = e.target.closest('.product-card');
      if (card) { e.preventDefault(); openDetail(card.dataset.id); }
    }
  });

  // detail modal
  $('#closeDetail').addEventListener('click', closeDetail);
  $('#productModal').addEventListener('click', (e) => {
    if (e.target.id === 'productModal') closeDetail();
  });
  $('#dQtyMinus').addEventListener('click', () => {
    state.detailQty = Math.max(1, state.detailQty - 1);
    updateDetailQty();
  });
  $('#dQtyPlus').addEventListener('click', () => {
    state.detailQty = Math.min(20, state.detailQty + 1);
    updateDetailQty();
  });
  $('#detailAdd').addEventListener('click', () => {
    if (!state.detailId) return;
    addToCart(state.detailId, state.detailQty);
    closeDetail();
  });

  // cart drawer
  $('#cartOpen').addEventListener('click', openCart);
  $('#closeCart').addEventListener('click', closeCart);
  $('#drawerBackdrop').addEventListener('click', closeCart);
  $('#emptyShopBtn').addEventListener('click', () => {
    closeCart();
    document.getElementById('shop').scrollIntoView({ behavior: 'smooth' });
  });
  $('#cartItems').addEventListener('click', (e) => {
    const inc = e.target.closest('[data-inc]');
    const dec = e.target.closest('[data-dec]');
    const del = e.target.closest('[data-del]');
    if (inc) setQty(inc.dataset.inc, (state.cart[inc.dataset.inc] || 0) + 1);
    else if (dec) setQty(dec.dataset.dec, (state.cart[dec.dataset.dec] || 0) - 1);
    else if (del) setQty(del.dataset.del, 0);
  });

  // checkout
  $('#toCheckout').addEventListener('click', openCheckout);
  $('#checkoutBack').addEventListener('click', backToCart);
  $('#placeOrder').addEventListener('click', placeOrder);
  $('#continueShopping').addEventListener('click', continueShopping);
  $('#savePdf').addEventListener('click', () => {
    const oldTitle = document.title;
    document.title = 'Nyan-Invoice-' + ($('#orderNo').textContent.trim() || 'order');
    document.body.classList.add('printing');
    window.addEventListener('afterprint', () => {
      document.title = oldTitle;
      document.body.classList.remove('printing');
    }, { once: true });
    window.print();
  });

  $$('.pay-card').forEach((card) => {
    card.addEventListener('click', () => selectPay(card.dataset.pay));
    const radio = card.querySelector('input');
    if (radio) radio.addEventListener('change', () => selectPay(card.dataset.pay));
  });

  // clear invalid highlight when typing
  ['#fName', '#fPhone', '#fAddress'].forEach((sel) => {
    const el = $(sel);
    el.addEventListener('input', () => el.classList.remove('invalid'));
    el.addEventListener('change', () => el.classList.remove('invalid'));
  });
  const regionSel = $('#fRegion');
  regionSel.addEventListener('change', () => {
    regionSel.classList.remove('invalid');
    setRegion(regionSel.value);
  });
  const townSel = $('#fTownship');
  townSel.addEventListener('change', () => {
    townSel.classList.remove('invalid');
    setTownship(townSel.value);
  });

  // escape key
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#productModal').hidden) closeDetail();
    else if ($('#cartDrawer').classList.contains('open')) closeCart();
    else if (!$('#checkout').hidden) backToCart();
  });
}

document.addEventListener('DOMContentLoaded', init);
