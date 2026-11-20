import os, sys, glob, json, subprocess, base64, io
from PIL import Image

BASE = r"C:\projacts\whatsapp-forward-bot-baileys"
AI_DIR = os.path.join(BASE, "captcha_ai")
TEST_DIR = os.path.join(AI_DIR, "test_images")
PY = os.path.join(BASE, "paddle-env", "Scripts", "python.exe")

sys.path.insert(0, AI_DIR)
import predict

worker = os.path.join(BASE, "make_paddle_ocr.py")
p = subprocess.Popen([PY, worker], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
ready = p.stdout.readline().strip()
print("READY:", ready, flush=True)

files = sorted(glob.glob(os.path.join(TEST_DIR, "*.*")))
for idx, fp in enumerate(files):
    im = Image.open(fp)
    cnn_out = predict.solve(im)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    p.stdin.write(json.dumps({"id": idx, "mode": "captcha", "data": b64}) + "\n")
    p.stdin.flush()
    ocr_line = p.stdout.readline().strip()
    print(f"[{os.path.basename(fp)}] CNN={cnn_out} | OCR={ocr_line}", flush=True)

p.terminate()
