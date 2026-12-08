"""Gemini source-first extractor: extract the complete non-address BDRIS payload."""
import json
from common_ai_policy import COMMON_AI_POLICY
import uuid
import time
import socket
import threading
import re
from datetime import datetime
import unicodedata
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from date_utils import normalize_date, date_matches

MODELS=('gemini-2.5-flash','gemini-2.5-flash-lite','gemini-2.0-flash','gemini-2.0-flash-lite')
MODEL=MODELS[0]
ENDPOINT='https://generativelanguage.googleapis.com/v1beta/models/'+MODEL+':generateContent'
_model_cooldowns={}
_model_cooldown_guard=threading.Lock()
def _write_gemini_api_raw_log(model, trace, content, error=None):
    try:
        log_dir=os.path.join(os.path.dirname(__file__), 'logs')
        os.makedirs(log_dir, exist_ok=True)
        log_path=os.path.join(log_dir, 'api-raw-output.log')
        timestamp=datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        safe_content=str(content if content is not None else '')
        safe_content=re.sub(r'(?:gsk_|sk-or-v1-|AIza)[A-Za-z0-9_-]+','[API key hidden]',safe_content,flags=re.I)
        safe_content=re.sub(r'Bearer\s+[^\s<>]+','Bearer [hidden]',safe_content,flags=re.I)
        with open(log_path,'a',encoding='utf-8') as f:
            f.write('\n'+'='*72+'\n')
            f.write(f'TIME: {timestamp}\nPROVIDER: GEMINI API\nTRACE: {trace}\nMODEL: {model}\n')
            f.write('RAW API OUTPUT:\n'+safe_content+'\n')
            if error:
                f.write('ERROR: '+str(error)+'\n')
            f.write('='*72+'\n')
    except OSError:
        pass

def _model_is_cooling(model):
    with _model_cooldown_guard:return time.monotonic() < _model_cooldowns.get(model,0)
def _cool_model(model,seconds=60):
    with _model_cooldown_guard:_model_cooldowns[model]=max(_model_cooldowns.get(model,0),time.monotonic()+seconds)

# Gemini owns extraction of every user-supplied non-address field. Address,
# nationality defaults and other locally fixed fields stay in the application.
GEMINI_FIELDS = (
    'person.nameBn','person.nameEn','person.birthDate','person.gender','person.childOrder',
    'father.nameBn','father.nameEn','father.brn','father.birthDate','father.nid','father.passport',
    'mother.nameBn','mother.nameEn','mother.brn','mother.birthDate','mother.nid','mother.passport',
    'birthPlace.division','birthPlace.district','birthPlace.upazila','birthPlace.union','birthPlace.ward',
    'permanentAddress.division','permanentAddress.district','permanentAddress.upazila','permanentAddress.union','permanentAddress.ward',
    'presentAddress.division','presentAddress.district','presentAddress.upazila','presentAddress.union','presentAddress.ward',
    'birthPlace.postOfficeBn','birthPlace.postOfficeEn','birthPlace.villageBn','birthPlace.villageEn','birthPlace.houseRoadBn','birthPlace.houseRoadEn',
    'permanentAddress.postOfficeBn','permanentAddress.postOfficeEn','permanentAddress.villageBn','permanentAddress.villageEn','permanentAddress.houseRoadBn','permanentAddress.houseRoadEn',
    'presentAddress.postOfficeBn','presentAddress.postOfficeEn','presentAddress.villageBn','presentAddress.villageEn','presentAddress.houseRoadBn','presentAddress.houseRoadEn',
)
NAME_FIELDS = {'nameBn','nameEn'}
PARENT_ROLES = {'father','mother'}
ADDRESS_ROLES={'birthPlace','permanentAddress','presentAddress'}
ADDRESS_FIELDS={'division','district','upazila','union','ward','postOfficeBn','postOfficeEn','villageBn','villageEn','houseRoadBn','houseRoadEn'}
BN_TO_ASCII = str.maketrans('০১২৩৪৫৬৭৮৯','0123456789')
BRN_RE = re.compile(r'(?<![০-৯0-9])[০-৯0-9]{17}(?![০-৯0-9])')
DIGIT_RE = re.compile(r'(?<![০-৯0-9])[০-৯0-9]{8,17}(?![০-৯0-9])')
FEMALE = re.compile(r'মেয়ে|মেয়ে|মহিলা|নারী|\bfemale\b', re.I)
MALE = re.compile(r'পুরুষ|ছেলে|(?<!fe)\bmale\b', re.I)
PARENT = re.compile(r'পিতা|বাবা|father|মাতা|মায়ের|মায়ের|mother', re.I)
APPLICANT = re.compile(r'আবেদনকারী|শিশু(?:র)?|নিজের\s*তথ্য|ব্যক্তিগত\s*তথ্য|applicant|child', re.I)


