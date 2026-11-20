const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const registry = path.join(__dirname, 'src', 'react-custom-offices.json');
const hadRegistry = fs.existsSync(registry);
const original = hadRegistry ? fs.readFileSync(registry, 'utf8') : null;
try {
  const office = {
    id: 'custom-test-june-29',
    name: '২৯',
    address: { district: 'ঢাকা', upazila: 'সাভার', union: 'পরীক্ষা ইউনিয়ন', ward: '1' }
  };
  fs.writeFileSync(registry, JSON.stringify([office], null, 2), 'utf8');
  const app = require('./src/react-application.js');
  assert.equal(app.findOffice('জুন-29').id, office.id, 'custom office saved with numeric name must resolve from zone shortcut');
  const single = app.parseCommand('/আবেদন জুন-29');
  const double = app.parseCommand('//আবেদন জুন-29');
  assert.equal(single.office.id, office.id);
  assert.equal(single.suppressCertificate, false, 'single slash keeps normal certificate flow');
  assert.equal(double.office.id, office.id);
  assert.equal(double.suppressCertificate, true, 'double slash disables certificate/testimonial generation');

  const ui = fs.readFileSync(path.join(__dirname, 'src', 'main.jsx'), 'utf8');
  assert.match(ui, /fetch\('\/api\/offices\/custom'/, 'Office Builder must load shared server office registry');
  assert.match(ui, /method:'POST'[\s\S]*JSON\.stringify\(\{office\}\)/, 'Office Builder must POST newly saved offices to shared registry');
  const bot = fs.readFileSync(path.join(__dirname, 'src', 'index.js'), 'utf8');
  assert.match(bot, /if\(birthYear>=2000&&!session\.suppressCertificate\)/, 'JSON stage must honor double slash certificate suppression');
  console.log('PASS: shared custom office lookup, single/double slash command semantics, and certificate suppression guard');
} finally {
  if (hadRegistry) fs.writeFileSync(registry, original, 'utf8');
  else if (fs.existsSync(registry)) fs.unlinkSync(registry);
}
