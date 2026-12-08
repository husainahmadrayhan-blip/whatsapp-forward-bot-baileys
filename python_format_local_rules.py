import sys
import json
import re
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
LOCAL_PARSER_DIR = BASE_DIR / "local-react-parser"
REACT_PARSER_DIR = BASE_DIR / "react-parser"
for p in (LOCAL_PARSER_DIR, REACT_PARSER_DIR):
    if p.exists() and str(p) not in sys.path:
        sys.path.insert(0, str(p))

from date_utils import normalize_date
from rules import (
    BENGALI,
    ENGLISH,
    DIGITS,
    DATE_RE,
    MONTHS,
    clean,
    split_bilingual,
    label_value,
    is_name_label,
    strong_name_fields,
    extract as extract_full_rules,
)
from address_geo import resolve_district, pick, read_blocks, explicit_values, GEO, DISTRICTS, norm

INWORD_DATE_RE = re.compile(
    r"\b(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenty\s*first|twenty\s*second|twenty\s*third|twenty\s*fourth|twenty\s*fifth|twenty\s*sixth|twenty\s*seventh|twenty\s*eighth|twenty\s*ninth|thirtieth|thirty\s*first)\b.*?\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b.*?\b(?:19|20)\d{2}\b",
    re.I,
)

BN_DATE_WORD_RE = re.compile(
    r"([০-৯0-9]{1,2})\s*(?:শে|ই|রা|ঠা)?\s*(জানুয়ারি|জানুয়ারি|ফেব্রুয়ারি|ফেব্রুয়ারি|মার্চ|এপ্রিল|মে|জুন|জুলাই|আগস্ট|সেপ্টেম্বর|অক্টোবর|নভেম্বর|ডিসেম্বর)\s*,?\s*([০-৯0-9]{4})",
    re.I,
)


def _to_iso_date(val: str) -> str:
    s = str(val or "").strip().translate(DIGITS)
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return s
    m_dmy = re.fullmatch(r"(\d{2})/(\d{2})/(\d{4})", s)
    if m_dmy:
        return f"{m_dmy.group(3)}-{m_dmy.group(2)}-{m_dmy.group(1)}"
    return ""


def extract_dob_from_text(text: str, parsed_person: dict = None) -> str:
    p_dob = _to_iso_date((parsed_person or {}).get("birthDate") or "")
    if p_dob:
        return p_dob
    raw = str(text or "")
    if not raw.strip():
        return ""
    for cand_raw in (normalize_date(raw),):
        iso = _to_iso_date(cand_raw)
        if iso:
            return iso
    for m in DATE_RE.finditer(raw):
        d_str = m.group(1).translate(DIGITS)
        m_str = m.group(2).translate(DIGITS)
        y_str = m.group(3).translate(DIGITS)
        iso = _to_iso_date(normalize_date(f"{d_str.zfill(2)}/{m_str.zfill(2)}/{y_str}"))
        if iso:
            return iso
    bn_m = BN_DATE_WORD_RE.search(raw)
    if bn_m:
        day = int(bn_m.group(1).translate(DIGITS))
        month_name = bn_m.group(2)
        year = int(bn_m.group(3).translate(DIGITS))
        month = MONTHS.get(month_name) or MONTHS.get(month_name.replace("য়", "য়")) or MONTHS.get(month_name.replace("য়", "য়"))
        if month and 1 <= day <= 31 and 1900 <= year <= 2100:
            return f"{year:04d}-{month:02d}-{day:02d}"
    iw_m = INWORD_DATE_RE.search(raw)
    if iw_m:
        iso = _to_iso_date(normalize_date(iw_m.group(0)))
        if iso:
            return iso
    return ""


def extract_names_from_text(text: str, parsed_data: dict = None) -> dict:
    p = (parsed_data or {}).get("person") or {}
    f = (parsed_data or {}).get("father") or {}
    m = (parsed_data or {}).get("mother") or {}

    name_bn = clean(p.get("nameBn") or "")
    name_en = clean(p.get("nameEn") or "")
    father_bn = clean(f.get("nameBn") or "")
    mother_bn = clean(m.get("nameBn") or "")

    try:
        fields = strong_name_fields(text or "")
        if not name_bn:
            name_bn = clean((fields.get("person") or {}).get("bn") or "")
        if not name_en:
            name_en = clean((fields.get("person") or {}).get("en") or "")
        if not father_bn:
            father_bn = clean((fields.get("father") or {}).get("bn") or "")
        if not mother_bn:
            mother_bn = clean((fields.get("mother") or {}).get("bn") or "")
    except Exception:
        pass

    if not name_bn or not name_en:
        for line in (text or "").splitlines():
            lbl, val = label_value(line)
            if lbl and is_name_label(lbl) and val and not re.search(r"পিতা|বাবা|father|মাতা|মা|mother", lbl, re.I):
                bn, en = split_bilingual(val)
                if bn and not name_bn:
                    name_bn = bn
                if en and not name_en:
                    name_en = en

    return {
        "nameBn": name_bn,
        "nameEn": name_en,
        "fatherBn": father_bn,
        "motherBn": mother_bn,
    }


