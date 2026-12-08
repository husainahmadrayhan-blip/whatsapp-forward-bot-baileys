from pathlib import Path
import re,datetime
base=Path(r"C:\projacts\whatsapp-forward-bot-baileys\V153-Engine\react-parser")
server=base/'server.py'
stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
backup=base/f'server.py.bak-sourcegate-{stamp}'
backup.write_bytes(server.read_bytes())
s=server.read_text(encoding='utf-8-sig')
pat=r'(?m)^\s{32}verified=gemini_source_words_match\(raw,path,value,source\).*?^\s{32}accepted\[path\]=value'
m=re.search(pat,s,re.S)
if not m: raise SystemExit('VALIDATION_BLOCK_NOT_FOUND')
new="""                                # Common field evidence validation; source quote may be reformatted.
                                role,field=path.split('.',1)
                                raw_norm=clean(raw)
                                source_tokens=set(re.findall(r'[a-z\\u0980-\\u09ff0-9]+',clean(source or '')))
                                raw_tokens=set(re.findall(r'[a-z\\u0980-\\u09ff0-9]+',raw_norm))
                                value_tokens=set(re.findall(r'[a-z\\u0980-\\u09ff0-9]+',clean(value)))
                                source_evidence=bool(source_tokens & raw_tokens) or (bool(clean(value)) and clean(value) in raw_norm)
                                grounded=False
                                if field in ('nameBn','nameEn'):
                                    grounded=bool(value_tokens) and value_tokens.issubset(raw_tokens)
                                    if field=='nameBn': grounded=grounded and bool(re.search(r'[\\u0980-\\u09ff]',value)) and not bool(re.search(r'\\d',value))
                                    else: grounded=grounded and bool(re.search(r'[A-Za-z]',value)) and not bool(re.search(r'\\d',value))
                                elif field=='birthDate':
                                    normalized=normalize_date(value)
                                    raw_dates={d for _,_,d in date_matches(raw)}
                                    grounded=bool(normalized and normalized in raw_dates)
                                elif field in ('brn','nid','passport'):
                                    digits=str(value).translate(BN_TO_ASCII)
                                    raw_digits=str(raw).translate(BN_TO_ASCII)
                                    grounded=bool(re.fullmatch(r'[0-9]{10,20}|[A-Za-z0-9]{6,20}',digits)) and digits in raw_digits
                                elif field=='gender':
                                    v=value.upper()
                                    grounded=(v=='FEMALE' and bool(FEMALE.search(raw)) and not bool(MALE.search(raw))) or (v=='MALE' and bool(MALE.search(raw)) and not bool(FEMALE.search(raw))) or (v=='THIRD_GENDER' and bool(re.search(r'third|তৃতীয়|তৃতীয়',raw,re.I)))
                                elif field=='childOrder':
                                    digits=str(value).translate(BN_TO_ASCII)
                                    grounded=bool(re.fullmatch(r'(?:[1-9]|1[01])',digits)) and digits in str(raw).translate(BN_TO_ASCII)
                                elif role in ADDRESS_ROLES and field in ADDRESS_FIELDS:
                                    grounded=bool(value_tokens) and value_tokens.issubset(raw_tokens)
                                if not source_evidence or not grounded:
                                    rejected.append(path); continue
                                accepted[path]=value"""
s=s[:m.start()]+new+s[m.end():]
server.write_text(s,encoding='utf-8')
print('PATCHED_VALIDATION_BLOCK; backup='+backup.name)
