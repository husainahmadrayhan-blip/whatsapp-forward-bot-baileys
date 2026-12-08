import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

BRIDGE_HOST = '127.0.0.1'
BRIDGE_PORT = 62534
ROOT = Path(__file__).resolve().parent
TOKEN_FILE = ROOT / 'deepseek-ext-key.local'

_LOCK = threading.Lock()
_PENDING_JOBS = {}
_COMPLETED_JOBS = {}


def get_expected_key():
    if TOKEN_FILE.is_file():
        return TOKEN_FILE.read_text(encoding='utf-8').strip()
    return ''


def set_expected_key(key):
    token = str(key or '').strip()
    if token:
        TOKEN_FILE.write_text(token, encoding='utf-8')


class _BridgeHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def _cors_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')

    def _send_json(self, status, payload):
        raw = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self._cors_headers()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _auth_ok(self, body=None):
        expected = get_expected_key()
        if not expected:
            return True
        auth = str(self.headers.get('Authorization', '')).strip()
        bearer = auth[7:].strip() if auth.lower().startswith('bearer ') else ''
        body_key = str((body or {}).get('apiKey') or '').strip()
        return bearer == expected or body_key == expected

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors_headers()
        self.end_headers()

    def do_GET(self):
        p = urlsplit(self.path).path
        if p == '/health':
            return self._send_json(200, {'ok': True, 'port': BRIDGE_PORT})
        return self._send_json(404, {'error': 'Not found'})

    def do_POST(self):
        p = urlsplit(self.path).path
        length = int(self.headers.get('Content-Length', '0') or '0')
        body = {}
        if length > 0:
            try:
                body = json.loads(self.rfile.read(length).decode('utf-8'))
            except Exception:
                return self._send_json(400, {'error': 'Invalid JSON'})

        if p == '/api/bridge/poll':
            if not self._auth_ok(body):
                return self._send_json(401, {'error': 'Unauthorized'})
            if body.get('apiKey'):
                set_expected_key(body.get('apiKey'))
            with _LOCK:
                for job_id, job in _PENDING_JOBS.items():
                    if not job.get('claimed'):
                        job['claimed'] = True
                        return self._send_json(200, {'jobId': job_id, 'prompt': job['prompt']})
            return self._send_json(200, {})

        if p == '/api/bridge/result':
            if not self._auth_ok(body):
                return self._send_json(401, {'error': 'Unauthorized'})
            job_id = str(body.get('jobId') or '').strip()
            if not job_id:
                return self._send_json(400, {'error': 'jobId required'})
            with _LOCK:
                _PENDING_JOBS.pop(job_id, None)
                _COMPLETED_JOBS[job_id] = {
                    'answer': body.get('answer', ''),
                    'error': body.get('error', ''),
                    'doneAt': time.monotonic()
                }
            return self._send_json(200, {'ok': True})

        if p == '/v1/parse':
            if not self._auth_ok(body):
                return self._send_json(401, {'error': 'Invalid API Key'})
            prompt = str(body.get('prompt') or body.get('raw') or '').strip()
            if not prompt:
                return self._send_json(400, {'error': 'Prompt missing'})
            job_id = uuid.uuid4().hex
            with _LOCK:
                _PENDING_JOBS[job_id] = {'prompt': prompt, 'claimed': False, 'createdAt': time.monotonic()}
            deadline = time.monotonic() + 120.0
            while time.monotonic() < deadline:
                with _LOCK:
                    done = _COMPLETED_JOBS.pop(job_id, None)
                if done is not None:
                    if done.get('error'):
                        return self._send_json(502, {'error': done['error']})
                    return self._send_json(200, {'ok': True, 'answer': done.get('answer', '')})
                time.sleep(0.3)
            with _LOCK:
                _PENDING_JOBS.pop(job_id, None)
            return self._send_json(504, {'error': 'Extension bridge timeout'})

        return self._send_json(404, {'error': 'Not found'})


_SERVER = None


def start_bridge_server():
    global _SERVER
    if _SERVER is not None:
        return _SERVER
    srv = ThreadingHTTPServer((BRIDGE_HOST, BRIDGE_PORT), _BridgeHandler)
    srv.daemon_threads = True
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    _SERVER = srv
    return srv
