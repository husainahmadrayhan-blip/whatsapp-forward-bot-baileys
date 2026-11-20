import os, csv, shutil
from PIL import Image, ImageDraw, ImageFont

BASE = r"C:\projacts\whatsapp-forward-bot-baileys\captcha_ai"
TEST_DIR = os.path.join(BASE, "test_images")
REAL_DIR = os.path.join(BASE, "dataset", "real_captchas")
SHEET_PATH = os.path.join(REAL_DIR, "contact_sheet_real_captchas.png")
LABELS_CSV = os.path.join(REAL_DIR, "labels.csv")

os.makedirs(REAL_DIR, exist_ok=True)
files = sorted([
    f for f in os.listdir(TEST_DIR)
    if f.lower().endswith((".png", ".jpg", ".jpeg", ".webp"))
])

# Create contact sheet for quick visual inspection
cols = 2
rows_cnt = (len(files) + cols - 1) // cols
cell_w, cell_h = 340, 105
sheet = Image.new("RGB", (cols * cell_w, rows_cnt * cell_h), (255, 255, 255))
draw = ImageDraw.Draw(sheet)

for idx, fn in enumerate(files):
    src = os.path.join(TEST_DIR, fn)
    dst = os.path.join(REAL_DIR, fn)
    shutil.copy2(src, dst)
    im = Image.open(dst).convert("RGB")
    im_small = im.resize((200, 56), Image.Resampling.BILINEAR)
    r_i, c_i = divmod(idx, cols)
    x0, y0 = c_i * cell_w + 10, r_i * cell_h + 10
    draw.text((x0, y0), f"{idx+1}. {fn}", fill=(0, 0, 0))
    sheet.paste(im_small, (x0, y0 + 18))

sheet.save(SHEET_PATH)

# Seed labels.csv with known ground-truth expressions from conversation and leave blank for any unseen files
known = {
    "WhatsApp Image 2026-11-20 at 6.55.50 AM.jpeg": "75-42=?",
    "WhatsApp Image 2026-11-18 at 5.29.51 AM.jpeg": "43+21=?",
    "WhatsApp Image 2026-11-20 at 7.18.19 AM.jpeg": "5+18=?",
}

existing = {}
if os.path.exists(LABELS_CSV):
    with open(LABELS_CSV, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row.get("filename"):
                existing[row["filename"].strip()] = (row.get("expression") or "").strip()

with open(LABELS_CSV, "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["filename", "expression"])
    for fn in files:
        val = existing.get(fn) or known.get(fn, "")
        w.writerow([fn, val])

print(f"Prepared {len(files)} real CAPTCHAs in {REAL_DIR}")
print(f"Contact sheet saved to {SHEET_PATH}")
print(f"Labels CSV ready at {LABELS_CSV}")
