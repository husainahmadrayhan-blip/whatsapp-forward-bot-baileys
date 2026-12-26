require('../V153-Engine/src/runtime-log'); // Shared persistent logs for the local V154 diagnostics viewer.
const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Keep Puppeteer cache identical during build and runtime. This must be set
// BEFORE requiring Puppeteer so its configuration resolves the same cache.
process.env.PUPPETEER_CACHE_DIR = path.join(__dirname, '.cache', 'puppeteer');
const puppeteer = require('puppeteer');
const crypto = require('crypto');
const cors = require('cors');
const app = express();

app.use(cors());
app.use((req,res,next)=>{
  if(req.path==='/' || req.path.endsWith('.html') || req.path.startsWith('/api/')){
    res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma','no-cache');
    res.setHeader('Expires','0');
  }
  next();
});
app.use(express.json({ limit: '50mb' }));

// Dedicated /m Review links; isolated from /make and legacy PDF routes.
require('./m-review').registerMReviewRoutes(app);

// Make keeps its own compact 64-district list; no runtime dependency on React Parser Geo DB.
const MAKE_DISTRICT_PATH = path.join(__dirname, 'make-districts.json');
let makeDistrictIndexCache = null;
function getMakeDistrictIndex(){
  if (makeDistrictIndexCache) return makeDistrictIndexCache;
  const districts = JSON.parse(fs.readFileSync(MAKE_DISTRICT_PATH, 'utf8'));
  const byBn = {}, byEn = {};
  for (const district of districts){
    const bn = String(district.bn || '').normalize('NFC').trim();
    const en = String(district.en || '').normalize('NFC').trim();
    if (bn && en){ byBn[bn] = {bn, en}; byEn[en.toLocaleLowerCase('en')] = {bn, en}; }
  }
  if (districts.length !== 64 || Object.keys(byBn).length !== 64 || Object.keys(byEn).length !== 64)
    throw new Error('Make-à¦à¦° à¦¸à§à¦¥à¦¾à¦¨à§€à§Ÿ à§¬à§ª à¦œà§‡à¦²à¦¾à¦° à¦¤à¦¾à¦²à¦¿à¦•à¦¾ à¦…à¦¸à¦®à§à¦ªà§‚à¦°à§à¦£à¥¤');
  makeDistrictIndexCache = {byBn, byEn, count:districts.length};
  return makeDistrictIndexCache;
}
app.get('/api/make-district-index', (req,res) => {
  try { res.json({ok:true, ...getMakeDistrictIndex()}); }
  catch(error){ res.status(500).json({ok:false,error:'à¦¸à§à¦¥à¦¾à¦¨à§€à§Ÿ District List à¦ªà§œà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+String(error.message||error)}); }
});
const MAKE_ADDRESS_INDEX_PATH=path.join(__dirname,'make-address-index.json');
let makeAddressIndexCache=null;
function getMakeAddressIndex(){
 if(makeAddressIndexCache)return makeAddressIndexCache;
 const index=JSON.parse(fs.readFileSync(MAKE_ADDRESS_INDEX_PATH,'utf8'));
 if(!Array.isArray(index.districts)||index.districts.length!==64)throw new Error('Make bilingual Geo Index à¦…à¦¸à¦®à§à¦ªà§‚à¦°à§à¦£à¥¤');
 makeAddressIndexCache=index;return makeAddressIndexCache;
}
app.get('/api/make-address-index',(req,res)=>{
 try{res.json({ok:true,...getMakeAddressIndex()});}
 catch(error){res.status(500).json({ok:false,error:'à¦¸à§à¦¥à¦¾à¦¨à§€à§Ÿ Address Geo Index à¦ªà§œà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+String(error.message||error)});}
});

// BRN office lookup: the office/ward identifier is the THREE-digit segment
// immediately after year + district + upazila (e.g. 073 and 075 are distinct).
const MAKE_BRN_OFFICE_CODES = Object.freeze({
  '061': { registrarOffice:'Zone - 10, Dhaka South City Corporation', district:'Dhaka', cityCorporation:'Dhaka South City Corporation', image:'dfb15c5ae39079aa17b33741.png' },
  '538': { registrarOffice:'Zone - 10, Dhaka North City Corporation', district:'Dhaka', cityCorporation:'Dhaka North City Corporation', image:'38c5a425eee1172ce1119580.jpg' },
  '016': { registrarOffice:'Zone - 01, Dhaka South City Corporation', district:'Dhaka', cityCorporation:'Dhaka South City Corporation', image:'8371eab474d953ba4b061486.png' },
  '075': { registrarOffice:'Zone - 06, Dhaka South City Corporation', district:'Dhaka', cityCorporation:'Dhaka South City Corporation', image:'d5fff6832867b19e7854dd66.png' },
  '073': { registrarOffice:'Zone - 07, Dhaka South City Corporation', district:'Dhaka', cityCorporation:'Dhaka South City Corporation', image:'a959cf5bf47b3c20d023cdcc.png' },
  '068': { registrarOffice:'Zone - 08, Dhaka South City Corporation', district:'Dhaka', cityCorporation:'Dhaka South City Corporation', image:'5455706bd08150a8fb81ec19.png' },
  '023': { registrarOffice:'Zone - 03, Dhaka South City Corporation', district:'Dhaka', cityCorporation:'Dhaka South City Corporation', image:'c0e13945f3c9d1d4370a18e6.png' },
  '003': { registrarOffice:'Zone - 02, Dhaka South City Corporation', district:'Dhaka', cityCorporation:'Dhaka South City Corporation', image:'c1e47cf226dc8fc6e4fe285c.png' },
  '063': { registrarOffice:'Salia Bakpur Union Parishad', district:'Barishal', upazila:'Banaripara', union:'Salia Bakpur' }
});
const MAKE_BRN_GEO_CITY_CODE_ALIASES = Object.freeze({
  '15916': {
    canonicalCode:'26920',
    districtUpazilaCode:'1591',
    registrarOfficeByWard:{ '31':'Ward - 31' }
  }
});
function lookupMakeOfficeFromBrn(value){
  const brn=String(value||'').replace(/\D/g,'');
  if(brn.length!==17) return {ok:false,error:'à¦œà¦¨à§à¦® à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦¨à¦®à§à¦¬à¦° à§§à§­ à¦¡à¦¿à¦œà¦¿à¦Ÿ à¦¹à¦¤à§‡ à¦¹à¦¬à§‡à¥¤'};
  const year=brn.slice(0,4), districtCode=brn.slice(4,6), upazilaCode=brn.slice(6,8);
  const wardCode=brn.slice(8,11); // Keep leading zero: 073 !== 075.
  const office=MAKE_BRN_OFFICE_CODES[wardCode];
  if(!office) return {ok:false,error:'à¦à¦‡ BRN-à¦à¦° à¦…à¦«à¦¿à¦¸/à¦“à§Ÿà¦¾à¦°à§à¦¡ à¦•à§‹à¦¡ ('+wardCode+') à¦à¦–à¦¨à§‹ Office Mapping-à¦ à¦¨à§‡à¦‡à¥¤ à¦…à¦¨à§à¦®à¦¾à¦¨ à¦•à¦°à§‡ à¦…à¦«à¦¿à¦¸ à¦¦à§‡à¦–à¦¾à¦¨à§‹ à¦¹à§Ÿà¦¨à¦¿à¥¤',year,districtCode,upazilaCode,wardCode};
  const imagePath=office.image && fs.existsSync(path.join(__dirname,'original-office-images',office.image))
    ? '/original-office-images/'+office.image : '';
  return {ok:true,brn,year,districtCode,upazilaCode,wardCode,...office,imagePath};
}
const MAKE_BRN_GEO_PATH = path.join(__dirname, '..', 'bdris_master_geo.json');
const MAKE_BRN_IMAGE_LIBRARY_PATH = path.join(__dirname, 'original-office-images', 'library.json');
let makeBrnGeoIndexCache = null;
let makeBrnImageLibraryCache = null;
function normalizeMakeGeoName(value){
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, '');
}
function formatMakeBrnGeoLabel(value){
  return String(value || '').toLocaleLowerCase('en').replace(/(^|[\s-])([a-z])/g, (_, separator, letter) =>
    separator + letter.toLocaleUpperCase('en')
  );
}
function getMakeBrnGeoIndex(){
  if (makeBrnGeoIndexCache) return makeBrnGeoIndexCache;
  const source = JSON.parse(fs.readFileSync(MAKE_BRN_GEO_PATH, 'utf8'));
  const districts = Array.isArray(source.divisions) ? source.divisions.flatMap(item => item.districts || []) : [];
  if (districts.length !== 64) throw new Error('BRN Geo lookup requires the complete 64-district master Geo data.');
  const findNamed = (items, name) => (items || []).find(item => normalizeMakeGeoName(item.nameEn) === normalizeMakeGeoName(name));
  const dhaka = findNamed(districts, 'Dhaka');
  if (!dhaka) throw new Error('Dhaka district is missing from the master Geo data.');
  const corporations = {};
  for (const [code, name] of [
    ['26920', 'Dhaka South City Corporation'],
    ['26925', 'Dhaka North City Corporation']
  ]){
    const corporation = findNamed(dhaka.upazilas, name);
    if (!corporation) throw new Error(name + ' is missing from the master Geo data.');
    const zones = (corporation.unions || []).filter(unit => /\bzone\b/i.test(String(unit.nameEn || '')))
      .map(unit => {
        const match = String(unit.nameEn || '').match(/\bzone\s*[-–]?\s*(\d+)/i);
        if (!match) return null;
        return {
          number: Number(match[1]),
          name: String(unit.nameEn || ''),
          wards: new Set((unit.wards || []).map(ward => Number(ward.rmoCode)).filter(Number.isInteger))
        };
      }).filter(Boolean);
    if (!zones.length) throw new Error('No ward-to-zone records found for ' + name + '.');
    const wards = new Set((corporation.unions || []).flatMap(unit =>
      (unit.wards || []).map(ward => Number(ward.rmoCode))
    ).filter(Number.isInteger));
    corporations[code] = { name, zones, wards };
  }
  for (const [alias, mapping] of Object.entries(MAKE_BRN_GEO_CITY_CODE_ALIASES)) {
    const canonical = corporations[mapping.canonicalCode];
    if (!canonical) throw new Error('BRN city-code alias has no canonical Geo corporation: ' + alias);
    corporations[alias] = canonical;
  }
  const barishal = findNamed(districts, 'Barishal');
  const banaripara = findNamed(barishal?.upazilas, 'Banaripara');
  const saliaBakpur = findNamed(banaripara?.unions, 'Saliabakpur');
  if (!saliaBakpur) throw new Error('Barishal / Banaripara / Saliabakpur is missing from the master Geo data.');
  makeBrnGeoIndexCache = { corporations, barishal, banaripara, saliaBakpur };
  return makeBrnGeoIndexCache;
}
function findMakeBrnOfficeImage(cityCorporation, zoneNumber, officeConfig){
  const imageDir = path.join(__dirname, 'original-office-images');
  const configured = officeConfig?.image ? path.basename(officeConfig.image) : '';
  if (configured && fs.existsSync(path.join(imageDir, configured))) {
    return { image: configured, imagePath: '/original-office-images/' + configured };
  }
  if (!makeBrnImageLibraryCache) {
    const library = JSON.parse(fs.readFileSync(MAKE_BRN_IMAGE_LIBRARY_PATH, 'utf8'));
    if (!Array.isArray(library.images)) throw new Error('Office image library has no images list.');
    makeBrnImageLibraryCache = library.images;
  }
  const corporationName = cityCorporation.includes('North') ? 'dhakanorth' : 'dhakasouth';
  const image = makeBrnImageLibraryCache.find(item => {
    const name = normalizeMakeGeoName(item.name);
    const zoneMatch = name.match(/zone0?(\d{1,2})/);
    return name.includes(corporationName) && zoneMatch && Number(zoneMatch[1]) === zoneNumber &&
      item.fileName && fs.existsSync(path.join(imageDir, path.basename(item.fileName)));
  });
  const fileName = image ? path.basename(image.fileName) : '';
  return { image: fileName, imagePath: fileName ? '/original-office-images/' + fileName : '' };
}
function lookupMakeOfficeFromGeoBrn(value){
  const digits = '০১২৩৪৫৬৭৮৯';
  const brn = String(value || '').replace(/[০-৯]/g, digit => String(digits.indexOf(digit))).replace(/\D/g, '');
  if (brn.length !== 17) return { ok:false, error:'BRN must contain exactly 17 digits.' };
  const year = brn.slice(0,4);
  const districtUpazilaCode = brn.slice(4,8);
  const districtCode = districtUpazilaCode.slice(0,2);
  const upazilaCode = districtUpazilaCode.slice(2);
  const municipalCode = brn.slice(4,9);
  const unitWardCode = brn.slice(8,13);
  const geo = getMakeBrnGeoIndex();

  // BRN format used by the live Make form: 2008 | 0611 | 063 | ...
  // The 3-digit office segment 063 identifies Salia Bakpur Union Parishad.
  // Confirm the district, upazila and union against the master Geo data before accepting it.
  const officeCode = brn.slice(8,11);
  if (districtUpazilaCode === '0611' && officeCode === '063') {
    if (!geo.barishal || !geo.banaripara || !geo.saliaBakpur) {
      return {
        ok:false,
        error:'BRN office 063 matched, but Barishal / Banaripara / Salia Bakpur is not confirmed in the master Geo data.',
        year, districtCode, upazilaCode, districtUpazilaCode, municipalCode, unitWardCode, officeCode
      };
    }
    // Use the active PDF Image Library (same store used by Local Host), not
    // the bundled seed registry. User uploads are stored under data/pdf-images.
    const activeLibrary = loadPDFImageLibrary();
    const saliaImage = (activeLibrary.images || []).find(item =>
      normalizeMakeGeoName(item.name) === normalizeMakeGeoName('Salia Bakpur Union Parishad') &&
      item.fileName &&
      fs.existsSync(path.join(PDF_IMAGE_DIR, path.basename(item.fileName)))
    );
    const image = saliaImage ? path.basename(saliaImage.fileName) : '';
    const imagePath = saliaImage ? '/api/pdf-images/' + encodeURIComponent(saliaImage.id) + '?raw=1' : '';
    return {
      ok:true, brn, year, districtCode, upazilaCode, districtUpazilaCode,
      municipalCode, unitWardCode, officeCode, wardCode:officeCode,
      registrarOffice:'Salia Bakpur Union Parishad',
      district:formatMakeBrnGeoLabel(geo.barishal.nameEn),
      upazila:formatMakeBrnGeoLabel(geo.banaripara.nameEn),
      union:formatMakeBrnGeoLabel(geo.saliaBakpur.nameEn),
      localAreaLabel:[
        formatMakeBrnGeoLabel(geo.banaripara.nameEn),
        formatMakeBrnGeoLabel(geo.barishal.nameEn)
      ].join(', '),
      image, imagePath,
      geoMatch:{
        district:formatMakeBrnGeoLabel(geo.barishal.nameEn),
        upazila:formatMakeBrnGeoLabel(geo.banaripara.nameEn),
        union:formatMakeBrnGeoLabel(geo.saliaBakpur.nameEn),
        officeCode
      },
      ...(saliaImage ? {} : {imageWarning:'Salia Bakpur image record exists in neither active library nor image storage.'})
    };
  }

  if (districtUpazilaCode === '6112' && unitWardCode === '37214') {
    const wardNumber = 5;
    if (!(geo.saliaBakpur.wards || []).some(ward => Number(ward.rmoCode) === wardNumber)) {
      return {
        ok:false,
        error:'BRN union/ward code points to a ward missing from the master Geo data.',
        year, districtCode, upazilaCode, districtUpazilaCode, unitWardCode, wardNumber
      };
    }
    return {
      ok:true, brn, year, districtCode, upazilaCode, districtUpazilaCode, unitWardCode,
      wardCode:unitWardCode, wardNumber,
      registrarOffice:'Salia Bakpur Union Parishad',
      district:formatMakeBrnGeoLabel(geo.barishal.nameEn),
      upazila:formatMakeBrnGeoLabel(geo.banaripara.nameEn),
      union:formatMakeBrnGeoLabel(geo.saliaBakpur.nameEn),
      localAreaLabel:[
        formatMakeBrnGeoLabel(geo.saliaBakpur.nameEn),
        formatMakeBrnGeoLabel(geo.banaripara.nameEn),
        formatMakeBrnGeoLabel(geo.barishal.nameEn)
      ].join(', '),
      image:'', imagePath:'',
      geoMatch:{
        district:formatMakeBrnGeoLabel(geo.barishal.nameEn),
        upazila:formatMakeBrnGeoLabel(geo.banaripara.nameEn),
        union:formatMakeBrnGeoLabel(geo.saliaBakpur.nameEn),
        wardNumber
      },
      imageWarning:'No registrar image is configured for Salia Bakpur Union Parishad.'
    };
  }

  const corporation = geo.corporations[municipalCode];
  if (corporation) {
    const wardNumber = Number(brn.slice(9,11));
    if (!Number.isInteger(wardNumber) || wardNumber < 1 || !corporation.wards.has(wardNumber)) {
      return {
        ok:false,
        error:'BRN city code is recognized, but its ward is not present in the master Geo data.',
        year, districtCode:'26', municipalCode, wardNumber
      };
    }
    if (municipalCode === '26925') {
      const officeConfig = MAKE_BRN_OFFICE_CODES['538'];
      const image = findMakeBrnOfficeImage(corporation.name, 10, officeConfig);
      return {
        ok:true, brn, year, districtCode:'26', municipalCode,
        wardCode:brn.slice(9,11), wardNumber,
        registrarOffice:officeConfig.registrarOffice,
        district:'Dhaka', cityCorporation:corporation.name,
        localAreaLabel:[corporation.name, 'Dhaka'].join(', '),
        image:image.image, imagePath:image.imagePath,
        geoMatch:{ district:'Dhaka', cityCorporation:corporation.name, wardNumber },
        ...(image.imagePath ? {} : { imageWarning:'No registrar image is configured for the matched North City office.' })
      };
    }

    const zones = corporation.zones.filter(zone => zone.wards.has(wardNumber));
    if (zones.length !== 1) {
      return {
        ok:false,
        error:'Geo lookup did not find one unique registrar zone for the BRN city/ward.',
        year, districtCode:'26', municipalCode, wardNumber,
        geoMatches:zones.map(zone => zone.name)
      };
    }
    const zone = zones[0];
    const cityCodeAlias = MAKE_BRN_GEO_CITY_CODE_ALIASES[municipalCode];
    const officeConfig = Object.values(MAKE_BRN_OFFICE_CODES).find(item =>
      item.cityCorporation === corporation.name &&
      Number(String(item.registrarOffice || '').match(/\bzone\s*-\s*(\d+)/i)?.[1]) === zone.number
    );
    const registrarOffice = cityCodeAlias?.registrarOfficeByWard?.[String(wardNumber)] ||
      officeConfig?.registrarOffice ||
      'Zone - ' + String(zone.number).padStart(2, '0') + ', ' + corporation.name;
    const image = findMakeBrnOfficeImage(corporation.name, zone.number, officeConfig);
    return {
      ok:true, brn, year,
      districtCode:cityCodeAlias?.districtUpazilaCode || '26',
      ...(cityCodeAlias ? {
        districtUpazilaCode:cityCodeAlias.districtUpazilaCode,
        unitWardCode
      } : {}),
      municipalCode,
      wardCode:brn.slice(9,11), wardNumber, registrarOffice,
      district:'Dhaka', cityCorporation:corporation.name,
      localAreaLabel:[corporation.name, 'Dhaka'].join(', '),
      image:image.image, imagePath:image.imagePath,
      geoMatch:{ district:'Dhaka', cityCorporation:corporation.name, zone:zone.name, wardNumber },
      ...(image.imagePath ? {} : { imageWarning:'No registrar image is configured for the matched Geo zone.' })
    };
  }

  if (districtUpazilaCode !== '6112') {
    return {
      ok:false,
      error:'BRN district/upazila code has no confirmed mapping to the master Geo data.',
      year, districtCode, upazilaCode, districtUpazilaCode, municipalCode, unitWardCode
    };
  }
  return {
    ok:false,
    error:'BRN union/ward code has no confirmed mapping to the master Geo data.',
    year, districtCode, upazilaCode, districtUpazilaCode, municipalCode, unitWardCode
  };
}
app.post('/api/brn-office-lookup',(req,res)=>{
  const result=lookupMakeOfficeFromBrn(req.body?.brn);
  res.status(result.ok?200:400).json(result);
});
app.post('/api/m/brn-office-lookup',(req,res)=>{
  try {
    const result=lookupMakeOfficeFromGeoBrn(req.body?.brn);
    if (result.ok && result.imageWarning) console.warn('[M_SERVER] BRN Geo office image warning', JSON.stringify(result));
    return res.status(result.ok?200:422).json(result);
  } catch(error) {
    console.error('[M_SERVER] BRN Geo office lookup failed', error && error.stack || error);
    return res.status(500).json({ok:false,error:'BRN Geo office lookup failed: ' + String(error?.message || error)});
  }
});

// React Format Parser bridge for Make Server. The browser calls this same-origin
// endpoint; the Make PC calls its own local React Parser (never the visitor's localhost).
app.post('/api/react-format-parse', async (req, res) => {
  const raw = typeof req.body?.raw === 'string' ? req.body.raw : '';
  if (!raw.trim()) return res.status(400).json({ ok:false, error:'à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿà§‡à¦° à¦²à§‡à¦–à¦¾ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤' });
  if (Buffer.byteLength(raw, 'utf8') > 10_000_000) return res.status(413).json({ ok:false, error:'à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿà§‡à¦° à¦†à¦•à¦¾à¦° à§§à§¦ MB-à¦à¦° à¦¬à§‡à¦¶à¦¿à¥¤' });
  const origin = String(process.env.REACT_PARSER_URL || 'http://127.0.0.1:62829').trim();
  const parse = async (provider, timeoutMs=90000, useLocalSavedKey=true) => {
    const response = await fetch(origin + '/api/parse', {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({raw, provider, traceId:'make-'+Date.now().toString(36), addressMode:'plain', useLocalSavedKey}),
      signal:AbortSignal.timeout(timeoutMs)
    });
    const payload = await response.json().catch(()=>({}));
    if (!response.ok || !payload.data || typeof payload.data !== 'object') {
      throw new Error(payload.error || 'React Parser HTTP ' + response.status);
    }
    return payload;
  };
  try {
    const health = await fetch(origin + '/api/health', {cache:'no-store', signal:AbortSignal.timeout(5000)});
    if (!health.ok) throw new Error('React Parser à¦šà¦¾à¦²à§ à¦¨à§‡à¦‡ (Port 62829)à¥¤');
    const configResponse = await fetch(origin + '/api/local-ai-config', {cache:'no-store', signal:AbortSignal.timeout(7000)});
    const config = await configResponse.json().catch(()=>({}));
    if (!configResponse.ok || !Array.isArray(config.enabledProviders)) throw new Error(config.error || 'React Parser Provider settings à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤');
    const enabled = [...new Set(config.enabledProviders.filter(name =>
      ['playwright-gemini','gemini','groq','openrouter','mistral','cloudflare','sambanova','freellmapi','hybrid'].includes(name)
    ))];
    const configured = enabled.filter(name => name === 'playwright-gemini' || config.providers?.[name]?.configured === true);
    const selected = String(config.provider || 'auto');
    const attempts = selected === 'rules' ? [] : (selected !== 'auto' && configured.includes(selected) ? [selected] : configured);
    const failures = [];
    for (const provider of attempts) {
      try {
        const result = await parse(provider);
        return res.json({ok:true, provider, result});
      } catch (error) {
        failures.push(provider + ': ' + String(error.message || error).slice(0,180));
      }
    }
    try {
      const result = await parse('', 120000, false);
      return res.json({ok:true, provider:'rules', fallback:failures.length>0, warnings:failures, result});
    } catch (error) {
      throw new Error('React AI à¦“ Local Rulesâ€”à¦¦à§à¦‡ Parser-à¦‡ à¦¬à§à¦¯à¦°à§à¦¥à¥¤ ' + (failures.join(' | ') + ' | ') + String(error.message || error).slice(0,220));
    }
  } catch (error) {
    return res.status(502).json({ok:false, error:String(error.message || error).slice(0,700)});
  }
});

app.use(express.static(__dirname));
// Explicit font route for Render/deployment environments where nested static
// assets may not be resolved consistently.
app.get('/fonts/:file', (req, res) => {
  const file = path.basename(req.params.file || '');
  const allowed = new Set([
    'NotoSerifBengali-Regular-subset.woff2',
    'NotoSerifBengali-Regular.ttf',
    'NotoSerifBengali-Medium.ttf',
    'NotoSerifBengali-SemiBold.ttf',
    'NotoSerifBengali-Bold.ttf',
    'NotoSansBengali-Regular.ttf',
    'NotoSerifBengali-Condensed.ttf'
  ]);
  if (!allowed.has(file)) return res.status(404).send('Not found');
  res.sendFile(path.join(__dirname, 'fonts', file));
});

const sessions = new Map();
// One submit per verification session. Other sessions keep independent pages.
const activeSubmissions = new Set();
async function disposeMakeSession(sessionId, expectedSession) {
    const current = sessions.get(sessionId);
    if (current !== expectedSession) return;
    sessions.delete(sessionId);
    try { if (current.page && !current.page.isClosed()) await current.page.close(); } catch (_) {}
    // NEVER close the shared browser here: other /make requests use it.
}

const LOCAL_DIRECT_MODE = true;

// V200: restored from V5.5 Separate Original Server. eVerify sometimes exposes
// complete parent/name values in allFields before the top-level summary parser.
function cleanEverifyText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[\u00ad\u061c\u070f\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0]/g, '')
    .replace(/\s+/g, ' ').trim();
}

function hydrateFromAllFields(data) {
  if (!data || !Array.isArray(data.allFields)) return data;
  const rows=data.allFields;
  const norm=v=>String(v??'').toLowerCase().replace(/\s+/g,' ').trim();
  const find=(bn,en)=>rows.find(r=>norm(r?.label)===norm(bn)||norm(r?.englishLabel)===norm(en))||null;
  const pairs=[
    ['nameBn','à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¿à¦¤ à¦¬à§à¦¯à¦•à§à¦¤à¦¿à¦° à¦¨à¦¾à¦®','Registered Person Name'],
    ['fatherBn','à¦ªà¦¿à¦¤à¦¾à¦° à¦¨à¦¾à¦®',"Father's Name"],
    ['motherBn','à¦®à¦¾à¦¤à¦¾à¦° à¦¨à¦¾à¦®',"Mother's Name"],
    ['pobBn','à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨','Place of Birth'],
    ['fatherNationalityBn','à¦ªà¦¿à¦¤à¦¾à¦° à¦œà¦¾à¦¤à§€à§Ÿà¦¤à¦¾',"Father's Nationality"],
    ['motherNationalityBn','à¦®à¦¾à¦¤à¦¾à¦° à¦œà¦¾à¦¤à§€à§Ÿà¦¤à¦¾',"Mother's Nationality"]
  ];
  for (const [key,bn,en] of pairs) {
    const r=find(bn,en);
    if (r && ['nameBn','fatherBn','motherBn'].includes(key)) {
      for (const [nameKey,raw] of [[key,r.value],[key.slice(0,-2)+'En',r.englishValue]]) {
        if (raw != null) data[nameKey]=cleanPersonNameValue(raw);
      }
      continue;
    }
    if (r && !String(data[key]||'').trim()) data[key]=cleanEverifyText(r.value||r.englishValue||'');
    const enKey=key.endsWith('Bn')?key.slice(0,-2)+'En':null;
    if (r && enKey && !String(data[enKey]||'').trim()) data[enKey]=cleanEverifyText(r.englishValue||r.value||'');
  }
  for (const key of ['nameBn','nameEn','fatherBn','fatherEn','motherBn','motherEn']) data[key]=cleanPersonNameValue(data[key]);
  const field=(...labels)=>rows.find(r=>labels.some(x=>norm(r?.label)===norm(x)||norm(r?.englishLabel)===norm(x)))||null;
  for (const item of [
    ['dob','à¦œà¦¨à§à¦® à¦¤à¦¾à¦°à¦¿à¦–','Date of Birth'],['sex','à¦²à¦¿à¦™à§à¦—','Sex','Gender'],
    ['brn','à¦œà¦¨à§à¦® à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦¨à¦®à§à¦¬à¦°','Birth Registration Number','Registration Number'],
    ['regDate','à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨à§‡à¦° à¦¤à¦¾à¦°à¦¿à¦–','Registration Date'],['issuanceDate','à¦‡à¦¸à§à¦¯à§à¦° à¦¤à¦¾à¦°à¦¿à¦–','Issue Date','Issuance Date'],
    ['registrationOffice','à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦…à¦«à¦¿à¦¸','Registration Office']
  ]) {
    const key=item[0],r=field(...item.slice(1));
    if (r && !String(data[key]||'').trim()) data[key]=cleanEverifyText(r.value||r.englishValue||'');
  }
  return data;
}

function hasCompleteVerifiedPersonData(data) {
  // V287: names are optional; verification identity requires BRN, DOB and office.
  return ['brn','dob','registrationOffice'].every(k=>String(data?.[k]||'').trim());
}

/* =========================================================
   NEXTSOFT BIRTH-GET API
   Optional fast source. If it fails, the existing BDRIS
   CAPTCHA flow continues unchanged.
========================================================= */
const NEXTSOFT_BIRTH_API_URL = process.env.NEXTSOFT_BIRTH_API_URL || 'https://nextsoft27.top/user/account/birth-get';
const NEXTSOFT_XSRF_TOKEN = process.env.NEXTSOFT_XSRF_TOKEN || '';
const NEXTSOFT_COOKIE = process.env.NEXTSOFT_COOKIE || '';

function normalizeBirthGetDate(value){
  const v = String(value || '').trim();
  const m = v.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (m) return `${m[1].padStart(2,'0')}/${m[2].padStart(2,'0')}/${m[3]}`;
  const iso = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return `${iso[3].padStart(2,'0')}/${iso[2].padStart(2,'0')}/${iso[1]}`;
  return v;
}

function cleanPersonNameValue(value){
  // V256: only remove unwanted suffix marks. Preserve all interior/leading
  // punctuation, invisible marks and original spacing from verified names.
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u061c\u070f\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0\u034f\u115f\u1160\x60\u2019'".,\s]+$/gu, '');
}

// V280: V275-compatible Nextsoft mapping. Registrar-office location is the only
// office/address field required for a Nextsoft-produced PDF. Permanent address
// remains sourced from verified data, never guessed or synthesized.
function mapNextsoftBirthData(payload, fallbackBrn, fallbackDob){
  if (!payload || typeof payload !== 'object') return null;
  const candidates=[payload.data?.data,payload.data,payload.result,payload.birthData,payload.record,payload];
  const src=candidates.find(v=>v && typeof v==='object' && !Array.isArray(v) &&
    ['nameBn','nameEn','banglaName','englishName','registrationNumber','brn','fatherNameBn','fatherBn','registrationOffice','registerOfficeLocation'].some(k=>v[k]!==undefined));
  if (!src) return null;
  const pick=(...keys)=>{for(const k of keys){if(src[k]!==undefined&&src[k]!==null&&String(src[k]).trim())return String(src[k]).trim();}return '';};
  const returnedBrn=pick('registrationNumber','brn','BRN');
  const returnedDob=pick('dateOfBirth','dob','DOB');
  const normalizedBrn=v=>String(v||'').replace(/\D/g,'');
  // Reject actual mismatches; allow omitted identity fields exactly as V275 did
  // only after the authenticated upstream verify returned success.
  if(returnedBrn && normalizedBrn(returnedBrn)!==normalizedBrn(fallbackBrn))return null;
  if(returnedDob && normalizeBirthGetDate(returnedDob)!==normalizeBirthGetDate(fallbackDob))return null;
  // V284: permanent address comes exclusively from the later user address step.
  const permanentBn='';
  const permanentEn='';
  const officeLocation=pick('registerOfficeLocation','registrationOfficeLocation','registeredOfficeLocation','registrationOfficeAddress','registrarOfficeAddress','à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦…à¦«à¦¿à¦¸ à¦ à¦¿à¦•à¦¾à¦¨à¦¾');
  const officeName=pick('registrationOffice','registrarOffice','officeName','à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦…à¦«à¦¿à¦¸');
  const office=officeName || officeLocation;
  // Nextsoft calls this field 'à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦…à¦«à¦¿à¦¸ à¦ à¦¿à¦•à¦¾à¦¨à¦¾'. Keep its exact value for
  // Registrar Office; derive a separate district/upazila display only from
  // explicit comma-separated location components (never from permanent address).
  const officeGeo=extractGeoFromRegisteredOfficeLocation(officeLocation);
  const officeGeoDisplay=officeGeo
    ? (officeGeo.type==='city'
        ? [officeGeo.cityCorporation,officeGeo.district].filter(Boolean).join(', ')
        : [officeGeo.upazila,officeGeo.district].filter(Boolean).join(', '))
    : '';
  const data={
    nameBn:cleanPersonNameValue(pick('nameBn','banglaName','name_bn','personNameBn')),
    nameEn:cleanPersonNameValue(pick('nameEn','englishName','name_en','personNameEn')),
    fatherBn:cleanPersonNameValue(pick('fatherNameBn','fatherBn','father_name_bn')),
    fatherEn:cleanPersonNameValue(pick('fatherNameEn','fatherEn','father_name_en')),
    fatherNationalityBn:pick('fatherNationalityBn'),fatherNationalityEn:pick('fatherNationalityEn'),
    motherBn:cleanPersonNameValue(pick('motherNameBn','motherBn','mother_name_bn')),
    motherEn:cleanPersonNameValue(pick('motherNameEn','motherEn','mother_name_en')),
    motherNationalityBn:pick('motherNationalityBn'),motherNationalityEn:pick('motherNationalityEn'),
    pobBn:pick('placeOfBirthBn','pobBn','place_of_birth_bn'),pobEn:pick('placeOfBirthEn','pobEn','place_of_birth_en'),
    dob:returnedDob||normalizeBirthGetDate(fallbackDob),sex:pick('gender','sex','Gender'),
    brn:returnedBrn||String(fallbackBrn||''),regDate:pick('registrationDate','regDate'),
    issuanceDate:pick('issuanceDate'),registrationOffice:office,
    registerOfficeLocation:officeLocation||officeName,
    upazilaPouroshavaUnion:pick('upazilaPouroshavaUnion','upazila')||officeGeoDisplay,
    permanentAddressBn:permanentBn,permanentAddressEn:permanentEn,
    addrBn:'',addrEn:'',
    qrLink:(()=>{
      const urls=[pick('qrLink','qrUrl','verificationUrl','verifyUrl','certificateVerifyUrl','certificateUrl'),
        src.qr?.url,src.qr?.link,src.verification?.url,src.certificate?.verificationUrl];
      return urls.map(v=>String(v||'').trim()).find(v=>/^https:\/\/bdris\.gov\.bd\/certificate\/verify\?key=/i.test(v))||'';
    })(),qrLabel:pick('qrSecret'),allFields:Object.keys(src)
  };
  return data;
}

function nextsoftCertificateGap(data) {
  if (!data) return 'NEXTSOFT_NO_DATA';
  // User requirement: only registrar-office location must not be blank.
  // District/upazila/permanent-address are NOT prerequisites for Nextsoft.
  const office=String(data.registerOfficeLocation || data.registrationOffice || '').trim();
  if (!office || /^(?:n\/?a|none|null|unknown|[-â€“â€”]+)$/i.test(office))return 'NEXTSOFT_REGISTRAR_OFFICE_MISSING';
  return null;
}

async function fetchNextsoftBirthData(birthId, birthDate){
  if (!birthId || !birthDate || typeof fetch !== 'function') return null;
  const body = new URLSearchParams({
    birthId: String(birthId).trim(),
    birthDate: normalizeBirthGetDate(birthDate)
  });
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'Accept': 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest'
  };
  if (NEXTSOFT_XSRF_TOKEN) headers['X-XSRF-TOKEN'] = NEXTSOFT_XSRF_TOKEN;
  if (NEXTSOFT_COOKIE) headers['Cookie'] = NEXTSOFT_COOKIE;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    let r = await fetch(NEXTSOFT_BIRTH_API_URL, {method:'POST', headers, body:body.toString(), signal:controller.signal});
    let text = await r.text();
    let json;
    try { json = JSON.parse(text); } catch (_) { json = null; }
    if (r.ok && json) return mapNextsoftBirthData(json, birthId, birthDate);

    // Some Laravel/AJAX deployments accept JSON instead of form data. Retry
    // with the same values while preserving the optional XSRF/cookie headers.
    const jsonHeaders = {...headers, 'Content-Type':'application/json'};
    r = await fetch(NEXTSOFT_BIRTH_API_URL, {
      method:'POST', headers:jsonHeaders,
      body:JSON.stringify({birthId:String(birthId).trim(), birthDate:normalizeBirthGetDate(birthDate)}),
      signal:controller.signal
    });
    text = await r.text();
    try { json = JSON.parse(text); } catch (_) { return null; }
    if (!r.ok) return null;
    return mapNextsoftBirthData(json, birthId, birthDate);
  } catch (_) {
    return null;
  } finally { clearTimeout(timer); }
}

// V285: Nextsoft routes, login and background refresh removed.

app.use('/api', (req, res, next) => {
  if (LOCAL_DIRECT_MODE && !req.path.startsWith('/auth/admin') && !req.path.startsWith('/admin/')) {
    req.auth = {kind:'local', userId:'local', username:'local', name:'Local User', accessToken:'LOCAL', createdAt:Date.now()};
  }
  next();
});

const AUTH_DIR = path.join(__dirname, '.private');
const AUTH_FILE = path.join(AUTH_DIR, 'users.json');
fs.mkdirSync(AUTH_DIR, { recursive: true });
function hashPassword(password){return crypto.createHash('sha256').update(String(password)).digest('hex');}
function authSecret(){return crypto.createHash('sha256').update(String(process.env.AUTH_SECRET||process.env.ADMIN_PASSWORD||'BDRIS-AUTO-FILL-AUTH-SECRET')).digest();}
function sealUserPayload(user){const iv=crypto.randomBytes(12);const cipher=crypto.createCipheriv('aes-256-gcm',authSecret(),iv);const plain=Buffer.from(JSON.stringify({id:user.id,username:user.username,name:user.name||'',passwordHash:user.passwordHash,accessToken:user.accessToken,enabled:user.enabled!==false,createdAt:user.createdAt||Date.now(),balance:Number(user.balance)||0}),'utf8');const enc=Buffer.concat([cipher.update(plain),cipher.final()]);const tag=cipher.getAuthTag();return Buffer.concat([iv,tag,enc]).toString('base64url');}
function openUserPayload(value){try{const b=Buffer.from(String(value||''),'base64url');if(b.length<28)return null;const decipher=crypto.createDecipheriv('aes-256-gcm',authSecret(),b.subarray(0,12));decipher.setAuthTag(b.subarray(12,28));return JSON.parse(Buffer.concat([decipher.update(b.subarray(28)),decipher.final()]).toString('utf8'));}catch(_){return null;}}
function loadAuthStore(){try{return JSON.parse(fs.readFileSync(AUTH_FILE,'utf8'));}catch(_){const store={users:[],admin:{username:process.env.ADMIN_USERNAME||'admin',passwordHash:hashPassword(process.env.ADMIN_PASSWORD||'change-this-admin-password')}};fs.writeFileSync(AUTH_FILE,JSON.stringify(store,null,2));return store;}}
function saveAuthStore(store){fs.writeFileSync(AUTH_FILE,JSON.stringify(store,null,2));}
const authStore=loadAuthStore();
for(const u of (authStore.users||[])){ if(!Number.isFinite(Number(u.balance))) u.balance=0; }
saveAuthStore(authStore);
const authSessions=new Map();

// Bangladesh administrative Geo JSON fallback for Union offices.
// The BDRIS result page sometimes leaves the Upazila/District portion blank.
// In that case we resolve the Union -> Upazila -> District hierarchy from a
// cached bilingual Bangladesh geo dataset. The cache is refreshed only when
// needed, so normal Auto Fill remains fast.
const BD_GEO_URL = 'https://iqbalhasandev.github.io/bangladesh-geo-json/bangladesh-geo.json';
const BD_GEO_CACHE = path.join(__dirname, 'data', 'bangladesh-geo.json');
let bdGeoMemory = null;
let bdGeoLoading = null;
function geoNorm(value){
  return String(value ?? '').toLowerCase().normalize('NFKC').replace(/[\u200c\u200d]/g,'').replace(/[^a-z0-9\u0980-\u09ff]+/g,'');
}
function geoClean(value){ return String(value ?? '').replace(/\s+/g,' ').trim(); }
async function loadBangladeshGeo(){
  if (Array.isArray(bdGeoMemory)) return bdGeoMemory;
  if (bdGeoLoading) return bdGeoLoading;
  bdGeoLoading = (async()=>{
    try {
      if (fs.existsSync(BD_GEO_CACHE)) {
        const cached = JSON.parse(fs.readFileSync(BD_GEO_CACHE,'utf8'));
        if (Array.isArray(cached) && cached.length) {
          bdGeoMemory = cached;
          return cached;
        }
      }
    } catch (_) {}
    try {
      if (typeof fetch !== 'function') return [];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const r = await fetch(BD_GEO_URL, { headers:{'Accept':'application/json'}, signal:controller.signal });
        if (!r.ok) throw new Error(`Geo data HTTP ${r.status}`);
        const data = await r.json();
        if (!Array.isArray(data) || !data.length) throw new Error('Geo data empty');
        fs.mkdirSync(path.dirname(BD_GEO_CACHE), {recursive:true});
        fs.writeFileSync(BD_GEO_CACHE, JSON.stringify(data), 'utf8');
        bdGeoMemory = data;
        return data;
      } finally { clearTimeout(timer); }
    } catch (_) {
      return [];
    }
  })().finally(()=>{bdGeoLoading=null;});
  return bdGeoLoading;
}
async function resolveUnionGeo(unionValue){
  const wanted = geoNorm(String(unionValue || '').replace(/\bunion\s+parishad\b/ig,'').replace(/\bunion\b/ig,'').replace(/à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨\s*à¦ªà¦°à¦¿à¦·à¦¦|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨\s*à¦ªà¦°à¦¿à¦·à¦¦|à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨/gi,''));
  if (!wanted) return null;
  const tree = await loadBangladeshGeo();
  if (!Array.isArray(tree)) return null;
  let best = null;
  for (const div of tree) {
    for (const district of (div?.districts || [])) {
      for (const upazila of (district?.upazilas || [])) {
        for (const u of (upazila?.unions || [])) {
          const n = geoNorm(u?.name);
          const bn = geoNorm(u?.bn_name);
          if (wanted === n || wanted === bn) return {union:u, upazila, district, division:div};
          if (!best && ((n && (n.includes(wanted) || wanted.includes(n))) || (bn && (bn.includes(wanted) || wanted.includes(bn))))) {
            best = {union:u, upazila, district, division:div};
          }
        }
      }
    }
  }
  return best;
}
// V208: Recover only verified administrative fields, without guessing from the
// applicant's permanent address. This runs for union, municipality and other offices.
function restoreVerifiedUpazilaDistrict(data){
  if(!data || typeof data!=='object') return data;
  const clean=v=>String(v??'').replace(/\s+/g,' ').trim();
  const norm=v=>clean(v).toLowerCase().replace(/[\s:à¦ƒ,./()\-]+/g,'');
  const rows=Array.isArray(data.allFields)?data.allFields:[];
  const get=(names)=>{
    const wanted=names.map(norm);
    const row=rows.find(r=>wanted.includes(norm(r?.englishLabel))||wanted.includes(norm(r?.label)));
    return row?clean(row.englishValue||row.value):'';
  };
  const up=get(['Upazila','à¦‰à¦ªà¦œà§‡à¦²à¦¾','Upazila/Thana','à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦¥à¦¾à¦¨à¦¾','Thana']);
  const district=get(['District','Zila','à¦œà§‡à¦²à¦¾']);
  const combined=get(['Upazila/Pouroshava/City Corporation, Zila','à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦ªà§Œà¦°à¦¸à¦­à¦¾/à¦¸à¦¿à¦Ÿà¦¿ à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨, à¦œà§‡à¦²à¦¾','Upazila/Pouroshava/Union','à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦ªà§Œà¦°à¦¸à¦­à¦¾/à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨']);
  const original=clean(data.upazilaPouroshavaUnion);
  const parts=[];
  for(const v of [original,combined,up,district]){
    if(v && !parts.some(x=>norm(x)===norm(v) || norm(x).includes(norm(v)))) parts.push(v);
  }
  if(parts.length) data.upazilaPouroshavaUnion=parts.join(', ');
  console.log('[MAKE VERIFIED GEO] office='+JSON.stringify(data.registrationOffice||'')+' upazilaDistrict='+JSON.stringify(data.upazilaPouroshavaUnion||'')+' rows='+rows.length);
  return data;
}