def _block_matches_geo(lines: list) -> bool:
    if not lines:
        return False
    joined = "\n".join(lines)
    exp = explicit_values(lines)
    dist_val = exp.get("district") or ""
    upaz_val = exp.get("upazila") or ""
    union_val = exp.get("union") or ""

    resolved = None
    if dist_val:
        resolved = resolve_district(dist_val, upazila_hint=upaz_val)
    if not resolved:
        for line in lines:
            tokens = re.split(r"[,;:/|]+", line)
            for tok in tokens:
                t = clean(tok)
                if len(t) >= 3:
                    cand = resolve_district(t, upazila_hint=upaz_val)
                    if cand:
                        resolved = cand
                        break
            if resolved:
                break

    if not resolved:
        return False

    _, district_obj = resolved
    upazilas = district_obj.get("upazilas") or []
    if upaz_val:
        up_obj = pick(upazilas, upaz_val)
        if not up_obj:
            return False
        if union_val and not pick(up_obj.get("unions") or [], union_val):
            return False
        return True

    # If no explicit upazila label, check if a known upazila or union of this district appears in block text
    norm_block = norm(joined)
    for up in upazilas:
        for key in ("nameBn", "nameEn"):
            un_norm = norm(up.get(key) or "")
            if un_norm and len(un_norm) >= 3 and un_norm in norm_block:
                return True
        for un in up.get("unions") or []:
            for key in ("nameBn", "nameEn"):
                u_norm = norm(un.get(key) or "")
                if u_norm and len(u_norm) >= 4 and u_norm in norm_block:
                    return True

    # District matched via GEO and explicit address cue/label present
    return bool(re.search(r"(?:ঠিকানা|জন্ম\s*স্থান|জন্মস্থান|জেলা|উপজেলা|ইউনিয়ন|ইউনিয়ন|ওয়ার্ড|ওয়ার্ড|গ্রাম|ডাকঘর|পোস্ট|address|birth\s*place|district|upazila|union)", joined, re.I))


def check_geo_birthplace_and_address(text: str) -> dict:
    raw = str(text or "")
    if not raw.strip():
        return {"has_birthplace": False, "has_address": False, "geo_ok": False}

    blocks = read_blocks(raw)
    has_birthplace = _block_matches_geo(blocks.get("birthPlace") or [])
    addr_lines = (blocks.get("permanentAddress") or []) + (blocks.get("presentAddress") or [])
    if not addr_lines:
        # Check lines after birthplace/address cues
        addr_lines = [
            ln for ln in raw.splitlines()
            if re.search(r"(?:ঠিকানা|স্থায়ী|স্থায়ী|বর্তমান|জেলা|উপজেলা|ইউনিয়ন|ইউনিয়ন|ওয়ার্ড|ওয়ার্ড|গ্রাম|ডাকঘর|পোস্ট|address|district|upazila|union)", ln, re.I)
        ]
    has_address = _block_matches_geo(addr_lines)

    # Fallback: if there is an explicit জন্ম স্থান / জন্মস্থান line and an explicit ঠিকানা line both matching GEO
    has_bp_cue = bool(re.search(r"জন্ম\s*স্থান|জন্মস্থান|birth\s*place|place\s*of\s*birth", raw, re.I))
    has_addr_cue = bool(re.search(r"ঠিকানা|স্থায়ী\s*ঠিকানা|স্থায়ী\s*ঠিকানা|বর্তমান\s*ঠিকানা|permanent\s*address|present\s*address|\baddress\b", raw, re.I))

    if has_bp_cue and not has_birthplace:
        bp_lines = [ln for ln in raw.splitlines() if re.search(r"জন্ম\s*স্থান|জন্মস্থান|birth\s*place|place\s*of\s*birth", ln, re.I)]
        has_birthplace = _block_matches_geo(bp_lines)

    geo_ok = bool(has_birthplace and has_address and has_bp_cue and has_addr_cue)
    return {
        "has_birthplace": has_birthplace,
        "has_address": has_address,
        "geo_ok": geo_ok,
    }