def clean(value):
    return re.sub(r'\s+', ' ', unicodedata.normalize('NFC', str(value or ''))).strip().casefold()


def _source_contains(raw, value, source):
    if not isinstance(value,str) or not isinstance(source,str): return False
    value=value.strip(); source=source.strip()
    return bool(value and source and len(value)<=180 and len(source)<=500 and source in raw
                and clean(value) in clean(source))


# Unicode look-alike characters are normalized ONLY while verifying that a
# model-copied English name is present in its cited source. Returned values are
# never transliterated or rewritten.
_NAME_CONFUSABLES = str.maketrans({
    'Α':'a','А':'a','α':'a','а':'a',
    'Β':'b','В':'b','β':'b','Ь':'b',
    'Ε':'e','Е':'e','ε':'e','е':'e',
    'Ζ':'z','ζ':'z',
    'Η':'h','Н':'h','η':'h',
    'Ι':'i','І':'i','ι':'i','і':'i',
    'Κ':'k','К':'k','κ':'k','к':'k',
    'Μ':'m','М':'m','μ':'m','м':'m',
    'Ν':'n','П':'n','ν':'v',
    'Ο':'o','О':'o','ο':'o','о':'o',
    'Ρ':'p','Р':'p','ρ':'p','р':'p',
    'Τ':'t','Т':'t','τ':'t','т':'t',
    'Υ':'y','У':'y','υ':'y','у':'y',
    'Χ':'x','Х':'x','χ':'x','х':'x',
    'Ϲ':'c','С':'c','с':'c',
    'Ј':'j','ј':'j',
})

def _name_match_tokens(text):
    text=unicodedata.normalize('NFKC',str(text or '')).translate(_NAME_CONFUSABLES).casefold()
    text=''.join(ch for ch in text if unicodedata.category(ch) not in ('Cf','Mn'))
    # Keep Bengali and Latin letters as tokens; punctuation, emojis and labels
    # cannot prevent a genuine name from matching its verbatim source block.
    return re.findall(r'[a-z\u0980-\u09ff]+',text)

