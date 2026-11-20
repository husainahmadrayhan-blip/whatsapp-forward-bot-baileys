import sys,json,base64,io
import qrcode
d=json.loads(sys.stdin.read() or "{}")
text=str(d.get("text","")).strip()
if not text: raise ValueError("QR Link দিন।")
qr=qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M,box_size=6,border=2)
qr.add_data(text); qr.make(fit=True)
b=io.BytesIO(); qr.make_image().save(b,format="PNG")
print(json.dumps({"ok":True,"dataUrl":"data:image/png;base64,"+base64.b64encode(b.getvalue()).decode()}))
