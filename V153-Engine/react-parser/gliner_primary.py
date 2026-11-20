"""Local GLiNER primary extractor using Gemini's BDRIS field inventory."""
import os, threading, time
from gemini_bridge import GEMINI_FIELDS, clean_field_value
_MODEL=None
_MODEL_LOCK=threading.Lock()
_INFER_LOCK=threading.Lock()
def _model():
    global _MODEL
    with _MODEL_LOCK:
        if _MODEL is None:
            import torch
            from gliner2 import AutoExtractor
            torch.set_num_threads(max(1,int(os.environ.get('V153_GLINER_THREADS','4'))))
            _MODEL=AutoExtractor.from_pretrained(os.environ.get('V153_GLINER_MODEL','fastino/gliner2.5-multi-v1'))
        return _MODEL
def _description(path):
    role,field=path.split('.',1)
    roles={'person':'applicant / child / main person','father':'father / baba / pita','mother':'mother / ma / mata','birthPlace':'place of birth address','permanentAddress':'permanent address','presentAddress':'present/current address'}
    fields={'nameBn':'full Bengali name, exact words copied from source; recognize Bengali labels and section context','nameEn':'full English name, exact words copied from source; recognize English labels and section context','birthDate':'date of birth for this role, not another person; exact date in source','gender':'explicit gender only; do not infer','childOrder':'explicit child birth order number only','brn':'17 digit birth registration number belonging to this role','nid':'national identity number belonging to this role','passport':'passport number belonging to this role','division':'division name in this address','district':'district name in this address','upazila':'upazila/subdistrict name in this address','union':'union/municipality name in this address','ward':'ward number in this address','postOfficeBn':'post office name in Bengali','postOfficeEn':'post office name in English','villageBn':'village/locality name in Bengali','villageEn':'village/locality name in English','houseRoadBn':'house/road/holding address in Bengali','houseRoadEn':'house/road/holding address in English'}
    return f"{roles[role]} {fields.get(field,field)}. Use source labels, aliases, headings and nearby context. Return only an exact source span. Never translate, correct, infer or invent; leave uncertain fields empty."
def extract(raw, threshold=None):
    started=time.monotonic()
    threshold=float(threshold if threshold is not None else os.environ.get('V153_GLINER_PRIMARY_THRESHOLD','0.35'))
    model=_model(); output_rows={}
    # Small schema batches avoid empty responses from an overly wide decoder schema.
    with _INFER_LOCK:
        for offset in range(0,len(GEMINI_FIELDS),4):
            paths=GEMINI_FIELDS[offset:offset+4]
            structures={'bdris':[{'name':path.replace('.','_').lower(),'dtype':'str','description':_description(path)} for path in paths]}
            output=model.extract_json(raw,structures,threshold=threshold,include_confidence=True,include_spans=True)
            rows=output.get('bdris') if isinstance(output,dict) else None
            if isinstance(rows,list): rows=rows[0] if rows and isinstance(rows[0],dict) else {}
            if isinstance(rows,dict): output_rows.update(rows)
    accepted={}; rejected=[]; confidence={}
    for path in GEMINI_FIELDS:
        item=output_rows.get(path.replace('.','_').lower())
        if not isinstance(item,dict): continue
        value=clean_field_value(path,item.get('text','')); score=float(item.get('confidence') or 0.0)
        start=item.get('start'); end=item.get('end')
        exact=(isinstance(start,int) and isinstance(end,int) and 0<=start<end<=len(raw) and raw[start:end]==value)
        role,field=path.split('.',1)
        if field=='birthDate' and exact:
            source=raw[start:end]
            has_parent=bool(__import__('re').search(r'পিতা|বাবা|father|মাতা|মায়ের|মায়ের|mother',source,__import__('re').I))
            if role=='person' and has_parent: exact=False
            if role in ('father','mother') and not has_parent: exact=False
        if value and exact and score>=threshold: accepted[path]=value; confidence[path]=round(score,4)
        elif value: rejected.append(path)
    return accepted,rejected,{'model':os.environ.get('V153_GLINER_MODEL','fastino/gliner2.5-multi-v1'),'threshold':threshold,'confidence':confidence,'elapsedMs':round((time.monotonic()-started)*1000),'schemaFields':len(GEMINI_FIELDS),'schemaBatches':(len(GEMINI_FIELDS)+3)//4}
