'use strict';
/*
 * جسر واتساب القلاية — whatsapp-web.js + API صغير للأوردرات
 * Railway / أي Node host: npm i && npm start
 */
const express = require('express');
const QRCode = require('qrcode');
const fs = require('fs');
const path = require('path');
const { parseOrder } = require('./parse');
const menu = require('./menu.json');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'orders.json');
const CALLS_FILE = path.join(DATA_DIR, 'calls.json');
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const crypto = require('crypto');
let BRIDGE_TOKEN = (process.env.BRIDGE_TOKEN || '').trim();
let BRIDGE_QR_TOKEN = (process.env.BRIDGE_QR_TOKEN || '').trim() || BRIDGE_TOKEN;
if (!BRIDGE_TOKEN) {
  BRIDGE_TOKEN = crypto.randomBytes(16).toString('hex');
  console.log('BRIDGE_TOKEN not set - generated one (see data/bridge-token.txt)');
}

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, '[]');
if (!fs.existsSync(CALLS_FILE)) fs.writeFileSync(CALLS_FILE, '[]');
if (!process.env.BRIDGE_TOKEN) { try { fs.writeFileSync(path.join(DATA_DIR, 'bridge-token.txt'), BRIDGE_TOKEN); } catch (e) {} }

function readOrders() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) { return []; }
}
function writeOrders(list) {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(list.slice(0, 2000), null, 1)); } catch (e) { console.error('save failed', e.message); }
}

/* upsert بالمعرّف: نفس الأوردر ما يتكررش لو الداشبورد بعته أكتر من مرة */
function upsertOrder(order) {
  const list = readOrders();
  const i = list.findIndex(x => x && x.id === order.id);
  if (i >= 0) list[i] = Object.assign({}, list[i], order);
  else list.unshift(order);
  writeOrders(list);
  return order;
}
function readCalls() {
  try { return JSON.parse(fs.readFileSync(CALLS_FILE, 'utf8')); } catch (e) { return []; }
}
function writeCalls(list) {
  try { fs.writeFileSync(CALLS_FILE, JSON.stringify(list.slice(0, 500), null, 1)); } catch (e) { console.error('save calls failed', e.message); }
}
function nextCode(from) {
  const list = readOrders();
  let max = Number(from) || 1000;
  list.forEach(o => { const c = Number(o && o.code); if (Number.isFinite(c) && c > max) max = c; });
  return max + 1;
}

/* حد بسيط لعدد الطلبات: مفيش مكتبات زيادة */
const rlBuckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const arr = (rlBuckets.get(key) || []).filter(t => now - t < windowMs);
  if (arr.length >= max) { rlBuckets.set(key, arr); return false; }
  arr.push(now);
  rlBuckets.set(key, arr);
  return true;
}
setInterval(() => {
  const now = Date.now();
  rlBuckets.forEach((arr, k) => { const keep = arr.filter(t => now - t < 3600000); if (!keep.length) rlBuckets.delete(k); else rlBuckets.set(k, keep); });
}, 600000).unref();

const state = { status: 'starting', qr: null, qrAt: null, me: null, lastError: null, handled: 0 };

const app = express();
app.use(express.json({ limit: '256kb' }));
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  res.setHeader('Access-Control-Allow-Headers', 'content-type,x-bridge-token');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

