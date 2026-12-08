import os, sys, json, base64, io
from PIL import Image, ImageFilter
import numpy as np

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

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

import make_paddle_ocr as mpo


def _clean_black_mask_lab(img, blue_dom=24, green_sup=10, dilate_radius=1, min_area=12):
    rgb = img.convert('RGB')
    arr = np.asarray(rgb, dtype=np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    gray = 0.299 * r + 0.587 * g + 0.114 * b

    green_noise = ((g > r + green_sup) & (g > b + max(4, green_sup - 2))) | ((g > 85) & (r < 125) & (b < 125))
    blue_strokes = (~green_noise) & (gray < 172) & (b > 68) & ((b - np.maximum(r, g)) >= blue_dom) & (r < 190)
    dark_strokes = (~green_noise) & (gray < 110)
    strokes = blue_strokes | dark_strokes

    w, h = rgb.width, rgb.height
    cleaned = mpo._remove_speckles(strokes, w, h, max(4, int(min_area * 0.6)))
    im = Image.fromarray(np.where(cleaned, 0, 255).astype(np.uint8), mode='L')
    if dilate_radius > 0:
        size = max(3, dilate_radius * 2 + 1)
        im = im.filter(ImageFilter.MinFilter(size))
    final_bool = mpo._remove_speckles(np.asarray(im, dtype=np.uint8) < 128, w, h, min_area)
    return Image.fromarray(np.where(final_bool, 0, 255).astype(np.uint8), mode='L')


def build_lab_variants(img, blue_dom=24, green_sup=10, dilate_radius=1, min_area=12):
    rgb = img.convert('RGB')
    scale = 3 if rgb.width < 320 else (2 if rgb.width < 650 else 1)
    orig_scaled = rgb.resize((rgb.width * scale, rgb.height * scale), Image.Resampling.BICUBIC) if scale > 1 else rgb
    clean_black = _clean_black_mask_lab(rgb, blue_dom=blue_dom, green_sup=green_sup, dilate_radius=dilate_radius, min_area=min_area)
    if scale > 1:
        clean_black = clean_black.resize((clean_black.width * scale, clean_black.height * scale), Image.Resampling.BICUBIC)
    return [
        ('original-scaled', orig_scaled),
        ('clean-black-shape', clean_black.convert('RGB')),
    ]


def _bn_digits_to_en(text):
    bn_map = str.maketrans('০১২৩৪৫৬৭৮৯', '0123456789')
    return str(text or '').translate(bn_map)


def parse_lab_expression(raw_text):
    import re
    cleaned = _bn_digits_to_en(str(raw_text or ''))
    cleaned = cleaned.replace('\u2212', '-').replace('\u2013', '-').replace('\u2014', '-').replace('\uff0b', '+')
    cleaned = re.sub(r'=\s*\??|\?+\s*=*|=+', ' ', cleaned)
    cleaned = re.sub(r'^\.+\s*(?=\d)', '', cleaned)
    cleaned = re.sub(r'(\d{1,3}\s*[+\-])\s*(\d{1,3})\s*-\s*\d{1,3}\b', r'\1 \2', cleaned)
    cleaned = re.sub(r'(\d)[a-zA-Z]+(\s*[+\-])', r'\1\2', cleaned)
    cleaned = re.sub(r'([+\-]\s*\d)[a-zA-Z]+', r'\1', cleaned)
    cleaned = re.sub(r'\s+', ' ', cleaned).strip()
    m = re.search(r'(\d{1,3})\s*([+\-])\s*(\d{1,3})', cleaned)
    if m:
        a, op, b = int(m.group(1)), m.group(2), int(m.group(3))
        ans = (a + b) if op == '+' else (a - b)
        return {'ok': True, 'expr': f'{a} {op} {b}', 'ans': str(ans), 'rescued': False}
    return {'ok': False, 'expr': '', 'ans': '', 'rescued': True}


def _init_cli_paddle_engine():
    from paddleocr import PaddleOCR

    rec_candidates = ['PP-OCRv5_server_rec', 'en_PP-OCRv5_mobile_rec']
    det_candidates = ['PP-OCRv5_mobile_det']
    threads = max(2, min(4, os.cpu_count() or 2))
    for det_name in det_candidates:
        for rec_name in rec_candidates:
            try:
                eng = PaddleOCR(
                    text_detection_model_name=det_name,
                    text_recognition_model_name=rec_name,
                    use_doc_orientation_classify=False,
                    use_doc_unwarping=False,
                    use_textline_orientation=False,
                    enable_mkldnn=False,
                    cpu_threads=threads,
                    device='cpu',
                )
                return eng, det_name, rec_name
            except Exception as exc:
                print(f"[CLI PaddleOCR init try {det_name}/{rec_name}] {exc}", file=sys.stderr)
    raise RuntimeError("No PaddleOCR recognition model could be initialized")


def main():
    engine, active_det, active_rec = _init_cli_paddle_engine()
    dddd_engine = mpo._init_ddddocr()

    tmp_path = os.path.join(BASE_DIR, '_embedded_lab_paddle_tmp.png')
    try:
        if len(sys.argv) > 1 and sys.argv[1] == '--stdin-b64':
            raw = sys.stdin.read().strip()
            payload = json.loads(raw) if raw.startswith('{') else {'data': raw}
            b64 = str(payload.get('data') or payload.get('imageBase64') or '')
            if ',' in b64:
                b64 = b64.split(',', 1)[1]
            img = Image.open(io.BytesIO(base64.b64decode(b64, validate=True))).convert('RGB')
            blue_dom = int(payload.get('blueDom', 24))
            green_sup = int(payload.get('greenSup', 10))
            dilate_radius = int(payload.get('dilateRadius', 1))
            min_area = int(payload.get('minArea', 12))
        elif len(sys.argv) > 2 and sys.argv[1] == '--image':
            img = Image.open(sys.argv[2]).convert('RGB')
            blue_dom, green_sup, dilate_radius, min_area = 24, 10, 1, 12
        else:
            img = Image.open(sys.argv[1]).convert('RGB')
            blue_dom, green_sup, dilate_radius, min_area = 24, 10, 1, 12

        variants = build_lab_variants(img, blue_dom=blue_dom, green_sup=green_sup, dilate_radius=dilate_radius, min_area=min_area)
        lines = []
        attempts = []
        chosen_parsed = {'ok': False, 'expr': '', 'ans': '', 'rescued': True}

        for vname, vim in variants:
            vim.save(tmp_path)
            cand = mpo.extract_lines(engine.predict(tmp_path))
            attempts.append({'variant': vname, 'lines': cand})
            joined_cand = ' '.join(cand).strip()
            parsed = parse_lab_expression(joined_cand)
            if parsed['ok'] and not parsed['rescued']:
                lines = cand
                chosen_parsed = parsed
                break
            if not lines or len(''.join(cand)) > len(''.join(lines)):
                lines = cand

        if not (chosen_parsed['ok'] and not chosen_parsed['rescued']) and dddd_engine is not None:
            dcands = mpo._run_ddddocr_on_variants(dddd_engine, img.convert('RGB'), variants)
            if dcands:
                attempts.append({'variant': 'ddddocr', 'lines': dcands})
                dparsed = parse_lab_expression(' '.join(dcands).strip())
                if dparsed['ok'] and not dparsed['rescued']:
                    lines = dcands
                    chosen_parsed = dparsed
                elif not lines:
                    lines = dcands

        raw_text = chosen_parsed['expr'] if (chosen_parsed['ok'] and not chosen_parsed['rescued']) else ' '.join(lines).strip()
        print(json.dumps({
            'ok': True,
            'detModel': active_det,
            'recModel': active_rec,
            'lines': lines,
            'rawText': raw_text,
            'expr': chosen_parsed['expr'],
            'ans': chosen_parsed['ans'],
            'rescued': chosen_parsed['rescued'],
            'attempts': attempts,
        }, ensure_ascii=False))
    finally:
        try:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
        except OSError:
            pass


if __name__ == '__main__':
    main()
