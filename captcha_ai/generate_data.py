"""Generate synthetic arithmetic CAPTCHA images for CNN training."""
import os, random, csv
from PIL import Image, ImageDraw, ImageFont, ImageFilter

BASE = os.path.dirname(os.path.abspath(__file__))
FONT_PATH = os.path.join(BASE, "DejaVuSans-BoldOblique.ttf")
IMG_DIR = os.path.join(BASE, "dataset", "images")
CSV_PATH = os.path.join(BASE, "dataset", "captchas.csv")
os.makedirs(IMG_DIR, exist_ok=True)

W, H = 200, 50
random.seed(42)

def make_captcha(expr):
    img = Image.new("RGB", (W, H), "white")
    draw = ImageDraw.Draw(img)
    font = ImageFont.truetype(FONT_PATH, random.randint(24, 30))
    text = expr
    # random spacing between characters
    spacing = random.randint(1, 4)
    # draw text with random per-char spacing
    x = 10 + random.randint(0, 20)
    y = 8 + random.randint(-3, 3)
    for c in text:
        draw.text((x, y), c, font=font, fill="black")
        x += draw.textlength(c, font=font) + spacing
    # light noise: random dots
    for _ in range(random.randint(40, 120)):
        px = random.randrange(W)
        py = random.randrange(H)
        v = random.randint(120, 220)
        img.putpixel((px, py), (v, v, v))
    img = img.filter(ImageFilter.GaussianBlur(0.4))
    # slight whole-image rotation for realism
    img = img.rotate(random.uniform(-8, 8), resample=Image.BICUBIC, fillcolor="white")
    return img

def gen_expr():
    a = random.randint(1, 99)
    b = random.randint(1, 99)
    op = random.choice("+-")
    if op == "-" and b > a:
        a, b = b, a
    return f"{a}{op}{b}=?"

COUNT = 5000
def main():
    random.seed(42)
    rows = []
    for i in range(COUNT):
        expr = gen_expr()
        img = make_captcha(expr)
        name = f"cap_{i:05d}.png"
        img.save(os.path.join(IMG_DIR, name))
        rows.append((name, expr))

    with open(CSV_PATH, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["filename", "expression"])
        w.writerows(rows)

    print(f"Generated {len(rows)} captcha images in {IMG_DIR}")
    print(f"Labels saved to {CSV_PATH}")

if __name__ == "__main__":
    main()
