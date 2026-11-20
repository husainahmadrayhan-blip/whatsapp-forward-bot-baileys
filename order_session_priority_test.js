const assert = require('assert');
function isExplicitOrder(text) {
  text = String(text || '').trim();
  return /^(?:\/orders?|\/myorders?)\b/i.test(text) || /^order\s+system$/i.test(text) || /^🛒\s*order/i.test(text) || /^order\s+(?:1[0-3]|[1-9])\s*$/i.test(text);
}
assert.strictEqual(isExplicitOrder('Order 1'), true);
assert.strictEqual(isExplicitOrder('order 2'), true);
assert.strictEqual(isExplicitOrder('/order 1'), true);
assert.strictEqual(isExplicitOrder('/order cdr 3m'), true);
assert.strictEqual(isExplicitOrder('1'), false);
assert.strictEqual(isExplicitOrder('2'), false);
assert.strictEqual(isExplicitOrder('11'), false);
assert.strictEqual(isExplicitOrder('Order 99'), false);
console.log('ORDER SESSION PRIORITY TEST PASS');
