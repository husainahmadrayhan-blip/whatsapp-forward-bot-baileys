import argparse
import json
import os
import sys
import time
from datetime import datetime
from pathlib import Path

import requests
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

SCHEMA = {
    "person": {"firstNameBn": "", "lastNameBn": "", "firstNameEn": "", "lastNameEn": "",
               "birthDate": "", "childOrder": "", "gender": ""},
    "father": {"brn": "", "birthDate": "", "nameBn": "", "nameEn": "", "nid": "",
               "passport": "", "nationality": ""},
    "mother": {"brn": "", "birthDate": "", "nameBn": "", "nameEn": "", "nid": "",
               "passport": "", "nationality": ""},
    "birthPlace": {}, "permanentAddress": {}, "presentAddress": {}
}

PROMPT = """
Extract only facts explicitly present in the input text. The text may be Bengali,
English, or mixed, and labels/order may vary. Identify the semantic role from context.
Return each value as a candidate with its target path. Never invent, infer missing
values, or move a value between child/father/mother roles.
Supported targets:
person.firstNameBn, person.lastNameBn, person.firstNameEn, person.lastNameEn,
person.fullNameBn, person.fullNameEn, person.birthDate, person.gender, person.childOrder,
father.nameBn, father.nameEn, father.brn, father.birthDate,
mother.nameBn, mother.nameEn, mother.brn, mother.birthDate,
birthPlace, permanentAddress, presentAddress.
For a full name that is not explicitly split into first/last, use person.fullNameBn
or person.fullNameEn. Do not split it yourself. Preserve the exact value substring
from the source. For address values, extract the complete address span for that role.
Each extraction must use extraction_class candidate and attribute target.
"""

def ex(text, target):
    import langextract as lx
    return lx.data.Extraction(
        extraction_class="candidate",
        extraction_text=text,
        attributes={"target": target},
    )

EXAMPLES = None

def build_examples():
    import langextract as lx
    examples = [
        lx.data.ExampleData(
            text=("আবেদনকারীর নাম (বাংলা): মোঃ আব্দুল করিম\n"
                  "আবেদনকারীর নাম (ইংরেজি): MD ABDUL KARIM\n"
                  "জন্ম তারিখ: ১২/০৩/২০১৫\n"
                  "পিতার নাম: মোঃ রহিম উদ্দিন\n"
                  "পিতার জন্ম নিবন্ধন নম্বর: ২০০১২৩৪৫৬৭৮৯০১২৩\n"
                  "মাতার নাম: আয়েশা খাতুন\n"
                  "মাতার জন্ম নিবন্ধন নম্বর: ১৯৯৮৭৬৫৪৩২১০৯৮৭৬৫\n"
                  "জন্মস্থান: উত্তরপাড়া, নবীগঞ্জ, হবিগঞ্জ"),
            extractions=[
                ex("মোঃ আব্দুল করিম", "person.fullNameBn"),
                ex("MD ABDUL KARIM", "person.fullNameEn"),
                ex("১২/০৩/২০১৫", "person.birthDate"),
                ex("মোঃ রহিম উদ্দিন", "father.nameBn"),
                ex("২০০১২৩৪৫৬৭৮৯০১২৩", "father.brn"),
                ex("আয়েশা খাতুন", "mother.nameBn"),
                ex("১৯৯৮৭৬৫৪৩২১০৯৮৭৬৫", "mother.brn"),
                ex("উত্তরপাড়া, নবীগঞ্জ, হবিগঞ্জ", "birthPlace"),
            ],
        ),
        lx.data.ExampleData(
            text=("Child: Nusrat Jahan\nশিশুর বাংলা নাম: নুসরাত জাহান\n"
                  "DOB: 2018-09-21\nFather: Abdul Mannan\n"
                  "Mother: Salma Begum\nBirth Place: Habiganj Sadar, Habiganj\n"
                  "Permanent Address: নবীগঞ্জ, হবিগঞ্জ\nPresent Address: বাহুবল, হবিগঞ্জ"),
            extractions=[
                ex("Nusrat Jahan", "person.fullNameEn"),
                ex("নুসরাত জাহান", "person.fullNameBn"),
                ex("2018-09-21", "person.birthDate"),
                ex("Abdul Mannan", "father.nameEn"),
                ex("Salma Begum", "mother.nameEn"),
                ex("Habiganj Sadar, Habiganj", "birthPlace"),
                ex("নবীগঞ্জ, হবিগঞ্জ", "permanentAddress"),
                ex("বাহুবল, হবিগঞ্জ", "presentAddress"),
            ],
        ),
    ]
    return examples

