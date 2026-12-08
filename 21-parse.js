'use strict';
/* تحويل رسالة واتساب إلى أوردر على منيو القلاية */

const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };

function normalize(s) {
  if (!s) return '';
  let t = String(s);
  t = t.replace(/[٠-٩]/g, d => AR_DIGITS[d]);
  t = t.replace(/[\u064B-\u0652\u0670\u0640]/g, ''); // تشكيل وتطويل
  t = t.replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ة/g, 'ه');
  t = t.replace(/[^\w\u0600-\u06FF\s]/g, ' ');
  t = t.replace(/\s+/g, ' ').trim().toLowerCase();
  return t;
}

function words(s) { return normalize(s).split(' ').filter(Boolean); }

/* تشابه بسيط: كل كلمات اسم الصنف موجودة في النص */
function matchesItem(textNorm, itemName) {
  const n = normalize(itemName);
  if (!n) return false;
  if (textNorm.includes(n)) return true;
  const nameWords = n.split(' ').filter(w => w.length > 2);
  if (!nameWords.length) return false;
  return nameWords.every(w => textNorm.includes(w));
}

function parseOrder(text, menu, opts) {
  opts = opts || {};
  const raw = String(text || '');
  const norm = normalize(raw);
  const lines = [];
  const unmatched = [];

  // كل صنف مرة واحدة، الأطول اسمًا أولًا حتى لا يسرق "راب تشكن" جملة "راب تشكن بطاطس"
  const items = menu.items.slice().sort((a, b) => b.name.length - a.name.length);
  const used = new Set();

  const segments = norm.split(/[\n،,]|\s+و\s+/).map(s => s.trim()).filter(Boolean);
  const scan = segments.length ? segments : [norm];

  for (const segRaw of scan) {
    const seg = segRaw.replace(/(?:ترابيزه|ترابيزة|طاوله|طاولة)\s*\d{1,2}/g, ' ').replace(/\s+/g, ' ').trim();
    if (!seg) continue;
    const item = items.find(it => !used.has(it.id) && matchesItem(seg, it.name));
    if (!item) { if (seg.length > 1) unmatched.push(seg); continue; }
    used.add(item.id);
    const qtyMatch = seg.match(/(?:^|\s)(\d{1,2})(?:\s|$|x|×)/) || seg.match(/(\d{1,2})\s*[x×]/);
    let qty = qtyMatch ? Number(qtyMatch[1]) : 1;
    if (!qty || qty < 1 || qty > 50) qty = 1;
    let price = item.price;
    let label = '';
    if (item.sizes && item.sizes.length) {
      const wantsDouble = /دبل|double|\bd\b/.test(seg);
      const wantsSingle = /سنجل|single|\bs\b/.test(seg);
      const pick = wantsDouble ? item.sizes.find(s => s.label === 'D') : wantsSingle ? item.sizes.find(s => s.label === 'S') : item.sizes[0];
      if (pick) { price = pick.price; label = pick.label === 'D' ? ' (دبل)' : pick.label === 'S' ? ' (سنجل)' : ''; }
    }
    lines.push({ itemId: item.id, name: item.name + label, price, qty });
  }

  const phoneMatch = raw.replace(/[٠-٩]/g, d => AR_DIGITS[d]).match(/01\d{9}/);
  const tableMatch = raw.match(/(?:ترابيزه|ترابيزة|طاوله|طاولة)\s*(\d{1,2})/);
  let type = 'delivery';
  if (/استلام|اجي اخد|هستلم/.test(norm)) type = 'pickup';
  if (tableMatch || /صاله|صالة|قاعد/.test(norm)) type = 'dinein';

  let address = '';
  const addrMatch = raw.match(/(?:العنوان|عنواني|في)\s*[:\-]?\s*(.{5,80})/);
  if (addrMatch) address = addrMatch[1].trim();

  let name = '';
  const nameMatch = raw.match(/(?:الاسم|اسمي)\s*[:\-]?\s*([^\n،,]{2,30})/);
  if (nameMatch) name = nameMatch[1].trim();

  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const confidence = lines.length ? Math.min(1, lines.length / Math.max(1, lines.length + unmatched.length)) : 0;

  return {
    ok: lines.length > 0,
    type,
    table: tableMatch ? Number(tableMatch[1]) : null,
    customer: { name: name || (opts.defaultName || 'عميل واتساب'), phone: phoneMatch ? phoneMatch[0] : (opts.fromPhone || ''), address },
    lines,
    unmatched,
    subtotal,
    confidence: Number(confidence.toFixed(2))
  };
}

module.exports = { parseOrder, normalize, matchesItem };
