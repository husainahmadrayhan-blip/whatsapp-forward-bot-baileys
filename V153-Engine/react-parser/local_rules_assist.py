"""Unified Local Rules assistant: Regex baseline + optional local GLiNER2 + fuzzy label hints + Pydantic guard.
All output stays in the existing Local Rules JSON; no separate parser/UI."""
from copy import deepcopy
import re

ALIASES = {
    'person.nameBn': ['ব্যক্তির বাংলা নাম', 'আবেদনকারীর বাংলা নাম', 'শিশুর বাংলা নাম', 'নাম বাংলা', 'name bangla', 'applicant bangla name', 'নাম বাংলায়', 'বাংলা নাম'],
    'person.nameEn': ['ব্যক্তির ইংরেজি নাম', 'আবেদনকারীর ইংরেজি নাম', 'শিশুর ইংরেজি নাম', 'নাম ইংরেজি', 'name english', 'applicant english name', 'ইংরেজি নাম', 'english name'],
    'father.nameBn': ['পিতার বাংলা নাম', 'বাবার বাংলা নাম', 'father bangla name', 'পিতা বাংলা নাম', 'পিতার নাম বাংলা', 'পিতা নাম বাংলায়'],
    'father.nameEn': ['পিতার ইংরেজি নাম', 'বাবার ইংরেজি নাম', 'father english name', 'পিতা ইংরেজি নাম', 'পিতার নাম ইংরেজি', 'father name english'],
    'mother.nameBn': ['মাতার বাংলা নাম', 'মায়ের বাংলা নাম', 'মায়ের বাংলা নাম', 'mother bangla name', 'মাতার নাম বাংলা', 'মাতার নাম বাংলায়'],
    'mother.nameEn': ['মাতার ইংরেজি নাম', 'মায়ের ইংরেজি নাম', 'মায়ের ইংরেজি নাম', 'mother english name', 'মাতার নাম ইংরেজি', 'mother name english'],
}

def _label_match(label):
    """Conservative fuzzy matching for label aliases; returns field or None."""
    label = re.sub(r'\s+', ' ', str(label or '').strip().lower())
    if not label:
        return None
    try:
        from rapidfuzz import process, fuzz
        choices = {alias: path for path, aliases in ALIASES.items() for alias in aliases}
        match = process.extractOne(label, list(choices), scorer=fuzz.WRatio, score_cutoff=88)
        return choices[match[0]] if match else None
    except ImportError:
        from difflib import SequenceMatcher
        best = (0, None)
        for path, aliases in ALIASES.items():
            for alias in aliases:
                score = SequenceMatcher(None, label, alias.lower()).ratio() * 100
                if score > best[0]:
                    best = (score, path)
        return best[1] if best[0] >= 88 else None

def _schema_guard(data):
    """Validate known Local Rules name fields without dropping unknown schema keys."""
    try:
        from pydantic import BaseModel, ConfigDict
        class Person(BaseModel):
            model_config = ConfigDict(extra='allow')
            nameBn: str = ''
            nameEn: str = ''
            birthDate: str = ''
            gender: str = ''
        class Parent(BaseModel):
            model_config = ConfigDict(extra='allow')
            nameBn: str = ''
            nameEn: str = ''
        class LocalRulesData(BaseModel):
            model_config = ConfigDict(extra='allow')
            person: Person
            father: Parent = Parent()
            mother: Parent = Parent()
        parsed = LocalRulesData.model_validate(data)
        return parsed.model_dump(), 'pydantic'
    except ImportError:
        return data, 'schema-lite'
    except Exception:
        return data, 'validation-fallback'

def _assist_header_dates(raw):
    """Extract only explicit DOB-labeled dates, never age or parent DOB lines."""
    try:
        from date_utils import normalize_date, date_matches
    except Exception:
        return ''
    lines = [re.sub(r'[*_]+', '', str(x)).strip() for x in str(raw or '').splitlines()]
    # First prefer applicant header dates. Stop at first parent heading.
    applicant=[]
    for line in lines[:18]:
        if re.search(r'^(?:পিতা|পিতার|বাবা|বাবার|father|মাতা|মাতার|mother)\s*(?:[:ঃ=-]|তথ্য|নাম)?', line, re.I):
            break
        applicant.append(line)
    def scan(candidates, allow_bn_generic=False):
        for line in candidates:
            if not line: continue
            if re.search(r'\b(?:age|বয়স|বয়স)\b',line,re.I): continue
            label = bool(re.search(r'\b(?:date\s*of\s*birth|dob|birth\s*date)\b|জন্ম\s*(?:তারিখ|তারিখ ইংরেজি|তারিখ বাংলা|তারিখই)',line,re.I))
            bn_generic = allow_bn_generic and bool(re.search(r'জন্ম\s*তারিখ',line))
            if not (label or bn_generic): continue
            for _,matched,normalized in date_matches(line):
                if normalized: return normalized
            # No parser inference on label-only or partial strings: date must be explicit.
        return ''
    return scan(applicant) or scan([x for x in lines if re.search(r'জন্ম\s*তারিখ',x)],allow_bn_generic=True)

