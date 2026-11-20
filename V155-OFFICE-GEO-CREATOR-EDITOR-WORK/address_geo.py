"""Offline address completion using the supplied BDRIS_MASTER_GEO data."""
import json
import re
import unicodedata
from difflib import SequenceMatcher
from pathlib import Path

GEO_PATH = Path(__file__).with_name('BDRIS_MASTER_GEO.json')
GEO = json.loads(GEO_PATH.read_text(encoding='utf-8'))
DISTRICTS = [(division, district) for division in GEO['divisions'] for district in division['districts']]
GEO_NAMES = {norm for _,d in DISTRICTS for norm in (d.get('nameBn'),d.get('nameEn')) if norm}
GEO_NAMES.update(n for _,d in DISTRICTS for u in d['upazilas'] for n in (u.get('nameBn'),u.get('nameEn')) if n)
GEO_NAMES.update(n for _,d in DISTRICTS for u in d['upazilas'] for un in u['unions'] for n in (un.get('nameBn'),un.get('nameEn')) if n)
FIELD_LABELS = {
    'division': r'বিভাগ|division', 'district': r'জেলা|district',
    'upazila': r'উপজেলা|থানা|upazila|thana',
    'union': r'ইউনিয়ন|ইউনিয়ন|পৌরসভা|union|pourashava',
    'ward': r'ওয়ার্ড(?:\s*নং)?|ওয়ার্ড(?:\s*নং)?|ward(?:\s*no)?',
    'postOfficeBn': r'পোস্ট\s*অফিস|ডাক\s*(?:ঘর|গর|গোর)|ডাগ\s*ঘর|পোঃ',
    'postOfficeEn': r'post\s*office|post\s*off(?:ice)?|\bp\.?o\.?\b',
    'villageBn': r'গ্রাম(?:\s*/\s*রাস্তা)?|গেরাম|মহল্লা', 'villageEn': r'village|\bvill\b',
    'houseRoadBn': r'বাসা\s*/\s*হোল্ডিং|বাসা\s*নং|হোল্ডিং|বাড়ি\s*নং|রোড',
    'houseRoadEn': r'house\s*/\s*holding|house\s*no|road',
    'postCode': r'পোস্ট\s*কোড|ডাক\s*কোড|post\s*code|postal\s*code',
}
LABEL = re.compile(r'^\s*('+'|'.join('(?:'+p+')' for p in FIELD_LABELS.values())+r')\s*[:：ঃ=\-–—]?\s*(.*?)\s*$', re.I)
ROLE = re.compile(r'জন্ম\s*স্থান|জন্মস্থান|birth\s*place|place\s*of\s*birth|স্থায়ী\s*ঠিকানা|স্থায়ী\s*ঠিকানা|permanent\s*address|বর্তমান\s*ঠিকানা|present\s*address', re.I)
BN = re.compile(r'[\u0980-\u09ff][\u0980-\u09ff\s.\-]*')
EN = re.compile(r'[A-Za-z][A-Za-z\s.\-]*')
DIGITS = str.maketrans('০১২৩৪৫৬৭৮৯', '0123456789')

def norm(value):
    text=unicodedata.normalize('NFC',str(value or '')).translate(DIGITS).casefold()
    text=text.replace('কপোরেশন','কর্পোরেশন').replace('করপোরেশন','কর্পোরেশন')
    return re.sub(r'[^\w\u0980-\u09ff]+', '', text)

GEO_NAMES = {norm(name) for name in GEO_NAMES}

def geo_name_line(value):
    return norm(value) in GEO_NAMES

def same(text, item):
    t = norm(text)
    return bool(t and t in {norm(item.get('nameBn')), norm(item.get('nameEn'))})