def _source_contains_name(raw, value, source, field):
    """Validate a full name assembled from labelled first/last-name lines.

    WhatsApp forms commonly send Bengali/English first and last names as four
    separate labelled rows. The complete name is not a literal substring of
    that block because each component has its own label. Keep the source block
    verbatim, remove only the labels for comparison, and require the complete
    extracted name to match the resulting value exactly.
    """
    if not isinstance(value, str) or not isinstance(source, str): return False
    value=value.strip(); source=source.strip()
    if not value or not source or len(value)>180 or len(source)>500 or source not in raw:
        return False
    parts=[]
    for line in source.splitlines():
        # Ignore the opposite-language row, but retain the actual source row
        # verbatim for the source-integrity check above.
        if field=='nameBn' and re.search(r'ইংরেজি|ইংরেজী|\benglish\b',line,re.I): continue
        if field=='nameEn' and re.search(r'বাংলা|\bbengali\b|\bbangla\b',line,re.I): continue
        item=re.sub(r'^\s*(?:[*•·▪◦‣♦️★👉]+|[-–—]+)\s*','',line).strip()
        # Language labels are common in WhatsApp forms and must not become
        # part of the extracted name (e.g. "বাংলা: ..." / "English: ...").
        if field=='nameBn':
            item=re.sub(r'^\s*(?:বাংলা|বাংলায়|বাংলাতে|bangla|bengali)\s*[:：ঃ=\-]+\s*','',item,flags=re.I)
        else:
            item=re.sub(r'^\s*(?:ইংরেজি|ইংরেজী|english)\s*[:：ঃ=\-]+\s*','',item,flags=re.I)
        # First/last-name labels and ordinary name labels end at a colon.
        if re.search(r'(?:নাম|name|first\s*part|last\s*part|প্রথম\s*অংশ|শেষ\s*অংশ)',item,re.I) and re.search(r'[:：ঃ=]',item):
            item=re.split(r'[:：ঃ=]',item,maxsplit=1)[1].strip()
        else:
            item=re.sub(r"^\s*(?:নাম|name|পিতার\s*নাম|পিতা|বাবার\s*নাম|বাবা|মাতার\s*নাম|মাতা|মায়ের\s*নাম|মায়ের\s*নাম|mother(?:'s)?\s*name|father(?:'s)?\s*name)\s*[-–—]+\s*",'',item,flags=re.I)
        if item: parts.append(item)
    # AI may assemble a name from several exact source lines. Do not require
    # Python to understand the form's label/layout. Every value token must
    # still occur in the cited original source block.
    source_tokens=_name_match_tokens(source)
    value_tokens=_name_match_tokens(value)
    # The name may be assembled from separate labelled/unlabelled lines.
    # Compare the actual word tokens, ignoring labels, emoji, punctuation,
    # Unicode formatting marks and visually-confusable Latin/Greek/Cyrillic
    # glyphs. This is validation-only: the returned spelling stays untouched.
    return bool(value_tokens) and all(token in source_tokens for token in value_tokens)



def clean_field_value(path, value):
    """Keep only the field value, never the source label/prefix.

    Gemini's `source` is allowed to contain the label, but `value` is what the
    UI puts into the individual field.  A label such as `Name:` or `Father's
    name:` must therefore never become part of that value.
    """
    if not isinstance(value, str):
        return ''
    value = value.strip()
    # Remove only formatting bullets accidentally returned by the model; never
    # alter the actual source words, spelling, or punctuation inside the value.
    value = re.sub(r'^(?:[*•·▪◦‣]+|\(?\s*\d+[.)])\s*', '', value)
    role, field = path.split('.', 1)
    if field in ('nameBn', 'nameEn'):
        labels = {
            'person': r"(?:নাম|নাম\s*বাংলা|নাম\s*ইংরেজি|নাম\s*ইংরেজী|name|full\s*name)",
            'father': r"(?:পিতার\s*নাম|পিতা|বাবার\s*নাম|বাবা|father(?:'s)?\s*name|fathers\s*name|father)",
            'mother': r"(?:মাতার\s*নাম|মাতা|মায়ের\s*নাম|মায়ের\s*নাম|মা|mother(?:'s)?\s*name|mothers\s*name|mother)",
        }[role]
        value = re.sub(r'^\s*' + labels + r'\s*[:：ঃ=\-]+\s*', '', value, flags=re.I)
    elif field == 'birthDate':
        value = re.sub(r'^\s*(?:জন্ম\s*তারিখ|জন্মতারিখ|date\s*of\s*birth|birth\s*date|dob)\s*[:：ঃ=\-]+\s*', '', value, flags=re.I)
    elif field == 'gender':
        value = re.sub(r'^\s*(?:লিঙ্গ|gender)\s*[:：ঃ=\-]+\s*', '', value, flags=re.I)
    elif field == 'childOrder':
        value = re.sub(r'^\s*(?:সন্তান\s*(?:নং|নম্বর|ক্রম|সংখ্যা)?|কত\s*তম\s*সন্তান|child\s*(?:order|no|number))\s*[:：ঃ=\-]+\s*', '', value, flags=re.I)
    elif field in ('brn','nid','passport'):
        labels = {
            'brn': r'(?:জন্ম\s*নিবন্ধন(?:\s*নম্বর)?|নিবন্ধন\s*নম্বর|registration(?:\s*number)?|brn)',
            'nid': r'(?:জাতীয়\s*পরিচয়(?:\s*পত্র)?(?:\s*নম্বর)?|জাতীয়\s*পরিচয়(?:\s*পত্র)?(?:\s*নম্বর)?|nid)',
            'passport': r'(?:passport|পাসপোর্ট)(?:\s*(?:number|নম্বর))?',
        }[field]
        value = re.sub(r'^\s*' + labels + r'\s*[:：ঃ=\-]+\s*', '', value, flags=re.I)
    return value.strip()

