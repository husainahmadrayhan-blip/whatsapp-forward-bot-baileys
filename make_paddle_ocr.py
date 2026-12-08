import os
import sys
import json
import base64
import io
import re
import tempfile
import contextlib
import traceback
import numpy as np
from PIL import Image, ImageOps, ImageEnhance, ImageFilter, ImageDraw, ImageFont

for k, v in {
    'FLAGS_use_mkldnn': '0',
    'FLAGS_enable_mkldnn': '0',
    'FLAGS_use_onednn': '0',
    'FLAGS_enable_pir_api': '0',
    'OMP_NUM_THREADS': '1',
    'MKL_NUM_THREADS': '1',
    'OPENBLAS_NUM_THREADS': '1',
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


def extract_rapid_lines(rapid_out):
    out = []
    if not rapid_out:
        return out
    items = rapid_out[0] if isinstance(rapid_out, (list, tuple)) and len(rapid_out) > 0 and isinstance(rapid_out[0], list) else (rapid_out if isinstance(rapid_out, list) else [])
    for entry in items:
        if isinstance(entry, (list, tuple)) and len(entry) >= 2:
            txt = str(entry[1] or '').strip()
            if txt:
                out.append(txt)
    return out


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


def _enhance_for_ocr(pil_img, max_w=1200):
    w, h = pil_img.size
    if w <= 0 or h <= 0:
        return pil_img
    if w > max_w:
        sc = float(max_w) / float(w)
        pil_img = pil_img.resize((max_w, max(1, int(h * sc))), Image.Resampling.BILINEAR)
    elif w < 700:
        sc = min(2.0, 900.0 / float(w))
        if sc > 1.05:
            pil_img = pil_img.resize((int(w * sc), max(1, int(h * sc))), Image.Resampling.BICUBIC)
    arr = np.asarray(pil_img.convert('RGB'), dtype=np.uint8)
    try:
        import cv2
        smooth = cv2.bilateralFilter(arr, d=5, sigmaColor=35, sigmaSpace=35)
        lab = cv2.cvtColor(smooth, cv2.COLOR_RGB2LAB)
        l_ch, a_ch, b_ch = cv2.split(lab)
        l_dim = np.clip(l_ch.astype(np.float32) * 0.86, 0, 255).astype(np.uint8)
        clahe = cv2.createCLAHE(clipLimit=1.8, tileGridSize=(8, 8))
        l_enh = clahe.apply(l_dim)
        enh_rgb = cv2.cvtColor(cv2.merge([l_enh, a_ch, b_ch]), cv2.COLOR_LAB2RGB)
        return Image.fromarray(enh_rgb, mode='RGB')
    except Exception:
        dimmed = ImageEnhance.Brightness(pil_img).enhance(0.86)
        return ImageEnhance.Contrast(dimmed).enhance(1.15)


def _high_contrast_dob_crop(pil_img, box=None):
    im = pil_img.crop(box) if box else pil_img
    w, h = im.size
    if w <= 0 or h <= 0:
        return im
    target_w = 1500 if w < 1500 else w
    if target_w != w:
        sc = float(target_w) / float(w)
        im = im.resize((target_w, max(1, int(h * sc))), Image.Resampling.BICUBIC)
    try:
        import cv2
        arr = np.asarray(im.convert('RGB'), dtype=np.uint8)
        gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
        dim_gray = np.clip(gray.astype(np.float32) * 0.85, 0, 255).astype(np.uint8)
        denoised = cv2.fastNlMeansDenoising(dim_gray, None, h=10, templateWindowSize=7, searchWindowSize=21)
        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        enhanced = clahe.apply(denoised)
        return Image.fromarray(cv2.cvtColor(enhanced, cv2.COLOR_GRAY2RGB), mode='RGB')
    except Exception:
        dim_gray = ImageEnhance.Brightness(ImageOps.grayscale(im)).enhance(0.85)
        return ImageEnhance.Sharpness(ImageEnhance.Contrast(dim_gray).enhance(1.25)).enhance(1.2).convert('RGB')


def _init_bn_paddle_engine():
    try:
        _ensure_safe_torch_for_paddle()
        from paddleocr import PaddleOCR
        for rec_name in ('PP-OCRv5_mobile_rec', 'en_PP-OCRv5_mobile_rec'):
            try:
                eng = PaddleOCR(
                    text_detection_model_name='PP-OCRv5_mobile_det',
                    text_recognition_model_name=rec_name,
                    use_doc_orientation_classify=False,
                    use_doc_unwarping=False,
                    use_textline_orientation=False,
                    enable_mkldnn=False,
                    cpu_threads=2,
                    device='cpu',
                )
                return eng, rec_name
            except Exception as exc:
                print(f'[PaddleOCR bn/rec try {rec_name}] {exc}', file=sys.stderr)
    except Exception as exc:
        print(f'[PaddleOCR bn init failed] {exc}', file=sys.stderr)
    return None, None

def _has_clear_name_line(lines):
    for ln in (lines or []):
        s = str(ln or '').strip()
        if not s:
            continue
        if re.search(r'(?:জন্ম|নিবন্ধন|ঠিকানা|মাতা|পিতা|সরকার|সনদ|তারিখ|birth|registration|date|sex|male|female)', s, re.I):
            continue
        bn_chars = re.findall(r'[\u0980-\u09ff]', s)
        bn_words = [w for w in re.findall(r'[\u0980-\u09ff]+', s) if len(w) >= 3]
        if len(bn_chars) >= 5 and len(bn_words) >= 1:
            return True
        en_words = [w for w in re.findall(r'[A-Za-z]+', s) if len(w) >= 3 and w.lower() not in ('the', 'of', 'and', 'for', 'zone', 'ward', 'dhaka')]
        if len(en_words) >= 2:
            return True
    return False

def _init_rapid_engine():
    # RapidOCR disabled per user preference; PP-OCRv5 PaddleOCR is primary.
    return None


def _ensure_safe_torch_for_paddle():
    if 'torch' in sys.modules and getattr(sys.modules['torch'], '__spec__', None) is not None and hasattr(sys.modules['torch'], 'nn'):
        return
    try:
        import torch  # noqa: F401
        return
    except Exception as exc:
        print(f'[Torch preload bypassed for PaddleOCR] {exc}', file=sys.stderr)
    import types
    import importlib.machinery

    class _DummyModule:
        def __init__(self, *args, **kwargs):
            pass
        def __call__(self, *args, **kwargs):
            return None

    class _DummyLinear(_DummyModule):
        def __init__(self, in_features=0, out_features=0, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.in_features = in_features
            self.out_features = out_features
            self.weight = None

    class _DummyTensor:
        pass

    ft = types.ModuleType('torch')
    ft.__path__ = []
    ft.__version__ = '0.0.0'
    ft.__spec__ = importlib.machinery.ModuleSpec('torch', None, is_package=True)
    ft.cuda = types.SimpleNamespace(
        is_available=lambda: False,
        device_count=lambda: 0,
        current_device=lambda: 0,
    )
    ft.backends = types.SimpleNamespace(
        mps=types.SimpleNamespace(is_available=lambda: False),
        cudnn=types.SimpleNamespace(is_available=lambda: False, enabled=False),
        mkldnn=types.SimpleNamespace(is_available=lambda: False, enabled=False),
    )
    ft.distributed = types.SimpleNamespace(
        is_available=lambda: False,
        is_initialized=lambda: False,
        get_rank=lambda: 0,
        get_world_size=lambda: 1,
        barrier=lambda *a, **kw: None,
    )
    ft.nn = types.SimpleNamespace(
        Module=_DummyModule,
        Linear=_DummyLinear,
        Sequential=_DummyModule,
        ModuleList=_DummyModule,
        Identity=_DummyModule,
        Parameter=_DummyModule,
        functional=types.SimpleNamespace(),
    )
    ft.Tensor = _DummyTensor
    ft.LongTensor = _DummyTensor
    ft.IntTensor = _DummyTensor
    ft.FloatTensor = _DummyTensor
    ft.DoubleTensor = _DummyTensor
    ft.BoolTensor = _DummyTensor
    ft.tensor = lambda *a, **kw: _DummyTensor()
    ft.as_tensor = lambda *a, **kw: _DummyTensor()
    ft.from_numpy = lambda *a, **kw: _DummyTensor()
    ft.zeros = lambda *a, **kw: _DummyTensor()
    ft.ones = lambda *a, **kw: _DummyTensor()
    ft.empty = lambda *a, **kw: _DummyTensor()
    ft.float32 = 'float32'
    ft.float16 = 'float16'
    ft.bfloat16 = 'bfloat16'
    ft.int64 = 'int64'
    ft.device = lambda *a, **kw: 'cpu'
    ft.no_grad = lambda *a, **kw: (lambda fn: fn)
    ft.set_num_threads = lambda *a, **kw: None

    mp = types.ModuleType('torch.multiprocessing')
    mp.__spec__ = importlib.machinery.ModuleSpec('torch.multiprocessing', None)
    mp.get_context = lambda *a, **kw: None

    sys.modules['torch'] = ft
    sys.modules['torch.multiprocessing'] = mp
    sys.modules['torch.distributed'] = ft.distributed
    sys.modules['torch.nn'] = ft.nn


_PADDLE_SINGLETON = None
_PADDLE_META = ('PP-OCRv5_mobile_det', 'PP-OCRv5_mobile_rec')


def _init_paddle_engine():
    global _PADDLE_SINGLETON, _PADDLE_META
    if _PADDLE_SINGLETON is not None:
        return _PADDLE_SINGLETON, _PADDLE_META[0], _PADDLE_META[1]
    _ensure_safe_torch_for_paddle()
    from paddleocr import PaddleOCR

    preferred_det = os.environ.get('PADDLE_DET_MODEL', '').strip()
    preferred_rec = os.environ.get('PADDLE_REC_MODEL', '').strip()

    det_candidates = []
    for d in ([preferred_det] if preferred_det else []) + [
        'PP-OCRv6_medium_det',
        'PP-OCRv5_server_det',
        'PP-OCRv5_mobile_det',
    ]:
        if d and d not in det_candidates:
            det_candidates.append(d)

    rec_candidates = []
    for r in ([preferred_rec] if preferred_rec else []) + [
        'PP-OCRv6_medium_rec',
        'PP-OCRv5_mobile_rec',
        'en_PP-OCRv5_mobile_rec',
    ]:
        if r and r not in rec_candidates:
            rec_candidates.append(r)

    engine = None
    active_det = det_candidates[0] if det_candidates else 'PP-OCRv5_server_det'
    active_rec = rec_candidates[0] if rec_candidates else 'PP-OCRv6_medium_rec'

    for det_name in det_candidates:
        for rec_name in rec_candidates:
            try:
                engine = PaddleOCR(
                    text_detection_model_name=det_name,
                    text_recognition_model_name=rec_name,
                    use_doc_orientation_classify=False,
                    use_doc_unwarping=False,
                    use_textline_orientation=False,
                    enable_mkldnn=False,
                    cpu_threads=2,
                    device='cpu',
                )
                active_det = det_name
                active_rec = rec_name
                break
            except Exception as err:
                print(f'[PaddleOCR init try {det_name}/{rec_name}] {err}', file=sys.stderr)
        if engine is not None:
            break

    if engine is not None:
        _PADDLE_SINGLETON = engine
        _PADDLE_META = (active_det, active_rec)
    return engine, active_det, active_rec


def _init_bn_paddle_engine():
    try:
        _ensure_safe_torch_for_paddle()
        from paddleocr import PaddleOCR
        for rec_name in ('PP-OCRv5_mobile_rec', 'en_PP-OCRv5_mobile_rec'):
            try:
                eng = PaddleOCR(
                    text_detection_model_name='PP-OCRv5_mobile_det',
                    text_recognition_model_name=rec_name,
                    use_doc_orientation_classify=False,
                    use_doc_unwarping=False,
                    use_textline_orientation=False,
                    enable_mkldnn=False,
                    cpu_threads=2,
                    device='cpu',
                )
                return eng, rec_name
            except Exception as exc:
                print(f'[PaddleOCR bn/rec try {rec_name}] {exc}', file=sys.stderr)
    except Exception as exc:
        print(f'[PaddleOCR bn init failed] {exc}', file=sys.stderr)
    return None, None

def _has_clear_name_line(lines):
    for ln in (lines or []):
        s = str(ln or '').strip()
        if not s:
            continue
        if re.search(r'(?:জন্ম|নিবন্ধন|ঠিকানা|মাতা|পিতা|সরকার|সনদ|তারিখ|birth|registration|date|sex|male|female)', s, re.I):
            continue
        bn_chars = re.findall(r'[\u0980-\u09ff]', s)
        bn_words = [w for w in re.findall(r'[\u0980-\u09ff]+', s) if len(w) >= 3]
        if len(bn_chars) >= 5 and len(bn_words) >= 1:
            return True
        en_words = [w for w in re.findall(r'[A-Za-z]+', s) if len(w) >= 3 and w.lower() not in ('the', 'of', 'and', 'for', 'zone', 'ward', 'dhaka')]
        if len(en_words) >= 2:
            return True
    return False

def _init_rapid_engine():
    # RapidOCR disabled per user preference; PP-OCRv5 PaddleOCR is primary.
    return None


def _ensure_safe_torch_for_paddle():
    if 'torch' in sys.modules and getattr(sys.modules['torch'], '__spec__', None) is not None and hasattr(sys.modules['torch'], 'nn'):
        return
    try:
        import torch  # noqa: F401
        return
    except Exception as exc:
        print(f'[Torch preload bypassed for PaddleOCR] {exc}', file=sys.stderr)
    import types
    import importlib.machinery

    class _DummyModule:
        def __init__(self, *args, **kwargs):
            pass
        def __call__(self, *args, **kwargs):
            return None

    class _DummyLinear(_DummyModule):
        def __init__(self, in_features=0, out_features=0, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.in_features = in_features
            self.out_features = out_features
            self.weight = None

    class _DummyTensor:
        pass

    ft = types.ModuleType('torch')
    ft.__path__ = []
    ft.__version__ = '0.0.0'
    ft.__spec__ = importlib.machinery.ModuleSpec('torch', None, is_package=True)
    ft.cuda = types.SimpleNamespace(
        is_available=lambda: False,
        device_count=lambda: 0,
        current_device=lambda: 0,
    )
    ft.backends = types.SimpleNamespace(
        mps=types.SimpleNamespace(is_available=lambda: False),
        cudnn=types.SimpleNamespace(is_available=lambda: False, enabled=False),
        mkldnn=types.SimpleNamespace(is_available=lambda: False, enabled=False),
    )
    ft.distributed = types.SimpleNamespace(
        is_available=lambda: False,
        is_initialized=lambda: False,
        get_rank=lambda: 0,
        get_world_size=lambda: 1,
        barrier=lambda *a, **kw: None,
    )
    ft.nn = types.SimpleNamespace(
        Module=_DummyModule,
        Linear=_DummyLinear,
        Sequential=_DummyModule,
        ModuleList=_DummyModule,
        Identity=_DummyModule,
        Parameter=_DummyModule,
        functional=types.SimpleNamespace(),
    )
    ft.Tensor = _DummyTensor
    ft.LongTensor = _DummyTensor
    ft.IntTensor = _DummyTensor
    ft.FloatTensor = _DummyTensor
    ft.DoubleTensor = _DummyTensor
    ft.BoolTensor = _DummyTensor
    ft.tensor = lambda *a, **kw: _DummyTensor()
    ft.as_tensor = lambda *a, **kw: _DummyTensor()
    ft.from_numpy = lambda *a, **kw: _DummyTensor()
    ft.zeros = lambda *a, **kw: _DummyTensor()
    ft.ones = lambda *a, **kw: _DummyTensor()
    ft.empty = lambda *a, **kw: _DummyTensor()
    ft.float32 = 'float32'
    ft.float16 = 'float16'
    ft.bfloat16 = 'bfloat16'
    ft.int64 = 'int64'
    ft.device = lambda *a, **kw: 'cpu'
    ft.no_grad = lambda *a, **kw: (lambda fn: fn)
    ft.set_num_threads = lambda *a, **kw: None

    mp = types.ModuleType('torch.multiprocessing')
    mp.__spec__ = importlib.machinery.ModuleSpec('torch.multiprocessing', None)
    mp.get_context = lambda *a, **kw: None

    sys.modules['torch'] = ft
    sys.modules['torch.multiprocessing'] = mp
    sys.modules['torch.distributed'] = ft.distributed
    sys.modules['torch.nn'] = ft.nn


_PADDLE_SINGLETON = None
_PADDLE_META = ('PP-OCRv5_mobile_det', 'PP-OCRv5_mobile_rec')


def _init_paddle_engine():
    global _PADDLE_SINGLETON, _PADDLE_META
    if _PADDLE_SINGLETON is not None:
        return _PADDLE_SINGLETON, _PADDLE_META[0], _PADDLE_META[1]
    _ensure_safe_torch_for_paddle()
    from paddleocr import PaddleOCR
    preferred_det = os.environ.get('PADDLE_DET_MODEL', 'PP-OCRv6_medium_det').strip() or 'PP-OCRv6_medium_det'
    preferred_rec = os.environ.get('PADDLE_REC_MODEL', 'PP-OCRv6_medium_rec').strip() or 'PP-OCRv6_medium_rec'
    det_candidates = [preferred_det, 'PP-OCRv5_mobile_det'] if preferred_det != 'PP-OCRv5_mobile_det' else ['PP-OCRv5_mobile_det']
    rec_candidates = [preferred_rec, 'PP-OCRv5_server_rec', 'PP-OCRv6_medium_rec', 'PP-OCRv5_mobile_rec', 'en_PP-OCRv5_mobile_rec']
    seen_rec = []
    for rc in rec_candidates:
        if rc and rc not in seen_rec:
            seen_rec.append(rc)

    engine = None
    active_det = 'PP-OCRv5_mobile_det'
    active_rec = seen_rec[0] if seen_rec else 'PP-OCRv5_mobile_rec'
    for det_name in det_candidates:
        for rec_name in seen_rec:
            try:
                engine = PaddleOCR(
                    text_detection_model_name=det_name,
                    text_recognition_model_name=rec_name,
                    use_doc_orientation_classify=False,
                    use_doc_unwarping=False,
                    use_textline_orientation=False,
                    enable_mkldnn=False,
                    cpu_threads=2,
                    device='cpu',
                )
                active_det = det_name
                active_rec = rec_name
                break
            except Exception as err:
                print(f"[PaddleOCR init try {det_name}/{rec_name}] {err}", file=sys.stderr)
        if engine is not None:
            break

    if engine is not None:
        _PADDLE_SINGLETON = engine
        _PADDLE_META = (active_det, active_rec)
    return engine, active_det, active_rec


def _init_bn_paddle_engine():
    # Reuse the single initialized PaddleOCR instance so PDX never reinitializes.
    eng, det_name, rec_name = _init_paddle_engine()
    if eng is not None:
        return eng, f"{det_name}/{rec_name}"
    return None, None


def _has_brn_and_dob_or_inword(lines):
    joined = ' '.join(lines or [])
    has_17 = bool(re.search(r'(?<!\d)\d{17}(?!\d)', re.sub(r'\s+', '', joined)))
    has_dt = bool(re.search(r'(?<!\d)\d{2}/\d{2}/\d{4}(?!\d)', joined))
    has_inword = bool(re.search(
        r'\bin\s*word\b|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth)\b',
        joined,
        re.I,
    ))
    return has_17 and (has_dt or has_inword)


def main():
    font_path = os.path.join(BASE_DIR, 'captcha_ai', 'DejaVuSans-BoldOblique.ttf')
    font_installed = os.path.exists(font_path) or os.path.exists(r'C:\Windows\Fonts\arialbd.ttf')

    rapid_engine = None
    paddle_engine = None
    active_det = os.environ.get('PADDLE_DET_MODEL', 'PP-OCRv6_medium_det').strip() or 'PP-OCRv6_medium_det'
    preferred_rec = os.environ.get('PADDLE_REC_MODEL', 'PP-OCRv5_mobile_rec').strip() or 'PP-OCRv5_mobile_rec'

    def ensure_paddle():
        nonlocal paddle_engine, active_det, preferred_rec
        if paddle_engine is None:
            paddle_engine, active_det, preferred_rec = _init_paddle_engine()
        return paddle_engine

    dddd_engine = _init_ddddocr()
    reply({
        'ready': True,
        'fontInstalled': font_installed,
        'ddddocrReady': dddd_engine is not None,
        'rapidReady': rapid_engine is not None,
        'detModel': active_det,
        'recModel': preferred_rec,
    })

    for line in sys.stdin:
        try:
            payload = json.loads(line)
            img = Image.open(io.BytesIO(base64.b64decode(payload['data'], validate=True))).convert('RGB')
            mode = payload.get('mode', 'identity')
            if mode != 'captcha':
                if img.width > 1200:
                    s_ratio = 1200.0 / float(img.width)
                    img = img.resize((1200, max(1, int(img.height * s_ratio))), Image.Resampling.BILINEAR)
                img = ImageEnhance.Contrast(ImageOps.autocontrast(img)).enhance(1.2)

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
                        if rapid_engine is not None:
                            r_out, _ = rapid_engine(np.asarray(prepared))
                            candidate = extract_rapid_lines(r_out)
                        else:
                            candidate = extract_lines(ensure_paddle().predict(name))
                        attempts.append({'variant': variant, 'lines': candidate})
                        if captcha_expression(candidate):
                            lines = candidate
                            break
                        if not lines or len(''.join(candidate)) > len(''.join(lines)):
                            lines = candidate

                    if not captcha_expression(lines):
                        p_eng = ensure_paddle()
                        for variant, prepared in prepared_list:
                            prepared.save(name)
                            p_cand = extract_lines(p_eng.predict(name))
                            attempts.append({'variant': f'paddle-{variant}', 'lines': p_cand})
                            if captcha_expression(p_cand):
                                lines = p_cand
                                break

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
                        if rapid_engine is not None:
                            r_norm, _ = rapid_engine(np.asarray(norm_sheet))
                            norm_lines = extract_rapid_lines(r_norm)
                        else:
                            norm_lines = extract_lines(ensure_paddle().predict(name))
                        attempts.append({'variant': 'font-normalized', 'lines': norm_lines})
                        if captcha_expression(norm_lines):
                            lines = norm_lines

                    reply({
                        'id': payload.get('id'),
                        'lines': lines,
                        'attempts': attempts,
                        'fontInstalled': font_installed,
                        'ddddocrReady': dddd_engine is not None,
                        'ocrEngine': 'rapidocr-first',
                    })
                    continue

                # PP-OCRv5 / PP-OCRv6 PaddleOCR primary engine (RapidOCR disabled)
                w_img, h_img = img.size
                lines = []
                p_eng = ensure_paddle()
                used_engine = f'paddleocr-v5-v6-primary({active_det}/{preferred_rec})'

                # Fast DOB-only crop pass when mode == 'dob'
                if mode == 'dob':
                    dob_box = (0, int(h_img * 0.25), w_img, min(h_img, int(h_img * 0.78)))
                    dob_im = _high_contrast_dob_crop(img, dob_box)
                    dob_im.save(name)
                    for dl in extract_lines(p_eng.predict(name)):
                        if dl and dl not in lines:
                            lines.append(dl)
                    if not _has_brn_and_dob_or_inword(lines):
                        full_ready = _enhance_for_ocr(img, max_w=1200)
                        full_ready.save(name)
                        for pl in extract_lines(p_eng.predict(name)):
                            if pl and pl not in lines:
                                lines.append(pl)
                    reply({'id': payload.get('id'), 'lines': lines, 'detModel': active_det, 'ocrEngine': used_engine})
                    continue

                full_ready = _enhance_for_ocr(img, max_w=1350)
                full_ready.save(name)
                for pl in extract_lines(p_eng.predict(name)):
                    if pl and pl not in lines:
                        lines.append(pl)

                if not _has_brn_and_dob_or_inword(lines):
                    mid_box = (0, int(h_img * 0.22), w_img, min(h_img, int(h_img * 0.82)))
                    mid_im = _high_contrast_dob_crop(img, mid_box)
                    mid_im.save(name)
                    for mpl in extract_lines(p_eng.predict(name)):
                        if mpl and mpl not in lines:
                            lines.append(mpl)

                if not _has_brn_and_dob_or_inword(lines) or not _has_clear_name_line(lines):
                    low_top = max(0, int(h_img * 0.35))
                    if h_img - low_top >= 40:
                        low_im = _high_contrast_dob_crop(img, (0, low_top, w_img, h_img))
                        low_im.save(name)
                        for lpl in extract_lines(p_eng.predict(name)):
                            if lpl and lpl not in lines:
                                lines.append(lpl)
                reply({'id': payload.get('id'), 'lines': lines, 'detModel': active_det, 'ocrEngine': used_engine})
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
        for _st in (sys.stdout, sys.stderr):
            if hasattr(_st, 'reconfigure'):
                try:
                    _st.reconfigure(encoding='utf-8', errors='replace')
                except Exception:
                    pass
        with contextlib.redirect_stdout(sys.stderr):
            main()
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        reply({'fatal': str(exc)})