function reqToken(req) {
  return req.bridgeToken || (req.query && req.query.token) || req.get('x-bridge-token');
}
function matchToken(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  try { return crypto.timingSafeEqual(a, b); } catch (e) { return false; }
}
function requireToken(req, res, next) {
  if (!matchToken(reqToken(req), BRIDGE_TOKEN)) return res.status(401).json({ error: 'unauthorized' });
  next();
}
function requireQrToken(req, res, next) {
  const given = req.bridgeToken || (req.query && (req.query.key || req.query.token)) || req.get('x-bridge-token');
  if (!matchToken(given, BRIDGE_QR_TOKEN)) return res.status(401).json({ error: 'unauthorized' });
  next();
}
/* يقبل التوكن كجزء من المسار: /t/<token>/qr و /t/<token>/api/orders */
app.use((req, res, next) => {
  const raw = req.url || '/';
  const m = raw.match(/^\/t\/([^\/?#]+)(?=[\/?#]|$)/);
  if (m) {
    req.bridgeToken = decodeURIComponent(m[1]);
    let rest = raw.slice(m[0].length);
    if (!rest || rest[0] === '?') rest = '/' + (rest || '');
    req.url = rest;
  }
  next();
});

app.get('/health', (req, res) => {
  if (matchToken(reqToken(req), BRIDGE_TOKEN)) return res.json({ ok: true, status: state.status, handled: state.handled, me: state.me });
  res.json({ ok: true, status: state.status });
});

app.get('/qr.json', requireQrToken, async (req, res) => {
  let img = null;
  if (state.qr) { try { img = await QRCode.toDataURL(state.qr, { margin: 1, width: 320 }); } catch (e) {} }
  res.json({ status: state.status, qr: img, qrAt: state.qrAt, me: state.me, error: state.lastError });
});

app.get('/qr', requireQrToken, (req, res) => {
  res.type('html').send(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light">
<title>ربط واتساب القلاية</title>
<style>body{font-family:Tahoma,sans-serif;background:#f7ecdd;color:#2b1a14;display:grid;place-items:center;min-height:100vh;margin:0}
.card{background:#fff;border-radius:18px;padding:22px;max-width:420px;text-align:center;box-shadow:0 8px 24px rgba(80,40,20,.12)}
h1{font-size:20px;color:#8f020a;margin:0 0 6px}p{font-size:13px;color:#6b5a4b;margin:6px 0}
img{width:260px;height:260px;image-rendering:pixelated}#st{font-weight:bold}</style></head><body>
<div class="card"><h1>ربط واتساب القلاية</h1>
<p>من موبايل صاحب الرقم: واتساب ← الإعدادات ← الأجهزة المرتبطة ← ربط جهاز، وامسح الكود.</p>
<div id="box">...</div><p id="st"></p></div>
<script>
async function tick(){
  const r = await fetch('qr.json' + location.search); const d = await r.json();
  document.getElementById('st').textContent = d.status + (d.me ? ' — ' + d.me : '');
  document.getElementById('box').innerHTML = d.qr ? '<img src="'+d.qr+'">' : (d.status === 'ready' ? '✅ متصل' : '⏳ جاري تجهيز الكود...');
}
tick(); setInterval(tick, 4000);
</script></body></html>`);
});

app.get('/api/orders', requireToken, (req, res) => {
  const since = req.query.since ? new Date(req.query.since).getTime() : 0;
  const list = readOrders().filter(o => new Date(o.createdAt).getTime() > since);
  res.json({ orders: list });
});

app.post('/api/orders', requireToken, (req, res) => {
  const o = req.body || {};
  if (!Array.isArray(o.lines) || !o.lines.length) return res.status(400).json({ error: 'lines required' });
  const order = Object.assign({
    id: 'b' + Date.now(),
    code: nextCode(),
    createdAt: new Date().toISOString(),
    status: 'new',
    source: 'whatsapp',
    payment: 'cash',
    type: 'delivery',
    customer: { name: 'عميل', phone: '', address: '' },
    subtotal: o.lines.reduce((s, l) => s + Number(l.price || 0) * Number(l.qty || 0), 0)
  }, o);
  order.updatedAt = order.updatedAt || new Date().toISOString();
  if (order.total == null) order.total = order.subtotal + Number(order.fee || 0);
  upsertOrder(order);
  res.json({ ok: true, order });
});

/* ---------- إنشاء أوردر من صفحة العميل (بدون مفتاح، إنشاء بس) ---------- */
const PUBLIC_TYPES = ['dinein', 'pickup', 'delivery'];
const PUBLIC_PAY = ['cash', 'card'];
function cleanText(v, max) { return String(v == null ? '' : v).replace(/[<>]/g, '').trim().slice(0, max); }

app.post('/api/public/orders', (req, res) => {
  const ip = (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim() || req.ip || 'unknown';
  if (!rateLimit('ip:' + ip, 6, 10 * 60 * 1000)) return res.status(429).json({ error: 'too many orders, try again later' });
  if (!rateLimit('all', 120, 60 * 60 * 1000)) return res.status(429).json({ error: 'too many orders, try again later' });

  const b = req.body || {};
  const type = PUBLIC_TYPES.includes(b.type) ? b.type : 'delivery';
  const payment = PUBLIC_PAY.includes(b.payment) ? b.payment : 'cash';
  const table = type === 'dinein' ? Math.max(1, Math.min(200, parseInt(b.table, 10) || 1)) : null;
  const name = cleanText((b.customer && b.customer.name) || b.name, 60);
  const phone = cleanText((b.customer && b.customer.phone) || b.phone, 20);
  const address = type === 'delivery' ? cleanText((b.customer && b.customer.address) || b.address, 200) : '';
  if (!name || !phone) return res.status(400).json({ error: 'name and phone required' });
  if (type === 'delivery' && !address) return res.status(400).json({ error: 'address required' });

  const rawLines = Array.isArray(b.lines) ? b.lines.slice(0, 40) : [];
  const lines = rawLines.map(l => ({
    name: cleanText(l && l.name, 80),
    price: Math.max(0, Math.min(100000, Number(l && l.price) || 0)),
    qty: Math.max(1, Math.min(99, parseInt(l && l.qty, 10) || 1))
  })).filter(l => l.name);
  if (!lines.length) return res.status(400).json({ error: 'lines required' });

  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const fee = type === 'delivery' ? Number(process.env.DELIVERY_FEE || 0) : 0;
  /* أرقام أوردرات صفحة العميل من 7001+ عشان ما تتصادمش مع أرقام الكاشير (1000+) أو الواتساب (5000+) */
  const code = nextCode(7000);
  const order = {
    id: 'q' + code,
    code,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'new',
    source: 'qr',
    type,
    table,
    payment,
    paid: false,
    customer: { name, phone, address },
    lines,
    subtotal,
    fee,
    total: subtotal + fee
  };
  upsertOrder(order);
  state.handled++;
  res.json({ ok: true, id: order.id, code: order.code, total: order.total, table: order.table });
});

/* مفيش قراءة من غير مفتاح: أي محاولة على مسار الأوردرات بالجيت بترجع 401 فوق */
/* ---------- نداء الويتر: من صفحة العميل على أي جهاز ---------- */
app.post('/api/public/calls', (req, res) => {
  const ip = (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim() || req.ip || 'unknown';
  if (!rateLimit('call:' + ip, 10, 10 * 60 * 1000)) return res.status(429).json({ error: 'too many calls, try again later' });
  if (!rateLimit('callall', 200, 60 * 60 * 1000)) return res.status(429).json({ error: 'too many calls, try again later' });
  const b = req.body || {};
  const table = Math.max(1, Math.min(200, parseInt(b.table, 10) || 1));
  const note = cleanText(b.note, 120);
  const call = { id: 'c' + Date.now() + Math.floor(Math.random() * 1000), table, note, at: new Date().toISOString(), status: 'open' };
  const list = readCalls();
  list.unshift(call);
  writeCalls(list);
  res.json({ ok: true, id: call.id, table: call.table, at: call.at });
});
app.get('/api/public/calls', (req, res) => res.status(405).json({ error: 'not allowed' }));
app.get('/api/calls', requireToken, (req, res) => res.json({ calls: readCalls().slice(0, 100) }));
app.patch('/api/calls/:id', requireToken, (req, res) => {
  const list = readCalls();
  const c = list.find(x => x && x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  if (req.body && req.body.status) c.status = String(req.body.status).slice(0, 20);
  c.updatedAt = new Date().toISOString();
  writeCalls(list);
  res.json({ ok: true, call: c });
});
app.delete('/api/calls/:id', requireToken, (req, res) => {
  const list = readCalls();
  const next = list.filter(x => !(x && x.id === req.params.id));
  writeCalls(next);
  res.json({ ok: true, removed: list.length - next.length });
});
app.delete('/api/orders/:id', requireToken, (req, res) => {
  const list = readOrders();
  const next = list.filter(x => !(x && x.id === req.params.id));
  writeOrders(next);
  res.json({ ok: true, removed: list.length - next.length });
});

app.get('/api/public/orders', (req, res) => res.status(405).json({ error: 'not allowed' }));

app.patch('/api/orders/:id', requireToken, (req, res) => {
  const list = readOrders();
  const o = list.find(x => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'not found' });
  Object.assign(o, req.body || {});
  o.updatedAt = new Date().toISOString();
  writeOrders(list);
  res.json({ ok: true, order: o });
});

/* ---------- واتساب ---------- */
let client = null;
/* مسح أقفال Chromium القديمة قبل تشغيل الواتساب.
   البروفايل بقى على volume دائم، فأقفال الجلسة القديمة بتفضل موجودة بعد الريدبلوي
   والكونتينر الجديد ما يقدرش يفتح البروفايل (Code: 21 / profile appears to be in use). */
function clearChromiumLocks() {
  const roots = [path.join(DATA_DIR, 'wa-session'), path.join(DATA_DIR, 'wa-session', 'session')];
  const exact = ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'lockfile', 'LOCK', 'DevToolsActivePort'];
  const removed = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(full, depth + 1); continue; }
      const stale = exact.indexOf(ent.name) >= 0 || /^Singleton/i.test(ent.name) || /^\.com\.google\.Chrome/i.test(ent.name);
      if (!stale) continue;
      try { fs.unlinkSync(full); removed.push(path.relative(DATA_DIR, full)); } catch (e) {}
    }
  };
  roots.forEach(r => walk(r, 0));
  console.log(removed.length ? 'cleared stale chromium locks: ' + removed.join(', ') : 'no stale chromium locks');
  return removed;
}

let waRetried = false;
function startWhatsApp() {
  let wweb;
  try { wweb = require('whatsapp-web.js'); } catch (e) {
    state.status = 'missing-dependency';
    state.lastError = 'whatsapp-web.js not installed';
    console.error(state.lastError);
    return;
  }
  const { Client, LocalAuth } = wweb;
  state.status = 'starting';
  clearChromiumLocks();
  client = new Client({
    authStrategy: new LocalAuth({ dataPath: path.join(DATA_DIR, 'wa-session') }),
    puppeteer: { headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] }
  });

  client.on('qr', async qr => { state.status = 'waiting-qr'; state.qr = qr; state.qrAt = new Date().toISOString(); console.log('QR ready'); });
  client.on('ready', () => { state.status = 'ready'; state.qr = null; state.me = (client.info && client.info.wid && client.info.wid.user) || null; console.log('WhatsApp ready', state.me); });
  client.on('auth_failure', m => { state.status = 'auth-failed'; state.lastError = String(m); });
  client.on('disconnected', r => { state.status = 'disconnected'; state.lastError = String(r); });

  client.on('message', async msg => {
    try {
      if (msg.from === 'status@broadcast' || msg.isStatus) return;
      const body = msg.body || '';
      if (!body.trim()) return;
      const parsed = parseOrder(body, menu, { fromPhone: (msg.from || '').split('@')[0] });
      if (!parsed.ok) {
        await msg.reply('أهلاً بيك في القلاية 🍔 اكتب طلبك زي: «2 راب تشكن بطاطس و 1 سكواد» وأنا أحسبه وأبعته للمطبخ.');
        return;
      }
      const list = readOrders();
      const order = {
        id: 'w' + Date.now(),
        code: 5000 + (list.length % 4000),
        createdAt: new Date().toISOString(),
        status: 'new', source: 'whatsapp', payment: 'cash',
        type: parsed.type, table: parsed.table,
        customer: parsed.customer,
        lines: parsed.lines,
        subtotal: parsed.subtotal, fee: parsed.type === 'delivery' ? Number(process.env.DELIVERY_FEE || 0) : 0
      };
      order.total = order.subtotal + order.fee;
      list.unshift(order);
      writeOrders(list);
      state.handled++;
      const summary = parsed.lines.map(l => `• ${l.qty} × ${l.name} — ${l.price * l.qty} ج.م`).join('\n');
      await msg.reply(`تم تسجيل طلبك رقم #${order.code} ✅\n${summary}\nالإجمالي: ${order.total} ج.م\n${parsed.type === 'delivery' ? 'هنكلمك لتأكيد التوصيل.' : parsed.type === 'pickup' ? 'استلم من الفرع.' : 'ترابيزة ' + (parsed.table || '-')}`);
    } catch (e) {
      console.error('message handling failed', e.message);
    }
  });

  client.initialize().catch(e => {
    const msg = String((e && e.message) || e || '');
    if (!waRetried && /profile appears to be in use|Singleton|Code: 21|Failed to launch the browser process/i.test(msg)) {
      waRetried = true;
      console.error('whatsapp browser failed, clearing profile locks and retrying: ' + msg.split('\n')[0]);
      try { client.destroy(); } catch (er) {}
      setTimeout(startWhatsApp, 2000);
      return;
    }
    state.status = 'init-failed'; state.lastError = msg; console.error(msg);
  });
}

app.listen(PORT, () => {
  console.log('bridge listening on ' + PORT);
  if (process.env.NO_WA === '1') { state.status = 'wa-disabled'; return; }
  startWhatsApp();
});