def check_ollama(url):
    try:
        r = requests.get(url.rstrip("/") + "/api/tags", timeout=3)
        r.raise_for_status()
        return True
    except Exception:
        return False

def run_langextract(text, mode):
    import langextract as lx
    local_model = os.getenv("LOCAL_MODEL", "qwen2.5:3b")
    ollama_url = os.getenv("OLLAMA_URL", "http://localhost:11434")
    cloud_model = os.getenv("CLOUD_MODEL", "gemini-3.5-flash")
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    min_candidates = int(os.getenv("MIN_LOCAL_CANDIDATES", "2"))
    examples = build_examples()

    def invoke(model_id, model_url=None):
        kwargs = dict(
            text_or_documents=text,
            prompt_description=PROMPT,
            examples=examples,
            model_id=model_id,
            extraction_passes=1,
            show_progress=False,
        )
        if model_url:
            kwargs["model_url"] = model_url
        return lx.extract(**kwargs)

    def normalize(result, provider, elapsed):
        candidates = []
        for item in getattr(result, "extractions", []) or []:
            interval = getattr(item, "char_interval", None)
            value = str(getattr(item, "extraction_text", "") or "").strip()
            attrs = getattr(item, "attributes", {}) or {}
            target = attrs.get("target", "")
            grounded = bool(interval) and bool(value) and (value in text)
            if not grounded:
                continue
            candidates.append({
                "target": str(target),
                "value": value,
                "evidence": value,
                "grounded": True,
                "provider": provider,
            })
        return {"provider": provider, "seconds": round(elapsed, 3), "candidates": candidates}

    local_result = None
    errors = []
    if mode in ("local", "hybrid"):
        if not check_ollama(ollama_url):
            errors.append("Ollama server not reachable at " + ollama_url)
        else:
            started = time.perf_counter()
            try:
                result = invoke(local_model, ollama_url)
                local_result = normalize(result, "ollama:" + local_model, time.perf_counter() - started)
            except Exception as exc:
                errors.append("Local extraction failed: " + repr(exc))

    if mode == "local":
        if local_result is None:
            raise RuntimeError("; ".join(errors) or "Local extraction failed")
        return local_result, errors, False

    if mode == "cloud":
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY is missing in .env")
        os.environ["GEMINI_API_KEY"] = api_key
        started = time.perf_counter()
        result = invoke(cloud_model)
        return normalize(result, "gemini:" + cloud_model, time.perf_counter() - started), errors, True

    # Hybrid: call cloud only when local failed or returned too few grounded candidates.
    if local_result is not None and len(local_result["candidates"]) >= min_candidates:
        return local_result, errors, False
    if not api_key:
        if local_result is not None:
            errors.append("Cloud fallback skipped: GEMINI_API_KEY is not configured")
            return local_result, errors, False
        raise RuntimeError("; ".join(errors) + "; configure Gemini key for cloud fallback")
    os.environ["GEMINI_API_KEY"] = api_key
    started = time.perf_counter()
    try:
        result = invoke(cloud_model)
        cloud_result = normalize(result, "gemini:" + cloud_model, time.perf_counter() - started)
        cloud_result["local_candidates_before_fallback"] = (
            len(local_result["candidates"]) if local_result else 0
        )
        return cloud_result, errors, True
    except Exception as exc:
        errors.append("Cloud fallback failed: " + repr(exc))
        if local_result is not None:
            return local_result, errors, False
        raise RuntimeError("; ".join(errors))

