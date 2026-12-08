from pathlib import Path
p=Path(r"C:\projacts\whatsapp-forward-bot-baileys\V153-Engine\react-parser\server.py")
s=p.read_text(encoding='utf-8-sig')
s=s.replace(r"[a-z\\u0980-\\u09ff0-9]+",r"[a-z\u0980-\u09ff0-9]+")
# Replace corrupted third gender pattern with plain English marker; keep existing MALE/FEMALE patterns.
s=s.replace("bool(re.search(r'third|��\\u000f�\\u0015���\\u000f�\\u0015?��_�ݬ',raw,re.I)","bool(re.search(r'third\\s*gender|third_gender',raw,re.I))")
p.write_text(s,encoding='utf-8')
print('REGEX_AND_GENDER_CLEANUP_DONE')
