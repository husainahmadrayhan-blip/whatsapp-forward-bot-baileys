"""Persistent PaddleOCR PP-OCRv5 + ddddocr worker. One JSON request and one JSON response per line."""
import os, sys, json, base64, io, tempfile, contextlib, traceback, re
import numpy as np
from PIL import Image, ImageOps, ImageEnhance, ImageFilter, ImageDraw, ImageFont

for k, v in {
    'FLAGS_use_mkldnn': '0',
    'FLAGS_enable_mkldnn': '0',
    'FLAGS_use_onednn': '0',
    'FLAGS_enable_pir_api': '0',
    'OMP_NUM_THREADS': '2',
    'MKL_NUM_THREADS': '2',
    'PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK': 'True',
}.items():
    os.environ[k] = v

STDOUT = sys.stdout
BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def reply(obj):
    STDOUT.write(json.dumps(obj, ensure_ascii=False) + '\n')
    STDOUT.flush()


def extract_lines(results):
    lines = []
    for result in results or []:
        data = getattr(result, 'json', None)
        if callable(data):
            data = data()
        if not isinstance(data, dict):
            try:
                data = dict(result)
            except Exception:
                data = {}
        if isinstance(data.get('res'), dict):
            data = data['res']
        lines.extend(str(t).strip() for t in (data.get('rec_texts') or []) if str(t).strip())
    return lines


def _load_clean_font(size=38):
    font_candidates = [
        os.path.join(BASE_DIR, 'captcha_ai', 'DejaVuSans-BoldOblique.ttf'),
        r'C:\Windows\Fonts\DejaVuSans-Bold.ttf',
        r'C:\Windows\Fonts\arialbd.ttf',
        r'C:\Windows\Fonts\calibrib.ttf',
    ]
    for fp in font_candidates:
        if os.path.exists(fp):
            try:
                return ImageFont.truetype(fp, size=size)
            except Exception:
                pass
    return ImageFont.load_default()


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


