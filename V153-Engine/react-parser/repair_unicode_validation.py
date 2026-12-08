from pathlib import Path
p=Path(r"C:\projacts\whatsapp-forward-bot-baileys\V153-Engine\react-parser\groq_bridge.py")
lines=p.read_text(encoding="utf-8").splitlines()
i=next(i for i,line in enumerate(lines) if "Reject mixed-script" in line)
lines[i]=[
"        if field=='nameBn':",
"            # Reject mixed-script Bengali values caused by Unicode/model corruption.",
"            return (bool(re.search(r'[\\u0980-\\u09ff]',value))",
"                    and not bool(re.search(r'[A-Za-z\\u0370-\\u03ff\\u0400-\\u04ff]',value))",
"                    and not bool(re.search(r'\\d',value)))",
]
lines[i:i+1]=lines[i]
j=next(j for j,line in enumerate(lines) if j>i and line.strip().startswith("return bool(re.search(r'[A-Za-z"))
lines[j:j+1]=[
"        return (bool(re.search(r'[A-Za-z\\u0370-\\u03ff\\u0400-\\u04ff]',value))",
"                and not bool(re.search(r'[\\u0980-\\u09ff]',value))",
"                and not bool(re.search(r'\\d',value)))"
]
p.write_text("\n".join(lines)+"\n",encoding="utf-8")
print("FIX_APPLIED")
