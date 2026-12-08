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
if (!process.env.BRIDGE_TOKEN) { try { fs.writeFileSync(path.join(DATA_DIR, 'bridge-token.txt'), BRIDGE_TOKEN); } catch (e) {} }

function readOrders() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) { return []; }
}
function writeOrders(list) {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(list.slice(0, 2000), null, 1)); } catch (e) { console.error('save failed', e.message); }
}

const state = { status: 'starting', qr: null, qrAt: null, me: null, lastError: null, handled: 0 };

const app = express();
app.use(express.json({ limit: '256kb' }));
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  res.setHeader('Access-Control-Allow-Headers', 'content-type,x-bridge-token');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,OPTIONS');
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
  const list = readOrders();
  const order = Object.assign({
    id: 'b' + Date.now(),
    code: 5000 + (list.length % 4000),
    createdAt: new Date().toISOString(),
    status: 'new',
    source: 'whatsapp',
    payment: 'cash',
    type: 'delivery',
    customer: { name: 'عميل', phone: '', address: '' },
    subtotal: o.lines.reduce((s, l) => s + Number(l.price || 0) * Number(l.qty || 0), 0)
  }, o);
  order.total = order.subtotal + Number(order.fee || 0);
  list.unshift(order);
  writeOrders(list);
  res.json({ ok: true, order });
});

app.patch('/api/orders/:id', requireToken, (req, res) => {
  const list = readOrders();
  const o = list.find(x => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'not found' });
  Object.assign(o, req.body || {});
  writeOrders(list);
  res.json({ ok: true, order: o });
});

/* ---------- واتساب ---------- */
let client = null;
function startWhatsApp() {
  let wweb;
  try { wweb = require('whatsapp-web.js'); } catch (e) {
    state.status = 'missing-dependency';
    state.lastError = 'whatsapp-web.js not installed';
    console.error(state.lastError);
    return;
  }
  const { Client, LocalAuth } = wweb;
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

  client.initialize().catch(e => { state.status = 'init-failed'; state.lastError = e.message; console.error(e.message); });
}

app.listen(PORT, () => {
  console.log('bridge listening on ' + PORT);
  startWhatsApp();
});