function extractGeoFromVerifyAddress(addressEn, addressBn){
  const sources = [String(addressEn || '').trim(), String(addressBn || '').trim()].filter(Boolean);
  for (const raw of sources) {
    const text = raw.replace(/\r/g, '').split(/\n+/).map(v => clean(v)).filter(Boolean).join(', ');
    const parts = text.split(',').map(v => clean(v)).filter(Boolean);
    if (!parts.length) continue;
    const unionIdx = parts.findIndex(v => /\bunion(?:\s+parishad)?\b/i.test(v) || /à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨/i.test(v));
    const pourIdx = parts.findIndex(v => /\bpou(?:ro|rash)shava\b/i.test(v) || /à¦ªà§Œà¦°à¦¸à¦­à¦¾/i.test(v));
    if (unionIdx >= 0 && parts[unionIdx + 1] && parts[unionIdx + 2]) {
      return { type:'union', localOffice:clean(parts[unionIdx]), upazila:clean(parts[unionIdx + 1]), district:clean(parts[unionIdx + 2]) };
    }
    if (pourIdx >= 0 && parts[pourIdx + 1] && parts[pourIdx + 2]) {
      return { type:'pourashava', localOffice:clean(parts[pourIdx]), upazila:clean(parts[pourIdx + 1]), district:clean(parts[pourIdx + 2]) };
    }
  }
  return null;
}

