const { parseOrder } = require('./parse');
const menu = require('./menu.json');
const cases = [
  'عايز 2 راب تشكن بطاطس و 1 تشيكن رانش دبل',
  'الاسم: أحمد علي\nالعنوان: شارع الهلال بجوار الخلاط\n01012345678\nسكواد 2 و بطاطس 1',
  'ترابيزة 5 عايز ميكس فراير و صوص باربكيو',
  'سلام عليكم',
  '٣ راب بطاطس استلام'
];
for (const c of cases) {
  const r = parseOrder(c, menu, { fromPhone: '201000000000' });
  console.log('---');
  console.log('IN :', c.replace(/\n/g, ' | '));
  console.log('OUT:', JSON.stringify({ ok: r.ok, type: r.type, table: r.table, phone: r.customer.phone, name: r.customer.name, addr: r.customer.address, lines: r.lines.map(l => `${l.qty}x ${l.name} @${l.price}`), unmatched: r.unmatched, subtotal: r.subtotal, conf: r.confidence }));
}