def build_output(source_text, run_result, errors, fallback_used, mode):
    output = json.loads(json.dumps(SCHEMA, ensure_ascii=False))
    review = []
    unmapped = []
    for c in run_result["candidates"]:
        target = c["target"]
        value = c["value"]
        review.append(c)
        parts = target.split(".")
        if len(parts) == 2 and parts[0] in ("person", "father", "mother"):
            group, key = parts
            if key in output[group] and isinstance(output[group][key], str):
                output[group][key] = value
            else:
                unmapped.append(c)
        elif target in ("birthPlace", "permanentAddress", "presentAddress"):
            # Keep address as a raw candidate; existing address schema is an object.
            unmapped.append(c)
        else:
            unmapped.append(c)
    output["_lab"] = {
        "mode_requested": mode,
        "provider_used": run_result["provider"],
        "seconds": run_result["seconds"],
        "cloud_fallback_used": fallback_used,
        "grounded_candidate_count": len(review),
        "all_candidates_source_grounded": all(c["grounded"] for c in review),
        "candidates": review,
        "unmapped_candidates": unmapped,
        "errors": errors,
        "note": "Full names and addresses remain in candidates unless a safe direct schema mapping exists. No name splitting is guessed.",
    }
    return output

def save_one(text, mode, out_path):
    started = time.perf_counter()
    result, errors, fallback = run_langextract(text, mode)
    output = build_output(text, result, errors, fallback, mode)
    output["_lab"]["total_seconds"] = round(time.perf_counter() - started, 3)
    rendered = json.dumps(output, ensure_ascii=False, indent=2)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(rendered, encoding="utf-8")
    return output

def run_zip(zip_path, mode):
    import zipfile
    allowed = {".txt", ".md", ".csv", ".json"}
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    batch_dir = ROOT / "results" / ("zipbatch-" + stamp)
    summary = []
    with zipfile.ZipFile(zip_path, "r") as archive:
        members = [
            info for info in archive.infolist()
            if not info.is_dir() and Path(info.filename).suffix.lower() in allowed
        ][:200]
        if not members:
            raise RuntimeError("ZIP contains no supported text files (.txt/.md/.csv/.json).")
        for index, info in enumerate(members, start=1):
            if info.file_size > 1_000_000:
                summary.append({"file": info.filename, "status": "skipped", "reason": "over 1 MB"})
                continue
            raw = archive.read(info)
            text = raw.decode("utf-8-sig", errors="replace")
            if not text.strip():
                summary.append({"file": info.filename, "status": "skipped", "reason": "empty"})
                continue
            safe_name = Path(info.filename).name.replace(" ", "_")
            out_path = batch_dir / (f"{index:03d}_{safe_name}.json")
            try:
                output = save_one(text, mode, out_path)
                summary.append({
                    "file": info.filename,
                    "status": "ok",
                    "provider": output["_lab"]["provider_used"],
                    "seconds": output["_lab"]["total_seconds"],
                    "grounded_candidates": output["_lab"]["grounded_candidate_count"],
                    "result": str(out_path),
                })
                print(f"[{index}/{len(members)}] {info.filename}: {output['_lab']['grounded_candidate_count']} grounded candidates")
            except Exception as exc:
                summary.append({"file": info.filename, "status": "error", "error": repr(exc)})
                print(f"[{index}/{len(members)}] {info.filename}: ERROR {exc}")
    summary_path = batch_dir / "summary.json"
    batch_dir.mkdir(parents=True, exist_ok=True)
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\nZIP batch summary:", summary_path)
    print("Processed:", sum(1 for item in summary if item["status"] == "ok"), "/", len(summary))

def main():
    parser = argparse.ArgumentParser(description="Standalone Hybrid Text Extraction Lab")
    parser.add_argument("--mode", choices=["local", "cloud", "hybrid"], default="hybrid")
    parser.add_argument("--input", help="UTF-8 text file path")
    parser.add_argument("--zip", dest="zip_path", help="Process supported text files inside a ZIP")
    args = parser.parse_args()

    if args.zip_path:
        run_zip(Path(args.zip_path), args.mode)
        return

    if args.input:
        text = Path(args.input).read_text(encoding="utf-8-sig")
    else:
        print("Paste text, then press Ctrl+Z and Enter:")
        text = sys.stdin.read()
    if not text.strip():
        raise SystemExit("Input text is empty.")

    out_dir = ROOT / "results"
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    out_path = out_dir / (stamp + ".json")
    output = save_one(text, args.mode, out_path)
    rendered = json.dumps(output, ensure_ascii=False, indent=2)
    (out_dir / "latest.json").write_text(rendered, encoding="utf-8")
    print("\n=== EXTRACTION RESULT ===")
    print(rendered)
    print("\nSaved:", out_path)

if __name__ == "__main__":
    main()
