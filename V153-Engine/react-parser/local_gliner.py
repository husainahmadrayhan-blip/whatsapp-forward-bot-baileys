"""Optional CPU GLiNER enrichment for V153 Rules fallback."""
import os
import re
import threading

_MODEL = None
_MODEL_LOCK = threading.Lock()
_INFER_LOCK = threading.Lock()
_LABELS = ["applicant name", "father name", "mother name", "date of birth"]
_MIN_CONFIDENCE = float(os.environ.get("V153_GLINER_THRESHOLD", "0.80"))


def _get_model():
    global _MODEL
    with _MODEL_LOCK:
        if _MODEL is None:
            import torch
            from gliner2 import AutoExtractor
            torch.set_num_threads(max(1, int(os.environ.get("V153_GLINER_THREADS", "4"))))
            _MODEL = AutoExtractor.from_pretrained(
                os.environ.get("V153_GLINER_MODEL", "fastino/gliner2.5-multi-v1")
            )
        return _MODEL


def _best(entities, label, raw):
    valid = []
    for row in entities.get(label) or []:
        if not isinstance(row, dict):
            continue
        value = str(row.get("text") or "").strip()
        score = float(row.get("confidence") or 0.0)
        if value and score >= _MIN_CONFIDENCE and value in raw:
            valid.append((score, value))
    valid.sort(reverse=True)
    return valid[0][1] if valid else ""


def _name_parts(value):
    bn = re.search(r"[\u0980-\u09ff][\u0980-\u09ff\s:.,'’()/-]*", value)
    en = re.search(r"[A-Za-z][A-Za-z\s.,'’()/-]*", value)
    return (bn.group().strip() if bn else "", en.group().strip() if en else "")


def enrich(raw, extracted):
    """Fill only blank name/DOB fields with high-confidence verbatim spans."""
    if os.environ.get("V153_LOCAL_GLINER", "0").strip().lower() not in ("1", "true", "yes", "on"):
        return extracted, {"enabled": False, "used": [], "reason": "disabled"}

    labels = {
        "applicant name": "person",
        "father name": "father",
        "mother name": "mother",
        "date of birth": "person",
    }
    needed = []
    for label, role in labels.items():
        fields = ("birthDate",) if label == "date of birth" else ("nameBn", "nameEn")
        if any(not extracted.get(role, {}).get(field) for field in fields):
            needed.append(label)
    if not needed:
        return extracted, {"enabled": True, "used": [], "reason": "no_missing_fields"}

    try:
        model = _get_model()
        with _INFER_LOCK:
            result = model.extract_entities(
                raw, needed, threshold=_MIN_CONFIDENCE,
                include_confidence=True, include_spans=True
            )
    except Exception as exc:
        return extracted, {"enabled": True, "used": [], "error": type(exc).__name__}

    entities = result.get("entities", {}) if isinstance(result, dict) else {}
    enriched = {role: dict(values) for role, values in extracted.items()}
    used = []
    for label in needed:
        value = _best(entities, label, raw)
        if not value:
            continue
        role = labels[label]
        if label == "date of birth":
            if not enriched.get(role, {}).get("birthDate"):
                enriched.setdefault(role, {})["birthDate"] = value
                used.append(role + ".birthDate")
            continue
        bn, en = _name_parts(value)
        if bn and not enriched.get(role, {}).get("nameBn"):
            enriched.setdefault(role, {})["nameBn"] = bn
            used.append(role + ".nameBn")
        if en and not enriched.get(role, {}).get("nameEn"):
            enriched.setdefault(role, {})["nameEn"] = en
            used.append(role + ".nameEn")
    return enriched, {"enabled": True, "used": used}
