"""Local Ollama Qwen2.5 extractor for BDRIS React Parser."""
import json
import os
import socket
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from gemini_bridge import GEMINI_FIELDS, payload as gemini_payload, source_words_match, clean_field_value

OLLAMA_URL = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_MODEL = os.environ.get("OLLAMA_MODEL", "qwen2.5:7b")
TIMEOUT_SECONDS = float(os.environ.get("OLLAMA_TIMEOUT_SECONDS", "300"))

def extract(raw, requested_fields=None, transport=urlopen):
    fields = tuple(requested_fields or GEMINI_FIELDS)
    if not fields or any(path not in GEMINI_FIELDS for path in fields):
        raise ValueError("Ollama-এর জন্য অনুমোদিত field দিন")

    # Reuse the full Bengali/English label-aware extraction instructions and JSON schema.
    gemini_request = gemini_payload(raw, fields)
    schema = gemini_request["generationConfig"]["responseJsonSchema"]
    prompt = gemini_request["contents"][0]["parts"][0]["text"]
    body = json.dumps({
        "model": OLLAMA_MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "stream": False,
        "format": schema,
        "options": {"temperature": 0, "num_ctx": int(os.environ.get("OLLAMA_NUM_CTX", "8192"))},
    }, ensure_ascii=False).encode("utf-8")

    request = Request(
        OLLAMA_URL + "/api/chat",
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    started = time.monotonic()
    try:
        with transport(request, timeout=TIMEOUT_SECONDS) as response:
            result = json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        detail = ""
        try:
            detail = error.read().decode("utf-8", "replace")[:500]
        except Exception:
            pass
        raise ValueError("Ollama HTTP " + str(error.code) + (": " + detail if detail else "")) from None
    except (URLError, TimeoutError, OSError, socket.timeout) as error:
        raise ValueError("Ollama Local API সংযোগ/Timeout সমস্যা: " + type(error).__name__) from None

    try:
        message = result["message"]["content"]
        answer = json.loads(message)
        values = answer["fields"]
        if not isinstance(values, dict):
            raise ValueError()
    except (KeyError, TypeError, ValueError, json.JSONDecodeError):
        raise ValueError("Qwen2.5 থেকে বৈধ JSON পাওয়া যায়নি") from None

    accepted, rejected = {}, []
    for path in fields:
        item = values.get(path)
        if not isinstance(item, dict):
            rejected.append(path)
            continue
        value, source = item.get("value", ""), item.get("source", "")
        if not isinstance(value, str) or not value.strip():
            continue
        value = clean_field_value(path, value)
        if not value:
            continue
        if not isinstance(source, str) or not source_words_match(raw, path, value, source):
            rejected.append(path)
            continue
        accepted[path] = value.strip()

    return accepted, rejected