def resolve_district(value, upazila_hint=''):
    """Unique district resolution: exact, >=90% typo, then unambiguous prefix.

    Never select an ambiguous district based on list ordering. A matching
    upazila may break a tie, but a village name must not override a district.
    """
    needle = norm(value).replace('ণ', 'ন')
    if not needle:
        return None
    ranked = []
    for div, district in DISTRICTS:
        aliases = [norm(district.get(k)).replace('ণ', 'ন') for k in ('nameBn', 'nameEn')]
        aliases = [a for a in aliases if a]
        if needle in aliases:
            score = 3.0
        else:
            similarity = max(SequenceMatcher(None, needle, a).ratio() for a in aliases)
            if similarity >= 0.90:
                score = 2.0 + similarity
            elif len(needle) >= 4 and any(a.startswith(needle) for a in aliases):
                score = 1.0 + len(needle) / max(len(a) for a in aliases if a.startswith(needle))
            else:
                continue
        ranked.append((score, div, district))
    if not ranked:
        return None
    best = max(x[0] for x in ranked)
    winners = [(div, district) for score, div, district in ranked if abs(score-best) < 1e-9]
    if len(winners) == 1:
        return winners[0]
    if upazila_hint:
        narrowed = [(div, district) for div, district in winners
                    if any(same(upazila_hint, u) for u in district.get('upazilas', []))]
        if len(narrowed) == 1:
            return narrowed[0]
    return None

def pick(items, value):
    if not value: return None
    found = [item for item in items if same(value, item)]
    return found[0] if len(found) == 1 else None

def split_languages(value):
    b = BN.search(value); e = EN.search(value)
    return (b.group().strip() if b else '', e.group().strip() if e else '')

def read_blocks(raw):
    blocks = {'birthPlace': [], 'permanentAddress': [], 'presentAddress': []}
    current = 'birthPlace'
    for line in raw.splitlines():
        s = line.strip(' \t*•')
        if not s: continue
        marker = ROLE.search(s)
        if marker:
            name = marker.group().casefold()
            current = ('permanentAddress' if 'স্থায়ী' in name or 'স্থায়ী' in name or 'permanent' in name else
                       'presentAddress' if 'বর্তমান' in name or 'present' in name else 'birthPlace')
        # A person or parent field ends an address section.
        if re.match(r'^(?:পিতার\s*নাম|মাতার\s*নাম|father|mother)\s*[:ঃ：=]',s,re.I):
            current = None
        if current is None and (marker or LABEL.match(s) or geo_name_line(s)):
            if marker: pass
            else: current='birthPlace'
        if current: blocks[current].append(s)
    return blocks

def explicit_values(lines):
    values = {}
    for original in lines:
      # WhatsApp addresses often put several explicitly labeled fields on one line.
      fragments=re.split(r'[,;]\s*(?=(?:'+'|'.join('(?:'+p+')' for p in FIELD_LABELS.values())+r')\s*[:：ঃ=\-–—])',original,flags=re.I)
      for line in fragments:
        m = LABEL.match(line)
        if not m: continue
        label, value = m.groups()
        value = value.strip(' \t,;:ঃ-')
        if not value: continue
        field = next((k for k,p in FIELD_LABELS.items() if re.fullmatch(p,label,re.I)),None)
        if not field: continue
        if field in ('postOfficeBn','postOfficeEn','villageBn','villageEn','houseRoadBn','houseRoadEn'):
            english = re.search(r'[A-Za-z]',value)
            before,after=(value[:english.start()].strip(),value[english.start():].strip()) if english else (value,'')
            bn = before if re.search(r'[\u0980-\u09ff]',before) else ''
            en = after if english else (before if re.search(r'[A-Za-z]',before) else '')
            stem = 'postOffice' if field.startswith('postOffice') else 'houseRoad' if field.startswith('houseRoad') else 'village'
            if bn: values.setdefault(stem+'Bn',bn)
            if en: values.setdefault(stem+'En',en)
            if stem=='postOffice':
                code=re.search(r'(?<![0-9০-৯])([0-9০-৯]{4})(?![0-9০-৯])',value)
                if code:values.setdefault('postCode',code.group(1).translate(DIGITS))
        elif field in ('division','district','upazila','union'):
            bn,en=split_languages(value)
            values.setdefault(field,bn or en or value)
        else: values.setdefault(field,value.translate(DIGITS) if field=='postCode' else value)
    # Standalone geo names in a WhatsApp address block can omit all labels.
    bare=[line.strip() for line in lines if not LABEL.match(line) and not ROLE.search(line) and geo_name_line(line)]
    if not values.get('district'):
        districts=[resolved[1] for line in bare if (resolved := resolve_district(line))]
        if len({d['id'] for d in districts})==1:values['district']=next(line for line in bare if same(line,districts[0]))
    district=(resolve_district(values.get('district')) or (None,None))[1]
    if district:
        if not values.get('upazila'):
            found=[u for u in district['upazilas'] for line in bare if same(line,u)]
            if len({u['id'] for u in found})==1:values['upazila']=next(line for line in bare if same(line,found[0]))
        if not values.get('union'):
            found=[un for u in district['upazilas'] for un in u['unions'] for line in bare if same(line,un)]
            if len({un['id'] for un in found})==1:values['union']=next(line for line in bare if same(line,found[0]))
    return values