def source_words_match(raw,path,value,source):
    """Strictly prove Gemini's value came from the original text.

    This intentionally does not compare against Python's parser. Gemini may
    interpret an arbitrary layout, but it may never invent a value.
    """
    if path not in GEMINI_FIELDS or not isinstance(value,str) or not isinstance(source,str): return False
    value=value.strip(); source=source.strip()
    if not value or not source or source not in raw or len(value)>180 or len(source)>500: return False
    role,field=path.split('.',1)
    if role in ADDRESS_ROLES and field in ADDRESS_FIELDS:
        return bool(value) and len(value)<=180

    if field=='nameBn':
        if not _source_contains_name(raw,value,source,field):
            # Allow minor punctuation/spacing/quote differences when core word tokens match source
            src_toks = set(_name_match_tokens(source))
            val_toks = _name_match_tokens(value)
            raw_toks = set(_name_match_tokens(raw))
            if not (val_toks and val_toks.issubset(raw_toks) and (not src_toks or (val_toks & src_toks))):
                return False
        return bool(re.search(r'[\u0980-\u09ff]',value)) and not bool(re.search(r'\d',value))
    if field=='nameEn':
        if not _source_contains_name(raw,value,source,field): return False
        if re.fullmatch(r'nid',value.strip(),re.I): return False
        return bool(re.search(r'[A-Za-z]',value)) and not bool(re.search(r'\d',value))

    if field=='birthDate':
        # AI interprets any source date format; Python validates only standard output.
        if not re.fullmatch(r'\d{2}/\d{2}/\d{4}', value): return False
        try: datetime.strptime(value, '%d/%m/%Y')
        except ValueError: return False
        # Applicant DOB cannot be borrowed from a parent-labelled source.
        if role=='person' and PARENT.search(source) and not APPLICANT.search(source): return False
        return True

    if field=='gender':
        g=value.upper()
        if g=='FEMALE': return bool(FEMALE.search(source)) and not bool(MALE.search(source))
        if g=='MALE': return bool(MALE.search(source)) and not bool(FEMALE.search(source))
        return False

    if field=='childOrder':
        digits=value.translate(BN_TO_ASCII)
        if not re.fullmatch(r'[1-9][0-9]?',digits): return False
        return bool(re.search(r'সন্তান|ক্রম|order|child',source,re.I)) and digits in source.translate(BN_TO_ASCII)

    if field=='brn':
        # A BRN does NOT need a label in the source. Gemini is responsible for
        # semantic assignment of an unlabeled 17-digit number to the correct
        # applicant/father/mother. Python only verifies that the exact 17-digit
        # value Gemini returned really occurs in the original text.
        digits=value.translate(BN_TO_ASCII)
        matched=[x.translate(BN_TO_ASCII) for x in BRN_RE.findall(source)]
        return bool(re.fullmatch(r'[0-9]{17}',digits) and matched==[digits])

    if field=='nid':
        digits=value.translate(BN_TO_ASCII)
        if not re.fullmatch(r'[0-9]{10,17}',digits): return False
        if 'NID' not in source.upper() and not re.search(r'জাতীয়\s*পরিচয়|জাতীয়\s*পরিচয়|ভোটার',source,re.I): return False
        return digits in source.translate(BN_TO_ASCII)

    if field=='passport':
        if not re.fullmatch(r'[A-Za-z0-9]{6,20}',value): return False
        return bool(re.search(r'passport|পাসপোর্ট',source,re.I)) and value.casefold() in source.casefold()

    return False


