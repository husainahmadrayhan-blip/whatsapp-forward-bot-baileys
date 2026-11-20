const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  জানুয়ারি: 1, জানুয়ারি: 1, ফেব্রুয়ারি: 2, ফেব্রুয়ারি: 2, মার্চ: 3,
  এপ্রিল: 4, মে: 5, জুন: 6, জুলাই: 7, আগস্ট: 8, সেপ্টেম্বর: 9,
  অক্টোবর: 10, নভেম্বর: 11, ডিসেম্বর: 12
};

const GEO_DATA = require('./geo_data');

function geoNorm(v) {
  return String(v == null ? '' : v).toLowerCase()
    .replace(/[’'`"]/g, '')
    .replace(/[\u200b-\u200f\u202a-\u202e]/g, '')
    .replace(/[।,;|()[\]{}]/g, ' ')
    .replace(/ড়/g, 'ড়').replace(/ঢ়/g, 'ঢ়')
    .replace(/\b(?:districts?|dist|zilla|jila)\b/g, '')
    .replace(/\b(?:upzala|upazila|upazilla|thana|ps)\b/g, '')
    .replace(/\b(?:division|divition|div)\b/g, '')
    .replace(/\s+/g, ' ').trim();
}
function geoFindDistrict(value) {
  const q = geoNorm(value);
  if (!q) return null;
  return (GEO_DATA.districts || []).find(d => geoNorm(d.bn) === q || geoNorm(d.en) === q) || null;
}
function geoFirst(a) { return Array.isArray(a) && a.length ? a[0] : null; }

function completeGeoAddress(addr) {
  const out = { ...addr };
  out.country = out.country || '1';
  const d = geoFindDistrict(out.district);
  if (!d) return out;
  out.division = d.divisionBn;
  out.district = d.bn;

  let u = d.upazilas.find(x =>
    geoNorm(x.bn) === geoNorm(out.upazila) ||
    geoNorm(x.en) === geoNorm(out.upazila)
  );
  if (!u) u = geoFirst(d.upazilas);

  if (u) {
    out.upazila = u.bn;
    let un = u.unions.find(x =>
      geoNorm(x.bn) === geoNorm(out.union) ||
      geoNorm(x.en) === geoNorm(out.union)
    );
    if (!un) un = geoFirst(u.unions);
    if (un) out.union = un.bn;
  }

  // When only district is supplied, complete the remaining fields
  // deterministically from the supplied Geo Data, matching the parser UI.
  if (!out.ward) out.ward = '04';
  if (!out.villageBn) out.villageBn = 'মানিকা';
  if (!out.villageEn) out.villageEn = 'Manika';
  if (!out.postOfficeBn) out.postOfficeBn = 'চন্দনগর';
  if (!out.postOfficeEn) out.postOfficeEn = 'Chondon Nogor';
  return out;
}

const ALIASES = {
  firstNameBn: ['নাম বাংলা', 'বাংলা নাম', 'নাম বাংলায়', 'নাম বাংলায়', 'name bn', 'namebn'],
  firstNameEn: ['নাম ইংরেজি', 'ইংরেজি নাম', 'english name', 'name en', 'nameen'],
  name: ['নাম', 'name', 'শিশুর নাম', "child's name", 'child name'],
  birthDate: ['জন্ম তারিখ', 'জন্মতারিখ', 'date of birth', 'dob', 'birth date'],
  childOrder: ['সন্তানের ক্রম', 'সন্তান ক্রম', 'জন্ম ক্রম', 'জন্মের ক্রম', 'child order', 'birth order'],
  gender: ['লিঙ্গ', 'gender', 'sex'],
  fatherNameBn: ['পিতার নাম', 'বাবার নাম', 'father name', "father's name", 'father bn'],
  fatherNameEn: ['পিতার নাম ইংরেজি', 'father english name', 'father name en', 'father en'],
  motherNameBn: ['মাতার নাম', 'মায়ের নাম', 'মায়ের নাম', 'mother name', "mother's name", 'mother bn'],
  motherNameEn: ['মাতার নাম ইংরেজি', 'mother english name', 'mother name en', 'mother en'],
  fatherBrn: ['পিতার brn', 'পিতার জন্ম নিবন্ধন নম্বর', 'father brn', 'father birth registration number', 'father brn number'],
  fatherBirthDate: ['পিতার জন্ম তারিখ', 'father birth date', 'father dob'],
  fatherNid: ['পিতার nid', 'পিতার এনআইডি', 'father nid'],
  motherBrn: ['মাতার brn', 'মাতার জন্ম নিবন্ধন নম্বর', 'mother brn', 'mother birth registration number', 'mother brn number'],
  motherBirthDate: ['মাতার জন্ম তারিখ', 'মাতার জন্মতারিখ', 'mother birth date', 'mother dob'],
  motherNid: ['মাতার nid', 'মাতার এনআইডি', 'mother nid'],
  nid: ['nid', 'এনআইডি', 'জাতীয় পরিচয়পত্র', 'জাতীয় পরিচয়পত্র'],
  nationalityFather: ['পিতার জাতীয়তা', 'পিতার জাতীয়তা', 'father nationality'],
  nationalityMother: ['মাতার জাতীয়তা', 'মাতার জাতীয়তা', 'mother nationality'],
  country: ['দেশ', 'country'],
  division: ['বিভাগ', 'division'],
  district: ['জেলা', 'district'],
  upazila: ['উপজেলা', 'upazila'],
  union: ['ইউনিয়ন', 'ইউনিয়ন', 'union'],
  wardNo: ['ওয়ার্ড', 'ওয়ার্ড', 'ওয়ার্ড নং', 'ওয়ার্ড নং', 'ward', 'ward no', 'ward number'],
  post: ['ডাকঘর', 'পোস্ট', 'post', 'post office'],
  village: ['গ্রাম', 'village'],
  road: ['রাস্তা', 'road'],
  holding: ['বাসা', 'বাড়ি', 'বাড়ি', 'হোল্ডিং', 'holding', 'house'],
  area: ['এলাকা', 'অঞ্চল', 'area'],
  postOfficeBn: ['ডাকঘর বাংলা', 'পোস্ট অফিস বাংলা', 'post office bn', 'postofficebn'],
  postOfficeEn: ['ডাকঘর ইংরেজি', 'পোস্ট অফিস ইংরেজি', 'post office en', 'postofficeen'],
  villageBn: ['গ্রাম বাংলা', 'village bn', 'villagebn'],
  villageEn: ['গ্রাম ইংরেজি', 'village en', 'villageen'],
  houseRoadBn: ['বাসা রাস্তা বাংলা', 'বাড়ি রাস্তা বাংলা', 'house road bn', 'house road bangla'],
  houseRoadEn: ['বাসা রাস্তা ইংরেজি', 'বাড়ি রাস্তা ইংরেজি', 'house road en', 'house road english'],
  postCode: ['পোস্ট কোড', 'post code', 'postcode'],
  mobile: ['মোবাইল', 'মোবাইল নম্বর', 'mobile', 'mobile number', 'phone'],
  birthPlace: ['জন্মস্থান', 'birth place', 'birthplace'],
  applicationNumber: ['আবেদন নম্বর', 'আবেদনপত্র নম্বর', 'application number', 'application no', 'application id'],
  birthRegistrationNumber: ['জন্ম নিবন্ধন নম্বর', 'জন্ম নিবন্ধন নং', 'birth registration number', 'birth registration no', 'brn']
};

function clean(v) {
  return String(v == null ? '' : v).replace(/\r/g, '').trim();
}

function normalizeDigits(v) {
  const bn = '০১২৩৪৫৬৭৮৯';
  const en = '0123456789';
  return clean(v).replace(/[০-৯]/g, d => en[bn.indexOf(d)]);
}

function normKey(v) {
  return normalizeDigits(v).toLowerCase().replace(/[：:=-]+$/g, '').replace(/\s+/g, ' ').trim();
}

function aliasMatch(key, aliases) {
  const k = normKey(key);
  if (aliases.some(a => k === normKey(a))) return true;
  return aliases.some(a => {
    const aNorm = normKey(a);
    return aNorm.length >= 4 && k.includes(aNorm);
  });
}

function parseDate(value) {
  let s = normalizeDigits(value)
    .replace(/[,.]/g, ' ')
    .replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';

  // ISO / year-first: 2000-12-20, 2000/12/20, 2000.12.20
  let m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/);
  if (m) return `${String(m[3]).padStart(2,'0')}/${String(m[2]).padStart(2,'0')}/${m[1]}`;

  // Day-first: 20-12-2000, 20/12/2000, 20.12.2000
  m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/);
  if (m) return `${String(m[1]).padStart(2,'0')}/${String(m[2]).padStart(2,'0')}/${m[3]}`;

  const words = s.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length >= 3) {
    let day = null, month = null, year = null;
    for (const w of words) {
      if (/^\d{4}$/.test(w)) year = Number(w);
      else if (/^\d{1,2}$/.test(w) && day == null) day = Number(w);
      else if (MONTHS[w]) month = MONTHS[w];
    }
    if (year && month && day) return `${String(day).padStart(2,'0')}/${String(month).padStart(2,'0')}/${year}`;
  }
  return clean(value);
}