def complete_one(lines):
    values = explicit_values(lines)
    report, warnings = {}, []
    if not values: return {}, report, warnings
    labeled=explicit_values([line for line in lines if LABEL.match(line)])
    for field,value in values.items():
        report[field] = {'source':'input' if field in labeled else 'input-order','detail':value}
    if any(item['source']=='input-order' for item in report.values()):
        warnings.append('লেবেল ছাড়া ঠিকানার নাম তালিকার সঙ্গে মিলেছে; ক্রম যাচাই করুন')
    district_match = resolve_district(values.get('district'), values.get('upazila'))
    district_matches = [district_match] if district_match else []
    if len(district_matches) == 1:
        div, district = district_matches[0]
    elif values.get('district'):
        original=values.pop('district')
        report.pop('district',None)
        warnings.append(f'দেওয়া জেলা "{original}" ৬৪ জেলার ডেটায় মেলেনি; জেলা/উপজেলা/ইউনিয়ন/ওয়ার্ড খালি রাখা হয়েছে')
        for field in ('upazila','union','ward'):values.pop(field,None);report.pop(field,None)
        return values,report,warnings
    else:
        # With no district, resolve only a unique upazila/union across the country.
        candidates = [(div,d,u) for div,d in DISTRICTS for u in d['upazilas'] if same(values.get('upazila'),u) or any(same(values.get('union'),un) for un in u['unions'])]
        if len(candidates)!=1:
            warnings.append('জেলা নেই এবং উপজেলা/ইউনিয়ন এককভাবে মেলেনি')
            return values,report,warnings
        div,district,_ = candidates[0]
    def fill(field,value,kind,detail):
        if not values.get(field) and value:
            values[field] = value
            report[field] = {'source':kind,'detail':detail}
    for field,official in (('district',district['nameBn']),('division',div['nameBn'])):
        supplied=values.get(field)
        if supplied and norm(supplied)!=norm(official):
            warnings.append(f'দেওয়া {field} "{supplied}" Geo Data অনুযায়ী "{official}" করা হয়েছে')
            values[field]=official;report[field]={'source':'geo','detail':f'ইনপুট: {supplied}'}
        else: fill(field,official,'geo','জেলার তথ্য')
    fill('country','1','default','দেশের ডিফল্ট')
    # The supplied geo tree has no village or post-office catalog; leave
    # missing values empty rather than adding an unrelated locality.
    upazilas=district['upazilas']
    upazila=pick(upazilas,values.get('upazila'))
    if values.get('upazila') and not upazila:
        original=values.pop('upazila')
        warnings.append(f'দেওয়া উপজেলা "{original}" জেলার ডেটায় মেলেনি; উপজেলা/ইউনিয়ন/ওয়ার্ড খালি রাখা হয়েছে')
        report.pop('upazila',None)
        values.pop('union',None);report.pop('union',None)
        values.pop('ward',None);report.pop('ward',None)
        return values,report,warnings
    if not upazila and values.get('union'):
        candidates=[u for u in upazilas if any(same(values['union'],un) for un in u['unions'])]
        if len(candidates)==1:upazila=candidates[0]
        else:
            original=values.pop('union')
            warnings.append(f'দেওয়া ইউনিয়ন "{original}" জেলায় এককভাবে মেলেনি; ইউনিয়ন/ওয়ার্ড খালি রাখা হয়েছে')
            report.pop('union',None)
            values.pop('ward',None);report.pop('ward',None)
            return values,report,warnings
    if not upazila and upazilas:upazila=upazilas[0]
    if not upazila:
        warnings.append('জেলায় উপজেলা পাওয়া যায়নি');return values,report,warnings
    fill('upazila',upazila['nameBn'],'geo','জেলার প্রথম উপজেলা' if not values.get('union') else 'দেওয়া ইউনিয়নের উপজেলা')
    if values.get('upazila') and values['upazila']!=upazila['nameBn']:
        supplied=values['upazila'];values['upazila']=upazila['nameBn']
        report['upazila']={'source':'geo','detail':f'মেলা ইনপুট: {supplied}'}
        warnings.append(f'দেওয়া উপজেলা "{supplied}" Geo Data অনুযায়ী "{upazila["nameBn"]}" করা হয়েছে')
    unions=upazila.get('unions') or []
    # A usable union must have at least one child ward. Empty-child unions
    # must never be selected as an automatic Geo fallback.
    usable_unions=[un for un in unions if (un.get('wards') or [])]
    union=pick(usable_unions,values.get('union'))

    if values.get('union') and not union:
        requested=pick(unions,values.get('union'))
        if requested and not (requested.get('wards') or []):
            original=values.get('union')
            # The requested union exists but has no child wards. Choose the
            # first union under the SAME upazila that has ward data.
            if usable_unions:
                union=usable_unions[0]
                values['union']=union['nameBn'].strip()
                report['union']={'source':'geo','detail':f'ইনপুট ইউনিয়ন {original}-এ child ward নেই; ward-সহ ইউনিয়ন নেওয়া হয়েছে'}
                values.pop('ward',None);report.pop('ward',None)
                warnings.append(f'ইউনিয়ন "{original}"-এ Child Ward নেই; "{union["nameBn"].strip()}" নেওয়া হয়েছে')
            else:
                values.pop('union',None);report.pop('union',None)
                values.pop('ward',None);report.pop('ward',None)
                warnings.append(f'উপজেলা "{upazila["nameBn"]}"-এর কোনো ইউনিয়নেই Child Ward নেই; ইউনিয়ন/ওয়ার্ড খালি রাখা হয়েছে')
                return values,report,warnings
        else:
            original=values.pop('union')
            warnings.append(f'দেওয়া ইউনিয়ন "{original}" উপজেলার ডেটায় মেলেনি; ইউনিয়ন/ওয়ার্ড খালি রাখা হয়েছে')
            report.pop('union',None)
            values.pop('ward',None);report.pop('ward',None)
            return values,report,warnings

    if not union and usable_unions:
        union=usable_unions[0]
    if union:
        fill('union',union['nameBn'].strip(),'geo','উপজেলার প্রথম Child-Ward-সহ ইউনিয়ন')
    else:
        warnings.append('উপজেলায় Child Ward-সহ ইউনিয়ন পাওয়া যায়নি')
    if union and values.get('union') and values['union']!=union['nameBn'].strip():
        supplied=values['union'];values['union']=union['nameBn'].strip()
        report['union']={'source':'geo','detail':f'মেলা ইনপুট: {supplied}'}
    if union and values.get('ward'):
        wards=union.get('wards') or []
        supplied=norm(values['ward'])
        valid=any(supplied==norm(w.get('wardNumber')) or supplied==norm(w.get('nameBn')) or
                  (re.search(r'[০-৯0-9]+',w.get('nameBn','')) and supplied==norm(re.search(r'[০-৯0-9]+',w['nameBn']).group())) for w in wards)
        if not valid:
            # Never leave Birthplace ward empty when this selected union has child wards.
            # Keep the same upazila + same union and take its first real child ward.
            first=wards[0] if wards else None
            if first:
                value=str(first.get('wardNumber') or '').strip()
                if not value:
                    m=re.search(r'[০-৯0-9]+',first.get('nameBn',''))
                    value=m.group().translate(DIGITS) if m else ''
                if value:
                    supplied=values.get('ward')
                    values['ward']=value
                    report['ward']={'source':'geo','detail':f'ইনপুট ওয়ার্ড {supplied} মেলেনি; নির্বাচিত ইউনিয়নের Child Ward নেওয়া হয়েছে'}
                    warnings.append(f'দেওয়া ওয়ার্ড "{supplied}" মেলেনি; একই ইউনিয়নের ওয়ার্ড "{value}" নেওয়া হয়েছে')
            else:
                values.pop('ward',None); report.pop('ward',None)
    if union and not values.get('ward'):
        wards=union.get('wards') or []
        if wards:
            value = str(wards[0].get('wardNumber') or '')
            if not value:
                m=re.search(r'[০-৯0-9]+',wards[0].get('nameBn',''))
                value=m.group().translate(DIGITS) if m else ''
            fill('ward',value,'geo','ইউনিয়নের প্রথম ওয়ার্ড')
        else:warnings.append('ইউনিয়নের ওয়ার্ড ডেটা নেই; ওয়ার্ড খালি রাখা হয়েছে')
    return values,report,warnings


