import os, sys, json, re
import torch
import numpy as np
from PIL import Image, ImageFilter

BASE = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH = os.path.join(BASE, "captcha_model.pth")

W, H = 200, 50
MAX_LEN = 8
CHARS = "_0123456789+-=?"

_model = None


def get_model():
    global _model
    if _model is None:
        import train as _t
        _model = _t.CaptchaCNN()
        _model.load_state_dict(torch.load(MODEL_PATH, map_location="cpu"))
        _model.eval()
    return _model


def _remove_speckles(bin_arr, w, h, min_area):
    if min_area <= 1:
        return bin_arr
    visited = np.zeros(bin_arr.shape, dtype=bool)
    out = np.zeros(bin_arr.shape, dtype=bool)
    dirs = [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)]
    for y in range(h):
        for x in range(w):
            if not bin_arr[y, x] or visited[y, x]:
                continue
            stack = [(x, y)]
            comp = [(x, y)]
            visited[y, x] = True
            while stack:
                cx, cy = stack.pop()
                for dx, dy in dirs:
                    nx, ny = cx + dx, cy + dy
                    if 0 <= nx < w and 0 <= ny < h and bin_arr[ny, nx] and not visited[ny, nx]:
                        visited[ny, nx] = True
                        stack.append((nx, ny))
                        comp.append((nx, ny))
            if len(comp) >= min_area:
                for cx, cy in comp:
                    out[cy, cx] = True
    return out


def clean_captcha_image(img, blue_dom=24, green_sup=10, dilate_radius=1, min_area=12):
    """Restore clean black full-frame stroke mask consistent with Clean Black Lab."""
    rgb = img.convert("RGB")
    arr = np.asarray(rgb, dtype=np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    gray = 0.299 * r + 0.587 * g + 0.114 * b

    green_noise = ((g > r + green_sup) & (g > b + max(4, green_sup - 2))) | ((g > 85) & (r < 125) & (b < 125))
    blue_strokes = (~green_noise) & (gray < 172) & (b > 68) & ((b - np.maximum(r, g)) >= blue_dom) & (r < 190)
    dark_strokes = (~green_noise) & (gray < 110)
    strokes = blue_strokes | dark_strokes

    w, h = rgb.width, rgb.height
    cleaned = _remove_speckles(strokes, w, h, max(4, int(min_area * 0.6)))
    im = Image.fromarray(np.where(cleaned, 0, 255).astype(np.uint8), mode="L")
    if dilate_radius > 0:
        size = max(3, dilate_radius * 2 + 1)
        im = im.filter(ImageFilter.MinFilter(size))
    final_bool = _remove_speckles(np.asarray(im, dtype=np.uint8) < 128, w, h, min_area)
    solid = Image.fromarray(np.where(final_bool, 0, 255).astype(np.uint8), mode="L")
    return solid.resize((W, H), Image.Resampling.BILINEAR)


def sanitize_expression(raw_expr):
    """Strip trailing/embedded '=?' / '=' / '?' / spaces and extract clean '<num><op><num>'."""
    s = str(raw_expr or "")
    s = s.translate(str.maketrans("０１２３４５６７８９＋－＝？", "0123456789+-=?"))
    s = s.replace("−", "-").replace("–", "-").replace("—", "-")
    s = re.sub(r"=\s*\??|\?+\s*=*|=+", "", s)
    s = re.sub(r"\s+", "", s).strip()
    m = re.search(r"(\d{1,3})([+\-])(\d{1,3})", s)
    if m:
        return f"{m.group(1)}{m.group(2)}{m.group(3)}"
    return s


def predict_image(img):
    """img: PIL.Image -> expression string like '12+34'"""
    model = get_model()
    cleaned = clean_captcha_image(img)
    x = cleaned.resize((W, H))
    arr = np.asarray(x, dtype=np.float32) / 255.0
    xs = torch.from_numpy(arr).unsqueeze(0).unsqueeze(0)
    with torch.no_grad():
        logits = model(xs)
    pred = logits.argmax(2).squeeze(1).tolist()
    out, prev = [], -1
    for v in pred:
        if v != prev and v != 0:
            out.append(CHARS[v])
        prev = v
    raw_expr = "".join(out)
    return sanitize_expression(raw_expr)


def solve(img):
    """Returns dict with expression and numeric answer."""
    expr = predict_image(img)
    answer = None
    m = re.fullmatch(r"(\d+)([+\-])(\d+)", expr)
    if m:
        a, op, b = int(m.group(1)), m.group(2), int(m.group(3))
        answer = str(a + b if op == "+" else a - b)
    return {"expression": expr, "answer": answer}


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "--stdin-b64":
        import io, base64
        payload = json.loads(sys.stdin.read())
        img = Image.open(io.BytesIO(base64.b64decode(payload["data"], validate=True)))
        result = solve(img)
    elif len(sys.argv) > 2 and sys.argv[1] == "--image":
        result = solve(Image.open(sys.argv[2]))
    elif len(sys.argv) > 1:
        result = solve(Image.open(sys.argv[1]))
    else:
        print("usage: predict.py <image_path> | predict.py --stdin-b64")
        return
    print(json.dumps(result))


if __name__ == "__main__":
    main()






def normalize_dob_with_brn(dob_text, brn_text=""):
    from datetime import datetime
    bn = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
    d_str = str(brn_text or "").translate(bn)
    digits_only = "".join(ch for ch in d_str if ch.isdigit())
    yr_match = re.search(r"^(?:19|20)[0-9]{2}", digits_only) if len(digits_only) == 17 else None
    raw = str(dob_text or "").translate(bn).strip()
    m = re.search(r"([0-9]{1,2})[/.-]([0-9]{1,2})[/.-]([0-9]{4})", raw)
    if not m:
        return dob_text
    day, month, year = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if yr_match:
        yr = int(yr_match.group(0))
        if day == 29 and month == 2:
            try:
                datetime(yr, 2, 29)
            except ValueError:
                day = 28
        year = yr
    try:
        return datetime(year, month, day).strftime("%d/%m/%Y")
    except ValueError:
        return dob_text