function extractGeoFromRegisteredOfficeLocation(locationText){
  const localClean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const raw = localClean(locationText).replace(/\r/g, ' ').replace(/\n+/g, ' ').trim();
  if (!raw) return null;
  const cleanLocation = raw
    .replace(/everify\.bdris\.gov\.bd\s+is\s+the\s+official.*$/i, '')
    .replace(/Back\s+to\s+Previous\s+Page.*$/i, '')
    .replace(/Â©\s*2026.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = cleanLocation.split(',').map(v => localClean(v).replace(/[.]+$/g, '').trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const cityIdx = parts.findIndex(v => /city\s+corporation|à¦¸à¦¿à¦Ÿà¦¿\s*à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨/i.test(v));
  if (cityIdx >= 0) {
    const district = parts[cityIdx + 1] || parts[parts.length - 1] || '';
    return { type:'city', localOffice:parts[0] || '', cityCorporation:parts[cityIdx], upazila:'', district };
  }
  if (parts.length >= 3) {
    return { type:'local', localOffice:parts[0], upazila:parts[1], district:parts[2] };
  }
  return { type:'local', localOffice:parts[0], upazila:'', district:parts[1] };
}

async function applyUnionGeoFallback(data){
  if (!data || typeof data !== 'object') return data;
  const office = geoClean(data.registrationOffice);
  const fields = Array.isArray(data.allFields) ? data.allFields : [];
  const isUnion = /union\s*(parishad)?|à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨/i.test(office) || fields.some(r => /union|à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨/i.test(`${r?.label||''} ${r?.englishLabel||''}`));
  if (!isUnion) return data;

  let unionName = '';
  const unionRow = fields.find(r => /^(union|à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨)$/i.test(geoClean(r?.englishLabel || r?.label)) || /^(à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨)$/i.test(geoClean(r?.label)));
  if (unionRow) unionName = geoClean(unionRow.englishValue || unionRow.value);
  if (!unionName) unionName = office;
  const hit = await resolveUnionGeo(unionName);
  if (!hit) return data;

  const upEn = geoClean(hit.upazila?.name);
  const distEn = geoClean(hit.district?.name);
  const current = geoClean(data.upazilaPouroshavaUnion);
  const currentNorm = geoNorm(current);
  const pieces = [];
  if (upEn && !currentNorm.includes(geoNorm(upEn))) pieces.push(upEn);
  if (distEn && !currentNorm.includes(geoNorm(distEn))) pieces.push(distEn);
  // Only fill what is missing. Never overwrite an already populated value.
  if (!current && (upEn || distEn)) data.upazilaPouroshavaUnion = [upEn, distEn].filter(Boolean).join(' ');
  else if (pieces.length) data.upazilaPouroshavaUnion = [current, ...pieces].filter(Boolean).join(' ').replace(/\s+/g,' ').trim();
  data.geoResolved = {source:'bangladesh-geo-json', union:geoClean(hit.union?.name || hit.union?.bn_name), upazila:upEn, district:distEn};
  return data;
}

app.post('/api/debug-geo', async (req, res) => {
    try {
        const d = req.body || {};
        const mark = (v) => {
            try { return JSON.stringify(v, null, 2); } catch (_) { return String(v); }
        };
        console.log('\n================ GEO DEBUG =================');
        console.log('[GEO][CLIENT] source:', d.source || 'unknown');
        console.log('[EVERIFY][LOCATION] Location Of the Registered Office:', d.registerOfficeLocation || 'EMPTY');
        console.log('[EVERIFY][LOCATION] Registration Office:', d.registrationOffice || 'EMPTY');
        console.log('[GEO][CLIENT] permanentAddressEn:', d.permanentAddressEn || 'EMPTY');
        console.log('[GEO][CLIENT] permanentAddressBn:', d.permanentAddressBn || 'EMPTY');
        console.log('[GEO][CLIENT] verifyGeo:', mark(d.verifyGeo || null));
        console.log('[GEO][CLIENT] resolved.upazilaPouroshavaUnion:', d.resolvedValue || 'EMPTY');
        console.log('[GEO][CLIENT] DOM field exists:', !!d.domFieldExists);
        console.log('[GEO][CLIENT] DOM value BEFORE:', d.domBefore || 'EMPTY');
        console.log('[GEO][CLIENT] DOM value AFTER :', d.domAfter || 'EMPTY');
        console.log('[GEO][CLIENT] matching allFields:', mark(d.matchingRows || []));
        if (!d.domFieldExists) console.log('[GEO][FAIL] HTML target #in_upazilaPouroshavaUnion à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤');
        else if (!d.resolvedValue) console.log('[GEO][FAIL] Backend response-à¦ upazilaPouroshavaUnion EMPTYà¥¤');
        else if (d.domAfter !== d.resolvedValue) console.log('[GEO][FAIL] Value response à¦¥à§‡à¦•à§‡ DOM-à¦ à¦¬à¦¸à§‡à¦¨à¦¿à¥¤');
        else console.log('[GEO][OK] District/Upazila value DOM-à¦ successfully à¦¬à¦¸à§‡à¦›à§‡à¥¤');
        console.log('=============== END GEO DEBUG ===============\n');
        res.json({ ok: true });
    } catch (err) {
        console.error('[GEO][DEBUG ERROR]', err.message);
        res.status(500).json({ ok: false, error: err.message });
    }
});


app.get('/api/health',(req,res)=>res.json({ok:true,service:'BDRIS AutoFill',time:Date.now()}));
app.get('/api/runtime/browser',(req,res)=>res.json({ok:true,cacheDir:process.env.PUPPETEER_CACHE_DIR,serviceDir:__dirname,node:process.version}));

// Public lightweight health-check endpoint for uptime monitoring.
// Kept outside authentication so monitoring services can reach it.
app.get('/ping',(req,res)=>res.status(200).send('Server is active'));

const PDF_IMAGE_DIR = path.join(__dirname, 'data', 'pdf-images');
const PDF_IMAGE_INDEX = path.join(PDF_IMAGE_DIR, 'library.json');
fs.mkdirSync(PDF_IMAGE_DIR, { recursive: true });

// V195: import the original standalone Make image registry without replacing user uploads.
const ORIGINAL_PDF_IMAGE_DIR = path.join(__dirname, 'original-office-images');
function restoreOriginalOfficeImages(){
  const sourceIndex=path.join(ORIGINAL_PDF_IMAGE_DIR,'library.json');
  if(!fs.existsSync(sourceIndex))return;
  try{
    const original=JSON.parse(fs.readFileSync(sourceIndex,'utf8'));
    const current=fs.existsSync(PDF_IMAGE_INDEX)?JSON.parse(fs.readFileSync(PDF_IMAGE_INDEX,'utf8')):{images:[]};
    if(!Array.isArray(current.images))current.images=[];
    let changed=false;
    for(const old of (Array.isArray(original.images)?original.images:[])){
      if(!old?.name || !old?.fileName)continue;
      const src=path.join(ORIGINAL_PDF_IMAGE_DIR,path.basename(old.fileName));
      const dest=path.join(PDF_IMAGE_DIR,path.basename(old.fileName));
      if(!fs.existsSync(src))continue;
      const existing=current.images.find(x=>x.id===old.id || String(x.name||'').trim().toLowerCase()===String(old.name).trim().toLowerCase());
      // Never overwrite an existing image; repair only empty/incomplete records.
      if(existing?.fileName && fs.existsSync(path.join(PDF_IMAGE_DIR,path.basename(existing.fileName))))continue;
      if(!fs.existsSync(dest))fs.copyFileSync(src,dest);
      if(existing){existing.fileName=path.basename(old.fileName);existing.mimeType=old.mimeType||'image/png';if(!existing.position&&old.position)existing.position=old.position;}
      else current.images.push({...old,fileName:path.basename(old.fileName)});
      changed=true;
    }
    if(changed){fs.writeFileSync(PDF_IMAGE_INDEX,JSON.stringify(current,null,2));console.log('[MAKE PDF IMAGE] restored original office image records into active library');}
  }catch(err){console.warn('[MAKE PDF IMAGE] original library restore failed:',err.message);}
}
restoreOriginalOfficeImages();

function loadPDFImageLibrary(){
  try { return JSON.parse(fs.readFileSync(PDF_IMAGE_INDEX,'utf8')); }
  catch(_){ return {images:[]}; }
}
function savePDFImageLibrary(store){ fs.writeFileSync(PDF_IMAGE_INDEX, JSON.stringify(store,null,2)); }
// Keep one consistent naming scheme for the PDF Image library.
function safeImageName(name){ return String(name||'').trim().replace(/[\\/:*?"<>|]/g,'_').replace(/\s+/g,' ').slice(0,120); }
// Keep one consistent naming scheme for the PDF Image library.
// Older uploads may still have names such as `zon-01`, `zon-2` or
// `à¦šà¦Ÿà§à¦Ÿà¦—à§à¦°à¦¾à¦® à¦¸à¦¿à¦Ÿà¦¿ zon-03`; migrate only the name, never the image file/id.
const PDF_IMAGE_NAME_MIGRATIONS = {
  'zon-01': 'à¦œà§à¦¨-à§¦à§§',
  'zon-1': 'à¦œà§à¦¨-à§¦à§§',
  'zon-2': 'à¦œà§à¦¨-à§¦à§¨',
  'zon-02': 'à¦œà§à¦¨-à§¦à§¨',
  'zon-03': 'à¦œà§à¦¨-à§¦à§©',
  'zon-3': 'à¦œà§à¦¨-à§¦à§©',
  'à¦šà¦Ÿà§à¦Ÿà¦—à§à¦°à¦¾à¦® à¦¸à¦¿à¦Ÿà¦¿ zon-03': 'à¦œà§à¦¨-à§¦à§©',
  'zon-04': 'à¦œà§à¦¨-à§¦à§ª',
  'zon-4': 'à¦œà§à¦¨-à§¦à§ª',
  'zon-05': 'à¦œà§à¦¨-à§¦à§«',
  'zon-5': 'à¦œà§à¦¨-à§¦à§«',
  'zon-06': 'à¦œà§à¦¨-à§¦à§¬',
  'zon-6': 'à¦œà§à¦¨-à§¦à§¬',
  'zon-07': 'à¦œà§à¦¨-à§¦à§­',
  'zon-7': 'à¦œà§à¦¨-à§¦à§­',
  'zon-08': 'à¦œà§à¦¨-à§¦à§®',
  'zon-8': 'à¦œà§à¦¨-à§¦à§®',
  'zon-09': 'à¦œà§à¦¨-à§¦à§¯',
  'zon-9': 'à¦œà§à¦¨-à§¦à§¯'
};
function safeImageName(name){
  const cleaned=String(name||'').trim().replace(/[\\/:*?"<>|]/g,'_').replace(/\s+/g,' ').slice(0,120);
  return PDF_IMAGE_NAME_MIGRATIONS[cleaned] || cleaned;
}
const DEFAULT_PDF_IMAGE_NAMES = ['à¦œà§à¦¨-à§¦à§§','à¦œà§à¦¨-à§¦à§¨','à¦œà§à¦¨-à§¦à§©','à¦œà§à¦¨-à§¦à§ª','à¦œà§à¦¨-à§¦à§«','à¦œà§à¦¨-à§¦à§¬','à¦œà§à¦¨-à§¦à§­','à¦œà§à¦¨-à§¦à§®','à¦œà§à¦¨-à§¦à§¯','à¦‰à¦¤à§à¦¤à¦°','union'];
let pdfImageStore = loadPDFImageLibrary();
if(!Array.isArray(pdfImageStore.images)) pdfImageStore={images:[]};
let migratedPDFImageNames=false;
for(const image of pdfImageStore.images){
  const oldName=String(image?.name||'').trim();
  const newName=PDF_IMAGE_NAME_MIGRATIONS[oldName];
  if(newName && !pdfImageStore.images.some(x=>x!==image && String(x?.name||'').trim()===newName)){
    image.name=newName;
    image.updatedAt=Date.now();
    migratedPDFImageNames=true;
  }
}
if(migratedPDFImageNames) savePDFImageLibrary(pdfImageStore);
let changedDefaultImages=false;
for(const name of DEFAULT_PDF_IMAGE_NAMES){
  if(!pdfImageStore.images.some(x=>x.name===name)){
    pdfImageStore.images.push({id:crypto.randomBytes(12).toString('hex'),name,fileName:'',mimeType:'',createdAt:Date.now(),updatedAt:Date.now()});
    changedDefaultImages=true;
  }
}
if(changedDefaultImages) savePDFImageLibrary(pdfImageStore);
function pdfImageMeta(x){ return {id:x.id,name:x.name,fileName:x.fileName||'',mimeType:x.mimeType||'',hasImage:!!x.fileName,position:x.position||{x:105,y:247,z:100,w:24,h:10},permanent:!!x.permanent,createdAt:x.createdAt,updatedAt:x.updatedAt}; }
function newToken(){return crypto.randomBytes(32).toString('hex');}
function authUser(req){const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');const session=authSessions.get(token);if(!session)return null;if(Date.now()-session.createdAt>7*24*60*60*1000){authSessions.delete(token);return null;}return session;}
app.post('/api/auth/login',(req,res)=>{
  const {username,password,accessToken,deviceId,userId,auth}=req.body||{};
  if(!username||!password||!deviceId) return res.status(400).json({ok:false,error:'Username, password à¦à¦¬à¦‚ device à¦¤à¦¥à§à¦¯ à¦ªà§à¦°à§Ÿà§‹à¦œà¦¨à¥¤'});
  let user=null;
  if(accessToken) user=authStore.users.find(u=>u.accessToken===accessToken);
  if(!user&&userId) user=authStore.users.find(u=>u.id===String(userId));
  if(!user&&auth){const r=openUserPayload(auth);if(r&&(!accessToken||r.accessToken===accessToken)&&(!userId||r.id===String(userId||r.id))&&r.username===username&&r.enabled!==false&&r.passwordHash===hashPassword(password)){user={...r,deviceId:'',lastLoginAt:null,balance:Number(r.balance)||0};const i=authStore.users.findIndex(u=>u.id===user.id);if(i>=0)authStore.users[i]=user;else authStore.users.push(user);saveAuthStore(authStore);}}
  if(!user) user=authStore.users.find(u=>u.username===username);
  if(!user||!user.enabled) return res.status(403).json({ok:false,error:'à¦à¦‡ User account à¦¸à¦•à§à¦°à¦¿à§Ÿ à¦¨à§‡à¦‡à¥¤'});
  if(user.username!==username||user.passwordHash!==hashPassword(password)) return res.status(401).json({ok:false,error:'Username à¦¬à¦¾ Password à¦­à§à¦²à¥¤'});
  if(user.deviceId&&user.deviceId!==deviceId) return res.status(403).json({ok:false,error:'à¦à¦‡ User account à¦…à¦¨à§à¦¯ à¦à¦•à¦Ÿà¦¿ device-à¦à¦° à¦¸à¦¾à¦¥à§‡ à¦¯à§à¦•à§à¦¤ à¦†à¦›à§‡à¥¤'});
  if(!user.deviceId) user.deviceId=deviceId;
  user.lastLoginAt=Date.now(); saveAuthStore(authStore);
  const token=newToken();
  authSessions.set(token,{kind:'user',userId:user.id,username:user.username,name:user.name||'',accessToken:user.accessToken,createdAt:Date.now()});
  res.json({ok:true,token,auth:sealUserPayload(user),balance:Number(user.balance)||0,user:{id:user.id,username:user.username,name:user.name||''}});
});
app.post('/api/auth/admin-login',(req,res)=>{const {username,password}=req.body||{};if(username!==authStore.admin.username||hashPassword(password||'')!==authStore.admin.passwordHash)return res.status(401).json({ok:false,error:'Admin username à¦¬à¦¾ password à¦­à§à¦²à¥¤'});const token=newToken();authSessions.set(token,{kind:'admin',username,createdAt:Date.now()});res.json({ok:true,token});});
function requireAuth(req,res,next){
  // LOCAL DIRECT MODE: never require a user account for the main local application.
  // Admin endpoints are still protected by requireAdmin.
  if (LOCAL_DIRECT_MODE) {
    req.auth={kind:'local',userId:'local',username:'local',name:'Local User',accessToken:'LOCAL',createdAt:Date.now()};
    return next();
  }
  const session=authUser(req);
  if(!session) return res.status(401).json({ok:false,error:'Login required.'});
  req.auth=session;
  next();
}
function requireAdmin(req,res,next){const session=authUser(req);if(!session||session.kind!=='admin')return res.status(403).json({ok:false,error:'Admin access required.'});req.auth=session;next();}
app.get('/api/auth/me',requireAuth,(req,res)=>res.json({ok:true,session:req.auth}));app.get('/api/balance',requireAuth,(req,res)=>res.json({ok:true,balance:0,charged:0,local:true}));
app.post('/api/balance/charge',requireAuth,(req,res)=>res.json({ok:true,balance:0,charged:0,local:true}));

app.get('/api/admin/users',requireAdmin,(req,res)=>res.json({ok:true,users:authStore.users.map(u=>{const {passwordHash,...safe}=u;safe.auth=sealUserPayload(u);return safe;})}));
app.post('/api/admin/users',requireAdmin,(req,res)=>{const {username,password,name=''}=req.body||{};if(!username||!password)return res.status(400).json({ok:false,error:'Username à¦à¦¬à¦‚ password à¦¦à¦¿à¦¨à¥¤'});if(authStore.users.some(u=>u.username===username))return res.status(409).json({ok:false,error:'Username already exists.'});const user={id:newToken().slice(0,16),username,name,passwordHash:hashPassword(password),accessToken:newToken(),enabled:true,deviceId:'',createdAt:Date.now(),lastLoginAt:null,balance:0};authStore.users.push(user);saveAuthStore(authStore);const {passwordHash,...safe}=user;res.json({ok:true,user:safe,link:`?access=${user.accessToken}&uid=${encodeURIComponent(user.id)}&auth=${encodeURIComponent(sealUserPayload(user))}`});});
app.patch('/api/admin/users/:id',requireAdmin,(req,res)=>{const user=authStore.users.find(u=>u.id===req.params.id);if(!user)return res.status(404).json({ok:false,error:'User not found.'});if(typeof req.body.enabled==='boolean')user.enabled=req.body.enabled;if(req.body.resetDevice)user.deviceId='';if(req.body.newPassword)user.passwordHash=hashPassword(req.body.newPassword);if(req.body.setBalance!==undefined){const n=Number(req.body.setBalance);if(!Number.isFinite(n)||n<0)return res.status(400).json({ok:false,error:'Invalid balance.'});user.balance=Math.round(n*100)/100;}if(req.body.addBalance!==undefined){const n=Number(req.body.addBalance);if(!Number.isFinite(n))return res.status(400).json({ok:false,error:'Invalid balance amount.'});user.balance=Math.round(((Number(user.balance)||0)+n)*100)/100;}saveAuthStore(authStore);const {passwordHash,...safe}=user;safe.auth=sealUserPayload(user);res.json({ok:true,user:safe});});
app.delete('/api/admin/users/:id',requireAdmin,(req,res)=>{const i=authStore.users.findIndex(u=>u.id===req.params.id);if(i<0)return res.status(404).json({ok:false,error:'User not found.'});authStore.users.splice(i,1);saveAuthStore(authStore);res.json({ok:true});});
app.use('/api',(req,res,next)=>{if(req.path.startsWith('/auth/'))return next();return requireAuth(req,res,next);});


/* =========================================================
   SHARED PDF IMAGE LIBRARY
========================================================= */
// V194: bridge used by integrated WhatsApp Make bot. Match only verified registrar office.
function normalizePDFOfficeName(value){
  let s = cleanEverifyText(value);
  s = s.replace(/[à§¦-à§¯]/g, d => 'à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'.indexOf(d)).toLowerCase();
  s = s.replace(/[â€â€‘â€’â€“â€”]/g, '-').replace(/à¦…à¦žà§à¦šà¦²/g, 'zone').replace(/à¦œà§‹à¦¨/g, 'zone');
  s = s.replace(/\bzon\b/g, 'zone');
  return s.replace(/[^a-z0-9\u0980-\u09ff]+/g, '');
}
function extractPDFOfficeZone(value){
  const s = cleanEverifyText(value).replace(/[à§¦-à§¯]/g, d => String('à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'.indexOf(d))).toLowerCase();
  const m = s.match(/(?:à¦…à¦žà§à¦šà¦²|à¦œà§‹à¦¨|zon|zone)\s*[-_/ ]*\s*(\d{1,2})/i);
  return m ? `zone-${Number(m[1])}` : '';
}

function matchVerifiedRegistrarImage(registeredOffice, images) {
  const raw=String(registeredOffice||'').normalize('NFKC').trim();
  const digits=x=>String(x).replace(/[à§¦-à§¯]/g,c=>String(c.charCodeAt(0)-0x09E6));
  const norm=x=>digits(String(x||'').normalize('NFKC')).toLowerCase().replace(/[â€“â€”_]/g,'-').replace(/\s+/g,' ').trim();
  const office=norm(raw);
  if(!office)return null;
  const available=(images||[]).filter(x=>x && x.fileName && fs.existsSync(path.join(PDF_IMAGE_DIR,x.fileName)));
  const exact=available.find(x=>norm(x.name)===office);
  if(exact)return exact;
  const officialNormalized=normalizePDFOfficeName(raw);
  const originalExact=available.find(x=>normalizePDFOfficeName(x.name)===officialNormalized);
  if(originalExact)return originalExact;
  const z=office.match(/(?:zone|zon|à¦œà§‹à¦¨|à¦œà§à¦¨)\s*[- ]*0?(\d{1,2})(?!\d)/i);
  if(z){
    const n=Number(z[1]);
    // Zone aliases are only used when the verified office identifies a city corporation.
    // Prevent choosing a different city's image with the same zone number.
    const city=/dhaka south|à¦¢à¦¾à¦•à¦¾ à¦¦à¦•à§à¦·à¦¿à¦£|dscc/i.test(raw)?'south':/dhaka north|à¦¢à¦¾à¦•à¦¾ à¦‰à¦¤à§à¦¤à¦°|dncc/i.test(raw)?'north':/chattogram|chittagong|à¦šà¦Ÿà§à¦Ÿà¦—à§à¦°à¦¾à¦®/i.test(raw)?'ctg':'';
    const candidates=available.filter(x=>{
      const name=norm(x.name);
      const m=name.match(/(?:zone|zon|à¦œà§‹à¦¨|à¦œà§à¦¨)\s*[- ]*0?(\d{1,2})(?!\d)/i);
      if(!m || Number(m[1])!==n)return false;
      if(city==='south' && /north|à¦‰à¦¤à§à¦¤à¦°|chattogram|chittagong|à¦šà¦Ÿà§à¦Ÿà¦—à§à¦°à¦¾à¦®/i.test(name))return false;
      if(city==='north' && /south|à¦¦à¦•à§à¦·à¦¿à¦£|chattogram|chittagong|à¦šà¦Ÿà§à¦Ÿà¦—à§à¦°à¦¾à¦®/i.test(name))return false;
      if(city==='ctg' && /dhaka|à¦¢à¦¾à¦•à¦¾/i.test(name))return false;
      return true;
    });
    if(candidates.length===1)return candidates[0];
  }
  return null;
}
app.get('/api/bot/pdf-image-match',(req,res)=>{
  res.set('Cache-Control','no-store');
  const registeredOffice=String(req.query.registeredOffice||'').trim();
  if(!registeredOffice)return res.status(400).json({ok:false,error:'registeredOffice required'});
  const image=matchVerifiedRegistrarImage(registeredOffice,loadPDFImageLibrary().images);
  return res.json({ok:true,matched:!!image,image:image?pdfImageMeta(image):null,registeredOffice});
});

app.get('/api/pdf-images', (req,res)=>{
  res.set('Cache-Control','no-store');
  const store=loadPDFImageLibrary();
  res.json({ok:true,images:(store.images||[]).map(pdfImageMeta)});
});

app.post('/api/pdf-images', (req,res)=>{
  const {name,dataUrl}=req.body||{};
  const cleanName=safeImageName(name);
  if(!cleanName) return res.status(400).json({ok:false,error:'Image-à¦à¦° à¦¨à¦¾à¦® à¦¦à¦¿à¦¨à¥¤'});
  let store=loadPDFImageLibrary();
  const requestedId = String(req.body?.id || '').trim();
  let image = requestedId ? store.images.find(x=>x.id===requestedId) : null;
  if(!image) image=store.images.find(x=>x.name===cleanName);
  if(!image){
    image={id:crypto.randomBytes(12).toString('hex'),name:cleanName,fileName:'',mimeType:'',createdAt:Date.now(),updatedAt:Date.now()};
    store.images.push(image);
  }
  if(!dataUrl){ savePDFImageLibrary(store); return res.json({ok:true,image:pdfImageMeta(image),needsUpload:!image.fileName}); }
  const match=String(dataUrl).match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if(!match) return res.status(400).json({ok:false,error:'à¦¶à§à¦§à§ PNG, JPG/JPEG à¦…à¦¥à¦¬à¦¾ WEBP image upload à¦•à¦°à¦¾ à¦¯à¦¾à¦¬à§‡à¥¤'});
  const mime=match[1].toLowerCase()==='image/jpg'?'image/jpeg':match[1].toLowerCase();
  const buffer=Buffer.from(match[2],'base64');
  if(!buffer.length || buffer.length>12*1024*1024) return res.status(400).json({ok:false,error:'Image à¦¸à¦°à§à¦¬à§‹à¦šà§à¦š 12 MB à¦¹à¦¤à§‡ à¦ªà¦¾à¦°à¦¬à§‡à¥¤'});
  const ext=mime==='image/png'?'png':mime==='image/webp'?'webp':'jpg';
  const fileName=image.id+'.'+ext;
  for(const ext2 of ['png','jpg','webp']){ const old=path.join(PDF_IMAGE_DIR,image.id+'.'+ext2); if(old!==path.join(PDF_IMAGE_DIR,fileName)) try{fs.unlinkSync(old)}catch(_){} }
  fs.writeFileSync(path.join(PDF_IMAGE_DIR,fileName),buffer);
  image.fileName=fileName; image.mimeType=mime; image.updatedAt=Date.now();
  savePDFImageLibrary(store);
  res.json({ok:true,image:pdfImageMeta(image)});
});

app.patch('/api/pdf-images/:id', (req,res)=>{
  const requested=safeImageName(req.body?.name);
  if(!requested) return res.status(400).json({ok:false,error:'à¦¨à¦¤à§à¦¨ Image-à¦à¦° à¦¨à¦¾à¦® à¦¦à¦¿à¦¨à¥¤'});
  let store=loadPDFImageLibrary();
  const image=store.images.find(x=>x.id===req.params.id);
  if(!image) return res.status(404).json({ok:false,error:'Image à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤'});
  const duplicate=store.images.find(x=>x.name===requested && x.id!==image.id);
  if(duplicate) return res.status(409).json({ok:false,error:'à¦à¦‡ à¦¨à¦¾à¦®à§‡ à¦†à¦°à§‡à¦•à¦Ÿà¦¿ Image à¦†à¦—à§‡ à¦¥à§‡à¦•à§‡à¦‡ à¦†à¦›à§‡à¥¤'});
  image.name=requested; image.updatedAt=Date.now();
  savePDFImageLibrary(store);
  res.json({ok:true,image:pdfImageMeta(image)});
});

// V196: permanent office slots. These names survive image delete/replace and server restarts.
const PERMANENT_OFFICE_IMAGE_NAMES = [
  'Zone - 01, Dhaka South City Corporation',
  'Zone - 02, Dhaka South City Corporation',
  'Zone - 03, Dhaka South City Corporation',
  'Zone - 06, Dhaka South City Corporation',
  'Zone - 07, Dhaka South City Corporation',
  'Zone - 08, Dhaka South City Corporation',
  'Zone - 09, Dhaka South City Corporation',
  'Zone - 10, Dhaka South City Corporation',
  'Zone-10, Dhaka North City Corporation',
  'Ward-31, Chattogram City Corporation',
  'Ward-06 Chattogram City Corporation'
];
function ensurePermanentOfficeImageSlots(){
  const store=loadPDFImageLibrary(); let changed=false;
  for(const name of PERMANENT_OFFICE_IMAGE_NAMES){
    if(!(store.images||[]).some(x=>String(x.name||'').trim().toLowerCase()===name.toLowerCase())){
      store.images.push({id:crypto.randomBytes(12).toString('hex'),name,fileName:'',mimeType:'',createdAt:Date.now(),updatedAt:Date.now(),permanent:true}); changed=true;
    }
  }
  for(const x of store.images||[]){
    if(PERMANENT_OFFICE_IMAGE_NAMES.some(n=>n.toLowerCase()===String(x.name||'').trim().toLowerCase()) && x.permanent!==true){x.permanent=true;changed=true;}
  }
  if(changed)savePDFImageLibrary(store);
}
ensurePermanentOfficeImageSlots();

// Delete only the uploaded binary; keep permanent office slot so it can be replaced later.
app.delete('/api/pdf-images/:id', (req,res)=>{
  const store=loadPDFImageLibrary();
  const image=(store.images||[]).find(x=>x.id===req.params.id);
  if(!image)return res.status(404).json({ok:false,error:'Image à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤'});
  if(image.fileName){try{fs.unlinkSync(path.join(PDF_IMAGE_DIR,image.fileName));}catch(_){} }
  image.fileName=''; image.mimeType=''; image.updatedAt=Date.now();
  if(!image.permanent){ store.images=store.images.filter(x=>x.id!==image.id); }
  savePDFImageLibrary(store);
  res.json({ok:true,deleted:true,slotKept:!!image.permanent,image:image.permanent?pdfImageMeta(image):null});
});


// V197: local position editor + portable permanent image-library ZIP backup.
app.patch('/api/pdf-images/:id/position',(req,res)=>{
  const store=loadPDFImageLibrary();
  const image=(store.images||[]).find(x=>x.id===req.params.id);
  if(!image)return res.status(404).json({ok:false,error:'Image à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤'});
  const old=image.position||{};
  const n=(key,def)=>{const v=Number(req.body?.[key]);return Number.isFinite(v)?v:(Number(old[key])||def);};
  image.position={x:n('x',105),y:n('y',247),z:n('z',100),w:n('w',24),h:n('h',10)};
  image.updatedAt=Date.now(); savePDFImageLibrary(store);
  res.json({ok:true,image:pdfImageMeta(image)});
});
// V199 compatibility alias for older clients/proxies that do not preserve PATCH.
app.post('/api/pdf-images/:id/position',(req,res)=>{
  const store=loadPDFImageLibrary();
  const image=(store.images||[]).find(x=>x.id===req.params.id);
  if(!image)return res.status(404).json({ok:false,error:'Image à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤'});
  const old=image.position||{};
  const n=(key,def)=>{const v=Number(req.body?.[key]);return Number.isFinite(v)?v:(Number(old[key])||def);};
  image.position={x:n('x',105),y:n('y',247),z:n('z',100),w:n('w',24),h:n('h',10)};
  image.updatedAt=Date.now(); savePDFImageLibrary(store);
  return res.json({ok:true,image:pdfImageMeta(image)});
});

function crc32(buf){let c=0xffffffff;for(const b of buf){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
function makeStoreZip(files){
  const locals=[],centrals=[];let off=0;
  for(const f of files){const name=Buffer.from(f.name.replace(/\\/g,'/'));const data=Buffer.isBuffer(f.data)?f.data:Buffer.from(f.data);const crc=crc32(data);
    const lh=Buffer.alloc(30);lh.writeUInt32LE(0x04034b50,0);lh.writeUInt16LE(20,4);lh.writeUInt16LE(0,6);lh.writeUInt16LE(0,8);lh.writeUInt32LE(crc,14);lh.writeUInt32LE(data.length,18);lh.writeUInt32LE(data.length,22);lh.writeUInt16LE(name.length,26);
    locals.push(lh,name,data);
    const ch=Buffer.alloc(46);ch.writeUInt32LE(0x02014b50,0);ch.writeUInt16LE(20,4);ch.writeUInt16LE(20,6);ch.writeUInt32LE(crc,16);ch.writeUInt32LE(data.length,20);ch.writeUInt32LE(data.length,24);ch.writeUInt16LE(name.length,28);ch.writeUInt32LE(off,42);centrals.push(ch,name);off+=lh.length+name.length+data.length;
  }
  const central=Buffer.concat(centrals),local=Buffer.concat(locals),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(local.length,16);return Buffer.concat([local,central,end]);
}
function sendPermanentPDFImageZip(req,res){
  const store=loadPDFImageLibrary();
  const files=[{name:'pdf-images/library.json',data:Buffer.from(JSON.stringify(store,null,2))}];
  for(const x of store.images||[]){
    if(!x.fileName)continue;
    const fileName=path.basename(x.fileName), fp=path.join(PDF_IMAGE_DIR,fileName);
    if(fs.existsSync(fp))files.push({name:'pdf-images/'+fileName,data:fs.readFileSync(fp)});
  }
  const zip=makeStoreZip(files);
  res.set({'Content-Type':'application/zip','Content-Disposition':'attachment; filename="MAKE-Permanent-Office-Images.zip"','Content-Length':String(zip.length)}).send(zip);
}
// Keep both URLs: the old Make UI already calls /api/pdf-images/export.
app.get('/api/pdf-images/export',sendPermanentPDFImageZip);
app.get('/api/pdf-images/export.zip',sendPermanentPDFImageZip);

app.get('/image-library',(req,res)=>res.sendFile(path.join(__dirname,'image-library.html')));


app.get('/api/pdf-images/:id', (req,res)=>{
  res.set('Cache-Control','no-store');
  const store=loadPDFImageLibrary();
  const image=(store.images||[]).find(x=>x.id===req.params.id);
  if(!image) return res.status(404).json({ok:false,error:'Image à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤'});
  if(!image.fileName) return res.status(404).json({ok:false,error:'à¦à¦‡ à¦¨à¦¾à¦®à§‡à¦° à¦œà¦¨à§à¦¯ à¦à¦–à¦¨à§‹ Image upload à¦•à¦°à¦¾ à¦¹à§Ÿà¦¨à¦¿à¥¤'});
  const filePath=path.join(PDF_IMAGE_DIR,image.fileName);
  if(!fs.existsSync(filePath)) return res.status(404).json({ok:false,error:'Image file à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤'});
  if(String(req.query.raw||'')==='1') return res.type(image.mimeType||'image/jpeg').sendFile(filePath);
  const data=fs.readFileSync(filePath).toString('base64');
  res.json({ok:true,id:image.id,name:image.name,updatedAt:image.updatedAt,mimeType:image.mimeType||'image/jpeg',dataUrl:`data:${image.mimeType||'image/jpeg'};base64,${data}`});
});

const browserLaunchOptions = {
    headless: true,
    args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage'
    ]
};

// Puppeteer 25 may expose executablePath() as a Promise in some environments.
// Resolve it before passing it to launch(), otherwise Chromium receives
// "[object Promise]" as the executable path.
async function launchBrowser() {
    const cacheDir = path.join(__dirname, '.cache', 'puppeteer');
    process.env.PUPPETEER_CACHE_DIR = cacheDir;
    const candidates = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        process.env.CHROME_PATH,
        process.env.CHROMIUM_PATH,
        process.platform === 'win32' ? path.join(process.env.PROGRAMFILES || 'C:\\Program Files','Google','Chrome','Application','chrome.exe') : null,
        process.platform === 'win32' ? path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)','Google','Chrome','Application','chrome.exe') : null,
        '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'
    ].filter(Boolean);
    let executablePath = candidates.find(p => typeof p === 'string' && fs.existsSync(p)) || null;
    if (!executablePath) {
        try {
            const resolved = await puppeteer.executablePath();
            if (typeof resolved === 'string' && resolved && fs.existsSync(resolved)) executablePath = resolved;
        } catch (_) {}
    }
    const options = { ...browserLaunchOptions };
    if (executablePath) options.executablePath = executablePath;
    try {
        return await puppeteer.launch(options);
    } catch (firstError) {
        if (executablePath) {
            try { return await puppeteer.launch({ ...browserLaunchOptions }); } catch (_) {}
        }
        throw new Error('Chrome/Chromium could not be started. Install Chrome or run `npx puppeteer browsers install chrome`. Original error: ' + (firstError?.message || firstError));
    }
}

async function findFirst(page, selectors, timeout = 10000) {
    // Check all candidate selectors in one browser-side poll instead of waiting
    // sequentially for every selector. This avoids several 5-10s waits when BDRIS
    // changes an element id/name.
    try {
        const found = await page.waitForFunction((sels) => {
            for (const selector of sels) {
                try {
                    const el = document.querySelector(selector);
                    if (el) return selector;
                } catch (_) {}
            }
            return false;
        }, { timeout, polling: 100 }, selectors);
        const selector = await found.jsonValue();
        if (!selector) return null;
        const element = await page.$(selector);
        return element ? { element, selector } : null;
    } catch (err) {
        // A navigation can detach the execution context during selector polling.
        // Do not return a misleading "captcha input missing" when the frame changed.
        if (/detached Frame|Execution context was destroyed|Cannot find context/i.test(String(err?.message || err))) {
            throw new Error('BDRIS à¦ªà§‡à¦œ à¦¯à¦¾à¦šà¦¾à¦‡ à¦šà¦²à¦¾à¦•à¦¾à¦²à§‡ à¦ªà¦°à¦¿à¦¬à¦°à§à¦¤à¦¿à¦¤ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦¨à¦¤à§à¦¨ CAPTCHA session à¦¨à¦¿à§Ÿà§‡ à¦ªà§à¦¨à¦°à¦¾à§Ÿ à¦šà§‡à¦·à§à¦Ÿà¦¾ à¦•à¦°à§à¦¨à¥¤');
        }
        return null;
    }
}

// Use one warm Chromium process for both BDRIS lookup and PDF rendering.
// Starting two separate Chrome processes on Render Free wastes memory and makes
// the first Certificate Preview unnecessarily slow.
let sharedBrowser = null;
let sharedBrowserPromise = null;
async function getSharedBrowser() {
    if (sharedBrowser) {
        try { if (sharedBrowser.connected) return sharedBrowser; } catch (_) {}
        sharedBrowser = null;
    }
    if (sharedBrowserPromise) return sharedBrowserPromise;
    sharedBrowserPromise = (async()=>{
        try {
            sharedBrowser = await launchBrowser();
            return sharedBrowser;
        } finally {
            sharedBrowserPromise = null;
        }
    })();
    return sharedBrowserPromise;
}
async function getSharedPDFBrowser() { return getSharedBrowser(); }
async function getSharedBDRISBrowser() { return getSharedBrowser(); }

async function setInputValue(element, value) {
    await element.evaluate((input, nextValue) => {
        const descriptor =
            Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                'value'
            );

        if (descriptor && descriptor.set) {
            descriptor.set.call(input, nextValue);
        } else {
            input.value = nextValue;
        }

        input.dispatchEvent(
            new Event('input', { bubbles: true })
        );

        input.dispatchEvent(
            new Event('change', { bubbles: true })
        );
    }, value);
}


/* =========================================================
   PDF GENERATE
========================================================= */



app.post('/api/m/session-brn', (req, res) => {
    const { sessionId, brn, chatJid } = req.body || {};
    console.log('[M_SERVER] session-brn', JSON.stringify({ sessionId, brn, chatJid }));
    return res.json({ ok: true, sessionId: sessionId || '', brn: String(brn || '') });
  });

  app.post('/api/m/build-real-html', async (req, res) => {
    const body = req.body || {};
    const formData = body.formData && typeof body.formData === 'object' ? body.formData : {};
    const rawParsed = body.parsedData && typeof body.parsedData === 'object' ? body.parsedData : {};
    const parsed = Object.assign({}, formData, rawParsed);
    const hasValue = value => {
      if (value === undefined || value === null) return false;
      if (typeof value === 'string') return value.trim() !== '';
      if (typeof value === 'object') return Array.isArray(value) ? value.length > 0 : Object.keys(value).length > 0;
      return true;
    };
    const valueType = value => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
    const receivedKeyTypes = Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, valueType(value)]));
    const receivedKeys = [];
    for (const [key, value] of Object.entries(parsed)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [childKey, childValue] of Object.entries(value)) {
          if (hasValue(childValue)) receivedKeys.push(key + '.' + childKey);
        }
      } else if (hasValue(value)) {
        receivedKeys.push(key);
      }
    }
    console.log('[M_SERVER] build-real-html payload shape', JSON.stringify({
      sessionId: body.sessionId || '',
      sentKeysCount: Array.isArray(body.sentKeys) ? body.sentKeys.length : 0,
      receivedKeysCount: receivedKeys.length,
      receivedKeys,
      receivedKeyTypes,
      nestedKeyTypes: Object.fromEntries(Object.entries(parsed)
        .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value))
        .map(([key, value]) => [key, Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [childKey, valueType(childValue)]))]))
    }));
    const brn = String(body.brn || parsed.brn || parsed.birthRegistrationNumber || '').trim();
    const dob = String(body.dob || parsed.dob || parsed.dateOfBirth || parsed.person?.birthDate || parsed.person?.dob || '').trim();
    const manualAddress = body.manualAddress && typeof body.manualAddress === 'object'
      ? body.manualAddress
      : null;
    const addressBn = String(manualAddress ? (manualAddress.bn ?? '') : (body.addressBn ?? (typeof parsed.addressBn === 'string' ? parsed.addressBn : ''))).trim();
    const addressEn = String(manualAddress ? (manualAddress.en ?? '') : (body.addressEn ?? (typeof parsed.addressEn === 'string' ? parsed.addressEn : ''))).trim();
    const useManualAddress = Boolean(manualAddress);
    let browser, page;
    try {
      browser = await getSharedPDFBrowser();
      page = await browser.newPage();
      let capturedHtml = '';
      await page.setRequestInterception(true);
      page.on('request', (reqObj) => {
        if (reqObj.url().includes('/api/generate-pdf')) {
          try { const p = JSON.parse(reqObj.postData() || '{}'); if (p.html) capturedHtml = p.html; } catch (_) {}
          return reqObj.respond({ status: 200, contentType: 'application/pdf', body: Buffer.from('%PDF-1.4\n%%EOF') });
        }
        return reqObj.continue();
      });
      const portNum = process.env.PORT || 3000;
      await page.goto('http' + '://' + ['127','0','0','1'].join('.') + ':' + portNum + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForFunction(() => typeof window.generatePDF === 'function', { timeout: 20000 });
      const evalRes = await page.evaluate(async (d) => {
        const p = d.parsed || {};
        if (d.useManualAddress) window.__mPreserveManualAddressOrder = true;
        const setVal = (id, value) => {
          if (value === undefined || value === null || String(value).trim() === '') return false;
          const el = document.getElementById(id);
          if (!el) return false;
          el.value = String(value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        };
        const mappingErrors = [];
        if (typeof mapReactDataToMake !== 'function' || (!d.useManualAddress && typeof mapMakeAddressToPdf !== 'function')) {
          return { error: 'Make format mapping functions are unavailable on the preview page.' };
        }
        try { await loadMakeDistrictIndex(); } catch (error) { mappingErrors.push('district-index: ' + String(error?.message || error)); }
        try { await loadMakeAddressIndex(); } catch (error) { mappingErrors.push('address-index: ' + String(error?.message || error)); }

        const person = p.person || {};
        const father = p.father || p.parents?.father || {};
        const mother = p.mother || p.parents?.mother || {};
        const firstValue = (...values) => values.find(value => value !== undefined && value !== null && String(value).trim() !== '') || '';
        const fatherNameBn = firstValue(father.nameBn, p.fatherBn, p.fatherNameBn, p.father_name_bn, p['father.nameBn'], p.in_fatherBn, p.formData?.in_fatherBn, p.formData?.fatherBn);
        const fatherNameEn = firstValue(father.nameEn, p.fatherEn, p.fatherNameEn, p.father_name_en, p['father.nameEn'], p.in_fatherEn, p.formData?.in_fatherEn, p.formData?.fatherEn);
        const formatData = {
          ...p,
          person: {
            ...person,
            nameBn: person.nameBn || p.nameBn || p.fullNameBn,
            nameEn: person.nameEn || p.nameEn || p.fullNameEn || p.name,
            birthDate: person.birthDate || person.dob || p.dob || p.dateOfBirth,
            gender: person.gender || p.sex || p.gender
          },
          father: {
            ...father,
            nameBn: fatherNameBn,
            nameEn: fatherNameEn
          },
          mother: {
            ...mother,
            nameBn: mother.nameBn || p.motherBn,
            nameEn: mother.nameEn || p.motherEn
          },
          birthPlace: p.birthPlace || {
            district: p.pobBn || p.placeOfBirthBn,
            districtEn: p.pobEn || p.placeOfBirthEn
          }
        };
        if (!d.useManualAddress) mapMakeAddressToPdf(formatData, d.sourceFormatText || '');
        const mapping = mapReactDataToMake(formatData);

        const optionalMappings = [
          ['in_regDate', p.regDate || p.dateOfRegistration],
          ['in_issuanceDate', p.issuanceDate || p.dateOfIssuance],
          ['in_registrationOffice', p.registrationOffice || p.regOffice || p.registerOfficeLocation || p.in_registrationOffice || p.formData?.in_registrationOffice],
          ['in_upazilaPouroshavaUnion', p.upazilaPouroshavaUnion || p.localOffice || p.in_upazilaPouroshavaUnion || p.formData?.in_upazilaPouroshavaUnion]
        ];
        for (const [id, value] of optionalMappings) setVal(id, value);
        const fieldIds = typeof PDF_FIELD_IDS !== 'undefined' ? PDF_FIELD_IDS : [];
        for (const id of fieldIds) setVal(id, p[id]);
        const brnInput = document.getElementById('in_brn');
        if (brnInput && d.brn) brnInput.value = String(d.brn);
        try {
          await loadPDFImageLibrary();
          const response = await fetch('/api/m/brn-office-lookup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ brn: d.brn }),
            cache: 'no-store'
          });
          const office = await response.json().catch(() => ({}));
          if (response.ok && office.ok) {
            setVal('in_registrationOffice', office.registrarOffice || '');
            const localArea = office.localAreaLabel ||
              [office.union || office.cityCorporation, office.upazila, office.district].filter(Boolean).join(', ');
            setVal('in_upazilaPouroshavaUnion', localArea);
            const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            const images = typeof pdfImageLibrary !== 'undefined' ? pdfImageLibrary : [];
            const wanted = normalize(office.registrarOffice);
            let image = images.find(item => item.hasImage && normalize(item.name) === wanted);
            if (!image && office.imagePath) {
              const fileName = office.imagePath.split('/').pop().toLowerCase();
              image = images.find(item => item.hasImage && String(item.fileName || '').toLowerCase() === fileName);
            }
            if (image && typeof selectPDFImage === 'function') await selectPDFImage(image);
            if (office.imageWarning) mappingErrors.push('BRN office/image: ' + office.imageWarning);
          } else {
            const reason = String(office.error || ('HTTP ' + response.status));
            mappingErrors.push('BRN office/Geo match: ' + reason);
          }
        } catch (error) {
          mappingErrors.push('BRN office/image: ' + String(error?.message || error));
        }
        if (typeof formatDateDDMMYYYY !== 'function') throw new Error('Preview DOB formatter is unavailable.');
        const dobDigits = '০১২৩৪৫৬৭৮৯';
        const normalizedDob = formatDateDDMMYYYY(String(d.dob || '').replace(/[০-৯]/g, digit => String(dobDigits.indexOf(digit))));
        setVal('in_dob', normalizedDob);
        setVal('in_birthDate', normalizedDob);
        setVal('in_addrBn', d.addressBn);
        setVal('in_addrEn', d.addressEn);
        const manualAddressApplied = d.useManualAddress &&
          Boolean(String(d.addressBn || '').trim() && String(d.addressEn || '').trim()) &&
          document.getElementById('in_addrBn')?.value === d.addressBn &&
          document.getElementById('in_addrEn')?.value === d.addressEn;
        if (d.useManualAddress && !manualAddressApplied) {
          const missingDetails = [
            ...(!document.getElementById('in_addrBn') || document.getElementById('in_addrBn').value !== d.addressBn
              ? [{ id: 'in_addrBn', source: 'manualAddress.bn', reason: 'manual address was not applied' }]
              : []),
            ...(!document.getElementById('in_addrEn') || document.getElementById('in_addrEn').value !== d.addressEn
              ? [{ id: 'in_addrEn', source: 'manualAddress.en', reason: 'manual address was not applied' }]
              : [])
          ];
          const fields = (typeof PDF_FIELD_IDS !== 'undefined' ? PDF_FIELD_IDS : []).map(id => ({
            id,
            exists: Boolean(document.getElementById(id)),
            value: String(document.getElementById(id)?.value || '').trim()
          }));
          const populatedKeys = fields.filter(field => field.value).map(field => field.id);
          return {
            error: 'The /m user-supplied address could not be applied to both Preview fields.',
            missingDetails,
            fields: fields.length,
            populatedKeys,
            populatedFieldCount: populatedKeys.length,
            mappingErrors
          };
        }

        const required = [
          { id: 'in_brn', source: 'brn' },
          { id: 'in_nameBn', source: 'person.firstNameBn/person.lastNameBn or nameBn' },
          { id: 'in_nameEn', source: 'person.firstNameEn/person.lastNameEn or nameEn' },
          { id: 'in_dob', source: 'person.birthDate or dob' },
          { id: 'in_fatherBn', source: 'father.nameBn or fatherBn' },
          { id: 'in_fatherEn', source: 'father.nameEn or fatherEn' },
          { id: 'in_motherBn', source: 'mother.nameBn or motherBn' },
          { id: 'in_motherEn', source: 'mother.nameEn or motherEn' },
          { id: 'in_pobBn', source: 'birthPlace/addressCandidates' },
          { id: 'in_pobEn', source: 'birthPlace/addressCandidates' },
          { id: 'in_addrBn', source: 'addressBn' },
          { id: 'in_addrEn', source: 'addressEn' }
        ];
        const fields = fieldIds.map(id => {
          const el = document.getElementById(id);
          return { id, exists: Boolean(el), value: String(el?.value || '').trim() };
        });
        const byId = new Map(fields.map(field => [field.id, field]));
        const missingDetails = required
          .filter(field => !byId.get(field.id)?.value)
          .map(field => ({ ...field, reason: 'mapped form field is empty' }));
        if (mapping?.placeCount !== 1) {
          const field = required.find(item => item.id === 'in_pobBn');
          if (field && !missingDetails.some(item => item.id === field.id)) {
            missingDetails.push({
              ...field,
              reason: mapping?.placeCount > 1 ? 'multiple birthplace candidates require a selection' : 'no birthplace candidate was parsed'
            });
          }
        }
        const missingDomFields = fields.filter(field => !field.exists).map(field => field.id);
        const populatedKeys = fields.filter(field => field.value).map(field => field.id);
        if (missingDomFields.length) {
          return { error: 'Preview page is missing expected PDF field IDs.', missingDomFields, fields: fields.length, populatedKeys, populatedFieldCount: populatedKeys.length, manualAddressApplied: Boolean(manualAddressApplied), mappingErrors };
        }
        if (missingDetails.length) {
          return { error: 'Required values did not map into the Make preview form.', missingDetails, fields: fields.length, populatedKeys, populatedFieldCount: populatedKeys.length, manualAddressApplied: Boolean(manualAddressApplied), mappingErrors };
        }
        const officeGeoError = mappingErrors.find(message => message.startsWith('BRN office/Geo match:'));
        const manualRegistrationOffice = String(
          document.getElementById('in_registrationOffice')?.value ||
          p.registrationOffice || p.regOffice || p.registerOfficeLocation ||
          p.in_registrationOffice || p.formData?.in_registrationOffice || ''
        ).trim();
        if (officeGeoError && !manualRegistrationOffice) {
          return {
            error: 'BRN office could not be confirmed against the Geo database. Review link-এ Registration Office পূরণ করুন।',
            code: 'BRN_OFFICE_REVIEW_REQUIRED',
            missingDetails: [{ id:'in_registrationOffice', source:'Manual correction required', reason:officeGeoError }],
            fields: fields.length,
            populatedKeys,
            populatedFieldCount: populatedKeys.length,
            manualAddressApplied: Boolean(manualAddressApplied),
            mappingErrors
          };
        }
        if (officeGeoError && manualRegistrationOffice) {
          // A human-entered office in the Review form is an explicit correction.
          // Keep the Geo mismatch as a warning, but do not block preview generation.
          mappingErrors.splice(mappingErrors.indexOf(officeGeoError), 1);
          console.warn('[M REVIEW] Geo office mismatch accepted with explicit user correction:', manualRegistrationOffice);
        }
        await window.generatePDF({ saveHistory: false, showPreviewEarly: false });
        return {
          iframeHtml: (document.getElementById('certIframe')?.srcdoc) || '',
          fields: fields.length,
          populatedKeys,
          populatedFieldCount: populatedKeys.length,
          requiredValues: required.map(field => {
            let value = byId.get(field.id)?.value || '';
            if (field.id === 'in_addrBn') value = formatCertificateAddress(value, 'bn');
            if (field.id === 'in_addrEn') value = formatCertificateAddress(value, 'en');
            return { id: field.id, value };
          }),
          manualAddressApplied: Boolean(manualAddressApplied),
          mappingErrors
        };
      }, { brn, dob, addressBn, addressEn, useManualAddress, sourceFormatText: String(body.sourceFormatText || ''), parsed });
      const populatedKeys = (evalRes && evalRes.populatedKeys) || [];
      const fieldCount = Number(evalRes && evalRes.fields) || 0;
      const populatedFieldCount = Number(evalRes && evalRes.populatedFieldCount) || 0;
      const missingDetails = Array.isArray(evalRes && evalRes.missingDetails) ? evalRes.missingDetails : [];
      const missingDomFields = Array.isArray(evalRes && evalRes.missingDomFields) ? evalRes.missingDomFields : [];
      if (evalRes && evalRes.error) {
        await page.close().catch(() => {});
        const missingFields = [...new Set([...missingDetails.map(field => field.id), ...missingDomFields])];
        console.error('[M_SERVER] build-real-html field mapping failed', JSON.stringify({ sessionId: body.sessionId || '', fieldCount, populatedFieldCount, populatedKeys, missingDetails, missingDomFields, mappingErrors: evalRes.mappingErrors || [] }));
        return res.status(422).json({
          ok: false,
          code: 'REAL_PREVIEW_FIELDS_MISSING',
          error: evalRes.error,
          fieldCount,
          populatedFieldCount,
          populatedKeys,
          manualAddressApplied: Boolean(evalRes.manualAddressApplied),
          missingFields,
          missingDetails,
          mappingErrors: evalRes.mappingErrors || []
        });
      }
      const iframeHtml = (evalRes && evalRes.iframeHtml) || '';
      const html = String(capturedHtml || iframeHtml || '').trim();
      if (!html) {
        await page.close().catch(() => {});
        return res.status(422).json({ ok: false, code: 'REAL_PREVIEW_HTML_EMPTY', fieldCount, populatedFieldCount, populatedKeys, manualAddressApplied: Boolean(evalRes.manualAddressApplied), error: 'generatePDF() থেকে আসল HTML পাওয়া যায়নি।' });
      }
      const htmlCheck = await page.evaluate(({ sourceHtml, expectedAddressBn, expectedAddressEn }) => {
        const parsedHtml = new DOMParser().parseFromString(sourceHtml, 'text/html');
        parsedHtml.querySelectorAll('script, style').forEach(element => element.remove());
        const normalize = value => String(value || '').normalize('NFC').replace(/\s+/g, ' ').trim();
        const renderedText = element => element
          ? Array.from(element.childNodes).map(node => node.nodeName === 'BR' ? '\n' : node.textContent || '').join('')
          : '';
        const addressBn = parsedHtml.querySelector('tr.address-row-shift .value-bn-shift');
        const addressEn = parsedHtml.querySelector('tr.address-row-shift .address-en-block');
        const bodyText = parsedHtml.body?.innerText || parsedHtml.body?.textContent || '';
        const missingAddressFields = [];
        if (!addressBn || normalize(renderedText(addressBn)) !== normalize(expectedAddressBn)) missingAddressFields.push('in_addrBn');
        if (!addressEn || normalize(renderedText(addressEn)) !== normalize(expectedAddressEn)) missingAddressFields.push('in_addrEn');
        return { bodyText, missingAddressFields };
      }, {
        sourceHtml: html,
        expectedAddressBn: (evalRes.requiredValues || []).find(field => field.id === 'in_addrBn')?.value || '',
        expectedAddressEn: (evalRes.requiredValues || []).find(field => field.id === 'in_addrEn')?.value || ''
      });
      await page.close().catch(() => {});
      const normalizeText = value => String(value || '').normalize('NFC').replace(/\s+/g, ' ').trim();
      const normalizedHtmlText = normalizeText(htmlCheck.bodyText);
      const missingFromHtml = (evalRes.requiredValues || [])
        .filter(field => {
          if (field.id === 'in_addrBn' || field.id === 'in_addrEn') {
            return htmlCheck.missingAddressFields.includes(field.id);
          }
          const value = normalizeText(field.value);
          return !value || !normalizedHtmlText.includes(value);
        })
        .map(field => field.id);
      if (missingFromHtml.length || /\bCertificate Holder\b/i.test(html)) {
        const missingFields = [...new Set([...missingFromHtml, ...( /\bCertificate Holder\b/i.test(html) ? ['placeholder-content'] : [])])];
        const contentMissingDetails = missingFromHtml.map(id => ({
          id,
          source: (evalRes.requiredValues || []).find(field => field.id === id)?.source || (useManualAddress && /^in_addr(?:Bn|En)$/.test(id) ? 'manualAddress' : 'mapped form field'),
          reason: /^in_addr(?:Bn|En)$/.test(id) ? 'formatted address content is missing from generated HTML' : 'mapped value is missing from generated HTML'
        }));
        console.error('[M_SERVER] generated preview HTML failed content validation', JSON.stringify({ sessionId: body.sessionId || '', fieldCount, populatedFieldCount, populatedKeys, missingFields, missingDetails: contentMissingDetails, htmlLength: html.length }));
        return res.status(422).json({
          ok: false,
          code: 'REAL_PREVIEW_HTML_CONTENT_MISMATCH',
          error: 'Generated Preview HTML does not contain every required mapped value or contains placeholder content.',
          fieldCount,
          populatedFieldCount,
          populatedKeys,
          manualAddressApplied: Boolean(evalRes.manualAddressApplied),
          missingFields,
          missingDetails: contentMissingDetails,
          htmlLength: html.length
        });
      }
      console.log('[M_SERVER] build-real-html validated', JSON.stringify({ sessionId: body.sessionId || '', fieldCount, populatedFieldCount, populatedKeys, manualAddressApplied: Boolean(evalRes.manualAddressApplied), htmlLength: html.length }));
      return res.json({ ok: true, html, fieldCount, populatedFieldCount, populatedKeys, manualAddressApplied: Boolean(evalRes.manualAddressApplied), missingFields: [], htmlLength: html.length });
    } catch (err) {
      if (page) await page.close().catch(() => {});
      console.error('[M_SERVER] build-real-html error', err && err.stack || err);
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to build real HTML' });
    }
  });

  app.post('/api/m/generate-pdf', async (req, res) => {
    const body = req.body || {};
    const brn = String(body.brn || '').trim();
    const fmt = String(body.format || 'make').trim() || 'make';
    const html = String(body.html || '').trim();

    if (!html) {
      return res.status(400).json({
        ok: false,
        code: 'REAL_CERTIFICATE_HTML_REQUIRED',
        error: 'আসল Certificate Preview/HTML ছাড়া /api/m/generate-pdf ডেমো PDF তৈরি করবে না।'
      });
    }

    try {
      const printResponse = await fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/generate-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html }),
        signal: AbortSignal.timeout(90000)
      });
      if (!printResponse.ok) {
        const errorBody = await printResponse.text().catch(() => '');
        throw new Error('Shared Preview PDF pipeline failed (' + printResponse.status + ')' + (errorBody ? ': ' + errorBody.slice(0, 300) : ''));
      }
      const contentType = String(printResponse.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/pdf')) {
        throw new Error('Shared Preview PDF pipeline returned ' + (contentType || 'an unknown content type') + ' instead of PDF.');
      }
      const finalPdf = Buffer.from(await printResponse.arrayBuffer());
      if (!finalPdf.length || finalPdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
        throw new Error('Shared Preview PDF pipeline returned an invalid or empty PDF.');
      }
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="BRN_' + (brn || 'certificate') + '_' + fmt + '.pdf"',
        'Content-Length': String(finalPdf.length),
        'Cache-Control': 'no-store'
      });
      return res.status(200).send(finalPdf);
    } catch (err) {
      console.error('[M_SERVER] /api/m/generate-pdf error:', err && err.stack || err);
      return res.status(500).json({ ok: false, error: err && err.message ? err.message : 'PDF generation failed' });
    }
  });

