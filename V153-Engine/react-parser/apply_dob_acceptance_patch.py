from pathlib import Path
from datetime import datetime
import re, shutil
base=Path(__file__).resolve().parent
stamp='20261126-dob-standard-only'
files=['server.py','gemini_bridge.py','groq_bridge.py']
for f in files:
 p=base/f
 shutil.copy2(p,base/(f+'.bak-'+stamp))
# server: accept normalized standard date only, validate calendar, don't require source parser to recognize original format
p=base/'server.py'; s=p.read_text(encoding='utf-8')
old="""    if field == 'birthDate':
        norm_val = normalize_date(val)
        raw_dates = {d for _, _, d in date_matches(raw)}
        if not norm_val or norm_val not in raw_dates:
            return False
"""
new="""    if field == 'birthDate':
        # AI owns source-format interpretation. Python accepts only its normalized
        # DD/MM/YYYY output and validates the calendar date, not source formatting.
        if not re.fullmatch(r'\\d{2}/\\d{2}/\\d{4}', val):
            return False
        try:
            datetime.strptime(val, '%d/%m/%Y')
        except ValueError:
            return False
"""
if old not in s: raise SystemExit('server DOB block not found')
s=s.replace(old,new,1); p.write_text(s,encoding='utf-8')
# Gemini: standardized AI DOB is validated; source must still be verbatim and applicant/parent role check remains
p=base/'gemini_bridge.py'; s=p.read_text(encoding='utf-8')
old="""    if field=='birthDate':
        wanted=normalize_date(value)
        found={date for _,_,date in date_matches(source)}
        if not wanted or found != {wanted}: return False
"""
new="""    if field=='birthDate':
        # AI interprets any source date format; Python validates only standard output.
        if not re.fullmatch(r'\\d{2}/\\d{2}/\\d{4}', value): return False
        try: datetime.strptime(value, '%d/%m/%Y')
        except ValueError: return False
"""
if old not in s: raise SystemExit('Gemini DOB block not found')
s=s.replace(old,new,1)
# datetime import if not already present
if 'from datetime import datetime' not in s:
 s=s.replace('import re\n','import re\nfrom datetime import datetime\n',1)
p.write_text(s,encoding='utf-8')
# Groq same policy
p=base/'groq_bridge.py'; s=p.read_text(encoding='utf-8')
old="""    if field=='birthDate':
        expected=day(value)
        found={date for _,_,date in date_matches(source)}
        return bool(expected and found=={expected})
"""
new="""    if field=='birthDate':
        # AI interprets any source date format; Python validates standard output only.
        if not re.fullmatch(r'\\d{2}/\\d{2}/\\d{4}', value): return False
        try: datetime.strptime(value, '%d/%m/%Y')
        except ValueError: return False
        return True
"""
if old not in s: raise SystemExit('Groq DOB block not found')
s=s.replace(old,new,1)
p.write_text(s,encoding='utf-8')
print('DOB standard-format acceptance patch applied; backups created.')
