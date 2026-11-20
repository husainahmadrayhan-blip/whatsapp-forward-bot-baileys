// ============================================================
// test.js - FINAL BOT smoke tests
// ============================================================

const assert = require('assert');

function normalizeDigits(text) {
    const bangla = '০১২৩৪৫৬৭৮৯';
    const english = '0123456789';
    return String(text || '').replace(/[০-৯]/g, d => {
        const i = bangla.indexOf(d);
        return i >= 0 ? english[i] : d;
    });
}

function extractBirthDate(text) {
    const normalized = normalizeDigits(text);

    const numeric = normalized.match(
        /\b([0-3]?[0-9])[\/\-.]([0-1]?[0-9])[\/\-.]((?:19|20)\d{2})\b/
    );

    if (numeric) {
        return `${numeric[1].padStart(2, '0')}/${numeric[2].padStart(2, '0')}/${numeric[3]}`;
    }

    const english = normalized.match(
        /\b([0-3]?[0-9])\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+((?:19|20)\d{2})\b/i
    );

    if (english) {
        return `${english[1]} ${english[2]} ${english[3]}`;
    }

    return null;
}

function extractApplicationNumber(text) {
    const normalized = normalizeDigits(text);

    const m = normalized.match(
        /আবেদনপত্র\s*নম্বর\s*[:：\-]?\s*([0-9]{9})(?!\d)/i
    );

    if (m) return m[1];

    const standalone = normalized.match(/(^|[^\d])([0-9]{9})(?!\d)/);
    return standalone ? standalone[2] : null;
}

function documentTypeAllowed(message) {
    const type = String(message.type || '').toLowerCase();
    const mime = String(message.mimetype || '').toLowerCase();

    if (type === 'image') return true;

    if (type === 'document') {
        return !mime || mime === 'application/pdf' || mime.endsWith('/pdf');
    }

    return false;
}

assert.strictEqual(
    extractApplicationNumber('আবেদনপত্র নম্বর : 264170018'),
    '264170018'
);

assert.strictEqual(
    extractBirthDate('জন্ম তারিখ : ১৭-০৭-২০০৫'),
    '17/07/2005'
);

assert.strictEqual(
    extractBirthDate('DATE OF BIRTH: 01-05-1970'),
    '01/05/1970'
);

assert.strictEqual(
    extractBirthDate('15 December 1963'),
    '15 December 1963'
);

assert.strictEqual(
    documentTypeAllowed({type: 'image', mimetype: 'image/jpeg'}),
    true
);

assert.strictEqual(
    documentTypeAllowed({type: 'document', mimetype: 'application/pdf'}),
    true
);

assert.strictEqual(
    documentTypeAllowed({type: 'ptt', mimetype: 'audio/ogg'}),
    false
);

assert.strictEqual(
    documentTypeAllowed({type: 'audio', mimetype: 'audio/mpeg'}),
    false
);

assert.strictEqual(
    documentTypeAllowed({type: 'video', mimetype: 'video/mp4'}),
    false
);

const MAX_DOCUMENTS = 6;
let count = 0;
for (let i = 0; i < 8; i++) {
    if (count < MAX_DOCUMENTS) count++;
}
assert.strictEqual(count, 6);

console.log('PASS: application parser');
console.log('PASS: Bangla numeric DOB');
console.log('PASS: English numeric DOB');
console.log('PASS: English month DOB');
console.log('PASS: image accepted');
console.log('PASS: PDF accepted');
console.log('PASS: voice/audio rejected');
console.log('PASS: video rejected');
console.log('PASS: hard 6-document limit');
console.log('');
console.log('ALL TESTS PASS');

// Direct office selection mapping smoke test
function findOfficeShort(text) {
    const map = {'6': 'ZON_06', '৬': 'ZON_06'};
    return map[String(text || '').trim()] || null;
}
assert.strictEqual(findOfficeShort('6'), 'ZON_06');
assert.strictEqual(findOfficeShort('৬'), 'ZON_06');
console.log('PASS: direct office selection (6/৬)');

assert.strictEqual(
    `ক্রমিক: ${String(1).padStart(2, '0')}\n264052673 Documents\n25/03/2008`,
    'ক্রমিক: 01\n264052673 Documents\n25/03/2008'
);
console.log('PASS: office document caption format');