app.post('/api/generate-pdf', async (req, res) => {
    const { html } = req.body;

    if (!html) {
        return res.status(400).json({
            ok: false,
            error: 'HTML content required'
        });
    }

    let browser;
    let page;

    try {
        // Reuse a warm Chromium process. Starting Chrome for every preview was
        // the main source of the noticeable delay on Render.
        browser = await getSharedPDFBrowser();
        page = await browser.newPage();

        // PDF print uses CSS A4 dimensions; a large deviceScaleFactor is not
        // required and only adds rasterization work. Keep text/SVG vector and
        // let the source image determine image quality.
        await page.setViewport({ width: 794, height: 1123, deviceScaleFactor: 1 });

        await page.setContent(html, {
            waitUntil: 'domcontentloaded'
        });

        // The generated HTML embeds the exact Bengali font as a data URL, so
        // one font-readiness wait is enough; four separate font.load() calls
        // were unnecessary work on every preview.
        await page.evaluate(async () => {
            if (document.fonts && document.fonts.ready) await document.fonts.ready;
        });

        await page.emulateMediaType('print');

        const pdf = await page.pdf({
            printBackground: true,
            preferCSSPageSize: true,
            scale: 1,
            margin: {
                top: '0mm',
                bottom: '0mm',
                left: '0mm',
                right: '0mm'
            }
        });

        // Keep Puppeteer's native PDF output. Text and SVG remain vector.
        // The certificate background is supplied as a 300-DPI high-quality JPEG
        // to keep the downloaded PDF compact without rasterizing the text.
        // If the native PDF is below 550 KB, harmless PDF comment padding is
        // added before %%EOF so the downloaded file is approximately 550 KB.
        // This padding does not change the certificate content.
        const TARGET_PDF_BYTES = 550 * 1024;
        let finalPdf = Buffer.from(pdf);
        if (finalPdf.length < TARGET_PDF_BYTES) {
            const eof = finalPdf.lastIndexOf(Buffer.from('%%EOF'));
            if (eof > 0) {
                const needed = TARGET_PDF_BYTES - finalPdf.length;
                const prefix = Buffer.from('% BDRIS quality-size padding\n');
                const chunks = [];
                let remaining = needed;
                while (remaining > 0) {
                    const n = Math.min(remaining, prefix.length);
                    chunks.push(prefix.subarray(0, n));
                    remaining -= n;
                }
                finalPdf = Buffer.concat([finalPdf.subarray(0, eof), ...chunks, finalPdf.subarray(eof)]);
            }
        }

        await page.close().catch(() => {});

        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'inline; filename=Birth_Certificate.pdf',
            'Content-Length': String(finalPdf.length),
            'Cache-Control': 'no-store'
        });
        res.status(200).send(finalPdf);

    } catch (err) {

        if (page) await page.close().catch(() => {});

        res.status(500).json({
            ok: false,
            error: err.message
        });
    }
});