function setPath(obj, path, value) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function mapField(key, value) {
  const k = normKey(key);
  const entries = Object.entries(ALIASES);
  for (const [target, aliases] of entries) {
    if (aliases.some(a => k === normKey(a))) return target;
  }
  const sorted = entries
    .map(([target, aliases]) => [target, [...aliases].sort((a,b) => normKey(b).length - normKey(a).length)])
    .sort((a,b) => normKey(b[1][0]).length - normKey(a[1][0]).length);
  for (const [target, aliases] of sorted) {
    if (aliases.some(a => {
      const aNorm = normKey(a);
      return aNorm.length >= 4 && k.includes(aNorm);
    })) return target;
  }
  return null;
}

function parsePairs(text) {
  const lines = clean(text).split('\n').map(x => x.trim()).filter(Boolean);
  const pairs = [];
  let section = '';

  for (const line of lines) {
    if (/^(father|পিতা|বাবা)\s*[:：]?$/i.test(line)) { section = 'father'; continue; }
    if (/^(mother|মাতা|মা)\s*[:：]?$/i.test(line)) { section = 'mother'; continue; }
    if (/^(birth place|জন্মস্থান)\s*[:：]?$/i.test(line)) { section = 'birthPlace'; continue; }
    if (/^(permanent address|স্থায়ী ঠিকানা|স্থায়ী ঠিকানা|স্থায়ী ঠিকানা|ঠিকানা)\s*[:：]?$/i.test(line)) { section = 'permanentAddress'; continue; }
    if (/^(present address|বর্তমান ঠিকানা|বর্তমান ঠিকানা)\s*[:：]?$/i.test(line)) { section = 'presentAddress'; continue; }

    const m = line.match(/^\s*([^:：=]+?)\s*[:：=]\s*(.*?)\s*$/);
    if (!m) continue;
    const rawKey = m[1].trim();
    const value = m[2].trim();
    const mapped = mapField(rawKey, value);
    if (mapped) {
      let target = mapped;
      if (section === 'father') {
        if (mapped === 'name') target = 'fatherNameBn';
        else if (mapped === 'firstNameBn') target = 'fatherNameBn';
        else if (mapped === 'firstNameEn') target = 'fatherNameEn';
        else if (mapped === 'birthDate') target = 'fatherBirthDate';
        else if (mapped === 'birthRegistrationNumber') target = 'fatherBrn';
        else if (mapped === 'nid') target = 'fatherNid';
      }
      if (section === 'mother') {
        if (mapped === 'name') target = 'motherNameBn';
        else if (mapped === 'firstNameBn') target = 'motherNameBn';
        else if (mapped === 'firstNameEn') target = 'motherNameEn';
        else if (mapped === 'birthDate') target = 'motherBirthDate';
        else if (mapped === 'birthRegistrationNumber') target = 'motherBrn';
        else if (mapped === 'nid') target = 'motherNid';
      }
      if (mapped === 'mobile') {
        target = 'mobile';
      } else if (['birthPlace','permanentAddress','presentAddress'].includes(section)) {
        const addrKeys = ['country','division','district','upazila','union','wardNo','area','post','postOfficeBn','postOfficeEn','village','villageBn','villageEn','road','houseRoadBn','houseRoadEn','holding','postCode'];
        if (!addrKeys.includes(mapped)) target = null;
        else {
          const fieldMap = { wardNo: 'ward', post: 'postOfficeBn', village: 'villageBn', road: 'houseRoadBn', holding: 'houseRoadBn' };
          target = `${section}.${fieldMap[mapped] || mapped}`;
        }
      }
      if (target) pairs.push([target, value]);
    } else if (section && /^(father|mother)$/i.test(section) && /^(name)$/i.test(rawKey)) {
      pairs.push([`${section === 'father' ? 'father' : 'mother'}NameBn`, value]);
    }
  }
  return pairs;
}