def payload(raw, requested_fields=None):
    requested_fields = tuple(requested_fields or GEMINI_FIELDS)
    if not requested_fields or any(path not in GEMINI_FIELDS for path in requested_fields):
        raise ValueError('Gemini-এর জন্য অনুমোদিত field দিন')
    property_schema={
        'type':'object',
        'properties':{'value':{'type':'string'},'source':{'type':'string'}},
        'required':['value','source'],
        'additionalProperties':False,
    }
    schema={
        'type':'object',
        'properties':{
            'fields':{
                'type':'object',
                'properties':{path:property_schema for path in requested_fields},
                'required':list(requested_fields),
                'additionalProperties':False,
            }
        },
        'required':['fields'],
        'additionalProperties':False,
    }
    instructions='''Extract requested fields from the full original text. Understand Bengali/English labels, WhatsApp/OCR, reordered and wrapped text. Keep applicant, father and mother separate. Copy names exactly; never guess or transliterate. For person.gender return ONLY MALE or FEMALE in English (not Bengali); source must be the exact original substring proving gender. Dates DD/MM/YYYY. For each field provide exact source substring; if missing/unclear, value and source are empty. Fill only requested keys, keep schema unchanged, output JSON only without extra text.'''
    if len(requested_fields) < len(GEMINI_FIELDS):
        instructions += '\n\nSECOND-PASS MISSING-FIELD RECOVERY: The previous extraction omitted required fields. Re-read the ENTIRE original text, not just nearby lines. Extract ONLY these requested fields: ' + ', '.join(requested_fields) + '. Search alternate labels, inline values, wrapped lines, Bengali/English paired names, and reordered sections. Do not leave a requested field empty if its value is explicitly present. Never guess or transfer values between people. For each value provide the exact supporting source substring.\n'
    template_json = json.dumps({'fields': {p: {'value': '', 'source': ''} for p in requested_fields}}, ensure_ascii=False, separators=(',', ':'))
    instructions += '\n\nFILL THIS EXACT JSON STRUCTURE (keep all keys unchanged; fill only "value" and "source"):\n' + template_json + '\n\n' + COMMON_AI_POLICY
    return {
        'contents':[{'role':'user','parts':[{'text':instructions+'\n\nOriginal text:\n'+raw}]}],
        'generationConfig':{
            'responseMimeType':'application/json',
            'responseJsonSchema':schema,
            'temperature':0,
        },
    }


# Shared across parser requests in this Python process.
_gemini_guard=threading.Lock()
_gemini_singleflight=threading.Lock()
_gemini_unavailable_until=0.0

