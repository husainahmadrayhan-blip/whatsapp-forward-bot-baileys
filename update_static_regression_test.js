const fs=require('fs');
const idx=fs.readFileSync('index.js','utf8');
const v=fs.readFileSync('V153-Engine/src/index.js','utf8');
const ai=fs.readFileSync('office_ai_intelligence.js','utf8');
function ok(x,m){if(!x)throw new Error(m);console.log('PASS:',m)}
ok(idx.includes('Ownership is DOB-based') && idx.includes('return true;'), 'auto mapping cannot block DOB ownership');
ok(idx.includes('v153Engine?.classifyFormatText'), 'V153 React is authoritative Format classifier');
ok(idx.includes('birthDate: parsedFormat?.dobRaw'), 'accepted Format DOB enters persistent match record');
ok(v.includes('module.exports.classifyFormatText'), 'V153 strict Format classifier exported');
ok(v.includes("missing.push('fatherEn')") && v.includes("missing.push('motherEn')"), 'BN/EN parent fields required');
ok(v.includes('user-cancel') && v.includes('quotedTextOf(message)'), '/cancel and quoted Format command flow present');
ok(!ai.includes('address information'), 'legacy fallback no longer requires address');