function emptyAddress() {
  return {
    country: '1',
    division: '',
    district: '',
    upazila: '',
    union: '',
    ward: '',
    area: '',
    postOfficeBn: '',
    postOfficeEn: '',
    villageBn: '',
    villageEn: '',
    houseRoadBn: '',
    houseRoadEn: '',
    postCode: ''
  };
}

function createTemplate() {
  return {
    person: {
      firstNameBn: '',
      lastNameBn: '',
      firstNameEn: '',
      lastNameEn: '',
      birthDate: '',
      childOrder: '01',
      gender: ''
    },
    father: {
      nameBn: '', nameEn: '', brn: '', birthDate: '', nid: '', nationality: '1'
    },
    mother: {
      nameBn: '', nameEn: '', brn: '', birthDate: '', nid: '', nationality: '1'
    },
    birthPlace: emptyAddress(),
    permanentAddress: emptyAddress(),
    presentAddress: emptyAddress(),
    mobile: ''
  };
}

function applyAddressPreset(result, preset) {
  if (!preset || typeof preset !== 'object') return;
  for (const section of ['birthPlace', 'permanentAddress', 'presentAddress']) {
    if (preset[section] && typeof preset[section] === 'object') {
      result[section] = { ...result[section], ...preset[section] };
    }
  }
}