def _clean_black_mask(img, blue_dom=24, green_sup=10, dilate_radius=1, min_area=12):
    """Restore clean black full-frame stroke mask without breaking or eroding digits."""
    rgb = img.convert('RGB')
    arr = np.asarray(rgb, dtype=np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    gray = 0.299 * r + 0.587 * g + 0.114 * b

    green_noise = ((g > r + green_sup) & (g > b + max(4, green_sup - 2))) | ((g > 85) & (r < 125) & (b < 125))
    blue_strokes = (~green_noise) & (gray < 172) & (b > 68) & ((b - np.maximum(r, g)) >= blue_dom) & (r < 190)
    dark_strokes = (~green_noise) & (gray < 110)
    strokes = blue_strokes | dark_strokes

    w, h = rgb.width, rgb.height
    cleaned = _remove_speckles(strokes, w, h, max(4, int(min_area * 0.6)))
    im = Image.fromarray(np.where(cleaned, 0, 255).astype(np.uint8), mode='L')
    if dilate_radius > 0:
        size = max(3, dilate_radius * 2 + 1)
        im = im.filter(ImageFilter.MinFilter(size))
    final_bool = _remove_speckles(np.asarray(im, dtype=np.uint8) < 128, w, h, min_area)
    return Image.fromarray(np.where(final_bool, 0, 255).astype(np.uint8), mode='L')


def normalize_font_sheet(expr_hint=''):
    m = re.search(r'(\d{1,3})\s*([+\-])\s*(\d{1,3})', str(expr_hint or ''))
    if not m:
        return None
    norm_text = f"{m.group(1)} {m.group(2)} {m.group(3)}"
    canvas = Image.new('RGB', (340, 80), 'white')
    draw = ImageDraw.Draw(canvas)
    font = _load_clean_font(size=38)
    draw.text((22, 16), norm_text, font=font, fill='black')
    return canvas


def captcha_variants(image):
    rgb = image.convert('RGB')
    scale = 3 if rgb.width < 320 else (2 if rgb.width < 650 else 1)
    orig_scaled = rgb.resize((rgb.width * scale, rgb.height * scale), Image.Resampling.BICUBIC) if scale > 1 else rgb
    clean_black = _clean_black_mask(rgb, blue_dom=24, green_sup=10, dilate_radius=1, min_area=12)
    if scale > 1:
        clean_black = clean_black.resize((clean_black.width * scale, clean_black.height * scale), Image.Resampling.BICUBIC)

    yield 'original-scaled', orig_scaled
    yield 'clean-black-shape', clean_black.convert('RGB')


def captcha_expression(lines):
    s = ' '.join(lines).translate(str.maketrans('０１２３４５６７８９', '0123456789'))
    s = s.replace('−', '-').replace('–', '-').replace('—', '-').replace('＋', '+')
    s = re.sub(r'=\s*\??|\?+\s*=*|=+', ' ', s)
    return bool(re.search(r'\d{1,3}\s*[+\-]\s*\d{1,3}', s))


def _init_ddddocr():
    try:
        import ddddocr
        ocr = ddddocr.DdddOcr(show_ad=False)
        if hasattr(ocr, 'set_ranges'):
            try:
                ocr.set_ranges('0123456789+-=?')
            except Exception:
                pass
        return ocr
    except Exception as exc:
        print(f"[ddddocr init warning] {exc}", file=sys.stderr)
        return None


def _run_ddddocr_on_variants(dddd_engine, raw_img, variant_images):
    if dddd_engine is None:
        return []
    candidates = []
    raw_buf = io.BytesIO()
    raw_img.save(raw_buf, format='PNG')
    try:
        txt_raw = str(dddd_engine.classification(raw_buf.getvalue()) or '').strip()
        if txt_raw:
            candidates.append(txt_raw)
    except Exception:
        pass

    for _, pim in variant_images:
        buf = io.BytesIO()
        pim.save(buf, format='PNG')
        try:
            txt = str(dddd_engine.classification(buf.getvalue()) or '').strip()
            if txt:
                candidates.append(txt)
        except Exception:
            pass
    return candidates


def main():
    from paddleocr import PaddleOCR

    font_path = os.path.join(BASE_DIR, 'captcha_ai', 'DejaVuSans-BoldOblique.ttf')
    font_installed = os.path.exists(font_path) or os.path.exists(r'C:\Windows\Fonts\arialbd.ttf')

    engine = PaddleOCR(
        text_detection_model_name='PP-OCRv5_mobile_det',
        text_recognition_model_name='en_PP-OCRv5_mobile_rec',
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        enable_mkldnn=False,
        cpu_threads=max(2, min(4, os.cpu_count() or 2)),
        device='cpu',
    )
    dddd_engine = _init_ddddocr()
    reply({'ready': True, 'fontInstalled': font_installed, 'ddddocrReady': dddd_engine is not None})

    for line in sys.stdin:
        try:
            payload = json.loads(line)
            img = Image.open(io.BytesIO(base64.b64decode(payload['data'], validate=True))).convert('RGB')
            mode = payload.get('mode', 'identity')
            if mode != 'captcha':
                img = ImageEnhance.Contrast(ImageOps.autocontrast(img)).enhance(1.25)
                if img.width < 1100:
                    scale = min(1.4, 1540 / max(img.width, 1))
                    img = img.resize((max(1, int(img.width * scale)), max(1, int(img.height * scale))))
                elif img.width > 1800:
                    scale = 1800 / img.width
                    img = img.resize((1800, max(1, int(img.height * scale))))

            name = None
            try:
                with tempfile.NamedTemporaryFile(suffix='.png', delete=False) as f:
                    name = f.name
                if mode == 'captcha':
                    lines = []
                    attempts = []
                    prepared_list = list(captcha_variants(img))
                    for variant, prepared in prepared_list:
                        prepared.save(name)
                        candidate = extract_lines(engine.predict(name))
                        attempts.append({'variant': variant, 'lines': candidate})
                        if captcha_expression(candidate):
                            lines = candidate
                            break
                        if not lines or len(''.join(candidate)) > len(''.join(lines)):
                            lines = candidate

                    if not captcha_expression(lines) and dddd_engine is not None:
                        dddd_cands = _run_ddddocr_on_variants(dddd_engine, img, prepared_list)
                        if dddd_cands:
                            attempts.append({'variant': 'ddddocr', 'lines': dddd_cands})
                            if captcha_expression(dddd_cands) or not lines:
                                lines = dddd_cands

                    joined_candidate = ' '.join(lines).translate(str.maketrans('０１２３４５６７８９', '0123456789'))
                    joined_candidate = joined_candidate.replace('−', '-').replace('–', '-').replace('—', '-').replace('＋', '+')
                    norm_sheet = normalize_font_sheet(joined_candidate)
                    if norm_sheet is not None:
                        norm_sheet.save(name)
                        norm_lines = extract_lines(engine.predict(name))
                        attempts.append({'variant': 'font-normalized', 'lines': norm_lines})
                        if captcha_expression(norm_lines):
                            lines = norm_lines

                    reply({
                        'id': payload.get('id'),
                        'lines': lines,
                        'attempts': attempts,
                        'fontInstalled': font_installed,
                        'ddddocrReady': dddd_engine is not None,
                    })
                    continue

                img.save(name)
                lines = extract_lines(engine.predict(name))
                reply({'id': payload.get('id'), 'lines': lines})
            finally:
                if name:
                    try:
                        os.unlink(name)
                    except OSError:
                        pass
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            reply({'id': payload.get('id') if isinstance(payload, dict) else None, 'error': str(exc)})


if __name__ == '__main__':
    try:
        with contextlib.redirect_stdout(sys.stderr):
            main()
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        reply({'fatal': str(exc)})