def _assist_header_gender(raw):
    """Extract gender from applicant header, supporting standalone values."""
    female = re.compile(r'মহিলা|মেয়ে|মেয়ে|নারী|ফিমেল|\bfemale\b', re.I)
    male = re.compile(r'পুরুষ|ছেলে|\bmale\b|\bmel\b', re.I)
    lines = []
    for source in str(raw or '').splitlines()[:14]:
        line = re.sub(r'[*_]+', '', source).strip()
        if re.search(r'পিতার\s*(?:তথ্য|নাম)|father(?:[\'’]s)?\s*(?:information|name)|মাতার\s*(?:তথ্য|নাম)|mother(?:[\'’]s)?\s*(?:information|name)', line, re.I):
            break
        lines.append(line)
    for i,line in enumerate(lines):
        if not line: continue
        # labeled field first; otherwise standalone applicant header token
        labeled = re.search(r'জেন্ডার|লিঙ্গ|লিংগ|\bgender\b|\bsex\b', line, re.I)
        candidate = line
        if labeled and i+1 < len(lines) and not (female.search(line) or male.search(line)):
            candidate += ' ' + lines[i+1]
        if (labeled or (i < 10 and len(line) <= 24 and not re.search(r'\d|:|=',line))) and bool(female.search(candidate)) != bool(male.search(candidate)):
            return 'FEMALE' if female.search(candidate) else 'MALE'
    return ''

def _is_birth_order_line(line):
    return bool(re.search(r'কততম\s*সন্তান|কত\s*তম\s*সন্তান|সন্তানের\s*(?:ক্রম|নম্বর|অবস্থান)|birth\s*order|child\s*order|order\s*of\s*(?:birth|child)', str(line or ''), re.I))

