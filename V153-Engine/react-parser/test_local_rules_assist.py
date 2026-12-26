import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import local_rules_assist as assist

baseline = {
    "person": {"nameBn": "Applicant", "nameEn": "Applicant EN"},
    "father": {"nameBn": "", "nameEn": ""},
    "mother": {"nameBn": "", "nameEn": ""},
}
raw = "পিতার বাংলা নাম: আব্দুল জলিল\nমাতার বাংলা নাম: রহিমা খাতুন"
result, meta = assist.assist(raw, baseline)
assert result["person"]["nameBn"] == "Applicant", "Baseline value must never be overwritten"
assert result["father"]["nameBn"] == "আব্দুল জলিল", result
assert result["mother"]["nameBn"] == "রহিমা খাতুন", result
assert assist._label_match("পিতার বাংলা নাম") == "father.nameBn"
assert meta["pydantic"] is True, meta
assert meta["rapidfuzz"] is True, meta
assert meta["onnxruntime"] is False, meta  # Runtime remains intentionally unloaded in the lightweight path
print("LOCAL RULES HYBRID SMOKE PASS")
print(json.dumps(meta, ensure_ascii=False))
