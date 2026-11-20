'use strict';
const assert = require('assert');
const fs = require('fs');
const { validate } = require('./bdris-application-validator');
const base = {
  person: { firstNameBn: 'পরীক্ষা', firstNameEn: 'TEST', birthDate: '01/01/2020', gender: 'MALE' },
  father: { nameBn: 'পিতা', nameEn: 'FATHER' },
  mother: { nameBn: 'মাতা', nameEn: 'MOTHER' },
  birthPlace: { division: 'সিলেট', district: 'হবিগঞ্জ', upazila: 'আজমিরীগঞ্জ', union: 'আজমিরীগঞ্জ', geo: { unmatched: [] } },
  permanentAddress: { division: 'সিলেট', district: 'হবিগঞ্জ', upazila: 'আজমিরীগঞ্জ', union: 'আজমিরীগঞ্জ', geo: { unmatched: [] } },
  presentAddress: { division: 'সিলেট', district: 'হবিগঞ্জ', upazila: 'আজমিরীগঞ্জ', union: 'আজমিরীগঞ্জ', geo: { unmatched: [] } }
};
const noNumber = validate(JSON.parse(JSON.stringify(base)));
assert(!noNumber.blockingErrors.some(x => x.includes('mobile')), 'mobile must be collected from WhatsApp after documents');
const withMobile = { ...JSON.parse(JSON.stringify(base)), mobile: '01712345678' };
const valid = validate(withMobile);
assert(!valid.blockingErrors.some(x => x.includes('mobile')), 'WhatsApp mobile stored in JSON must validate');
const invalid = validate({ ...JSON.parse(JSON.stringify(base)), mobile: '011234' });
assert(invalid.blockingErrors.some(x => x.includes('mobile format invalid')), 'invalid mobile in JSON must be rejected');
const src = fs.readFileSync('./V153-Engine/src/index.js', 'utf8');
assert(!src.includes('process.env.BDRIS_OTP_MOBILE'), 'OTP mobile must not come from .env');
assert(src.includes('otpSession.data.mobile = phone'), 'WhatsApp mobile must be stored in application JSON');
assert(src.includes('bdrisApiOrchestrator.setApplicationJson(otpSession.sessionKey, otpSession.data)'), 'updated JSON must be persisted to API orchestrator');
console.log('PASS: WhatsApp OTP mobile is validated and saved to Application JSON; no .env mobile dependency');