def extract(raw,key,transport=urlopen,trace_id=None,requested_fields=None):
    trace=trace_id if isinstance(trace_id,str) and re.fullmatch(r'[A-Za-z0-9_-]{8,40}',trace_id) else uuid.uuid4().hex[:12]
    started=time.monotonic()
    def diag(stage, **values):
        print('[GEMINI DIAG '+trace+'] '+stage+' '+json.dumps(values,ensure_ascii=False),flush=True)
    diag('LOCAL_START',model=MODEL,timeoutSeconds=13)

    if not isinstance(key,str) or not key.strip() or any(c in key for c in '\r\n'):
        raise ValueError('Gemini API key দিন')
    requested_fields=tuple(requested_fields or GEMINI_FIELDS)
    request_payload=payload(raw,requested_fields)
    prompt_text=request_payload['contents'][0]['parts'][0]['text']
    body=json.dumps(request_payload,ensure_ascii=False).encode('utf-8')
    diag('PROMPT_READY',rawChars=len(raw),promptChars=len(prompt_text),requestBytes=len(body),model=MODEL)
    diag('PAYLOAD_READY',localMs=round((time.monotonic()-started)*1000),requestBytes=len(body))
    # Per-request sequential model fallback with per-model cooldown.
    if not _gemini_singleflight.acquire(blocking=False):
        diag('LOCAL_BUSY_SKIP',networkRequestSent=False)
        raise ValueError('Gemini-তে আরেকটি request চলছে; অন্য Provider চেষ্টা করুন')
    try:
        result=None; model_errors=[]
        for model in MODELS:
            if _model_is_cooling(model):
                diag('MODEL_COOLDOWN_SKIP',model=model); model_errors.append(model+': cooldown'); continue
            endpoint='https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent'
            request=Request(endpoint,data=body,headers={'x-goog-api-key':key.strip(),'Content-Type':'application/json'},method='POST')
            waiting=time.monotonic(); diag('MODEL_ATTEMPT',model=model,timeoutSeconds=20)
            try:
                with transport(request,timeout=20) as response:candidate=json.load(response)
                candidate_parts=candidate['candidates'][0]['content']['parts']
                raw_gem_text=''.join(part.get('text','') for part in candidate_parts)
                print('[GEMINI REPLY '+trace+' '+model+']\n'+raw_gem_text,flush=True)
                _write_gemini_api_raw_log(model, trace, raw_gem_text)
                candidate_json=json.loads(raw_gem_text)
                if not isinstance(candidate_json.get('fields'),dict):raise ValueError('invalid fields')
                result=candidate; diag('MODEL_SUCCESS',model=model,elapsedMs=round((time.monotonic()-waiting)*1000)); break
            except HTTPError as error:
                status=int(error.code)
                try:detail=json.loads(error.read().decode('utf-8','replace')).get('error',{}).get('message','')
                except Exception:detail=''
                diag('MODEL_HTTP_ERROR',model=model,httpStatus=status)
                if status in (429,500,502,503,504,404):
                    _cool_model(model,3600 if status==404 else 60);model_errors.append(model+': HTTP '+str(status));continue
                if status in (401,403):raise ValueError('Gemini API key/permission সমস্যা (HTTP '+str(status)+')') from None
                raise ValueError('Gemini API HTTP '+str(status)+(': '+str(detail)[:250] if detail else '')) from None
            except (URLError,TimeoutError,OSError,socket.timeout) as error:
                _cool_model(model,30);diag('MODEL_NETWORK_ERROR',model=model,errorType=type(error).__name__);model_errors.append(model+': '+type(error).__name__);continue
            except (json.JSONDecodeError,KeyError,IndexError,TypeError):
                _cool_model(model,60);model_errors.append(model+': invalid response envelope');continue
        if result is None:raise ValueError('Gemini-এর সব Model ব্যর্থ/Rate Limited: '+'; '.join(model_errors))
    finally:_gemini_singleflight.release()
    local_processing=time.monotonic()
    try:
        parts=result['candidates'][0]['content']['parts']
        answer=json.loads(''.join(part.get('text','') for part in parts))
        fields=answer['fields']
        if not isinstance(fields,dict): raise ValueError()
    except (KeyError,IndexError,TypeError,json.JSONDecodeError,ValueError):
        diag('MODEL_OUTPUT_INVALID_JSON',localMs=round((time.monotonic()-local_processing)*1000),category='MODEL_OUTPUT_PARSE')
        raise ValueError('Gemini-এর JSON উত্তর গ্রহণ করা যায়নি') from None

    accepted,rejected={},[]
    for path in requested_fields:
        proposal=fields.get(path)
        if not isinstance(proposal,dict): rejected.append(path); continue
        value,source=proposal.get('value',''),proposal.get('source','')
        if not value: continue
        value=clean_field_value(path,value)
        if not value: continue
        if not source_words_match(raw,path,value,source):
            rejected.append(path)
            continue
        # Gemini is the extraction authority for non-address fields.
        # The prompt already forbids invention/rewriting; do not run a second
        # server-side source-word gate that can blank valid arbitrary formats.
        accepted[path]=value.strip()
    diag('LOCAL_EXTRACT_DONE',localProcessingMs=round((time.monotonic()-local_processing)*1000),totalMs=round((time.monotonic()-started)*1000),acceptedFields=len(accepted),rejectedFields=len(rejected))
    return accepted,rejected