def _target5_label_recovery(raw, result, meta):
    from rules import split_bilingual
    lines=[re.sub(r'[*_]+','',x).strip() for x in str(raw or '').splitlines()]
    # Birth order is never a name value. Applicant header ends at parent section.
    header=[]
    for line in lines[:24]:
        if re.search(r'father(?:[\'’]s)?\s*(?:name|information)|পিতার\s*(?:নাম|তথ্য)|বাবার\s*(?:নাম|তথ্য)|mother(?:[\'’]s)?\s*(?:name|information)|মাতার\s*(?:নাম|তথ্য)|মায়ের\s*(?:নাম|তথ্য)',line,re.I): break
        header.append(line)
    def get_payload(line, patterns):
        for pattern in patterns:
            m=re.search(pattern+r'\s*[:：ঃ=\-]?\s*(.+)$',line,re.I)
            if m:
                val=m.group(1).strip()
                if val and not _is_birth_order_line(val): return val
        return ''
    # Applicant English: English Name, Name English, or Bengali label variants.
    if not result.get('person',{}).get('nameEn'):
        for line in header:
            payload=get_payload(line,[r'(?:Name\s*English|English\s*Name|নাম\s*ইংরেজি|নাম\s*\(ইংরেজি|নাম\s*\(ইংরেজী)'])
            if payload:
                bn,en=split_bilingual(payload); candidate=en or payload
                if candidate and re.search(r'[A-Za-z]',candidate):
                    result.setdefault('person',{})['nameEn']=candidate.strip();meta['filled'].append('person.nameEn(target-label)');break
    # Explicit applicant date labels. Never use parent dates or age.
    if not result.get('person',{}).get('birthDate'):
        try:
            from date_utils import date_matches
            for line in header:
                if re.search(r'age|বয়স|বয়স',line,re.I):continue
                if re.search(r'date\s*of\s*birth|dob|birth\s*date|জন্ম\s*তারিখ|জন্ম\s*তারিখ',line,re.I):
                    for _,_,normalized in date_matches(line):
                        if normalized: result.setdefault('person',{})['birthDate']=normalized;meta['filled'].append('person.birthDate(target-label)');break
                if result.get('person',{}).get('birthDate'):break
        except Exception:pass
    # Gender label with misspelled/short label variants.
    if not result.get('person',{}).get('gender'):
        for line in header:
            if re.search(r'জেন্ডার|লিঙ্গ|লিংগ|gender|sex|মহিলা|মেয়ে|মেয়ে|পুরুষ|ছেলে',line,re.I):
                if re.search(r'মহিলা|মেয়ে|মেয়ে|নারী|female',line,re.I) and not re.search(r'পুরুষ|ছেলে|male',line,re.I):
                    result.setdefault('person',{})['gender']='FEMALE';meta['filled'].append('person.gender(target-label)');break
                if re.search(r'পুরুষ|ছেলে|male',line,re.I) and not re.search(r'মহিলা|মেয়ে|মেয়ে|female',line,re.I):
                    result.setdefault('person',{})['gender']='MALE';meta['filled'].append('person.gender(target-label)');break
    # Mother English spelling variants, plus inline bilingual mother label.
    if not result.get('mother',{}).get('nameEn'):
        for line in lines:
            if re.search(r'মাতার\s*তথ্য|মায়ের\s*তথ্য|mother\s*information',line,re.I): continue
            payload=get_payload(line,[r'(?:Mother(?:[\'’]s)?\s*Name|Mother\s*Name|মাতার\s*নাম|মায়ের\s*নাম|মায়ের\s*নাম|মা\s*নাম\s*ইংরেজি|নাম\s*ইংরোজিতে)'])
            if payload:
                bn,en=split_bilingual(payload);candidate=en or payload
                if candidate and re.search(r'[A-Za-z]',candidate) and len(candidate.split())<=7:
                    result.setdefault('mother',{})['nameEn']=candidate.strip();meta['filled'].append('mother.nameEn(target-label)');break
    # Parent section extraction for emoji-wrapped heading blocks: role heading, then next Bengali/English name lines.
    for idx,line in enumerate(lines):
        norm=re.sub(r'[⭕⚠️❌✅🔴🟢⭐️⭐*_\-]+','',line).strip().lower()
        if norm in ('পিতা','পিত','father','পিতার তথ্য','father information'):
            for nxt in lines[idx+1:idx+5]:
                v=nxt.strip()
                if not v or re.search(r'\d|nid|brn|date|dob|address|ঠিকানা',v,re.I):continue
                bn,en=split_bilingual(v)
                if bn and not result.get('father',{}).get('nameBn'):
                    result.setdefault('father',{})['nameBn']=bn;meta['filled'].append('father.nameBn(target-section)')
                if en and not result.get('father',{}).get('nameEn'):
                    result.setdefault('father',{})['nameEn']=en;meta['filled'].append('father.nameEn(target-section)')
        if norm in ('মাতা','মাত','mother','মাতার তথ্য','mother information'):
            for nxt in lines[idx+1:idx+5]:
                v=nxt.strip()
                if not v or re.search(r'\d|nid|brn|date|dob|address|ঠিকানা',v,re.I):continue
                bn,en=split_bilingual(v)
                if bn and not result.get('mother',{}).get('nameBn'):
                    result.setdefault('mother',{})['nameBn']=bn;meta['filled'].append('mother.nameBn(target-section)')
                if en and not result.get('mother',{}).get('nameEn'):
                    result.setdefault('mother',{})['nameEn']=en;meta['filled'].append('mother.nameEn(target-section)')

def _assist_parent_sections(raw, result, meta):
    """Conservative role-section extraction for decorated and compact parent labels."""
    from rules import split_bilingual
    lines=[re.sub(r'[*_]+','',str(x)).strip() for x in str(raw or '').splitlines()]
    role=None
    label_re=re.compile(r'(father(?:[\'’]s)?\s*(?:name)?|mother(?:[\'’]s)?\s*(?:name)?|পিতার?\s*(?:নাম)?|বাবার?\s*(?:নাম)?|মাতার?\s*(?:নাম)?|মায়ের?\s*(?:নাম)?|মায়ের?\s*(?:নাম)?)\s*[:：ঃ=\-]?\s*',re.I)
    for line in lines:
        if _is_birth_order_line(line):
            continue
        # Inline multiple parent labels (e.g. Bengali + English in one line).
        matches=list(label_re.finditer(line))
        if matches:
            for idx,m in enumerate(matches):
                lbl=m.group(0).lower()
                target='father' if re.search(r'father|পিতা|বাবা',lbl,re.I) else 'mother'
                payload=line[m.end():matches[idx+1].start() if idx+1<len(matches) else len(line)].strip(' :ঃ=-., ')
                bn,en=split_bilingual(payload)
                if bn and not result.get(target,{}).get('nameBn'):
                    result.setdefault(target,{})['nameBn']=bn;meta['filled'].append(target+'.nameBn(parent-label)')
                if en and not result.get(target,{}).get('nameEn'):
                    result.setdefault(target,{})['nameEn']=en;meta['filled'].append(target+'.nameEn(parent-label)')
            # explicit labels update context to last role
            role='father' if re.search(r'father|পিতা|বাবা',matches[-1].group(0),re.I) else 'mother'
            continue
        # Parent heading, often wrapped in emoji/decorations.
        if re.search(r'পিতা|বাবা|father',line,re.I) and len(line)<=36 and not re.search(r'নাম[:：ঃ=]|nid|birth|date|number|তথ্য',line,re.I):
            role='father';continue
        if re.search(r'মাতা|মা|mother',line,re.I) and len(line)<=36 and not re.search(r'নাম[:：ঃ=]|nid|birth|date|number|তথ্য',line,re.I):
            role='mother';continue
        if not role:continue
        if not line or re.search(r'\d|nid|brn|birth|date|mobile|address|village|district|post|office|জাতীয়তা|জন্ম|নিবন্ধন|আইডি|ঠিকানা',line,re.I):continue
        if len(line)>90 or len(line.split())>7:continue
        bn,en=split_bilingual(line)
        if bn and not en and not result.get(role,{}).get('nameBn'):
            result.setdefault(role,{})['nameBn']=bn;meta['filled'].append(role+'.nameBn(section)')
        elif en and not bn and not result.get(role,{}).get('nameEn'):
            result.setdefault(role,{})['nameEn']=en;meta['filled'].append(role+'.nameEn(section)')