/* =========================================================
   STEP 1
   BDRIS OPEN + BRN + DOB + CAPTCHA
========================================================= */

app.post('/api/init-search', async (req, res) => {

    const { brn, dob } = req.body;
    const cleanBrn = String(brn || '').replace(/\D/g, '');
    if (cleanBrn.length !== 17 || String(brn || '').trim() !== cleanBrn) {
        return res.status(400).json({ ok:false, code:'INVALID_BRN', error:'BRN à¦…à¦¬à¦¶à§à¦¯à¦‡ à¦ à¦¿à¦• à§§à§­ à¦¡à¦¿à¦œà¦¿à¦Ÿà§‡à¦° à¦¹à¦¤à§‡ à¦¹à¦¬à§‡à¥¤ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦—à§‡à¦›à§‡ '+cleanBrn.length+' à¦¡à¦¿à¦œà¦¿à¦Ÿà¥¤' });
    }
    const rawDob = String(dob || '').trim();
    let normalizedDob = '';
    let dm = rawDob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dm) normalizedDob = rawDob;
    else { dm = rawDob.match(/^(\d{2})\/(\d{2})\/(\d{4})$/); if (dm) normalizedDob = dm[3]+'-'+dm[2]+'-'+dm[1]; }
    if (!normalizedDob) return res.status(400).json({ ok:false, code:'INVALID_DOB_FORMAT', error:'à¦œà¦¨à§à¦® à¦¤à¦¾à¦°à¦¿à¦–à§‡à¦° à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿ à¦­à§à¦²à¥¤ DD/MM/YYYY à¦…à¦¥à¦¬à¦¾ YYYY-MM-DD à¦¦à¦¿à¦¨à¥¤' });
    const [dy, dmn, dd] = normalizedDob.split('-').map(Number);
    const dateCheck = new Date(Date.UTC(dy, dmn-1, dd));
    if (dateCheck.getUTCFullYear()!==dy || dateCheck.getUTCMonth()!==dmn-1 || dateCheck.getUTCDate()!==dd) return res.status(400).json({ ok:false, code:'INVALID_DOB_VALUE', error:'à¦œà¦¨à§à¦® à¦¤à¦¾à¦°à¦¿à¦–à¦Ÿà¦¿ à¦•à§à¦¯à¦¾à¦²à§‡à¦¨à§à¦¡à¦¾à¦° à¦…à¦¨à§à¦¯à¦¾à§Ÿà§€ à¦¸à¦ à¦¿à¦• à¦¨à§Ÿà¥¤' });
    if (String(dy)!==cleanBrn.slice(0,4)) return res.status(400).json({ ok:false, code:'BRN_DOB_YEAR_MISMATCH', error:'BRN-à¦à¦° à¦œà¦¨à§à¦®à¦¸à¦¾à¦² '+cleanBrn.slice(0,4)+' à¦•à¦¿à¦¨à§à¦¤à§ DOB-à¦à¦° à¦¸à¦¾à¦² '+dy+'; à¦¤à¦¥à§à¦¯ à¦®à¦¿à¦²à¦¿à§Ÿà§‡ à¦¦à¦¿à¦¨à¥¤' });
    const verifiedBrn = cleanBrn;
    const verifiedDob = normalizedDob;

    let browser;
    let page;

    try {

        browser = await getSharedBDRISBrowser();

        page = await browser.newPage();

        console.log('[MAKE VERIFY NAV] opening eVerify',JSON.stringify({at:new Date().toISOString()}));
        try {
            await page.goto('https://everify.bdris.gov.bd/', {
                waitUntil: 'domcontentloaded', timeout: 30000
            });
        } catch (navError) {
            if (!/Navigation timeout/i.test(String(navError?.message || ''))) throw navError;
            console.warn('[MAKE VERIFY NAV] timeout at eVerify; retrying with a fresh page',JSON.stringify({url:page.url(),error:String(navError?.message||navError)}));
            await page.close().catch(() => {});
            page = await browser.newPage();
            try {
                await page.goto('https://everify.bdris.gov.bd/', {
                    waitUntil: 'domcontentloaded', timeout: 45000
                });
            } catch (retryError) {
                throw new Error(`[MAKE VERIFY NAV] eVerify failed after retry: ${retryError?.message || retryError}`);
            }
        }

        console.log('[MAKE VERIFY NAV] loaded',JSON.stringify({url:page.url()}));
        await page.waitForSelector(
            'input',
            {
                timeout: 15000
            }
        );


        /* BRN */

        const brnField = await findFirst(page, [

            '#ubrn',

            '#RegistrationNumber',

            'input[name="RegistrationNumber"]',

            'input[name="UBRN"]',

            'input[maxlength="17"]',

            'input[id*="Registration"]'

        ]);


        /* DOB */

        const dobField = await findFirst(page, [

            '#BirthDate',

            '#RecordDateOfBirth',

            'input[name="BirthDate"]',

            'input[name="RecordDateOfBirth"]',

            'input[type="date"]',

            'input[id*="DateOfBirth"]'

        ]);


        if (!brnField || !dobField) {

            await page.close().catch(() => {});

            const missing = [

                !brnField && 'BRN',

                !dobField && 'à¦œà¦¨à§à¦® à¦¤à¦¾à¦°à¦¿à¦–'

            ]
                .filter(Boolean)
                .join(' à¦“ ');

            return res.status(500).json({
                ok: false,
                error:
                    `BDRIS-à¦à¦° ${missing} field à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤`
            });
        }


        await setInputValue(brnField.element, verifiedBrn);

        await setInputValue(dobField.element, verifiedDob);


        /* CAPTCHA */

        const captcha = await findFirst(page, [

            '#CaptchaImage',

            '#captchaImage',

            'img[id*="captcha" i]',

            'img[src*="captcha" i]',

            'img[alt*="captcha" i]'

        ], 5000);


        if (!captcha) {

            await page.close().catch(() => {});

            return res.status(500).json({
                ok: false,
                error:
                    'BDRIS-à¦à¦° captcha à¦‡à¦®à§‡à¦œ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤'
            });
        }


        // Original RUN Server waited for image load and non-zero layout.
        // Prefer screenshot of the real CAPTCHA; if hidden, capture the image
        // bytes from its src rather than failing the entire verification.
        let captchaBase64;
        try {
            await captcha.element.evaluate(async (img) => {
                if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) return;
                await new Promise(resolve => {
                    const finish=()=>resolve();
                    img.addEventListener('load',finish,{once:true});
                    img.addEventListener('error',finish,{once:true});
                    setTimeout(finish,3000);
                });
            });
            await page.waitForFunction((selector) => {
                const el=document.querySelector(selector);
                if(!el)return false;
                const r=el.getBoundingClientRect(), style=getComputedStyle(el);
                return r.width>0 && r.height>0 && style.display!=='none' && style.visibility!=='hidden';
            }, {timeout:5000,polling:50}, captcha.selector);
            captchaBase64=await captcha.element.screenshot({encoding:'base64'});
        } catch (captureError) {
            console.warn('[MAKE CAPTCHA] element screenshot fallback:', captureError.stack || captureError.message);
            captchaBase64=await captcha.element.evaluate(async img=>{
                if(!img.naturalWidth || !img.naturalHeight)throw new Error('CAPTCHA image not loaded');
                const canvas=document.createElement('canvas');
                canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
                const ctx=canvas.getContext('2d');
                ctx.drawImage(img,0,0);
                return canvas.toDataURL('image/png').split(',')[1];
            });
        }


        const sessionId =
            crypto.randomUUID();


        sessions.set(
            sessionId,
            {
                browser,
                page,
                brn: verifiedBrn,
                dob: verifiedDob
            }
        );


        /* 3 à¦®à¦¿à¦¨à¦¿à¦Ÿ session */

        setTimeout(() => {
            // Do not close a page while an active CAPTCHA submission is using it.
            if (sessions.has(sessionId) && !activeSubmissions.has(sessionId)) {
                void disposeMakeSession(sessionId, sessions.get(sessionId));
            }
        }, 3 * 60 * 1000);


        res.json({

            ok: true,

            sessionId,

            captchaImage:
                `data:image/png;base64,${captchaBase64}`

        });


    } catch (err) {

        if (browser) {
            if (page) await page.close().catch(() => {});
        }

        res.status(500).json({
            ok: false,
            error: err.message
        });
    }
});