def verify_single_format(text: str) -> dict:
    raw = str(text or "")
    cleaned_text = clean(raw)
    if not cleaned_text or len(cleaned_text) < 8:
        return {"is_format": False, "name": "", "dob": "", "reason": "too_short"}

    parsed_data = {}
    try:
        parsed_data, _ = extract_full_rules(raw)
    except Exception:
        parsed_data = {}

    dob = extract_dob_from_text(raw, (parsed_data or {}).get("person"))
    names = extract_names_from_text(raw, parsed_data)
    name_bn = names["nameBn"]
    name_en = names["nameEn"]
    father_bn = names["fatherBn"]
    mother_bn = names["motherBn"]
    geo_info = check_geo_birthplace_and_address(raw)

    display_name = name_bn or name_en or ""

    # Strict format condition (NO external API):
    # 1. Applicant Bangla Name + English Name both present
    # 2. DOB present
    # 3. Father Bangla Name + Mother Bangla Name both present
    # 4. Birthplace & Address both present and matched in local GEO data
    has_bn_name = bool(name_bn and BENGALI.search(name_bn))
    has_en_name = bool(name_en and ENGLISH.search(name_en))
    has_father_bn = bool(father_bn and BENGALI.search(father_bn))
    has_mother_bn = bool(mother_bn and BENGALI.search(mother_bn))
    has_dob = bool(dob)
    has_geo = bool(geo_info.get("geo_ok"))

    diag = {
        "nameBn": has_bn_name,
        "nameEn": has_en_name,
        "dob": has_dob,
        "fatherBn": has_father_bn,
        "motherBn": has_mother_bn,
        "birthplaceGeo": bool(geo_info.get("has_birthplace")),
        "addressGeo": bool(geo_info.get("has_address")),
        "geoOk": has_geo,
    }
    print(
        f"[LOCAL FORMAT CHECK] name={display_name or '-'} dob={dob or '-'} "
        f"bn={int(has_bn_name)} en={int(has_en_name)} fBn={int(has_father_bn)} mBn={int(has_mother_bn)} "
        f"bpGeo={int(diag['birthplaceGeo'])} addrGeo={int(diag['addressGeo'])} geoOk={int(has_geo)}",
        file=sys.stderr,
    )

    if not (has_bn_name and has_en_name and has_dob and has_father_bn and has_mother_bn and has_geo):
        reasons = []
        if not has_bn_name:
            reasons.append("missing_name_bn")
        if not has_en_name:
            reasons.append("missing_name_en")
        if not has_dob:
            reasons.append("missing_dob")
        if not has_father_bn:
            reasons.append("missing_father_bn")
        if not has_mother_bn:
            reasons.append("missing_mother_bn")
        if not has_geo:
            reasons.append("missing_geo_birthplace_or_address")
        return {
            "is_format": False,
            "name": display_name,
            "nameBn": name_bn,
            "nameEn": name_en,
            "fatherBn": father_bn,
            "motherBn": mother_bn,
            "dob": dob,
            "geo": geo_info,
            "diagnostics": diag,
            "reason": ",".join(reasons) or "incomplete_format",
        }

    return {
        "is_format": True,
        "name": display_name,
        "nameBn": name_bn,
        "nameEn": name_en,
        "fatherBn": father_bn,
        "motherBn": mother_bn,
        "dob": dob,
        "geo": geo_info,
        "diagnostics": diag,
        "reason": "strict_local_rules_geo_match",
    }


def verify_batch(items: list) -> list:
    results = []
    for item in items or []:
        if isinstance(item, dict):
            item_id = str(item.get("id") or "")
            text = str(item.get("text") or "")
        else:
            item_id = ""
            text = str(item or "")
        verdict = verify_single_format(text)
        verdict["id"] = item_id
        results.append(verdict)
    return results


def main():
    raw_input = sys.stdin.read()
    if not raw_input.strip():
        print(json.dumps({"ok": True, "results": []}, ensure_ascii=False))
        return
    try:
        payload = json.loads(raw_input)
        if isinstance(payload, dict) and isinstance(payload.get("items"), list):
            out = verify_batch(payload["items"])
        elif isinstance(payload, list):
            out = verify_batch(payload)
        elif isinstance(payload, dict) and "text" in payload:
            out = [verify_single_format(payload.get("text") or "")]
        else:
            out = verify_batch(raw_input.splitlines())
        print(json.dumps({"ok": True, "results": out}, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc), "results": []}, ensure_ascii=False))


if __name__ == "__main__":
    main()
