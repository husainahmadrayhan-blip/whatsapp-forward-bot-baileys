import json
import re
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from gemini_bridge import GEMINI_FIELDS, clean_field_value, source_words_match, ADDRESS_ROLES, clean

DEFAULT_HOST = '127.0.0.1'
DEFAULT_PORT = 62534
TIMEOUT = 150


def extract(raw, key, port=DEFAULT_PORT, transport=urlopen):
    token = str(key or '').strip()
    if not token or any(c in token for c in '\r\n'):
        raise ValueError('DeepSeek Extension API key দিন')
    p = int(port or DEFAULT_PORT)
    url = 'http://' + DEFAULT_HOST + ':' + str(p) + '/v1/parse'
    body = {'raw': raw, 'prompt': raw}
    req = Request(
        url,
        data=json.dumps(body, ensure_ascii=False).encode('utf-8'),
        headers={
            'Authorization': 'Bearer ' + token,
            'Content-Type': 'application/json'
        },
        method='POST'
    )
    try:
        with transport(req, timeout=TIMEOUT) as response:
            payload = json.load(response)
    except HTTPError as error:
        raise ValueError('DeepSeek Bridge HTTP ' + str(error.code)) from None
    except (URLError, TimeoutError, OSError) as error:
        raise ValueError('DeepSeek Extension Local Bridge সংযোগ হয়নি: ' + str(error)[:140]) from None

    raw_fields = {}
    if isinstance(payload, dict):
        if isinstance(payload.get('fields'), dict):
            raw_fields = payload['fields']
        elif isinstance(payload.get('answer'), str):
            m = re.search(r'\{[\s\S]*\}', payload['answer'])
            if m:
                try:
                    parsed = json.loads(m.group(0))
                    if isinstance(parsed.get('fields'), dict):
                        raw_fields = parsed['fields']
                except Exception:
                    raw_fields = {}

    accepted, rejected = {}, []
    for path in GEMINI_FIELDS:
        item = raw_fields.get(path)
        if not isinstance(item, dict):
            continue
        value = clean_field_value(path, item.get('value', ''))
        source = item.get('source', '')
        if not value:
            continue
        valid = source_words_match(raw, path, value, source)
        if path.split('.')[0] in ADDRESS_ROLES and path.split('.')[1] in ('division', 'district', 'upazila', 'union', 'ward'):
            valid = valid and clean(value) in clean(raw)
        if valid:
            accepted[path] = value
        else:
            rejected.append(path)
    return accepted, rejected
