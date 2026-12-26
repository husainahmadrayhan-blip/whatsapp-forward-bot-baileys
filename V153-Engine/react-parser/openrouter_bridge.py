"""OpenRouter extraction bridge with tolerant response parsing and source validation."""
import json
import re
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from gemini_bridge import payload, GEMINI_FIELDS, clean_field_value, source_words_match, ADDRESS_ROLES, clean
from groq_bridge import api_error_detail

TIMEOUT = 3
MODELS = ('nvidia/nemotron-3.5-lightning:free',)
MODEL = MODELS[0]
ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'


def _fields_object(obj):
    if not isinstance(obj, dict):
        return None
    nested = obj.get('fields')
    if isinstance(nested, dict):
        return nested
    if any(isinstance(k, str) and '.' in k for k in obj):
        return obj
    return None


def _parse_fields_json(text):
    if not isinstance(text, str) or not text.strip():
        raise ValueError('empty')
    src = text.lstrip('\ufeff').strip()
    fence = chr(96) * 3
    if src.startswith(fence):
        src = re.sub(r'^' + re.escape(fence) + r'(?:json)?\s*', '', src, flags=re.I)
        if src.endswith(fence):
            src = src[:-3].rstrip()
    decoder = json.JSONDecoder()
    try:
        fields = _fields_object(json.loads(src))
        if fields is not None:
            return fields
    except (ValueError, TypeError):
        pass
    for m in re.finditer(r'\{', src):
        try:
            obj, _ = decoder.raw_decode(src[m.start():])
            fields = _fields_object(obj)
            if fields is not None:
                return fields
        except (ValueError, TypeError):
            continue
    raise ValueError('no fields json')


def _text_candidates(value):
    if isinstance(value, str):
        if value.strip():
            yield value
    elif isinstance(value, list):
        for part in value:
            if isinstance(part, str) and part.strip():
                yield part
            elif isinstance(part, dict):
                for key in ('text', 'content'):
                    item = part.get(key)
                    if isinstance(item, str) and item.strip():
                        yield item


def _safe_response_shape(result, msg, choice):
    content = msg.get('content')
    return (
        'model=' + str(result.get('model', 'unknown'))[:80]
        + ', finish=' + str(choice.get('finish_reason', 'unknown'))[:40]
        + ', content_type=' + type(content).__name__
        + ', content_parts=' + str(len(content) if isinstance(content, list) else (1 if isinstance(content, str) else 0))
        + ', message_keys=' + ','.join(sorted(str(k) for k in msg.keys())[:20])
    )


def extract(raw, key, transport=urlopen, requested_fields=None):
    if not isinstance(key, str) or not key.strip() or any(c in key for c in '\r\n'):
        raise ValueError('OpenRouter API key দিন')
    requested_fields = tuple(requested_fields or GEMINI_FIELDS)
    original = payload(raw, requested_fields=requested_fields)
    prompt = original['contents'][0]['parts'][0]['text']
    prompt += '\nJSON schema: ' + json.dumps(original['generationConfig']['responseJsonSchema'], ensure_ascii=False)
    last_err = None
    for model in MODELS:
        body = {
            'model': model,
            'messages': [{'role': 'user', 'content': prompt}],
            'temperature': 0,
            'max_tokens': 1200,
            'response_format': {'type': 'json_object'},
        }
        req = Request(
            ENDPOINT,
            data=json.dumps(body, ensure_ascii=False).encode('utf-8'),
            headers={
                'Authorization': 'Bearer ' + key.strip(),
                'Content-Type': 'application/json',
            },
            method='POST',
        )
        try:
            with transport(req, timeout=TIMEOUT) as response:
                result = json.load(response)
            choices = result.get('choices') or []
            if not choices:
                err = result.get('error') or {}
                detail = err.get('message', 'no choices') if isinstance(err, dict) else 'no choices'
                raise ValueError('OpenRouter response has no choices: ' + str(detail)[:180])
            choice = choices[0] or {}
            msg = choice.get('message') or {}
            fields = None
            candidates = []
            candidates.extend(_text_candidates(msg.get('content')))
            candidates.extend(_text_candidates(msg.get('reasoning')))
            candidates.extend(_text_candidates(msg.get('refusal')))
            for candidate_text in candidates:
                try:
                    fields = _parse_fields_json(candidate_text)
                    break
                except ValueError:
                    continue
            if not isinstance(fields, dict):
                raise ValueError('OpenRouter JSON parse failed (' + _safe_response_shape(result, msg, choice) + ')')
            accepted, rejected = {}, []
            for path in requested_fields:
                item = fields.get(path)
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
        except HTTPError as error:
            last_err = ValueError('OpenRouter HTTP ' + str(error.code) + ': ' + api_error_detail(error))
            if int(error.code) in (401, 403):
                raise last_err from None
            continue
        except (URLError, TimeoutError, OSError):
            last_err = ValueError('OpenRouter সংযোগে timeout/সমস্যা; local rules ব্যবহার করুন')
            continue
        except (KeyError, IndexError, TypeError, ValueError) as err:
            last_err = ValueError(str(err) if str(err) else 'OpenRouter-এর JSON উত্তর গ্রহণ করা যায়নি')
            continue
    raise (last_err or ValueError('OpenRouter-এর সব Fast Model ব্যর্থ হয়েছে'))