def canonicalize_address(address):
    """Use exact BDRIS_MASTER_GEO names for select fields; preserve free-text locality."""
    if not isinstance(address, dict): return address
    out = dict(address)
    out['country'] = str(out.get('country') or '1').strip() or '1'
    matched = resolve_district(out.get('district'), out.get('upazila'))
    if not matched: return out
    div,district = matched
    out['division'] = str(div.get('nameBn') or out.get('division') or '').strip()
    out['district'] = str(district.get('nameBn') or out.get('district') or '').strip()
    upazilas=district.get('upazilas') or []
    upazila=pick(upazilas,out.get('upazila'))
    if not upazila and out.get('union'):
        candidates=[u for u in upazilas if any(same(out.get('union'),un) for un in (u.get('unions') or []))]
        if len(candidates)==1: upazila=candidates[0]
    if not upazila: return out
    out['upazila']=str(upazila.get('nameBn') or out.get('upazila') or '').strip()
    unions=upazila.get('unions') or []
    usable_unions=[un for un in unions if (un.get('wards') or [])]
    union=pick(usable_unions,out.get('union'))
    if not union:
        requested=pick(unions,out.get('union'))
        if requested and not (requested.get('wards') or []) and usable_unions:
            union=usable_unions[0]
            out.pop('ward',None)
        elif not out.get('union') and usable_unions:
            union=usable_unions[0]
        else:
            return out
    out['union']=str(union.get('nameBn') or out.get('union') or '').strip()
    wards=union.get('wards') or []
    matched_ward=False
    if out.get('ward') not in (None,''):
        wanted=norm(out.get('ward'))
        for ward in wards:
            number=str(ward.get('wardNumber') or '').strip()
            name=str(ward.get('nameBn') or '').strip()
            m=re.search(r'[০-৯0-9]+',name)
            extracted=m.group().translate(DIGITS) if m else ''
            if wanted in {norm(number),norm(name),norm(extracted)}:
                out['ward']=number or extracted or str(out.get('ward')).strip(); matched_ward=True
                break
    if not matched_ward and wards:
        first=wards[0]; number=str(first.get('wardNumber') or '').strip()
        m=re.search(r'[০-৯0-9]+',str(first.get('nameBn') or ''))
        extracted=m.group().translate(DIGITS) if m else ''
        out['ward']=number or extracted
    return out

def canonicalize_final_addresses(data):
    if not isinstance(data,dict): return data
    for role in ('birthPlace','permanentAddress','presentAddress'):
        if isinstance(data.get(role),dict):
            data[role]=canonicalize_address(data[role])
    return data

def complete_addresses(raw, data):
    reports,warnings = {},[]
    for role,lines in read_blocks(raw).items():
        values,report,notes = complete_one(lines)
        if not values:continue
        for field,default in {'country':'1'}.items():
            if not values.get(field):
                values[field]=default
                report[field]={'source':'default','detail':'ব্যবহারকারীর নির্ধারিত ডিফল্ট'}
        data[role].update(values)
        reports[role] = report
        warnings.extend(role+': '+note for note in notes)
    return reports,warnings
