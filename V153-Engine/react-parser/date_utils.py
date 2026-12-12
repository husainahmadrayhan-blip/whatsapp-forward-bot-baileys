"""Source-only birth date recognition shared by applicant and parent parsers."""
import re
from datetime import datetime

DIGITS = str.maketrans('০১২৩৪৫৬৭৮৯', '0123456789')
MONTHS = {
    'jan':1,'january':1,'জানুয়ারি':1,'জানুয়ারি':1,
    'feb':2,'february':2,'ফেব্রুয়ারি':2,'ফেব্রুয়ারি':2,
    'mar':3,'march':3,'মার্চ':3,'apr':4,'april':4,'এপ্রিল':4,
    'may':5,'মে':5,'jun':6,'june':6,'জুন':6,'jul':7,'july':7,'জুলাই':7,
    'aug':8,'august':8,'আগস্ট':8,'sep':9,'sept':9,'september':9,'সেপ্টেম্বর':9,
    'oct':10,'october':10,'অক্টোবর':10,'nov':11,'november':11,'নভেম্বর':11,
    'dec':12,'december':12,'ডিসেম্বর':12,
}
NUMERIC = re.compile(r'(?<![০-৯0-9])(?:[০-৯0-9]{4}\s*[-/.,\u2013\u2014\u2212]\s*[০-৯0-9]{1,2}\s*[-/.,\u2013\u2014\u2212]\s*[০-৯0-9]{1,2}|[০-৯0-9]{1,2}\s*[-/.,\u2013\u2014\u2212]\s*[০-৯0-9]{1,2}\s*[-/.,\u2013\u2014\u2212]\s*[০-৯0-9]{4})(?![০-৯0-9])')
WORDS = re.compile(r'(?<![\u09e0-\u09e90-9])([\u09e0-\u09e90-9]{1,2})\s*([A-Za-z\u0980-\u09ff]+)\s*([\u09e0-\u09e90-9]{4})(?![\u09e0-\u09e90-9])', re.I)
# Numeric Bengali month wording, e.g. "৩০ তারিখ ১১ মাস ২০০৪".
# Accept the observed OCR typo "তারিং" only when month is explicit via মাস.
MONTH_NUMBER = re.compile(r'(?<![\u09e0-\u09e90-9])([\u09e0-\u09e90-9]{1,2})\s*(?:তারিখ|তারিং)?\s*([\u09e0-\u09e90-9]{1,2})\s*মাস\s*([\u09e0-\u09e90-9]{4})(?![\u09e0-\u09e90-9])')

WORDS_MONTH_FIRST = re.compile(r'(?i)\b([A-Za-z]+)\s+([০-৯0-9]{1,2}),?\s+([০-৯0-9]{4})\b')

def normalize_date(value):
    raw = str(value or '').translate(DIGITS)
    match = NUMERIC.search(raw)
    if match:
        parts = [int(x) for x in re.split(r'\s*[-/.,\u2013\u2014\u2212]\s*', match.group())]
        if parts[0]>=1000: year,month,day=parts
        elif parts[0]<=12 and parts[1]>12: year,month,day=parts[2],parts[0],parts[1]
        else: year,month,day=parts[2],parts[1],parts[0]
    else:
        numeric_month = MONTH_NUMBER.search(raw)
        if numeric_month:
            day,month,year = (int(numeric_month.group(1)), int(numeric_month.group(2)), int(numeric_month.group(3)))
        else:
            word = WORDS.search(raw)
            if word:
                day,month,year = int(word.group(1)), MONTHS.get(word.group(2).casefold()), int(word.group(3))
            else:
                word = WORDS_MONTH_FIRST.search(raw)
                if not word:return ''
                month,day,year = MONTHS.get(word.group(1).casefold()),int(word.group(2)),int(word.group(3))
            if not month:return ''
    try:datetime(year,month,day)
    except ValueError:return ''
    return f'{day:02d}/{month:02d}/{year:04d}'

def date_matches(value):
    raw = str(value or '').translate(DIGITS)
    matches = [(m.start(),m.group()) for m in NUMERIC.finditer(raw)]
    matches += [(m.start(),m.group()) for m in WORDS.finditer(raw) if m.group(2).casefold() in MONTHS]
    matches += [(m.start(),m.group()) for m in MONTH_NUMBER.finditer(raw)]
    matches += [(m.start(),m.group()) for m in WORDS_MONTH_FIRST.finditer(raw) if m.group(1).casefold() in MONTHS]
    return [(pos,text,normalize_date(text)) for pos,text in sorted(matches) if normalize_date(text)]