/* =========================================================
   STEP 2
   CAPTCHA SUBMIT + DATA EXTRACTION
========================================================= */

app.post('/api/submit-captcha', async (req, res) => {

    const {
        sessionId,
        captcha,
        captureVerified = false
    } = req.body;


    if (!sessions.has(sessionId)) {
        return res.status(400).json({
            ok: false,
            code: 'SESSION_NOT_FOUND_OR_EXPIRED',
            error: 'BDRIS à¦¯à¦¾à¦šà¦¾à¦‡ à¦¸à§‡à¦¶à¦¨à¦Ÿà¦¿ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿ à¦¬à¦¾ à¦¸à¦®à§Ÿ à¦¶à§‡à¦· à¦¹à§Ÿà§‡ à¦—à§‡à¦›à§‡à¥¤ à¦¸à¦ à¦¿à¦• BRN à¦“ DOB à¦¦à¦¿à§Ÿà§‡ à¦¨à¦¤à§à¦¨ à¦•à¦°à§‡ /make à¦¶à§à¦°à§ à¦•à¦°à§à¦¨à¥¤'
        });
    }


    if (activeSubmissions.has(sessionId)) {
        return res.status(409).json({ok:false, error:'à¦à¦‡ /make session-à¦à¦° CAPTCHA à¦¯à¦¾à¦šà¦¾à¦‡ à¦‡à¦¤à¦¿à¦®à¦§à§à¦¯à§‡ à¦šà¦²à¦›à§‡à¥¤ à¦…à¦¨à§à¦—à§à¦°à¦¹ à¦•à¦°à§‡ à¦«à¦²à¦¾à¦«à¦²à§‡à¦° à¦œà¦¨à§à¦¯ à¦…à¦ªà§‡à¦•à§à¦·à¦¾ à¦•à¦°à§à¦¨à¥¤'});
    }
    const session = sessions.get(sessionId);
    const {
        browser,
        page,
        brn: sessionBrn,
        dob: sessionDob
    } = session;
    activeSubmissions.add(sessionId);

    try {
        if (page.isClosed()) throw new Error('BDRIS session page à¦¬à¦¨à§à¦§ à¦¹à§Ÿà§‡ à¦—à§‡à¦›à§‡à¥¤ à¦¨à¦¤à§à¦¨ CAPTCHA à¦¨à¦¿à§Ÿà§‡ à¦†à¦¬à¦¾à¦° à¦šà§‡à¦·à§à¦Ÿà¦¾ à¦•à¦°à§à¦¨à¥¤');

        // V285: BDRIS CAPTCHA is the only verification path.

        /* CAPTCHA INPUT */

        const captchaField =
            await findFirst(page, [

                '#CaptchaInputText',

                '#CaptchaText',

                'input[name="CaptchaInputText"]',

                'input[name="CaptchaText"]',

                'input[id*="Captcha" i]',

                'input[name*="captcha" i]'

            ]);


        if (!captchaField) {

            throw new Error(
                'BDRIS-à¦à¦° captcha input field à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤'
            );
        }


        await setInputValue(
            captchaField.element,
            captcha
        );


        /* SEARCH BUTTON */

        console.log('[MAKE VERIFY SUBMIT] starting',JSON.stringify({url:page.url(),session:String(sessionId).slice(0,8)}));
        const resultNavigation = page.waitForNavigation({waitUntil:'domcontentloaded',timeout:12000}).catch(()=>null);
        const clicked =
            await page.evaluate(() => {

                const candidates =
                    [
                        ...document.querySelectorAll(
                            'button, input[type="submit"], input[type="button"]'
                        )
                    ];


                const button =
                    candidates.find(element => {

                        const text =
                            `${element.innerText || ''} ${element.value || ''}`
                                .toLowerCase();

                        return (

                            element.id === 'btnSearch' ||

                            element.id === 'btnVerify' ||

                            /search|verify|à¦¸à¦¾à¦°à§à¦š|à¦¯à¦¾à¦šà¦¾à¦‡/
                                .test(text)

                        );

                    }) || candidates[0];


                if (!button) {
                    return false;
                }


                button.click();

                return true;

            });


        console.log('[MAKE VERIFY SUBMIT] click result',JSON.stringify({clicked,url:page.url()}));
        if (!clicked) {

            throw new Error(
                'BDRIS-à¦à¦° search button à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤'
            );
        }


        /* RESULT LOAD â€” FAST / AJAX FRIENDLY */
        // BDRIS can return the result through navigation OR AJAX. Waiting for
        // networkidle2 and then waiting for two exact table rows caused a hard
        // 20-second timeout even when the CAPTCHA was correct. Detect any real
        // result/error signal first, then let the extractor decide what fields
        // are actually available.
        const resultWaitStarted=Date.now();
        await Promise.race([
            resultNavigation,
            page.waitForFunction(() => {
                const t=(document.body?.innerText||'');
                const hasNames=/à¦ªà¦¿à¦¤à¦¾à¦° à¦¨à¦¾à¦®|à¦®à¦¾à¦¤à¦¾à¦° à¦¨à¦¾à¦®|father.?s name|mother.?s name/i.test(t);
                const hasError=/invalid captcha|incorrect captcha|à¦­à§à¦² à¦•à§à¦¯à¦¾à¦ªà¦šà¦¾|à¦­à§à¦² à¦•à§‹à¦¡|captcha à¦¸à¦ à¦¿à¦• à¦¨à§Ÿ/i.test(t);
                return hasNames || hasError;
            }, {timeout:15000,polling:200}).catch(()=>null)
        ]);
        console.log('[MAKE RESULT WAIT]',JSON.stringify({ms:Date.now()-resultWaitStarted,url:page.url()}));

        /* RESULT CHECK */
        const pageSignal = await page.evaluate(() => {
            const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
            return {
                text,
                hasRows: document.querySelectorAll('table tr').length > 1,
                hasKnownResult: /à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¿à¦¤ à¦¬à§à¦¯à¦•à§à¦¤à¦¿à¦° à¦¨à¦¾à¦®|à¦ªà¦¿à¦¤à¦¾à¦° à¦¨à¦¾à¦®|à¦®à¦¾à¦¤à¦¾à¦° à¦¨à¦¾à¦®|registered person|father.?s name|mother.?s name/i.test(text),
                hasCaptchaError: /captcha|à¦•à§à¦¯à¦¾à¦ªà¦šà¦¾|invalid|incorrect|à¦¸à¦ à¦¿à¦• à¦¨à§Ÿ|à¦¸à¦ à¦¿à¦• à¦¨à¦¯à¦¼|à¦­à§à¦² à¦•à§‹à¦¡|verification failed/i.test(text)
            };
        }).catch(() => ({text:'',hasRows:false,hasKnownResult:false,hasCaptchaError:false}));

        if (pageSignal.hasCaptchaError && !pageSignal.hasKnownResult && !pageSignal.hasRows) {
            throw new Error('CAPTCHA à¦¸à¦ à¦¿à¦• à¦¹à§Ÿà¦¨à¦¿ à¦…à¦¥à¦¬à¦¾ BDRIS à¦¯à¦¾à¦šà¦¾à¦‡ à¦¸à¦®à§à¦ªà¦¨à§à¦¨ à¦•à¦°à¦¤à§‡ à¦ªà¦¾à¦°à§‡à¦¨à¦¿à¥¤ à¦¨à¦¤à§à¦¨ CAPTCHA à¦¨à¦¿à§Ÿà§‡ à¦†à¦¬à¦¾à¦° à¦šà§‡à¦·à§à¦Ÿà¦¾ à¦•à¦°à§à¦¨à¥¤');
        }
        const hasBrnDobMismatchOrNotFound = /no\s*record|not\s*found|does\s*not\s*exist|no\s*data|invalid\s*(?:brn|birth|date)|à¦¤à¦¥à§à¦¯\s*à¦ªà¦¾à¦“à§Ÿà¦¾\s*à¦¯à¦¾à§Ÿà¦¨à¦¿|à¦ªà¦¾à¦“à§Ÿà¦¾\s*à¦¯à¦¾à§Ÿà¦¨à¦¿|à¦¸à¦ à¦¿à¦•\s*à¦¨à§Ÿ|à¦­à§à¦²\s*(?:à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨|à¦œà¦¨à§à¦®)/i.test(pageSignal.text || '');
        if (hasBrnDobMismatchOrNotFound && !pageSignal.hasKnownResult && !pageSignal.hasRows) {
            throw new Error(`à¦ªà§à¦°à¦¦à¦¤à§à¦¤ à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦¨à¦®à§à¦¬à¦° (${sessionBrn || '-'}) à¦¬à¦¾ à¦œà¦¨à§à¦®à¦¤à¦¾à¦°à¦¿à¦– (${sessionDob || '-'}) à¦¸à¦ à¦¿à¦• à¦¨à§Ÿ à¦…à¦¥à¦¬à¦¾ BDRIS-à¦ à¦à¦‡ à¦¤à¦¥à§à¦¯à§‡ à¦•à§‹à¦¨à§‹ à¦°à§‡à¦•à¦°à§à¦¡ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ à¦¸à¦ à¦¿à¦• BRN à¦“ DOB à¦®à¦¿à¦²à¦¿à§Ÿà§‡ à¦†à¦¬à¦¾à¦° à¦šà§‡à¦·à§à¦Ÿà¦¾ à¦•à¦°à§à¦¨à¥¤`);
        }


        /* =====================================================
           MAIN EXTRACTION
        ===================================================== */

        const extractResult = () => page.evaluate(() => {


            function clean(value) {

                // Browser page.evaluate must return serializable values. If a future
                // extractor accidentally produces a Promise-like object, never expose
                // its default string representation as "[object Promise]".
                if (value && typeof value === 'object' && typeof value.then === 'function') {
                    return '';
                }

                return String(
                    value ?? ''
                )
                    .replace(/\s+/g, ' ')
                    .trim();

            }


            function norm(value) {

                return clean(value)
                    .toLowerCase()
                    .replace(
                        /[^a-z0-9\u0980-\u09ff]+/g,
                        ''
                    );

            }


            /* à¦¸à¦¬ table row */

            const rows =
                [
                    ...document.querySelectorAll(
                        'table tr'
                    )
                ];


            const records = [];


            /*
             BDRIS-à¦à¦° detail row:

             à¦¬à¦¾à¦‚à¦²à¦¾ Label
             à¦¬à¦¾à¦‚à¦²à¦¾ Value
             English Label
             English Value
            */

            for (const row of rows) {

                const cells =
                    [
                        ...row.querySelectorAll(
                            'td, th'
                        )
                    ].map(cell =>
                        clean(cell.textContent)
                    );


                if (cells.length >= 4) {

                    records.push({

                        label: cells[0],

                        value: cells[1],

                        englishLabel: cells[2],

                        englishValue: cells[3]

                    });

                }

            }


            /*
             à¦¸à¦¬à¦šà§‡à§Ÿà§‡ à¦—à§à¦°à§à¦¤à§à¦¬à¦ªà§‚à¦°à§à¦£ à¦…à¦‚à¦¶:

             à¦à¦•à¦‡ row à¦¥à§‡à¦•à§‡ à¦¬à¦¾à¦‚à¦²à¦¾ + English
             value à¦¨à§‡à¦“à§Ÿà¦¾ à¦¹à¦šà§à¦›à§‡à¥¤
            */

            // This callback executes INSIDE Chromium, not Node.js. Never reference
            // the Node-only cleanPersonNameValue from page.evaluate.
            function cleanPersonName(value) {
                // V256: match server-side trailing-only cleanup; preserve interior spacing.
                return String(value ?? '')
                    .replace(/\u3164[\s\u3164]*[vV]\s*$/g, '')
                    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u061c\u070f\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0\u034f\u115f\u1160\x60\u2019'".,\s]+$/gu, '');
            }

            function findRow(
                bengaliLabel,
                englishLabel
            ) {

                const bn =
                    norm(bengaliLabel);

                const en =
                    norm(englishLabel);


                return records.find(row => {

                    return (

                        norm(row.label) === bn

                        &&

                        norm(row.englishLabel) === en

                    );

                }) || null;

            }


            /* ============================
               PERSON NAME
            ============================ */

            const person =
                findRow(
                    'à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¿à¦¤ à¦¬à§à¦¯à¦•à§à¦¤à¦¿à¦° à¦¨à¦¾à¦®',
                    'Registered Person Name'
                );


            /* ============================
               FATHER
            ============================ */

            const fatherName =
                findRow(
                    'à¦ªà¦¿à¦¤à¦¾à¦° à¦¨à¦¾à¦®',
                    "Father's Name"
                );


            const fatherNationality =
                findRow(
                    'à¦ªà¦¿à¦¤à¦¾à¦° à¦œà¦¾à¦¤à§€à§Ÿà¦¤à¦¾',
                    "Father's Nationality"
                )
                ||
                findRow(
                    'à¦ªà¦¿à¦¤à¦¾à¦° à¦œà¦¾à¦¤à§€à¦¯à¦¼à¦¤à¦¾',
                    "Father's Nationality"
                );


            /* ============================
               MOTHER
            ============================ */

            const motherName =
                findRow(
                    'à¦®à¦¾à¦¤à¦¾à¦° à¦¨à¦¾à¦®',
                    "Mother's Name"
                );


            const motherNationality =
                findRow(
                    'à¦®à¦¾à¦¤à¦¾à¦° à¦œà¦¾à¦¤à§€à§Ÿà¦¤à¦¾',
                    "Mother's Nationality"
                )
                ||
                findRow(
                    'à¦®à¦¾à¦¤à¦¾à¦° à¦œà¦¾à¦¤à§€à¦¯à¦¼à¦¤à¦¾',
                    "Mother's Nationality"
                );


            /* ============================
               PLACE OF BIRTH
            ============================ */

            const pob =
                findRow(
                    'à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨',
                    'Place of Birth'
                );


            /* ============================
               RESULT
            ============================ */

            // DEBUG ONLY: capture the exact eVerify
            // "Location of the Register office" text from the rendered page.
            // This is intentionally kept separate from the existing autofill logic
            // so the diagnostic cannot change what the app fills.
            const eVerifyRawText = String(document.body?.innerText || document.documentElement?.innerText || '');
            const eVerifyVisibleText = clean(eVerifyRawText);
            let registerOfficeLocation = '';
            const locationPatterns = [
                /Location\s+of\s+the\s+Register(?:ed)?\s+office\s*[:ï¼š]\s*([\s\S]*?)(?=everify\.bdris\.gov\.bd\s+is\s+the\s+official|Back\s+to\s+Previous\s+Page|Â©|$)/i,
                /Location\s+of\s+the\s+Register(?:ed)?\s+office\s*[:ï¼š]\s*([^\r\n]+)/i,
                /à¦°à§‡à¦œà¦¿à¦¸à§à¦Ÿà¦¾à¦°(?:à¦¿à¦‚)?\s*à¦…à¦«à¦¿à¦¸à§‡à¦°\s*à¦…à¦¬à¦¸à§à¦¥à¦¾à¦¨\s*[:ï¼š]\s*([\s\S]*?)(?=everify\.bdris\.gov\.bd|à¦ªà§‚à¦°à§à¦¬à¦¬à¦°à§à¦¤à§€|Â©|$)/i
            ];
            for (const re of locationPatterns) {
                const m = eVerifyRawText.match(re);
                if (m?.[1]) { registerOfficeLocation = clean(m[1]); break; }
            }

            const result = {

                nameBn:
                    cleanPersonName(person?.value),

                nameEn:
                    cleanPersonName(person?.englishValue),


                fatherBn:
                    cleanPersonName(fatherName?.value),

                fatherEn:
                    cleanPersonName(fatherName?.englishValue),


                fatherNationalityBn:
                    fatherNationality?.value || '',

                fatherNationalityEn:
                    fatherNationality?.englishValue || '',


                motherBn:
                    cleanPersonName(motherName?.value),

                motherEn:
                    cleanPersonName(motherName?.englishValue),


                motherNationalityBn:
                    motherNationality?.value || '',

                motherNationalityEn:
                    motherNationality?.englishValue || '',


                pobBn:
                    pob?.value || '',

                pobEn:
                    pob?.englishValue || '',


                dob: '',

                sex: '',

                brn: '',

                regDate: '',

                issuanceDate: '',

                registrationOffice: '',
                registerOfficeLocation,

                upazilaPouroshavaUnion: '',

                // QR target: first try to capture the verification/QR URL
                // exposed by the actual BDRIS result page.
                qrLink: (() => {
                    // Prefer the exact BDRIS certificate verification URL that eVerify
                    // exposes. Do not accidentally select the generic eVerify search page.
                    const html = document.documentElement?.innerHTML || '';
                    const exact = html.match(/https?:\/\/bdris\.gov\.bd\/certificate\/verify\?key=[^\"'<>\s]+/i);
                    if (exact && exact[0]) return exact[0].replace(/&amp;/g, '&');

                    const nodes = [...document.querySelectorAll('a[href], img[src], iframe[src]')];
                    const candidates = nodes.map(el => el.href || el.src || '').filter(Boolean);
                    const preferred = candidates.find(url => /bdris\.gov\.bd\/certificate\/verify\?/i.test(url));
                    if (preferred) return preferred;
                    const hit = candidates.find(url => /qr|verify|verification|ubrn/i.test(url));
                    return hit || '';
                })(),

                // Keep the small code printed under the QR tied to the same
                // verification QR returned by eVerify, when the page exposes it.
                qrLabel: (() => {
                    const html = document.documentElement?.innerHTML || '';
                    const urlMatch = html.match(/https?:\/\/bdris\.gov\.bd\/certificate\/verify\?key=[^\"'<>\s]+/i);
                    const url = urlMatch ? urlMatch[0] : '';
                    const nodes = [...document.querySelectorAll('[data-code], [data-qr-code], [data-qr-label]')];
                    for (const el of nodes) {
                        const raw = el.getAttribute('data-code') || el.getAttribute('data-qr-code') || el.getAttribute('data-qr-label') || '';
                        if (/^[A-Za-z]{4,5}$/.test(raw.trim())) return raw.trim().toUpperCase();
                    }
                    // If the source page does not expose a printed code, leave it
                    // empty so the browser can derive one from the exact QR URL.
                    return '';
                })(),

                allFields:
                    records

            };


            /* =================================================
               SUMMARY TABLE
            ================================================= */

            const tables =
                [
                    ...document.querySelectorAll(
                        'table'
                    )
                ];


            if (tables.length) {

                const summaryRows =
                    [
                        ...tables[0]
                            .querySelectorAll('tr')
                    ];


                for (
                    let i = 0;
                    i + 1 < summaryRows.length;
                    i++
                ) {

                    const labels =
                        [
                            ...summaryRows[i]
                                .querySelectorAll(
                                    'td, th'
                                )
                        ].map(cell =>
                            clean(cell.textContent)
                        );


                    const values =
                        [
                            ...summaryRows[i + 1]
                                .querySelectorAll(
                                    'td, th'
                                )
                        ].map(cell =>
                            clean(cell.textContent)
                        );


                    if (
                        !labels.length ||
                        labels.length !== values.length
                    ) {
                        continue;
                    }


                    labels.forEach(
                        (label, index) => {

                            const value =
                                values[index];


                            const key =
                                norm(label);


                            if (
                                key ===
                                norm('Date of Birth')
                            ) {
                                result.dob =
                                    value;
                            }


                            if (
                                key ===
                                norm(
                                    'Birth Registration Number'
                                )
                            ) {
                                result.brn =
                                    value;
                            }


                            if (
                                key ===
                                norm('Sex')
                            ) {
                                result.sex =
                                    value;
                            }


                            if (
                                key ===
                                norm(
                                    'Registration Date'
                                )
                            ) {
                                result.regDate =
                                    value;
                            }


                            if (
                                key ===
                                norm(
                                    'Issuance Date'
                                )
                            ) {
                                result.issuanceDate =
                                    value;
                            }


                            if (
                                key === norm('Registration Office') ||
                                key === norm('à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦…à¦«à¦¿à¦¸') ||
                                key === norm('à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦•à¦¾à¦°à§à¦¯à¦¾à¦²à§Ÿ') ||
                                key === norm('à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦•à¦¾à¦°à§à¦¯à¦¾à¦²à¦¯à¦¼')
                            ) {
                                result.registrationOffice = value;
                            }

                            if (
                                key === norm('Upazila/Pouroshava/City Corporation, Zila') ||
                                key === norm('à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦ªà§Œà¦°à¦¸à¦­à¦¾/à¦¸à¦¿à¦Ÿà¦¿ à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨, à¦œà§‡à¦²à¦¾') ||
                                key === norm('Upazila/Pouroshava/Union') ||
                                key === norm('à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦ªà§Œà¦°à¦¸à¦­à¦¾/à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨') ||
                                key === norm('Upazila') ||
                                key === norm('à¦‰à¦ªà¦œà§‡à¦²à¦¾') ||
                                key === norm('Pouroshava') ||
                                key === norm('Pourashava') ||
                                key === norm('à¦ªà§Œà¦°à¦¸à¦­à¦¾') ||
                                key === norm('Union') ||
                                key === norm('à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨') ||
                                key === norm('à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨') ||
                                key === norm('City Corporation') ||
                                key === norm('à¦¸à¦¿à¦Ÿà¦¿ à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨')
                            ) {
                                if (!result.upazilaPouroshavaUnion && value) {
                                    result.upazilaPouroshavaUnion = value;
                                }
                            }

                        }
                    );

                }

            }


            /* =====================================================
               OFFICE / LOCAL GOVERNMENT MAPPING

               Rules:
               1) City Corporation:
                  Registration Office = ZONE - NN,
                  Upazila/Pouroshava/Union = CITY CORPORATION name

               2) Union:
                  Registration Office = online Registration Office name
                  Upazila/Pouroshava/Union = Upazila + District

               3) Pourashava:
                  Registration Office = online Registration Office name
                  Upazila/Pouroshava/Union = District + Upazila
            ===================================================== */
            const officeRaw = clean(result.registrationOffice);

            // Address/office values are not always returned in separate rows by
            // eVerify. Prefer exact field labels first, then fall back to a
            // combined label. This prevents a combined "Upazila/Pouroshava/Union"
            // value from being mistaken for the union office itself.
            const findRows = (tests) => {
                const wanted = tests.map(norm).filter(Boolean);
                return records.filter(r => {
                    const bn = norm(r.label);
                    const en = norm(r.englishLabel);
                    return wanted.some(w => w && (bn === w || en === w));
                });
            };
            const findFieldValue = (tests, options = {}) => {
                const exact = findRows(tests)[0];
                if (exact) return clean(exact.englishValue || exact.value || '');
                const wanted = tests.map(norm).filter(Boolean);
                const row = records.find(r => {
                    const bn = norm(r.label);
                    const en = norm(r.englishLabel);
                    return wanted.some(w => w && (bn.includes(w) || en.includes(w)));
                });
                return clean(row?.englishValue || row?.value || '');
            };

            // Geo hierarchy fields must be exact-label only. The generic BDRIS
            // label `Upazila/Pouroshava/City Corporation, Zila` contains both
            // `Upazila` and `Zila`; partial matching here incorrectly copies the
            // combined value into District/Upazila.
            const exactFieldValue = (tests) => {
                const row = findRows(tests)[0];
                return clean(row?.englishValue || row?.value || '');
            };
            const district = exactFieldValue(['District', 'Zila', 'à¦œà§‡à¦²à¦¾']);
            const upazila = exactFieldValue(['Upazila', 'à¦‰à¦ªà¦œà§‡à¦²à¦¾']);
            // Keep the exact eVerify geo fields available to the Node-side
            // domestic/foreign guard without changing the existing fill data.
            result.district = district;
            result.upazila = upazila;
            const unionRows = findRows(['Union', 'à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨', 'à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨']);
            const pourRows = findRows(['Pouroshava', 'Pourashava', 'à¦ªà§Œà¦°à¦¸à¦­à¦¾']);
            const cityRows = findRows(['City Corporation', 'à¦¸à¦¿à¦Ÿà¦¿ à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨']);

            // BDRIS sometimes returns only the combined field
            // `Upazila/Pouroshava/Union` instead of separate Upazila/Union rows.
            // Keep the combined value available as a fallback, but do not use its
            // label for City/Union/Pourashava classification.
            const combinedGeoRows = findRows([
                'Upazila/Pouroshava/Union',
                'à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦ªà§Œà¦°à¦¸à¦­à¦¾/à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨',
                'à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦ªà§Œà¦°à¦¸à¦­à¦¾/à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨',
                'Upazila/Pouroshava/City Corporation, Zila',
                'à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦ªà§Œà¦°à¦¸à¦­à¦¾/à¦¸à¦¿à¦Ÿà¦¿ à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨, à¦œà§‡à¦²à¦¾'
            ]);
            const combinedGeoValue = clean(combinedGeoRows[0]?.englishValue || combinedGeoRows[0]?.value || '');
            const unionName = clean(
                unionRows[0]?.englishValue || unionRows[0]?.value ||
                findFieldValue(['Union', 'à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨', 'à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨'])
            );
            const pourashavaName = clean(
                pourRows[0]?.englishValue || pourRows[0]?.value ||
                findFieldValue(['Pouroshava', 'Pourashava', 'à¦ªà§Œà¦°à¦¸à¦­à¦¾'])
            );

            const allText = records.map(r => clean(r.englishValue || r.value || '')).filter(Boolean).join(' | ');
            const allBnText = records.map(r => clean(r.value || '')).filter(Boolean).join(' | ');
            const allLabels = records.map(r => `${clean(r.label)} | ${clean(r.englishLabel)}`).join(' | ');
            const textForOffice = `${officeRaw} | ${registerOfficeLocation} | ${allText} | ${allBnText} | ${allLabels}`;

            function stripKnownLocationParts(value) {
                let v = clean(value);
                for (const part of [upazila, district]) {
                    if (!part) continue;
                    const re = new RegExp(`(?:^|[ ,/-])${String(part).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[ ,/-])`, 'ig');
                    v = v.replace(re, ' ');
                }
                return v.replace(/^[,\s-]+|[,\s-]+$/g, '').replace(/\s*,\s*/g, ', ').trim();
            }

            function normalizeUnionBase(value) {
                let v = stripKnownLocationParts(value);
                v = v.replace(/\bunion\s+parishad\b/ig, '')
                     .replace(/\bunion\b/ig, '')
                     .replace(/à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨\s*à¦ªà¦°à¦¿à¦·à¦¦|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨\s*à¦ªà¦°à¦¿à¦·à¦¦|à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨/gi, '')
                     .replace(/\s*,\s*/g, ', ')
                     .trim();
                // Known BDRIS spelling correction requested for the union example.
                v = v.replace(/\bmahmupur\b/ig, 'Mahmud Pur')
                     .replace(/à¦®à¦¾à¦¹à¦®à§à¦ªà§à¦°/gi, 'à¦®à¦¾à¦¹à¦®à§à¦¦ à¦ªà§à¦°');
                const parts = v.split(',').map(clean).filter(Boolean);
                return parts[0] || v;
            }

            function formatUnionOffice(value) {
                const base = normalizeUnionBase(value);
                if (!base) return '';
                if (/à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨/i.test(value)) {
                    return /à¦ªà¦°à¦¿à¦·à¦¦/i.test(value) ? clean(value) : `${base} à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨ à¦ªà¦°à¦¿à¦·à¦¦`;
                }
                return `${base} Union Parishad`.replace(/\s+/g, ' ').trim();
            }

            function extractCityCorporation(text) {
                const t = clean(text);
                const en = t.match(/(?:Dhaka\s+(?:South|North)\s+|[A-Z][A-Za-z.&'()\/-]*\s+)*City\s+Corporation/i);
                if (en) {
                    const v = clean(en[0]);
                    if (/dhaka\s+south/i.test(v)) return 'Dhaka South City Corporation';
                    if (/dhaka\s+north/i.test(v)) return 'Dhaka North City Corporation';
                    if (/mymensingh/i.test(v)) return 'Mymensingh City Corporation';
                    return v.replace(/\s+/g, ' ').trim();
                }
                const bn = t.match(/[^|,]*à¦¸à¦¿à¦Ÿà¦¿\s*à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨/);
                if (bn) return clean(bn[0]);
                return '';
            }

            let cityCorporation = '';
            // City Corporation detection must never scan every field/label.
            // A generic field label can contain the words `City Corporation`
            // even for Union/Pouroshava registrations. Only the actual City row
            // value and registration-office value are authoritative here.
            for (const candidate of [
                clean(cityRows[0]?.englishValue || cityRows[0]?.value || ''),
                officeRaw,
                clean(registerOfficeLocation)
            ]) {
                cityCorporation = extractCityCorporation(candidate);
                if (cityCorporation) break;
            }

            const zoneMatch = officeRaw.match(/(?:ZON(?:E)?|à¦œà§‹à¦¨)\s*[- ]?\s*(\d{1,2})/i);
            const isZoneOffice = !!zoneMatch;
            // IMPORTANT: Do not classify by labels alone. The combined BDRIS label
            // `Upazila/Pouroshava/City Corporation, Zila` contains all three words,
            // so using textForOffice here makes ordinary Union records look like City
            // Corporation records. That causes the City branch to run first and leaves
            // District/Upazila blank. Classification must be based on actual values or
            // the registration-office value.
            // eVerify may expose the local-government information only in the
            // rendered `Location Of the Registered Office` text, e.g.
            // `WARD-31, CHATTOGRAM CITY CORPORATION, CHATTOGRAM.`. In that case
            // registrationOffice itself is only `WARD-31`, so classification must
            // also consider the exact eVerify location string.
            const officeLocationCity = extractCityCorporation(registerOfficeLocation);
            const officeLocationParts = registerOfficeLocation.split(',').map(clean).filter(Boolean);
            // Browser-context parser: Node-side helpers are not visible inside page.evaluate().
            // Parse eVerify's own `Location Of the Registered Office` locally here.
            const officeLocationGeo = (() => {
                const raw = String(registerOfficeLocation || '').replace(/\r/g, ' ').replace(/\n+/g, ' ').trim();
                if (!raw) return null;
                const cleanLocation = raw
                    .replace(/everify\.bdris\.gov\.bd\s+is\s+the\s+official.*$/i, '')
                    .replace(/Back\s+to\s+Previous\s+Page.*$/i, '')
                    .replace(/Â©\s*2026.*$/i, '')
                    .replace(/\s+/g, ' ').trim();
                const parts = cleanLocation.split(',').map(v => clean(v).replace(/[.]+$/g, '').trim()).filter(Boolean);
                if (parts.length < 2) return null;
                const cityIdx = parts.findIndex(v => /city\s+corporation|à¦¸à¦¿à¦Ÿà¦¿\s*à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨/i.test(v));
                if (cityIdx >= 0) {
                    return { type:'city', localOffice:parts[0] || '', cityCorporation:parts[cityIdx], upazila:'', district:parts[cityIdx + 1] || parts[parts.length - 1] || '' };
                }
                if (parts.length >= 3) return { type:'local', localOffice:parts[0], upazila:parts[1], district:parts[2] };
                return { type:'local', localOffice:parts[0], upazila:'', district:parts[1] };
            })();
            const officeLocationDistrict = officeLocationGeo?.district || (officeLocationParts.length ? officeLocationParts[officeLocationParts.length - 1].replace(/[.]+$/g, '').trim() : '');

            // eVerify can show the complete Union office only in
            // `Location Of the Registered Office`, for example:
            // `TALMA UNION PARISHAD`
            // while the separate `Registration Office` row contains only
            // `TALMA`. Never discard the more complete eVerify value.
            const officeLocationUnion = (() => {
                const v = clean(registerOfficeLocation);
                return /(?:union\s+parishad|union\b|à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨\s*à¦ªà¦°à¦¿à¦·à¦¦|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨\s*à¦ªà¦°à¦¿à¦·à¦¦|à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨)/i.test(v) ? v : '';
            })();

            const hasCityOffice = !!cityCorporation || !!officeLocationCity || officeLocationGeo?.type === 'city' || isZoneOffice || /city\s+corporation|à¦¸à¦¿à¦Ÿà¦¿\s*à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨/i.test(registerOfficeLocation);
            const hasUnionOffice = !!unionName || !!officeLocationUnion || /union\s*(parishad)?|à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨|à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨/i.test(`${officeRaw} | ${unionRows[0]?.englishValue || unionRows[0]?.value || ''}`);
            const hasPourOffice = !!pourashavaName || /pouroshava|pourashava|à¦ªà§Œà¦°à¦¸à¦­à¦¾/i.test(`${officeRaw} | ${pourRows[0]?.englishValue || pourRows[0]?.value || ''}`);

            if (hasCityOffice) {
                const zoneNumber = zoneMatch?.[1] || '';
                const zone = zoneNumber ? `Zone - ${String(zoneNumber).padStart(2, '0')}` : clean(officeRaw);
                let city = cityCorporation || extractCityCorporation(registerOfficeLocation) || clean(officeRaw);
                const textForCity = `${officeRaw} | ${registerOfficeLocation} | ${allText} | ${allBnText}`;
                if (/dhaka\s+south|à¦¢à¦¾à¦•à¦¾\s*à¦¦à¦•à§à¦·à¦¿à¦£|à¦¦à¦•à§à¦·à¦¿à¦£\s*à¦¸à¦¿à¦Ÿà¦¿/i.test(textForCity)) city = 'Dhaka South City Corporation';
                else if (/dhaka\s+north|à¦¢à¦¾à¦•à¦¾\s*à¦‰à¦¤à§à¦¤à¦°|à¦‰à¦¤à§à¦¤à¦°\s*à¦¸à¦¿à¦Ÿà¦¿/i.test(textForCity)) city = 'Dhaka North City Corporation';
                else if (/mymensingh\s+city|à¦®à§Ÿà¦®à¦¨à¦¸à¦¿à¦‚à¦¹.*à¦¸à¦¿à¦Ÿà¦¿|à¦®à¦¯à¦¼à¦®à¦¨à¦¸à¦¿à¦‚à¦¹.*à¦¸à¦¿à¦Ÿà¦¿/i.test(textForCity)) city = 'Mymensingh City Corporation';
                if (!/city\s+corporation|à¦¸à¦¿à¦Ÿà¦¿\s*à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨/i.test(city)) city = `${city} City Corporation`;
                city = clean(city).replace(/\s+/g, ' ').trim();
                const cityName = city
                    .replace(/\s+(?:South|North)\s+City\s+Corporation$/i, '')
                    .replace(/\s+City\s+Corporation$/i, '')
                    .trim() || 'Dhaka';
                // Registration Office remains the exact eVerify row value.
                result.upazilaPouroshavaUnion = officeLocationDistrict
                    ? `${city}, ${officeLocationDistrict}`
                    : `${city}, ${cityName}`;
            } else if (officeLocationGeo?.type === 'local' && officeLocationGeo.upazila && officeLocationGeo.district) {
                // eVerify's own Registered Office Location is authoritative for this
                // path. Example: GAZNAPUR, NABIGANJ, HABIGANJ.
                // Do not replace the actual eVerify Registration Office value.
                result.upazilaPouroshavaUnion = [officeLocationGeo.upazila, officeLocationGeo.district]
                    .filter(Boolean).join(' ').trim();
            } else if (hasUnionOffice) {
                // Prefer the complete eVerify Location value when it explicitly
                // contains the Union Parishad name. This fixes cases where
                // Registration Office = `TALMA` but eVerify Location =
                // `TALMA UNION PARISHAD`.

                result.upazilaPouroshavaUnion = [upazila, district].filter(Boolean).join(' ').trim();
                if (!result.upazilaPouroshavaUnion && combinedGeoValue) {
                    result.upazilaPouroshavaUnion = combinedGeoValue;
                }
            } else if (hasPourOffice) {

                result.upazilaPouroshavaUnion = [district, upazila].filter(Boolean).join(' ').trim();
                if (!result.upazilaPouroshavaUnion && combinedGeoValue) {
                    result.upazilaPouroshavaUnion = combinedGeoValue;
                }
            } else {
                // Keep the exact eVerify Registration Office row value.
                // If the source gives a combined local-government field but no
                // separate classification, retain its value instead of blanking it.
                if (!result.upazilaPouroshavaUnion) {
                    result.upazilaPouroshavaUnion = combinedGeoValue || findFieldValue([
                        'Upazila/Pouroshava/City Corporation, Zila',
                        'à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦ªà§Œà¦°à¦¸à¦­à¦¾/à¦¸à¦¿à¦Ÿà¦¿ à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨, à¦œà§‡à¦²à¦¾',
                        'Upazila/Pouroshava/Union',
                        'à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦ªà§Œà¦°à¦¸à¦­à¦¾/à¦‡à¦‰à¦¨à¦¿à§Ÿà¦¨',
                        'à¦‰à¦ªà¦œà§‡à¦²à¦¾/à¦ªà§Œà¦°à¦¸à¦­à¦¾/à¦‡à¦‰à¦¨à¦¿à¦¯à¦¼à¦¨'
                    ]);
                }
            }
            return result;

        });
        let data=await extractResult();

        /* =====================================================
           CHECK
        ===================================================== */

        // Wait for complete verified fields, not an arbitrary sleep or a generic table.
        // Do not resubmit CAPTCHA while the original verification may still be loading.
        // V286: person/father/mother names are optional result fields.
        // A partial name set must never block Verify/PDF generation.
        // Keep lookup identity and registrar-office checks mandatory.
        const requiredVerifiedFields = [
            ['brn','???? ??????? ?????'], ['dob','???? ?????'],
            ['registrationOffice','Registration Office']
        ];
        const missing = d => requiredVerifiedFields.filter(([key])=>!String(d?.[key]||'').trim());
        const waitStarted=Date.now();
        let attempt=0, previousSignature='';
        while(true){
            hydrateFromAllFields(data);
            const absent=missing(data);
            const signature=JSON.stringify({rows:data?.allFields?.length||0,missing:absent.map(x=>x[0])});
            if(signature!==previousSignature){
                console.log('[MAKE RESULT POLL]',JSON.stringify({attempt,elapsedMs:Date.now()-waitStarted,rows:data?.allFields?.length||0,missing:absent.map(x=>x[0]),url:page.url()}));
                previousSignature=signature;
            }
            if(!absent.length) break;
            if(Date.now()-waitStarted>=20000){
                const diag=await page.evaluate(()=>({url:location.href,title:document.title,rows:document.querySelectorAll('table tr').length,bodyLength:(document.body?.innerText||'').length,formCount:document.forms.length})).catch(()=>({url:page.url()}));
                console.warn('[MAKE RESULT INCOMPLETE]',JSON.stringify({elapsedMs:Date.now()-waitStarted,attempt,missing:absent.map(x=>x[0]),page:diag}));
                throw new Error('BDRIS result à¦¸à¦®à§à¦ªà§‚à¦°à§à¦£ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ à¦–à¦¾à¦²à¦¿ à¦«à¦¿à¦²à§à¦¡: '+absent.map(x=>x[1]).join(', ')+'à¥¤ PDF à¦¤à§ˆà¦°à¦¿ à¦¬à¦¨à§à¦§ à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡; à¦†à¦¬à¦¾à¦° à¦¯à¦¾à¦šà¦¾à¦‡ à¦•à¦°à§à¦¨à¥¤');
            }
            await new Promise(r=>setTimeout(r,500));
            attempt++;
            try{data=await extractResult();}catch(err){
                console.warn('[MAKE RESULT EXTRACTION RETRY]',String(err?.message||err).slice(0,180));
                if(page.isClosed()) throw err;
            }
        }
        console.log('[MAKE RESULT READY]',JSON.stringify({elapsedMs:Date.now()-waitStarted,attempt,rows:Array.isArray(data?.allFields)?data.allFields.length:0,allFieldsType:Array.isArray(data?.allFields)?'array':typeof data?.allFields,dataKeys:Object.keys(data||{}),presence:{nameBn:Boolean(String(data?.nameBn||'').trim()),nameEn:Boolean(String(data?.nameEn||'').trim()),fatherBn:Boolean(String(data?.fatherBn||'').trim()),fatherEn:Boolean(String(data?.fatherEn||'').trim()),motherBn:Boolean(String(data?.motherBn||'').trim()),motherEn:Boolean(String(data?.motherEn||'').trim()),brn:Boolean(String(data?.brn||'').trim()),dob:Boolean(String(data?.dob||'').trim()),registrationOffice:Boolean(String(data?.registrationOffice||'').trim())}}));

        // Union records can omit the Upazila/District value. Fill only the missing
        // pieces from the cached Bangladesh administrative Geo JSON. City Corporation
        // and Pourashava behaviour is intentionally left unchanged.
        // Registration Office is authoritative: use only the value captured
        // from the actual eVerify `Registration Office` row. No geo/location
        // mapping is allowed to replace or shorten it.
        data.registrationOffice = String(data.registrationOffice || '').replace(/\s+/g, ' ').trim();

        // DIRECT eVerify GEO FIX: resolve District/Upazila from eVerify's own
        // `Location Of the Registered Office` after page.evaluate() returns.
        // This is intentionally outside page.evaluate so the Node-side parser is
        // always available and does not depend on browser-context scope.
        try {
            const locationGeo = extractGeoFromRegisteredOfficeLocation(data?.registerOfficeLocation || '');
            if (locationGeo) {
                data.verifyGeo = locationGeo;
                if (locationGeo.type === 'city') {
                    const city = String(locationGeo.cityCorporation || '').replace(/\s+/g, ' ').trim();
                    const district = String(locationGeo.district || '').replace(/\s+/g, ' ').trim();
                    if (city) {
                        data.upazilaPouroshavaUnion = district ? `${city}, ${district}` : city;
                    }
                } else if (locationGeo.type === 'local') {
                    data.upazilaPouroshavaUnion = [locationGeo.upazila, locationGeo.district]
                        .filter(Boolean).join(' ').trim();

                }
            }
            console.log('[EVERIFY][GEO] Direct Location parser:', JSON.stringify({
                location: data?.registerOfficeLocation || '',
                parsed: data?.verifyGeo || null,
                finalValue: data?.upazilaPouroshavaUnion || ''
            }, null, 2));
        } catch (geoErr) {
            console.warn('[EVERIFY][GEO] Direct Location parse failed:', geoErr.message);
        }

        // V339: GEO FALLBACKS DISABLED.
        // Only the online eVerify "Location Of the Registered Office" parser above
        // may populate upazilaPouroshavaUnion. Do not infer location from permanent
        // address or Bangladesh Geo JSON when the online field is missing/unparseable.

        /* =====================================================
           VERIFIED ONLINE COPY (V202)
        ===================================================== */
        let verifiedScreenshot = '';
        if (captureVerified) {
            // Capture the actual BDRIS eVerify result page before the live page is closed.
            // This is never synthesized from Gemini or from the local PDF template.
            const screenshotBase64 = await page.screenshot({ encoding: 'base64', fullPage: true }).catch(err => { console.error('[MAKE VERIFIED SCREENSHOT]',err.stack||err.message); throw err; });
            verifiedScreenshot = `data:image/png;base64,${screenshotBase64}`;
        }

        /* =====================================================
           CLOSE
        ===================================================== */

        await disposeMakeSession(sessionId, session);

        res.json({

            ok: true,

            data,
            verifiedScreenshot

        });


    } catch (err) {
        const message=String(err?.message||err);
        const pageDiag=await page?.evaluate(()=>({url:location.href,title:document.title,text:(document.body?.innerText||'').slice(0,5000)})).catch(()=>({url:page?.url?.()||'',title:'',text:''}))||{url:'',title:'',text:''};
        const route404=/\/UBRNVerification\/Search(?:[?#]|$)/i.test(String(pageDiag.url||'')) || /The resource cannot be found|Requested URL:\s*\/UBRNVerification\/Search|HTTP\s*404/i.test(String(pageDiag.text||''));
        const noRecord=/no\s*record|not\s*found|does\s*not\s*exist|no\s*data|à¦¤à¦¥à§à¦¯\s*à¦ªà¦¾à¦“à§Ÿà¦¾\s*à¦¯à¦¾à§Ÿà¦¨à¦¿|à¦•à§‹à¦¨à§‹\s*à¦°à§‡à¦•à¦°à§à¦¡\s*à¦ªà¦¾à¦“à§Ÿà¦¾\s*à¦¯à¦¾à§Ÿà¦¨à¦¿/i.test(message+' '+String(pageDiag.text||''));
        const captchaInvalid=/captcha.*(?:incorrect|invalid|à¦­à§à¦²|à¦¸à¦ à¦¿à¦•\s*à¦¨à§Ÿ)|(?:à¦­à§à¦²|à¦¸à¦ à¦¿à¦•\s*à¦¨à§Ÿ).*captcha|CAPTCHA à¦¸à¦ à¦¿à¦• à¦¹à§Ÿà¦¨à¦¿/i.test(message+' '+String(pageDiag.text||''));
        const code=route404?'BDRIS_SEARCH_ROUTE_404':noRecord?'BDRIS_NO_RECORD':captchaInvalid?'BDRIS_CAPTCHA_INVALID':'BDRIS_UPSTREAM_ERROR';
        const userError=route404?'BDRIS à¦®à§‚à¦² à¦¸à¦¾à¦°à§à¦­à¦¾à¦°à§‡ /UBRNVerification/Search à¦ à¦¿à¦•à¦¾à¦¨à¦¾à¦Ÿà¦¿ HTTP 404 à¦¦à¦¿à¦šà§à¦›à§‡à¥¤ BDRIS-à¦à¦° Search route à¦ªà¦°à¦¿à¦¬à¦°à§à¦¤à¦¨/à¦¬à¦¨à§à¦§ à¦†à¦›à§‡; à¦à¦Ÿà¦¿ BRN à¦¬à¦¾ DOB-à¦à¦° à¦­à§à¦² à¦¨à§Ÿà¥¤':noRecord?'No Record: BDRIS-à¦ à¦à¦‡ BRN à¦“ DOB-à¦à¦° à¦œà¦¨à§à¦¯ à¦•à§‹à¦¨à§‹ à¦°à§‡à¦•à¦°à§à¦¡ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤':captchaInvalid?'BDRIS CAPTCHA à¦¸à¦ à¦¿à¦• à¦¹à§Ÿà¦¨à¦¿à¥¤ à¦¨à¦¤à§à¦¨ CAPTCHA à¦¦à¦¿à§Ÿà§‡ à¦†à¦¬à¦¾à¦° à¦šà§‡à¦·à§à¦Ÿà¦¾ à¦•à¦°à§à¦¨à¥¤':message;
        console.error('[MAKE SESSION ERROR]', JSON.stringify({session:String(sessionId).slice(0,8),code,message,url:pageDiag.url,title:pageDiag.title,body:pageDiag.text.slice(0,500)}));
        await disposeMakeSession(sessionId, session);
        res.status(route404?502:500).json({ok:false,code,error:userError,upstreamUrl:pageDiag.url||''});
    } finally {
        activeSubmissions.delete(sessionId);
    }

});



/* =========================================================
   QR GENERATOR
   ---------------------------------------------------------
   No Python dependency. Node 18+ built-in fetch is used to
   obtain a PNG from the QR generator service, then the image
   is returned as a data URL so Puppeteer can embed it in the
   PDF without loading any external resource.
========================================================= */
// Preserve the original QR renderer exactly: QRServer PNG, 600x600, margin=4.
// Only the text payload changes (now the complete format record JSON).
app.post('/api/qr', async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ ok: false, error: 'QR data required' });
    if (Buffer.byteLength(text, 'utf8') > 12000) return res.status(413).json({ ok: false, error: 'QR data too large' });
    const crypto = require('crypto');
    const { spawn } = require('child_process');
    const key = crypto.createHash('sha256').update(text).digest('hex');
    if (!global.__makeQrCache) global.__makeQrCache = new Map();
    if (global.__makeQrCache.has(key)) return res.json({ ok: true, dataUrl: global.__makeQrCache.get(key), generator: 'cache' });
    const script = path.resolve(__dirname, '..', 'qr_generator.py');
    const run = (command, args) => new Promise((resolve, reject) => {
        const child = spawn(command, [...args, script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        const timer = setTimeout(() => { child.kill(); reject(new Error('QR generator timeout')); }, 12000);
        child.stdout.on('data', chunk => stdout += chunk);
        child.stderr.on('data', chunk => stderr += chunk);
        child.on('error', error => { clearTimeout(timer); reject(error); });
        child.on('close', code => {
            clearTimeout(timer);
            if (code !== 0) return reject(new Error(stderr.slice(0, 240) || 'QR generator failed'));
            try {
                const result = JSON.parse(stdout);
                if (result.ok && result.dataUrl?.startsWith('data:image/png;base64,')) return resolve(result.dataUrl);
            } catch (_) {}
            reject(new Error('Invalid local QR output'));
        });
        child.stdin.end(JSON.stringify({ text }));
    });
    try {
        let dataUrl, lastError;
        const runners = process.platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3', []], ['python', []]];
        for (const [command, args] of runners) {
            try { dataUrl = await run(command, args); break; }
            catch (error) { lastError = error; }
        }
        if (!dataUrl) throw lastError || new Error('Local QR generator unavailable');
        global.__makeQrCache.set(key, dataUrl);
        return res.json({ ok: true, dataUrl, generator: 'legacy-local-python' });
    } catch (error) {
        console.warn('[QR]', error.message);
        return res.status(502).json({ ok: false, error: 'Local QR generation failed' });
    }
});

// Restore the Make form entry route used by the /m PDF workflow. Exact paths only; /m/review routes remain untouched.
app.get('/m', (req,res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/m/', (req,res) => res.sendFile(path.join(__dirname, 'index.html')));

app.get('/admin.html',(req,res)=>res.sendFile(path.join(__dirname,'admin.html')));

/* =========================================================
   HOME
========================================================= */

app.get('/', (req, res) => {

    res.sendFile(
        path.join(
            __dirname,
            'index.html'
        )
    );

});


/* =========================================================
   SERVER
========================================================= */

const port =
    process.env.PORT || 3000;



function resolveMakeServerLabPython() {
    const candidates = [
        path.join(process.env.USERPROFILE || '', 'paddle-env', 'Scripts', 'python.exe'),
        path.join(__dirname, '..', 'paddle-env', 'Scripts', 'python.exe'),
        'python'
    ];
    return candidates.find(c => c === 'python' || fs.existsSync(c)) || 'python';
}

function runMakeServerLabCli(payloadObj) {
    return new Promise((resolve, reject) => {
        const { spawn } = require('child_process');
        const pyExe = resolveMakeServerLabPython();
        const labCli = path.join(__dirname, '..', 'captcha_ai', 'lab_ocr_cli.py');
        if (!fs.existsSync(labCli)) return reject(new Error('lab_ocr_cli.py not found'));
        const child = spawn(pyExe, [labCli, '--stdin-b64'], {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: {
                ...process.env,
                FLAGS_use_mkldnn: '0',
                FLAGS_enable_mkldnn: '0',
                FLAGS_use_onednn: '0',
                FLAGS_enable_pir_api: '0',
                OMP_NUM_THREADS: '2',
                MKL_NUM_THREADS: '2',
                PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: 'True'
            }
        });
        let out = '', err = '', done = false;
        const timer = setTimeout(() => {
            if (!done) {
                done = true;
                try { child.kill(); } catch (_) {}
                reject(new Error('lab_ocr_cli timed out'));
            }
        }, 25000);
        child.stdout.on('data', d => { out += d.toString(); });
        child.stderr.on('data', d => { err += d.toString(); });
        child.on('error', e => {
            if (!done) { done = true; clearTimeout(timer); reject(e); }
        });
        child.on('close', code => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (code !== 0) return reject(new Error((err || out || ('exit ' + code)).trim()));
            const lines = out.trim().split(/\r?\n/).filter(Boolean);
            const last = lines[lines.length - 1] || '';
            try {
                resolve(JSON.parse(last));
            } catch (parseErr) {
                reject(new Error('Invalid lab_ocr_cli JSON: ' + last));
            }
        });
        try {
            child.stdin.write(JSON.stringify(payloadObj || {}) + '\n');
            child.stdin.end();
        } catch (writeErr) {
            if (!done) { done = true; clearTimeout(timer); reject(writeErr); }
        }
    });
}

app.get('/captcha-lab', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'captcha_ai', 'captcha_ocr_lab.html'));
});

app.post('/api/lab-display-ocr', async (req, res) => {
    let browser;
    try {
        const b64 = String(req.body?.imageBase64 || '').trim();
        if (!b64) return res.status(400).json({ ok: false, error: 'imageBase64 required' });
        const dataUrl = b64.startsWith('data:') ? b64 : ('data:image/png;base64,' + b64);
        const portNum = Number(process.env.PORT || 3000);
        const labUrl = 'http://127.0.0.1:' + portNum + '/captcha-lab';
        browser = await puppeteer.launch({
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });
        const page = await browser.newPage();
        await page.goto(labUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.evaluate(async (imgDataUrl) => {
            const img = new Image();
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = reject;
                img.src = imgDataUrl;
            });
            window.__LAST_LAB_RESULT__ = null;
            if (typeof loadImage === 'function') {
                await loadImage(img, 'captcha.png', imgDataUrl);
            }
            if (typeof runOcr === 'function') {
                await runOcr();
            }
        }, dataUrl);
        await page.waitForFunction(() => {
            const r = window.__LAST_LAB_RESULT__;
            const exprText = (document.getElementById('exprValue')?.textContent || '').trim();
            return Boolean(r && (r.ok || (exprText && exprText !== 'â€”')));
        }, { timeout: 20000 });
        const displayResult = await page.evaluate(() => {
            const r = window.__LAST_LAB_RESULT__ || {};
            const exprText = (document.getElementById('exprValue')?.textContent || '').trim();
            const ansText = (document.getElementById('ansValue')?.textContent || '').trim();
            return {
                ok: true,
                rawText: r.rawText || exprText || '',
                expr: r.expr || (exprText && exprText !== 'â€”' ? exprText : ''),
                ans: r.ans || (ansText && ansText !== 'â€”' ? ansText : ''),
                rescued: Boolean(r.rescued),
                lines: Array.isArray(r.lines) ? r.lines : []
            };
        });
        console.log('[HTML_LAB_DISPLAY] CAPTCHA:', JSON.stringify({
            expr: displayResult.expr || '',
            ans: displayResult.ans || '',
            rawText: displayResult.rawText || '',
            rescued: Boolean(displayResult.rescued)
        }));
        return res.json(displayResult);
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || String(err) });
    } finally {
        if (browser) await browser.close().catch(() => {});
    }
});

app.post('/api/paddle-ocr', async (req, res) => {
    try {
        const b64 = String(req.body?.imageBase64 || '').trim();
        if (!b64) return res.status(400).json({ ok: false, error: 'imageBase64 required' });
        const result = await runMakeServerLabCli({
            data: b64,
            blueDom: Number(req.body?.blueDom ?? 24),
            greenSup: Number(req.body?.greenSup ?? 10),
            dilateRadius: Number(req.body?.dilateRadius ?? 1),
            minArea: Number(req.body?.minArea ?? 12)
        });
        return res.json(result);
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
});

app.listen(
    port,
    '127.0.0.1',
    () => {

        console.log('');
        console.log(
            '=========================================='
        );
        console.log(
            'ðŸš€ BDRIS SMART AUTO FILL READY'
        );
        console.log(
            '=========================================='
        );
        console.log(
            `ðŸŒ Local: http://localhost:${port}`
        );
        console.log(`ðŸ“± Same-device: http://127.0.0.1:${port}`);
        console.log('â„¹ï¸ If running on a PC, open the PC LAN IP from the phone.');
        console.log('');
        // Warm Chrome in the background after startup so the first Preview does not
        // pay the full browser-launch cost. Fail silently; the normal lazy path remains.
        setTimeout(() => {
            getSharedBrowser().catch(() => {});
        }, 2500);

    }
);
