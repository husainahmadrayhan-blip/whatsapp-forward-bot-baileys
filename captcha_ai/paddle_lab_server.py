import os, sys, json, base64, io, tempfile
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from PIL import Image, ImageFilter

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
sys.path.insert(0, ROOT_DIR)

import make_paddle_ocr as mpo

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

from paddleocr import PaddleOCR

def _init_lab_paddle_engine():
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
            except Exception as err:
                print(f"[Lab PaddleOCR init try {det_name}/{rec_name}] {err}", file=sys.stderr)
    raise RuntimeError("No PaddleOCR recognition model could be initialized")


ENGINE, ACTIVE_DET_MODEL, ACTIVE_REC_MODEL = _init_lab_paddle_engine()
DDDD_ENGINE = mpo._init_ddddocr()


def _clean_black_mask_custom(img, blue_dom=24, green_sup=10, dilate_radius=1, min_area=12):
    import numpy as np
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


def run_paddle_on_pil(img, blue_dom=24, green_sup=10, dilate_radius=1, min_area=12):
    rgb = img.convert('RGB')
    scale = 3 if rgb.width < 320 else (2 if rgb.width < 650 else 1)
    orig_scaled = rgb.resize((rgb.width * scale, rgb.height * scale), Image.Resampling.BICUBIC) if scale > 1 else rgb
    clean_black = _clean_black_mask_custom(rgb, blue_dom=blue_dom, green_sup=green_sup, dilate_radius=dilate_radius, min_area=min_area)
    if scale > 1:
        clean_black = clean_black.resize((clean_black.width * scale, clean_black.height * scale), Image.Resampling.BICUBIC)

    variants = [
        ('original-scaled', orig_scaled),
        ('clean-black-shape', clean_black.convert('RGB')),
    ]

    lines = []
    attempts = []
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix='.png', dir=BASE_DIR, delete=False) as tf:
            tmp_path = tf.name
        for vname, vim in variants:
            vim.save(tmp_path)
            cand = mpo.extract_lines(ENGINE.predict(tmp_path))
            attempts.append({'variant': vname, 'lines': cand})
            if mpo.captcha_expression(cand):
                lines = cand
                break
            if not lines or len(''.join(cand)) > len(''.join(lines)):
                lines = cand

        if not mpo.captcha_expression(lines) and DDDD_ENGINE is not None:
            dcands = mpo._run_ddddocr_on_variants(DDDD_ENGINE, rgb, variants)
            if dcands:
                attempts.append({'variant': 'ddddocr', 'lines': dcands})
                if mpo.captcha_expression(dcands) or not lines:
                    lines = dcands
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass

    return {
        'ok': True,
        'detModel': ACTIVE_DET_MODEL,
        'recModel': ACTIVE_REC_MODEL,
        'lines': lines,
        'rawText': ' '.join(lines).strip(),
        'attempts': attempts,
        'ddddocrReady': DDDD_ENGINE is not None,
    }


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS, GET')
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send_json(200, {'ok': True})

    def do_GET(self):
        if self.path == '/health':
            return self._send_json(200, {'ok': True, 'engine': 'PaddleOCR+ddddocr'})
        return self._send_json(404, {'ok': False, 'error': 'Not found'})

    def do_POST(self):
        if self.path != '/api/paddle-ocr':
            return self._send_json(404, {'ok': False, 'error': 'Not found'})
        try:
            length = int(self.headers.get('Content-Length', '0'))
            raw_body = self.rfile.read(length)
            data = json.loads(raw_body.decode('utf-8'))
            b64 = str(data.get('imageBase64') or '')
            if ',' in b64:
                b64 = b64.split(',', 1)[1]
            img = Image.open(io.BytesIO(base64.b64decode(b64, validate=True))).convert('RGB')
            out = run_paddle_on_pil(
                img,
                blue_dom=int(data.get('blueDom', 24)),
                green_sup=int(data.get('greenSup', 10)),
                dilate_radius=int(data.get('dilateRadius', 1)),
                min_area=int(data.get('minArea', 12)),
            )
            return self._send_json(200, out)
        except Exception as exc:
            return self._send_json(500, {'ok': False, 'error': str(exc)})

    def log_message(self, format, *args):
        return


def main():
    port = int(os.environ.get('CAPTCHA_LAB_PADDLE_PORT', '8789'))
    server = ThreadingHTTPServer(('0.0.0.0', port), Handler)
    print(f"PADDLE_LAB_SERVER_READY port={port}", flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
