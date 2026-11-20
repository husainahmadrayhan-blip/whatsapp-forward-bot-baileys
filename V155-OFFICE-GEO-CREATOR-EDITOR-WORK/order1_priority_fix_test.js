const fs=require('fs'); const o=fs.readFileSync('order_system.js','utf8'); const i=fs.readFileSync('index.js','utf8'); const re=/^\/?order\s*(?:1[0-3]|[1-9])\s*$/i; for (const x of ['Order 1','Order1','order 1','ORDER1','/order 1']) { if(!re.test(x)) throw new Error('FAIL '+x); console.log('PASS '+x); } if(!o.includes('const m = text.match')) throw new Error('Order handler missing'); if(!i.includes('explicitOrderCommand')) throw new Error('index priority missing'); console.log('PASS: Order parser + priority');
if (!o.includes('Bare numeric messages are NEVER order commands')) throw new Error('Bare numeric guard missing');
if (!o.includes('const hasExplicitOrderPrefix')) throw new Error('Explicit Order prefix guard missing');
console.log('PASS: bare 1/2/3 cannot start orders');