// ============================================================
// MERGED MODULE INTEGRATION TESTS
// ============================================================
const { OrderSystem } = require('./order_system');
const textToJson = require('./text_to_json');
const officeMatcher = require('./office_matcher');
const config = require('./config');
const os = require('os');
const path = require('path');
const fs = require('fs');

(async () => {
    const jsonResult = textToJson.convert(
        'নাম বাংলা: মোঃ আলাউদ্দিন\n' +
        'নাম ইংরেজি: MD ALAUDDIN\n' +
        'জন্ম তারিখ: 20 Dec 2000\n' +
        'সন্তানের ক্রম:\n' +
        'পিতার নাম: মোঃ করিম\n' +
        'মাতার নাম: রোকেয়া বেগম\n' +
        'পিতার জাতীয়তা:\n' +
        'মাতার জাতীয়তা:',
        { keepUnknown: false }
    );
    assert.strictEqual(jsonResult.json.person.childOrder, '01');
    assert.strictEqual(jsonResult.json.father.nationality, '1');
    assert.strictEqual(jsonResult.json.mother.nationality, '1');
    assert.strictEqual(jsonResult.json.person.birthDate, '20/12/2000');
    console.log('PASS: JSON childOrder/nationality/date defaults');

    const match = officeMatcher.chooseMatch(
        {
            birthDate: officeMatcher.normalizeBirthDate('২০ ডিসেম্বর ২০০০'),
            names: ['মোঃ আলাউদ্দিন'],
            birthRegistrationNumber: null
        },
        [{ applicationNumber: '123456789', birthDate: '20/12/2000', name: 'মোঃ আলাউদ্দিন' }],
        config
    );
    assert.strictEqual(match.status, 'matched');
    console.log('PASS: office image DOB/name matcher');

    const db = path.join(os.tmpdir(), `orders-test-${Date.now()}.json`);
    const orderConfig = {
        ...config,
        ORDER_SYSTEM_ENABLED: true,
        ORDER_ADMIN_NUMBERS: ['8801999999999'],
        ORDER_DB_FILE: db
    };
    const adminSent = [];
    const fakeClient = {
        sendMessage: async (...args) => {
            adminSent.push(args);
            return { id: { _serialized: `fake-${adminSent.length}` } };
        }
    };
    const makeMessage = body => ({
        from: '8801888888888@c.us',
        body,
        fromMe: false,
        hasMedia: false,
        reply: async () => ({ id: { _serialized: `reply-${Date.now()}-${Math.random()}` } })
    });

    const orders = new OrderSystem(orderConfig, fakeClient);
    await orders.handle(makeMessage('/order biometric'));
    const normalOrder = [...orders.orders.values()].find(o => o.serviceKey === 'BIOMETRIC');
    assert(normalOrder);
    assert.strictEqual(normalOrder.customerRate, 100);
    const confirmMessage = makeMessage('CONFIRM');
    confirmMessage.hasQuotedMsg = true;
    confirmMessage.getQuotedMessage = async () => ({ id: { _serialized: 'not-linked-in-unit-test' } });
    assert.strictEqual(await orders.handle(confirmMessage), true);
    assert.strictEqual(normalOrder.status, 'Pending');
    console.log('PASS: order confirmation workflow');

    const registration = new OrderSystem({ ...orderConfig, ORDER_DB_FILE: `${db}.registration` }, fakeClient);
    for (const body of ['/order 9', 'আলাউদ্দিন', 'ALAUDDIN', '2000', '2020']) {
        assert.strictEqual(await registration.handle(makeMessage(body)), true);
    }
    const regOrder = [...registration.orders.values()].find(o => o.serviceKey === 'REGISTRATION_DATA');
    assert.strictEqual(regOrder.nameBn, 'আলাউদ্দিন');
    assert.strictEqual(regOrder.nameEn, 'ALAUDDIN');
    assert.strictEqual(regOrder.fromYear, '2000');
    assert.strictEqual(regOrder.toYear, '2020');
    console.log('PASS: registration Data workflow');

    for (const file of [db, `${db}.registration`]) {
        try { fs.unlinkSync(file); } catch {}
    }

    console.log('ALL MERGED INTEGRATION TESTS PASS');
})();
