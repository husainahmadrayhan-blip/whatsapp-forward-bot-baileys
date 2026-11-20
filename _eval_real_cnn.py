import os, sys, glob, json, re, subprocess, base64, io
from PIL import Image

BASE = r"C:\projacts\whatsapp-forward-bot-baileys"
AI_DIR = os.path.join(BASE, "captcha_ai")
TEST_DIR = os.path.join(AI_DIR, "test_images")
PY = os.path.join(BASE, "paddle-env", "Scripts", "python.exe")

sys.path.insert(0, AI_DIR)
import predict

files = sorted(glob.glob(os.path.join(TEST_DIR, "*.*")))
print("Testing real images in test_images:", len(files), flush=True)
for fp in files:
    im = Image.open(fp)
    res = predict.solve(im)
    print(f"  {os.path.basename(fp)} -> {res}", flush=True)
