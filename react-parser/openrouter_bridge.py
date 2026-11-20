"""Free OpenRouter extraction, using existing fields and source validation."""
import json
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from gemini_bridge import payload, GEMINI_FIELDS, clean_field_value, source_words_match, ADDRESS_ROLES, clean
from groq_bridge import api_error_detail
TIMEOUT = 13
MODEL = 'openrouter/free'
ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'
def extract(raw, key, transport=urlopen):
    if not isinstance(key, str) or not key.strip() or any(c in key for c in '\r\n'):
        raise ValueError('OpenRouter API key দিন')
    original = payload(raw)
    prompt = original['contents'][0]['parts'][0]['text']
    prompt += '\nJSON schema: ' + json.dumps(original['generationConfig']['responseJsonSchema'], ensure_ascii=False)
    body = {'model':MODEL, 'messages':[{'role':'user','content':prompt}], 'temperature':0,
            'response_format':{'type':'json_object'}}
    req = Request(ENDPOINT, data=json.dumps(body,ensure_ascii=False).encode(),
                  headers={'Authorization':'Bearer '+key.strip(),'Content-Type':'application/json'},method='POST')
    try:
        with transport(req,timeout=TIMEOUT) as response: result=json.load(response)
    except HTTPError as error:
        raise ValueError('OpenRouter HTTP '+str(error.code)+': '+api_error_detail(error)) from None
    except (URLError,TimeoutError,OSError):
        raise ValueError('OpenRouter সংযোগে timeout/সমস্যা; local rules ব্যবহার করুন') from None
    try:
        fields=json.loads(result['choices'][0]['message']['content'])['fields']
        if not isinstance(fields,dict):raise ValueError()
    except (KeyError,IndexError,TypeError,ValueError):
        raise ValueError('OpenRouter-এর JSON উত্তর গ্রহণ করা যায়নি') from None
    accepted,rejected={},[]
    for path in GEMINI_FIELDS:
        item=fields.get(path)
        if not isinstance(item,dict):continue
        value=clean_field_value(path,item.get('value',''))
        source=item.get('source','')
        if not value:continue
        valid=source_words_match(raw,path,value,source)
        if path.split('.')[0] in ADDRESS_ROLES and path.split('.')[1] in ('division','district','upazila','union','ward'):
            valid=valid and clean(value) in clean(raw)
        if valid:accepted[path]=value
        else:rejected.append(path)
    return accepted,rejected
