'use strict';
const assert = require('node:assert/strict');
const { sendUdcOtp, ENDPOINT } = require('./udc-otp-client');

(async () => {
  let call;
  const result = await sendUdcOtp({
    phone: '01712345678',
    context: {
      relation: 'SELF', applicantName: 'APPLICANT', applicantBrn: '00000000000000000',
      applicantDob: '01/01/1990', officeAddressType: 'BIRTHPLACE',
      personNameBn: 'নাম', personNameEn: 'NAME', fatherNameEn: 'FATHER', motherNameEn: 'MOTHER',
    },
    fetchImpl: async (url, options) => {
      call = { url, options };
      return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, message: 'OTP accepted' }) };
    },
  });
  assert.equal(call.url, ENDPOINT);
  assert.equal(call.options.method, 'POST');
  assert.match(call.options.headers['Content-Type'], /application\/x-www-form-urlencoded/);
  const form = new URLSearchParams(call.options.body);
  assert.equal(form.get('phone'), '+8801712345678');
  assert.equal(form.get('appType'), 'BIRTH_REGISTRATION_APPLICATION');
  assert.equal(form.get('relation'), 'SELF');
  assert.equal(form.get('applicantName'), 'APPLICANT');
  assert.equal(form.get('applicantBrn'), '00000000000000000');
  assert.equal(form.get('applicantDob'), '01/01/1990');
  assert.equal(form.get('officeAddressType'), 'BIRTHPLACE');
  assert.equal(form.get('personNameBn'), 'নাম');
  assert.equal(form.get('personNameEn'), 'NAME');
  assert.equal(form.get('fatherNameEn'), 'FATHER');
  assert.equal(form.get('motherNameEn'), 'MOTHER');
  assert.equal(result.ok, true);
  assert.equal(result.providerRequest, true);

  await assert.rejects(() => sendUdcOtp({ phone: '01712345678', fetchImpl: async () => ({ ok: false, status: 500, text: async () => 'server error' }) }), /UDC_OTP_RESPONSE/);
  await assert.rejects(() => sendUdcOtp({ phone: '01000000000', fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }) }), /সঠিক ১১/);
  console.log('UDC OTP contract: 14 assertions PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