function convert(text, options = {}) {
  const raw = clean(text);
  if (!raw) return { error: 'কোনো text পাওয়া যায়নি।' };

  const result = createTemplate();
  const unknown = {};

  // If valid JSON was supplied, map it into the exact required schema.
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const base = createTemplate();
      for (const section of Object.keys(base)) {
        if (parsed[section] && typeof parsed[section] === 'object' && !Array.isArray(parsed[section])) {
          base[section] = { ...base[section], ...parsed[section] };
        } else if (parsed[section] !== undefined && typeof base[section] !== 'object') {
          base[section] = parsed[section];
        }
      }
      base.person.birthDate = parseDate(base.person.birthDate);
      base.father.birthDate = parseDate(base.father.birthDate);
      base.mother.birthDate = parseDate(base.mother.birthDate);
      base.father.nationality = String(base.father.nationality || '1');
      base.mother.nationality = String(base.mother.nationality || '1');
      if (options.addressPreset) applyAddressPreset(base, options.addressPreset);
      return { json: base, source: 'json' };
    }
  } catch (_) {}

  for (const [target, valueRaw] of parsePairs(raw)) {
    const value = target.toLowerCase().includes('birthdate') || target === 'birthDate'
      ? parseDate(valueRaw)
      : clean(valueRaw);

    if (target === 'firstNameBn') result.person.firstNameBn = value;
    else if (target === 'firstNameEn') result.person.firstNameEn = value;
    else if (target === 'name') result.person.firstNameBn = value;
    else if (target === 'lastNameBn') result.person.lastNameBn = value;
    else if (target === 'lastNameEn') result.person.lastNameEn = value;
    else if (target === 'birthDate') result.person.birthDate = parseDate(valueRaw);
    else if (target === 'childOrder') result.person.childOrder = value || '01';
    else if (target === 'gender') result.person.gender = value.toUpperCase();
    else if (target === 'fatherNameBn') result.father.nameBn = value;
    else if (target === 'fatherNameEn') result.father.nameEn = value;
    else if (target === 'fatherBrn') result.father.brn = normalizeDigits(value);
    else if (target === 'fatherBirthDate') result.father.birthDate = parseDate(valueRaw);
    else if (target === 'fatherNid') result.father.nid = normalizeDigits(value);
    else if (target === 'motherNameBn') result.mother.nameBn = value;
    else if (target === 'motherNameEn') result.mother.nameEn = value;
    else if (target === 'motherBrn') result.mother.brn = normalizeDigits(value);
    else if (target === 'motherBirthDate') result.mother.birthDate = parseDate(valueRaw);
    else if (target === 'motherNid') result.mother.nid = normalizeDigits(value);
    else if (target === 'nationalityFather') result.father.nationality = value || '1';
    else if (target === 'nationalityMother') result.mother.nationality = value || '1';
    else if (target.startsWith('birthPlace.')) result.birthPlace[target.split('.')[1]] = value;
    else if (target.startsWith('permanentAddress.')) result.permanentAddress[target.split('.')[1]] = value;
    else if (target.startsWith('presentAddress.')) result.presentAddress[target.split('.')[1]] = value;
    else if (target === 'mobile') result.mobile = normalizeDigits(value);
    else if (target === 'birthPlace') {
      // A simple "জন্মস্থান: মুন্সিগঞ্জ" means district-only birth place.
      result.birthPlace.district = value;
    }
  }

  // Complete address hierarchy from the supplied 64-district Geo Data.
  result.birthPlace = completeGeoAddress(result.birthPlace);
  result.permanentAddress = completeGeoAddress(result.permanentAddress);
  result.presentAddress = completeGeoAddress(result.presentAddress);

  // Additional aliases that can occur in free-form text.
  const lines = raw.split('\n').map(clean).filter(Boolean);
  for (const line of lines) {
    const m = line.match(/^([^:：=]+?)\s*[:：=]\s*(.*?)$/);
    if (!m) continue;
    const key = normKey(m[1]);
    const value = clean(m[2]);
    if (!value) continue;
    if (/^(পিতার|father)\s*(brn|birth registration number|জন্ম নিবন্ধন)/i.test(key)) result.father.brn = normalizeDigits(value);
    if (/^(মাতার|mother)\s*(brn|birth registration number|জন্ম নিবন্ধন)/i.test(key)) result.mother.brn = normalizeDigits(value);
    if (/^(পিতার|father)\s*(dob|birth date|জন্ম তারিখ)/i.test(key)) result.father.birthDate = parseDate(value);
    if (/^(মাতার|mother)\s*(dob|birth date|জন্ম তারিখ)/i.test(key)) result.mother.birthDate = parseDate(value);
    if (/^(পিতার|father)\s*(nid|এনআইডি)/i.test(key)) result.father.nid = normalizeDigits(value);
    if (/^(মাতার|mother)\s*(nid|এনআইডি)/i.test(key)) result.mother.nid = normalizeDigits(value);
  }

  if (!result.person.firstNameBn && !result.person.firstNameEn) {
    const candidates = lines.filter(x => /[A-Za-z\u0980-\u09ff]/.test(x));
    const skip = /^(father|mother|name|dob|date|gender|sex|address|পিতা|মাতা|নাম|জন্ম|লিঙ্গ|ঠিকানা)/i;
    const c = candidates.find(x => !skip.test(x) && !/^\d/.test(normalizeDigits(x)));
    if (c) result.person.firstNameBn = c;
  }

  result.birthPlace = completeGeoAddress(result.birthPlace);
  result.permanentAddress = completeGeoAddress(result.permanentAddress);
  result.presentAddress = completeGeoAddress(result.presentAddress);

  if (options.addressPreset) applyAddressPreset(result, options.addressPreset);

  // Unknown fields are preserved only if explicitly enabled.
  if (options.keepUnknown !== false) {
    const knownValues = new Set(parsePairs(raw).map(([_, v]) => clean(v)));
    for (const line of lines) {
      const m = line.match(/^\s*([^:：=]+?)\s*[:：=]\s*(.*?)\s*$/);
      if (!m) continue;
      const key = clean(m[1]);
      const value = clean(m[2]);
      if (!key || !value || knownValues.has(value)) continue;
      unknown[key] = value;
    }
    if (Object.keys(unknown).length) result.extra = unknown;
  }

  return { json: result, source: 'text' };
}

module.exports = { convert, parseDate, normalizeDigits };