def assist(raw, baseline):
    """Enhance missing name fields only. Regex values always win."""
    result = deepcopy(baseline)
    meta = {'rapidfuzz': False, 'pydantic': False, 'gliner2': False, 'onnxruntime': False, 'filled': [], 'rejected': []}
    try:
        import rapidfuzz
        meta['rapidfuzz'] = True
    except Exception:
        pass
    # ONNX Runtime is installed for optional models but not used in this lightweight
    # text helper; avoid importing its heavy runtime on every parser cold start.
    meta['onnxruntime'] = False
    # Fuzzy label aliases fill only blank fields from source-anchored lines.
    try:
        from rules import label_value, split_bilingual
        for source_line in str(raw or '').splitlines():
            label, payload = label_value(source_line)
            path = _label_match(label)
            if not path or not payload:
                continue
            role, field = path.split('.', 1)
            if result.get(role, {}).get(field):
                continue
            bn, en = split_bilingual(payload)
            candidate = bn if field.endswith('nameBn') else en
            if candidate and candidate in source_line:
                result.setdefault(role, {})[field] = candidate
                meta['filled'].append(path+'(fuzzy-label)')
    except Exception:
        pass
    if any(_is_birth_order_line(line) for line in str(raw or '').splitlines()):
        for role in ('father','mother'):
            value=str(result.get(role,{}).get('nameBn') or '').strip()
            if value and (re.fullmatch(r'[০-৯0-9]{1,3}',value) or _is_birth_order_line(value) or re.search(r'কততম|সন্তান',value)):
                result.setdefault(role,{})['nameBn']=''
                meta['rejected'].append(role+'.nameBn(birth-order-contamination)')
    _assist_parent_sections(raw, result, meta)
    _target5_label_recovery(raw, result, meta)
    # New date and gender helpers fill only blank applicant fields, guarded to the header.
    if not result.get('person', {}).get('birthDate'):
        candidate_date = _assist_header_dates(raw)
        if candidate_date:
            result.setdefault('person', {})['birthDate'] = candidate_date
            meta['filled'].append('person.birthDate(date-assist)')
    if not result.get('person', {}).get('gender'):
        candidate_gender = _assist_header_gender(raw)
        if candidate_gender:
            result.setdefault('person', {})['gender'] = candidate_gender
            meta['filled'].append('person.gender(header-assist)')
    missing = any(not result.get(role, {}).get(field) for role, field in (
        ('person','nameBn'),('person','nameEn'),('father','nameBn'),('father','nameEn'),('mother','nameBn'),('mother','nameEn')))
    if missing:
        try:
            from local_gliner import enrich
            enriched, gliner_meta = enrich(raw, result)
            if isinstance(enriched, dict):
                for role in ('person','father','mother'):
                    result.setdefault(role, {})
                    for field in ('nameBn','nameEn'):
                        if not result[role].get(field) and enriched.get(role,{}).get(field):
                            result[role][field] = enriched[role][field]
                            meta['filled'].append(role+'.'+field)
            meta['gliner2'] = bool(gliner_meta.get('enabled'))
            meta['gliner_detail'] = gliner_meta
        except Exception as exc:
            meta['gliner_error'] = type(exc).__name__
    validated, validator = _schema_guard(result)
    if isinstance(validated, dict):
        for role in ('person','father','mother'):
            if role not in result or not isinstance(result[role], dict):
                continue
            validated.setdefault(role, {})
            for field, value in result[role].items():
                if validated[role].get(field) != value:
                    validated[role][field] = value
    meta['pydantic'] = validator == 'pydantic'
    meta['validation'] = validator
    return result, meta
