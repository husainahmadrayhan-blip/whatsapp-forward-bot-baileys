import os, csv, random, shutil
import torch
import torch.nn as nn
from torch.utils.data import Dataset, DataLoader
from PIL import Image, ImageFilter, ImageEnhance
import numpy as np

BASE = os.path.dirname(os.path.abspath(__file__))
IMG_DIR = os.path.join(BASE, "dataset", "images")
CSV_PATH = os.path.join(BASE, "dataset", "captchas.csv")
TEST_DIR = os.path.join(BASE, "test_images")
REAL_DIR = os.path.join(BASE, "dataset", "real_captchas")
MODEL_PATH = os.path.join(BASE, "captcha_model.pth")

W, H = 200, 50
CHARS = "_0123456789+-=?"
VOCAB = {c: i for i, c in enumerate(CHARS)}
EPOCHS = int(os.environ.get("CAPTCHA_EPOCHS", "8"))
BATCH = 64
random.seed(42); torch.manual_seed(42)

def normalize_real_captcha(img, blue_dom=26, green_sup=10, dilate_radius=1):
    rgb = img.convert("RGB")
    arr = np.asarray(rgb, dtype=np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    gray = 0.299 * r + 0.587 * g + 0.114 * b
    green_noise = ((g > r + green_sup) & (g > b + max(4, green_sup - 2))) | ((g > 85) & (r < 125) & (b < 125))
    blue_strokes = (~green_noise) & (gray < 168) & (b > 72) & ((b - np.maximum(r, g)) >= blue_dom) & (r < 185)
    im_mask = Image.fromarray(np.where(blue_strokes, 0, 255).astype(np.uint8), mode="L")
    if dilate_radius > 0:
        ksize = max(3, dilate_radius * 2 + 1)
        im_mask = im_mask.filter(ImageFilter.MinFilter(ksize)).filter(ImageFilter.MaxFilter(ksize))
    arr_m = np.asarray(im_mask, dtype=np.uint8)
    ys, xs = np.where(arr_m < 128)
    if len(xs) > 0 and len(ys) > 0:
        x0, x1 = max(0, int(xs.min()) - 2), min(im_mask.width, int(xs.max()) + 3)
        y0, y1 = max(0, int(ys.min()) - 2), min(im_mask.height, int(ys.max()) + 3)
        cropped = im_mask.crop((x0, y0, x1, y1))
        if cropped.width > 70:
            cropped = cropped.crop((0, 0, max(35, int(cropped.width * 0.78)), cropped.height))
        scale = min((W - 18) / max(1, cropped.width), (H - 10) / max(1, cropped.height))
        nw = max(12, min(W - 14, int(round(cropped.width * scale))))
        nh = max(12, min(H - 6, int(round(cropped.height * scale))))
        resized = cropped.resize((nw, nh), Image.Resampling.BILINEAR)
        canvas = Image.new("L", (W, H), 255)
        canvas.paste(resized, (max(4, (W - nw) // 2), max(3, (H - nh) // 2)))
        return canvas
    return im_mask.resize((W, H), Image.Resampling.BILINEAR)

def augment_pil(im_l):
    im = im_l.copy()
    if random.random() < 0.75:
        dx = random.randint(-6, 6)
        dy = random.randint(-3, 3)
        im = im.transform(im.size, Image.Transform.AFFINE, (1, 0, -dx, 0, 1, -dy), resample=Image.Resampling.BILINEAR, fillcolor=255)
    if random.random() < 0.65:
        im = im.rotate(random.uniform(-4.5, 4.5), resample=Image.Resampling.BILINEAR, fillcolor=255)
    if random.random() < 0.5:
        im = ImageEnhance.Contrast(im).enhance(random.uniform(0.85, 1.35))
    return im

def load_real_samples():
    os.makedirs(REAL_DIR, exist_ok=True)
    if not os.path.isdir(TEST_DIR):
        return []
    out = []
    for fn in sorted(os.listdir(TEST_DIR)):
        if not fn.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
            continue
        src = os.path.join(TEST_DIR, fn)
        dst = os.path.join(REAL_DIR, fn)
        if not os.path.exists(dst):
            shutil.copy2(src, dst)
        out.append((dst, fn))
    return out

class CaptchaDataset(Dataset):
    def __init__(self, rows, is_train=False):
        self.rows = rows
        self.is_train = is_train
    def __len__(self):
        return len(self.rows)
    def __getitem__(self, idx):
        path, expr, is_real = self.rows[idx]
        img = Image.open(path)
        im_l = normalize_real_captcha(img) if is_real else img.convert("L").resize((W, H))
        if self.is_train and random.random() < (0.75 if is_real else 0.35):
            im_l = augment_pil(im_l)
        arr = np.asarray(im_l, dtype=np.float32) / 255.0
        x = torch.from_numpy(arr).unsqueeze(0)
        target = torch.tensor([VOCAB[c] for c in expr.replace("?", "") if c in VOCAB], dtype=torch.long)
        return x, target, len(target)

def collate(batch):
    xs, targets, tlens = zip(*batch)
    return torch.stack(xs), torch.cat(targets), torch.tensor(tlens)

class CaptchaCNN(nn.Module):
    def __init__(self):
        super().__init__()
        def block(cin, cout):
            return nn.Sequential(
                nn.Conv2d(cin, cout, 3, padding=1), nn.BatchNorm2d(cout), nn.ReLU(),
                nn.Conv2d(cout, cout, 3, padding=1), nn.BatchNorm2d(cout), nn.ReLU(),
                nn.MaxPool2d((2, 2)),
            )
        self.cnn = nn.Sequential(block(1, 32), block(32, 64), block(64, 128), block(128, 256))
        self.h, self.w = 3, 12
        self.rnn = nn.GRU(256 * self.h, 256, num_layers=2, bidirectional=True, batch_first=True)
        self.out = nn.Linear(512, len(CHARS))
    def forward(self, x):
        c = self.cnn(x)
        c = c.permute(0, 3, 1, 2)
        c = c.reshape(c.size(0), c.size(1), -1)
        r, _ = self.rnn(c)
        return self.out(r).permute(1, 0, 2)

def ctc_decode(logits):
    pred = logits.argmax(2).permute(1, 0)
    results = []
    for seq in pred:
        out, prev = [], -1
        for v in seq.tolist():
            if v != prev and v != 0:
                out.append(CHARS[v])
            prev = v
        results.append("".join(out))
    return results

def main():
    device = torch.device("cpu")
    base_rows = []
    if os.path.exists(CSV_PATH):
        with open(CSV_PATH, newline="", encoding="utf-8") as f:
            for r in csv.DictReader(f):
                p = os.path.join(IMG_DIR, r["filename"])
                if os.path.exists(p) and r.get("expression"):
                    base_rows.append((p, r["expression"].strip(), False))

    real_files = load_real_samples()
    real_label_csv = os.path.join(REAL_DIR, "labels.csv")
    supervised_real_rows = []
    if os.path.exists(real_label_csv):
        with open(real_label_csv, newline="", encoding="utf-8") as f:
            for r in csv.DictReader(f):
                fn = (r.get("filename") or "").strip()
                expr = (r.get("expression") or "").strip()
                p = os.path.join(REAL_DIR, fn)
                if fn and expr and os.path.exists(p):
                    for _ in range(60):
                        supervised_real_rows.append((p, expr, True))

    print(f"Base rows: {len(base_rows)} | Real files: {len(real_files)} | Labeled real augmented rows: {len(supervised_real_rows)}", flush=True)

    random.shuffle(base_rows)
    train_rows = base_rows[:800] + supervised_real_rows
    val_rows = base_rows[800:960]
    train_loader = DataLoader(CaptchaDataset(train_rows, is_train=True), batch_size=BATCH, shuffle=True, collate_fn=collate, num_workers=0)
    val_loader = DataLoader(CaptchaDataset(val_rows, is_train=False), batch_size=BATCH, shuffle=False, collate_fn=collate, num_workers=0)

    model = CaptchaCNN().to(device)
    if os.path.exists(MODEL_PATH):
        try:
            model.load_state_dict(torch.load(MODEL_PATH, map_location=device))
            print("Loaded existing captcha_model.pth for fine-tuning", flush=True)
        except Exception as e:
            print("Starting fresh weights:", e, flush=True)

    crit = nn.CTCLoss(blank=0, zero_infinity=True)
    opt = torch.optim.AdamW(model.parameters(), lr=3e-4, weight_decay=1e-4)

    acc = 0.0
    for epoch in range(1, EPOCHS + 1):
        model.train()
        total = 0.0
        for xs, cat, tlens in train_loader:
            logits = model(xs)
            T, B, _ = logits.shape
            loss = crit(logits.log_softmax(2), cat, torch.full((B,), T, dtype=torch.long), tlens)
            opt.zero_grad(); loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            opt.step()
            total += loss.item() * B
        model.eval()
        correct = tot = 0
        with torch.no_grad():
            for xs, cat, tlens in val_loader:
                preds = ctc_decode(model(xs))
                gts, off = [], 0
                for tl in tlens.tolist():
                    gts.append("".join(CHARS[v] for v in cat[off:off + tl].tolist())); off += tl
                for p, g in zip(preds, gts):
                    tot += 1
                    if p == g:
                        correct += 1
        acc = correct / max(tot, 1)
        print(f"Epoch {epoch:02d}/{EPOCHS} loss={total/len(train_rows):.4f} val_acc={acc*100:.2f}%", flush=True)

    torch.save(model.state_dict(), MODEL_PATH)
    print(f"Saved fine-tuned model to {MODEL_PATH} | final val acc {acc*100:.2f}%", flush=True)
    return acc

if __name__ == "__main__":
    main()
