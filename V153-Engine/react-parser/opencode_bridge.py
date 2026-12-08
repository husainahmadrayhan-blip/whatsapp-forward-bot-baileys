"""V153 adapter for the local OpenCode Browser Bridge."""
import json
import re
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from gemini_bridge import payload, GEMINI_FIELDS, clean_field_value, source_words_match

BRIDGE_URL = 'http://127.0.0.1:4177'
BRIDGE_KEY_FILE = Path(r'C:\Users\rayhan\Desktop\OpenCodeBrowserBridge\BRIDGE-KEY.txt')
TIMEOUT = 120

def _key():
    try:
        value = BRIDGE_KEY_FILE.read_text(encoding='utf-8').strip()
    except OSError:
        value = ''
    if not value:
        raise ValueError('OpenCode Bridge Key পাওয়া যায়নি; PC-তে OpenCodeBrowserBridge চালু করুন')
    return value

def _call(route, body=None, timeout=TIMEOUT):
    headers = {'X-Bridge-Token': _key(), 'Accept': 'application/json'}
    data = None
    if body is not None:
        headers['Content-Type'] = 'application/json'
        data = json.dumps(body, ensure_ascii=False).encode('utf-8')
    req = Request(BRIDGE_URL + route, data=data, headers=headers, method='POST' if body is not None else 'GET')
    try:
        with urlopen(req, timeout=timeout) as response:
            result = json.load(response)
    except HTTPError as error:
        if error.code == 401:
            raise ValueError('OpenCode Bridge authentication ব্যর্থ; local key পরীক্ষা করুন') from None
        raise ValueError('OpenCode Bridge HTTP ' + str(error.code)) from None
    except (URLError, TimeoutError, OSError) as error:
        raise ValueError('OpenCode Bridge সংযোগ নেই; PC-তে Backend চালু আছে কি না দেখুন (' + type(error).__name__ + ')') from None
    if isinstance(result, dict) and result.get('error'):
        raise ValueError(str(result['error'])[:400])
    return result

def models():
    result = _call('/bridge/models', timeout=12)
    rows = (result.get('models') or {}).get('data') or []
    providers = (result.get('providers') or {}).get('data') or []
    names = {p.get('id'): p.get('name') or p.get('id') for p in providers if isinstance(p, dict)}
    out = []
    for item in rows:
        if not isinstance(item, dict) or item.get('type') != 'chat' or item.get('enabled') is False:
            continue
        pid = str(item.get('providerID') or '').strip()
        mid = str(item.get('modelID') or item.get('id') or '').strip()
        if pid and mid:
            out.append({'id': pid + '::' + mid, 'providerID': pid, 'modelID': mid,
                        'name': str(item.get('name') or mid), 'provider': names.get(pid, pid)})
    return {'models': out, 'count': len(out)}

def _ask_json(raw, provider_id, model_id, requested_fields):
    request_payload = payload(raw, requested_fields=requested_fields)
    prompt = request_payload['contents'][0]['parts'][0]['text']
    schema = request_payload['generationConfig']['responseJsonSchema']
    prompt += '\n\nReturn ONLY one JSON object matching this exact JSON schema (no Markdown):\n'
    prompt += json.dumps(schema, ensure_ascii=False)
    import time
    _t0 = time.perf_counter()
    created = _call('/bridge/session', {})
    _ts = time.perf_counter()
    session_id = (created.get('data') or {}).get('id') or created.get('id')
    if not session_id:
        raise ValueError('OpenCode Session তৈরি হয়নি')
    _call('/bridge/prompt', {'sessionID': session_id, 'text': prompt,
                             'providerID': provider_id, 'modelID': model_id})
    _tp = time.perf_counter()
    _call('/bridge/wait/' + session_id, {}, timeout=TIMEOUT)
    _tw = time.perf_counter()
    messages = _call('/bridge/messages/' + session_id, timeout=15)
    _tm = time.perf_counter()
    print('[OPENCODE TIMING] ' + json.dumps({'sessionMs':round((_ts-_t0)*1000),'promptMs':round((_tp-_ts)*1000),'waitMs':round((_tw-_tp)*1000),'messagesMs':round((_tm-_tw)*1000),'totalMs':round((_tm-_t0)*1000),'model':model_id},ensure_ascii=True),flush=True)
    rows = messages.get('data') or []
    assistant = [row for row in rows if isinstance(row, dict) and row.get('type') == 'assistant']
    assistant.sort(key=lambda row: (row.get('time') or {}).get('created', 0), reverse=True)
    if not assistant:
        raise ValueError('OpenCode থেকে Assistant উত্তর পাওয়া যায়নি')
    text = ''.join(part.get('text', '') for part in (assistant[0].get('content') or [])
                   if isinstance(part, dict) and part.get('type') == 'text').strip()
    fence = chr(96) * 3
    text = re.sub(r'^\s*' + re.escape(fence) + r'(?:json)?\s*|\s*' + re.escape(fence) + r'\s*$', '', text, flags=re.I)
    try:
        fields = json.loads(text).get('fields')
        if not isinstance(fields, dict):
            raise ValueError()
        return fields
    except (ValueError, TypeError, AttributeError):
        raise ValueError('OpenCode-এর উত্তর বৈধ JSON নয়; নির্বাচিত Model JSON নির্দেশনা মানেনি') from None

def _validate(raw, fields, requested_fields):
    accepted, rejected = {}, []
    for field in requested_fields:
        item = fields.get(field)
        if not isinstance(item, dict):
            rejected.append(field)
            continue
        value = clean_field_value(field, item.get('value', ''))
        source = item.get('source', '')
        if not value:
            continue
        if field.split('.', 1)[0] in ('birthPlace', 'permanentAddress', 'presentAddress') and field.split('.', 1)[1] in ('division', 'district', 'upazila', 'union', 'ward'):
            from gemini_bridge import clean
            if clean(value) not in clean(raw):
                rejected.append(field)
                continue
        if not source_words_match(raw, field, value, source):
            rejected.append(field)
            continue
        accepted[field] = value.strip()
    return accepted, rejected

def extract(raw, model, requested_fields=None):
    requested_fields = tuple(requested_fields or GEMINI_FIELDS)
    if not isinstance(model, str) or '::' not in model:
        available = models().get('models') or []
        if not available:
            raise ValueError('OpenCode-এ কোনো Chat Model পাওয়া যায়নি')
        model = next((item['id'] for item in available if item.get('id') == 'opencode::deepseek-v4.1-flash-free'), available[0]['id'])
    provider_id, model_id = [part.strip() for part in model.split('::', 1)]
    if not provider_id or not model_id:
        raise ValueError('OpenCode Model ID সঠিক নয়')

    fields = _ask_json(raw, provider_id, model_id, requested_fields)
    accepted, rejected = _validate(raw, fields, requested_fields)

    # Targeted second pass mirrors V153's existing Gemini recovery strategy:
    # retry only source-present core fields that the first model response omitted.
    core = ('person.nameBn','person.nameEn','person.birthDate','person.gender',
            'father.nameBn','father.nameEn','mother.nameBn','mother.nameEn')
    def has_source_evidence(field):
        raw_text = str(raw or '').lower()
        # ASCII labels plus Unicode escapes avoid Windows console encoding damage.
        labels = {
            'person.nameBn': ('name:', '\u09a8\u09be\u09ae'),
            'person.nameEn': ('name:', '\u09a8\u09be\u09ae'),
            'person.birthDate': ('dob:', 'birth', '\u099c\u09a8\u09cd\u09ae'),
            'person.gender': ('gender:', 'sex:'),
            'father.nameBn': ('father:', '\u09aa\u09bf\u09a4\u09be', '\u09ac\u09be\u09ac\u09be'),
            'father.nameEn': ('father:', '\u09aa\u09bf\u09a4\u09be', '\u09ac\u09be\u09ac\u09be'),
            'mother.nameBn': ('mother:', '\u09ae\u09be\u09a4\u09be', '\u09ae\u09be'),
            'mother.nameEn': ('mother:', '\u09ae\u09be\u09a4\u09be', '\u09ae\u09be'),
        }
        # Gender is not a recoverable field unless explicitly supplied.
        if field == 'person.gender' and not any(x in raw_text for x in labels[field]):
            return False
        return any(x in raw_text for x in labels.get(field, ()))
    missing = [field for field in core if field in requested_fields and field not in accepted and has_source_evidence(field)]
    print('[OPENCODE RECOVERY CHECK] ' + json.dumps({'missing':missing,'accepted':len(accepted)},ensure_ascii=True),flush=True)
    if missing:
        try:
            recovered_fields = _ask_json(raw, provider_id, model_id, missing)
            recovered, recovered_rejected = _validate(raw, recovered_fields, missing)
            accepted.update({k:v for k,v in recovered.items() if k not in accepted})
            rejected = [x for x in rejected if x not in accepted]
            rejected.extend(x for x in recovered_rejected if x not in rejected and x not in accepted)
        except (ValueError,TypeError,KeyError,URLError,HTTPError,TimeoutError) as error:
            print('[OPENCODE RECOVERY] '+str(error)[:240],flush=True)
    return accepted, rejected
