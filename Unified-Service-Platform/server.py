import os, json, re, hmac, hashlib, secrets, sqlite3, time, threading
from contextlib import contextmanager
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse
from pathlib import Path
from datetime import datetime, timezone
from urllib.request import urlopen, Request
from urllib.error import URLError, HTTPError

ROOT = Path(__file__).resolve().parent
ENV_FILE = ROOT / ".env"
if ENV_FILE.exists():
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line=line.strip()
        if line and not line.startswith("#") and "=" in line:
            key,value=line.split("=",1)
            os.environ.setdefault(key.strip(),value.strip().strip('"').strip("'"))
DB_PATH = Path(os.environ.get("PLATFORM_DB", "data/platform.sqlite3"))
if not DB_PATH.is_absolute(): DB_PATH = (ROOT / DB_PATH).resolve()
STATIC = ROOT / "static"
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "3400"))
INTERNAL_KEY = os.environ.get("PLATFORM_INTERNAL_KEY", "")
OTP_TTL = 300
SESSION_TTL = 7 * 86400
DB_PATH.parent.mkdir(parents=True, exist_ok=True)

@contextmanager
def db():
    c = sqlite3.connect(DB_PATH, timeout=15)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys=ON")
    c.execute("PRAGMA journal_mode=WAL")
    try:
        yield c
        c.commit()
    except Exception:
        c.rollback()
        raise
    finally:
        c.close()

def init_db():
    with db() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS users(
          id INTEGER PRIMARY KEY, phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin','user')),
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended')),
          balance_paisa INTEGER NOT NULL DEFAULT 0 CHECK(balance_paisa>=0),
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS otp_codes(
          id TEXT PRIMARY KEY, phone TEXT NOT NULL, purpose TEXT NOT NULL,
          code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL, consumed_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS otp_phone_created ON otp_codes(phone,created_at DESC);
        CREATE TABLE IF NOT EXISTS otp_outbox(
          id TEXT PRIMARY KEY, phone TEXT NOT NULL, code TEXT NOT NULL,
          expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
          created_at INTEGER NOT NULL, sent_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS sessions(
          token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
          expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS services(
          code TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL,
          price_paisa INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
          description TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS wallet_ledger(
          id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
          direction TEXT NOT NULL CHECK(direction IN ('credit','debit')),
          amount_paisa INTEGER NOT NULL CHECK(amount_paisa>0), balance_after INTEGER NOT NULL,
          reason TEXT NOT NULL, service_code TEXT, job_id TEXT, idempotency_key TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS wallet_holds(
          id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
          service_code TEXT NOT NULL, amount_paisa INTEGER NOT NULL CHECK(amount_paisa>0),
          status TEXT NOT NULL CHECK(status IN ('held','settled','released')),
          idempotency_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS topups(
          id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
          amount_paisa INTEGER NOT NULL CHECK(amount_paisa>0), method TEXT NOT NULL,
          reference TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL,
          reviewed_at INTEGER, reviewed_by INTEGER REFERENCES users(id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS topup_reference_unique ON topups(reference) WHERE reference IS NOT NULL AND reference<>'';
        CREATE TABLE IF NOT EXISTS payment_methods(
          code TEXT PRIMARY KEY, label TEXT NOT NULL, account_number TEXT NOT NULL DEFAULT '',
          account_type TEXT NOT NULL DEFAULT '', qr_path TEXT NOT NULL DEFAULT '',
          enabled INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS service_usage(
          id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
          service_code TEXT NOT NULL, job_id TEXT NOT NULL, amount_paisa INTEGER NOT NULL,
          status TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(service_code,job_id)
        );
        """)
        cols={r["name"] for r in c.execute("PRAGMA table_info(topups)").fetchall()}
        if "reviewed_at" not in cols: c.execute("ALTER TABLE topups ADD COLUMN reviewed_at INTEGER")
        if "reviewed_by" not in cols: c.execute("ALTER TABLE topups ADD COLUMN reviewed_by INTEGER")
        for method in [
          ("bkash_merchant","bKash Merchant","01747697869","Merchant","/platform/payments/bkash_merchant_original.jpg",1,1),
          ("bkash_personal","bKash Personal","01721184246","Personal","/platform/payments/bkash_personal_original.jpg",1,2),
          ("nagad","Nagad","01721184246","Personal","",1,3),
          ("rocket","Rocket","01721184246","Personal","",1,4)
        ]:
            c.execute("INSERT OR IGNORE INTO payment_methods(code,label,account_number,account_type,qr_path,enabled,sort_order) VALUES(?,?,?,?,?,?,?)",method)
        for row in [
          ("make","Make Server","http://127.0.0.1:3000",400,"BDRIS PDF ও Make সার্ভিস"),
          ("react-parser","React Parser V59","http://127.0.0.1:62829",500,"BDRIS React Parser ও Form Processing"),
          ("data-store","Data Store","http://127.0.0.1:8080",0,"কেন্দ্রীয় ডাটা ও Dashboard সংযোগ")
        ]:
            c.execute("INSERT OR IGNORE INTO services(code,name,base_url,price_paisa,description) VALUES(?,?,?,?,?)",row)
        c.execute("UPDATE services SET enabled=0 WHERE code='data-store'")

def normalize_phone(value):
    raw = str(value or "").strip()
    digits = re.sub(r"\D", "", raw)
    if digits.startswith("00880"): digits = digits[2:]
    if digits.startswith("880"): pass
    elif digits.startswith("0") and len(digits) == 11: digits = "88" + digits
    elif len(digits) == 10 and digits.startswith("1"): digits = "880" + digits
    else: raise ValueError("à¦¬à¦¾à¦‚à¦²à¦¾à¦¦à§‡à¦¶à§‡à¦° à¦¸à¦ à¦¿à¦• à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦° à¦¦à¦¿à¦¨")
    if not re.fullmatch(r"8801[3-9]\d{8}", digits):
        raise ValueError("à¦¬à¦¾à¦‚à¦²à¦¾à¦¦à§‡à¦¶à§‡à¦° à¦¸à¦ à¦¿à¦• à§§à§§ à¦¸à¦‚à¦–à§à¦¯à¦¾à¦° à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦° à¦¦à¦¿à¦¨")
    return "+" + digits

def hash_text(value):
    return hashlib.sha256(str(value).encode("utf-8")).hexdigest()

def safe_user(row):
    return {"id":row["id"],"phone":row["phone"],"name":row["name"],"role":row["role"],
            "status":row["status"],"balancePaisa":row["balance_paisa"],
            "balanceBdt":row["balance_paisa"]/100,"createdAt":row["created_at"]}

class Handler(BaseHTTPRequestHandler):
    server_version = "UnifiedPlatform/0.1"
    def log_message(self, fmt, *args):
        print("[HTTP]", self.address_string(), fmt % args)
    def send_json(self, code, data, extra_headers=None):
        raw=json.dumps(data,ensure_ascii=False).encode()
        self.send_response(code); self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Content-Length",str(len(raw))); self.send_header("Cache-Control","no-store")
        self.send_header("Access-Control-Allow-Origin", os.environ.get("PLATFORM_ORIGIN","*"))
        self.send_header("Access-Control-Allow-Headers","Content-Type, Authorization, X-Platform-Key")
        self.send_header("Access-Control-Allow-Methods","GET, POST, PATCH, OPTIONS")
        for key,value in (extra_headers or {}).items(): self.send_header(key,value)
        self.end_headers(); self.wfile.write(raw)
    def read_json(self):
        n=min(int(self.headers.get("Content-Length","0") or 0), 1024*1024)
        return json.loads(self.rfile.read(n) or b"{}")
    def internal(self):
        return bool(INTERNAL_KEY) and hmac.compare_digest(self.headers.get("X-Platform-Key",""), INTERNAL_KEY)
    def session_cookie(self, token, max_age=SESSION_TTL):
        host=self.headers.get("Host","").split(":",1)[0].lower()
        forwarded=self.headers.get("X-Forwarded-Proto","").split(",",1)[0].strip().lower()
        secure="; Secure" if forwarded=="https" or host.endswith(".ts.net") else ""
        return f"platform_session={token}; Path=/; Max-Age={int(max_age)}; HttpOnly; SameSite=Lax{secure}"
    def current_user(self):
        token=self.headers.get("Authorization","").removeprefix("Bearer ").strip()
        if not token:
            for part in self.headers.get("Cookie","").split(";"):
                key,sep,value=part.strip().partition("=")
                if sep and key=="platform_session":
                    token=value.strip()
                    break
        if not token:return None
        with db() as c:
            row=c.execute("""SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id
              WHERE s.token_hash=? AND s.expires_at>? AND u.status='active'""",(hash_text(token),int(time.time()))).fetchone()
            return row
    def do_OPTIONS(self): self.send_json(204,{})
    def do_GET(self):
        p=urlparse(self.path).path
        if p=="/platform": p="/"
        elif p.startswith("/platform/"): p=p[len("/platform"): ]
        if p=="/api/health":
            self.send_json(200,{"ok":True,"service":"Unified Service Platform","version":"0.1.0"}); return
        if p=="/api/services":
            with db() as c: rows=c.execute("SELECT code,name,base_url,price_paisa,enabled,description FROM services ORDER BY name").fetchall()
            out=[]
            for x in rows:
                out.append({"code":x["code"],"name":x["name"],"pricePaisa":x["price_paisa"],"priceBdt":x["price_paisa"]/100,"enabled":bool(x["enabled"]),"description":x["description"]})
            self.send_json(200,{"services":out}); return
        if p=="/api/services/health":
            with db() as c: rows=c.execute("SELECT code,name,base_url FROM services ORDER BY name").fetchall()
            out=[]
            for x in rows:
                try:
                    request=Request(x["base_url"],headers={"User-Agent":"UnifiedPlatform-Health/1.0"})
                    with urlopen(request,timeout=2) as response:
                        out.append({"code":x["code"],"name":x["name"],"reachable":200<=response.status<500,"status":response.status})
                except HTTPError as error:
                    out.append({"code":x["code"],"name":x["name"],"reachable":error.code<500,"status":error.code})
                except Exception:
                    out.append({"code":x["code"],"name":x["name"],"reachable":False,"status":0})
            self.send_json(200,{"services":out}); return
        if p=="/api/me":
            u=self.current_user()
            if not u:self.send_json(401,{"error":"à¦²à¦—à¦‡à¦¨ à¦ªà§à¦°à§Ÿà§‹à¦œà¦¨"});return
            self.send_json(200,{"user":safe_user(u)});return
        if p=="/api/wallet/ledger":
            u=self.current_user()
            if not u:self.send_json(401,{"error":"à¦²à¦—à¦‡à¦¨ à¦ªà§à¦°à§Ÿà§‹à¦œà¦¨"});return
            with db() as c: rows=c.execute("SELECT direction,amount_paisa,balance_after,reason,service_code,job_id,created_at FROM wallet_ledger WHERE user_id=? ORDER BY id DESC LIMIT 100",(u["id"],)).fetchall()
            self.send_json(200,{"transactions":[dict(x) for x in rows]});return
        if p=="/api/admin/users":
            u=self.current_user()
            if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
            with db() as c: rows=c.execute("SELECT * FROM users ORDER BY id DESC LIMIT 500").fetchall()
            self.send_json(200,{"users":[safe_user(x) for x in rows]});return
        if p=="/api/payments/methods":
            with db() as c: rows=c.execute("SELECT code,label,account_number,account_type,qr_path FROM payment_methods WHERE enabled=1 ORDER BY sort_order").fetchall()
            self.send_json(200,{"methods":[dict(x) for x in rows]});return
        if p=="/api/topups/mine":
            u=self.current_user()
            if not u:self.send_json(401,{"error":"à¦²à¦—à¦‡à¦¨ à¦ªà§à¦°à§Ÿà§‹à¦œà¦¨"});return
            with db() as c: rows=c.execute("SELECT id,amount_paisa,method,reference,status,created_at,reviewed_at FROM topups WHERE user_id=? ORDER BY created_at DESC LIMIT 100",(u["id"],)).fetchall()
            self.send_json(200,{"topups":[dict(x) for x in rows]});return
        m=re.fullmatch(r"/api/admin/users/([0-9]+)/ledger",p)
        if m:
            u=self.current_user()
            if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
            with db() as c:
                rows=c.execute("SELECT direction,amount_paisa,balance_after,reason,service_code,job_id,created_at FROM wallet_ledger WHERE user_id=? ORDER BY id DESC LIMIT 200",(int(m.group(1)),)).fetchall()
            self.send_json(200,{"transactions":[dict(x) for x in rows]});return
        if p=="/api/admin/topups":
            u=self.current_user()
            if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
            with db() as c: rows=c.execute("SELECT t.*,u.phone,u.name FROM topups t JOIN users u ON u.id=t.user_id ORDER BY t.created_at DESC LIMIT 500").fetchall()
            self.send_json(200,{"topups":[dict(x) for x in rows]});return
        if p=="/api/admin/reports":
            u=self.current_user()
            if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
            with db() as c:
                totals=c.execute("SELECT COUNT(*) users,COALESCE(SUM(status='active'),0) active FROM users").fetchone()
                usage=c.execute("SELECT su.service_code,COUNT(*) uses,COALESCE(SUM(su.amount_paisa),0) amount_paisa,u.id user_id,u.phone,u.name FROM service_usage su JOIN users u ON u.id=su.user_id WHERE su.status='success' GROUP BY su.user_id,su.service_code ORDER BY u.id,su.service_code").fetchall()
                spent=c.execute("SELECT COUNT(*) uses,COALESCE(SUM(amount_paisa),0) amount_paisa FROM service_usage WHERE status='success'").fetchone()
            self.send_json(200,{"users":dict(totals),"usage":[dict(x) for x in usage],"totalUsage":dict(spent)});return
        if p=="/api/admin/payments/methods":
            u=self.current_user()
            if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
            with db() as c: rows=c.execute("SELECT * FROM payment_methods ORDER BY sort_order").fetchall()
            self.send_json(200,{"methods":[dict(x) for x in rows]});return
        if p=="/api/internal/otp/queue":
            if not self.internal():self.send_json(403,{"error":"Forbidden"});return
            with db() as c:
                c.execute("DELETE FROM otp_outbox WHERE expires_at<=?",(int(time.time()),))
                rows=c.execute("SELECT id,phone,code,expires_at FROM otp_outbox WHERE status='queued' AND expires_at>? ORDER BY created_at LIMIT 50",(int(time.time()),)).fetchall()
            self.send_json(200,{"items":[dict(x) for x in rows]});return
        if p=="/":
            target=STATIC/"index.html"
        elif p in ("/style.css","/app.js"):
            target=STATIC/p.lstrip("/")
        elif p.startswith("/payments/") and Path(p).name==p.split("/")[-1]:
            target=STATIC/p.lstrip("/")
        else:
            target=None
        if target and target.is_file():
            raw=target.read_bytes()
            mime="text/html; charset=utf-8" if target.suffix==".html" else ("text/css; charset=utf-8" if target.suffix==".css" else ("image/webp" if target.suffix==".webp" else ("image/png" if target.suffix==".png" else ("image/jpeg" if target.suffix in (".jpg",".jpeg") else "application/javascript; charset=utf-8"))))
            self.send_response(200);self.send_header("Content-Type",mime);self.send_header("Content-Length",str(len(raw)));self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(raw);return
        self.send_json(404,{"error":"Not found"})
    def do_POST(self):
        p=urlparse(self.path).path
        if p=="/platform": p="/"
        elif p.startswith("/platform/"): p=p[len("/platform"): ]
        try: data=self.read_json()
        except Exception:self.send_json(400,{"error":"Invalid JSON"});return
        if p=="/api/auth/logout":
            token=self.headers.get("Authorization","").removeprefix("Bearer ").strip()
            if not token:
                for part in self.headers.get("Cookie","").split(";"):
                    key,sep,value=part.strip().partition("=")
                    if sep and key=="platform_session": token=value.strip(); break
            if token:
                with db() as c: c.execute("DELETE FROM sessions WHERE token_hash=?",(hash_text(token),))
            self.send_json(200,{"ok":True,"message":"Logged out; account data retained"},{"Set-Cookie":self.session_cookie("",0)+"; Expires=Thu, 01 Jan 1970 00:00:00 GMT"});return
        if p=="/api/topups":
            u=self.current_user()
            if not u:self.send_json(401,{"error":"à¦²à¦—à¦‡à¦¨ à¦ªà§à¦°à§Ÿà§‹à¦œà¦¨"});return
            try: amount=int(data.get("amountPaisa",0)); method=str(data.get("method","")); ref=str(data.get("reference","")).strip()[:120]
            except Exception:self.send_json(400,{"error":"à¦¸à¦ à¦¿à¦• à¦¤à¦¥à§à¦¯ à¦¦à¦¿à¦¨"});return
            if amount<1000 or amount>50000000 or not ref:self.send_json(400,{"error":"à¦•à¦®à¦ªà¦•à§à¦·à§‡ à§³à§§à§¦ à¦à¦¬à¦‚ Transaction ID à¦¦à¦¿à¦¤à§‡ à¦¹à¦¬à§‡"});return
            with db() as c:
                m=c.execute("SELECT code FROM payment_methods WHERE code=? AND enabled=1",(method,)).fetchone()
                if not m:self.send_json(400,{"error":"à¦ªà§‡à¦®à§‡à¦¨à§à¦Ÿ à¦ªà¦¦à§à¦§à¦¤à¦¿ à¦šà¦¾à¦²à§ à¦¨à§‡à¦‡"});return
                topup_id=secrets.token_urlsafe(16)
                try:c.execute("INSERT INTO topups(id,user_id,amount_paisa,method,reference,status,created_at) VALUES(?,?,?,?,?,'pending',?)",(topup_id,u["id"],amount,method,ref,int(time.time())))
                except sqlite3.IntegrityError:self.send_json(409,{"error":"à¦à¦‡ Transaction ID à¦†à¦—à§‡à¦‡ à¦œà¦®à¦¾ à¦¹à§Ÿà§‡à¦›à§‡"});return
            self.send_json(201,{"ok":True,"id":topup_id,"status":"pending","message":"Admin à¦¯à¦¾à¦šà¦¾à¦‡à§Ÿà§‡à¦° à¦…à¦ªà§‡à¦•à§à¦·à¦¾à§Ÿ"});return
        if p=="/api/admin/topups/review":
            u=self.current_user()
            if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
            tid=str(data.get("id","")); decision=str(data.get("decision",""))
            if decision not in ("approve","reject"):self.send_json(400,{"error":"Invalid decision"});return
            now=int(time.time())
            with db() as c:
                c.execute("BEGIN IMMEDIATE")
                t=c.execute("SELECT * FROM topups WHERE id=?",(tid,)).fetchone()
                if not t:self.send_json(404,{"error":"Top-up not found"});return
                if t["status"]!="pending":self.send_json(409,{"error":"à¦à¦‡ à¦†à¦¬à§‡à¦¦à¦¨ à¦‡à¦¤à¦¿à¦®à¦§à§à¦¯à§‡ à¦¨à¦¿à¦·à§à¦ªà¦¤à§à¦¤à¦¿ à¦¹à§Ÿà§‡à¦›à§‡"});return
                status="rejected"
                if decision=="approve":
                    c.execute("UPDATE users SET balance_paisa=balance_paisa+?,updated_at=? WHERE id=?",(t["amount_paisa"],now,t["user_id"]))
                    bal=c.execute("SELECT balance_paisa FROM users WHERE id=?",(t["user_id"],)).fetchone()["balance_paisa"]
                    c.execute("INSERT INTO wallet_ledger(user_id,direction,amount_paisa,balance_after,reason,service_code,job_id,idempotency_key,created_at) VALUES(?,?,?,?,?,?,?,?,?)",(t["user_id"],"credit",t["amount_paisa"],bal,"user_payment_topup",t["method"],t["reference"],"topup:"+tid,now))
                    status="approved"
                c.execute("UPDATE topups SET status=?,reviewed_at=?,reviewed_by=? WHERE id=?",(status,now,u["id"],tid))
            self.send_json(200,{"ok":True,"status":status});return
        if p=="/api/admin/payments/qr":
            u=self.current_user()
            if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
            code=str(data.get("code","")); raw=str(data.get("dataUrl",""))
            m=re.fullmatch(r"data:(image/png|image/jpeg|image/webp);base64,([A-Za-z0-9+/=]+)",raw)
            if code not in ("bkash_merchant","bkash_personal") or not m:self.send_json(400,{"error":"শুধু bKash QR-এর PNG/JPEG/WEBP ছবি দিন"});return
            import base64
            try: blob=base64.b64decode(m.group(2),validate=True)
            except Exception:self.send_json(400,{"error":"Invalid image data"});return
            if not blob or len(blob)>700000:self.send_json(413,{"error":"QR image সর্বোচ্চ 700KB হতে পারবে"});return
            if blob.startswith(bytes([137,80,78,71,13,10,26,10])): ext="png"
            elif blob.startswith(bytes([255,216,255])): ext="jpg"
            elif len(blob)>12 and blob[:4]==b"RIFF" and blob[8:12]==b"WEBP": ext="webp"
            else:self.send_json(400,{"error":"ছবির ফরম্যাট সঠিক নয়"});return
            folder=STATIC/"payments";folder.mkdir(parents=True,exist_ok=True)
            filename=code+"."+ext; target=folder/filename
            target.write_bytes(blob); path="/platform/payments/"+filename
            with db() as c:c.execute("UPDATE payment_methods SET qr_path=? WHERE code=?",(path,code))
            self.send_json(200,{"ok":True,"qrPath":path,"bytes":len(blob)});return
        if p=="/api/admin/payments/method":
            u=self.current_user()
            if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
            code=str(data.get("code",""))
            with db() as c:
                cur=c.execute("UPDATE payment_methods SET account_number=?,account_type=?,qr_path=?,enabled=? WHERE code=?",(str(data.get("accountNumber",""))[:40],str(data.get("accountType",""))[:30],str(data.get("qrPath",""))[:200],1 if data.get("enabled",True) else 0,code))
                if not cur.rowcount:self.send_json(404,{"error":"Payment method not found"});return
            self.send_json(200,{"ok":True});return
        if p=="/api/admin/users/status":
            u=self.current_user()
            if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
            try:uid=int(data.get("userId")); status=str(data.get("status"))
            except Exception:self.send_json(400,{"error":"Invalid user"});return
            if status not in ("active","suspended"):self.send_json(400,{"error":"Invalid status"});return
            with db() as c:
                if uid==u["id"] and status!="active":self.send_json(400,{"error":"à¦¨à¦¿à¦œà§‡à¦° Admin account suspend à¦•à¦°à¦¾ à¦¯à¦¾à¦¬à§‡ à¦¨à¦¾"});return
                cur=c.execute("UPDATE users SET status=?,updated_at=? WHERE id=? AND role='user'",(status,int(time.time()),uid))
                if not cur.rowcount:self.send_json(404,{"error":"User not found"});return
                if status=="suspended":c.execute("DELETE FROM sessions WHERE user_id=?",(uid,))
            self.send_json(200,{"ok":True});return
        if p=="/api/internal/bot/job-complete":
            if not self.internal():self.send_json(403,{"error":"Forbidden"});return
            try: phone=normalize_phone(data.get("phone")); service=str(data.get("serviceCode","")); job=str(data.get("jobId","")); amount=int(data.get("amountPaisa",0)); success=data.get("success") is True
            except Exception:self.send_json(400,{"error":"Invalid job completion"});return
            if not job or not service or amount<0:self.send_json(400,{"error":"Invalid job completion"});return
            with db() as c:
                u=c.execute("SELECT id FROM users WHERE phone=?",(phone,)).fetchone()
                if not u:self.send_json(404,{"error":"User not found"});return
                c.execute("INSERT OR IGNORE INTO service_usage(user_id,service_code,job_id,amount_paisa,status,created_at) VALUES(?,?,?,?,?,?)",(u["id"],service,job,amount,"success" if success else "failed",int(time.time())))
            self.send_json(200,{"ok":True});return
        if p=="/api/auth/request-otp":
            try: phone=normalize_phone(data.get("phone"))
            except ValueError as e:self.send_json(400,{"error":str(e)});return
            purpose=str(data.get("purpose","login"))
            if purpose not in ("login","register"):self.send_json(400,{"error":"Invalid purpose"});return
            name=str(data.get("name","")).strip()[:100]
            if purpose=="register" and not name:
                self.send_json(400,{"error":"à¦¨à¦¾à¦® à¦²à¦¿à¦–à§à¦¨"});return
            now=int(time.time())
            with db() as c:
                existing=c.execute("SELECT id FROM users WHERE phone=?",(phone,)).fetchone()
                if purpose=="register" and existing:self.send_json(409,{"error":"à¦à¦‡ à¦¨à¦®à§à¦¬à¦°à§‡ à¦…à§à¦¯à¦¾à¦•à¦¾à¦‰à¦¨à§à¦Ÿ à¦†à¦›à§‡à¥¤ Login à¦•à¦°à§à¦¨à¥¤"});return
                if purpose=="login" and not existing:self.send_json(404,{"error":"à¦…à§à¦¯à¦¾à¦•à¦¾à¦‰à¦¨à§à¦Ÿ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ à¦†à¦—à§‡ Register à¦•à¦°à§à¦¨à¥¤"});return
                recent=c.execute("SELECT created_at FROM otp_codes WHERE phone=? ORDER BY created_at DESC LIMIT 1",(phone,)).fetchone()
                if recent and now-recent["created_at"]<60:self.send_json(429,{"error":"à¦¨à¦¤à§à¦¨ OTP à¦ªà¦¾à¦ à¦¾à¦¨à§‹à¦° à¦†à¦—à§‡ à§¬à§¦ à¦¸à§‡à¦•à§‡à¦¨à§à¦¡ à¦…à¦ªà§‡à¦•à§à¦·à¦¾ à¦•à¦°à§à¦¨"});return
                hourly=c.execute("SELECT COUNT(*) AS n FROM otp_codes WHERE phone=? AND created_at>?",(phone,now-3600)).fetchone()["n"]
                if hourly>=5:self.send_json(429,{"error":"à¦à¦• à¦˜à¦£à§à¦Ÿà¦¾à§Ÿ à¦¸à¦°à§à¦¬à§‹à¦šà§à¦š à§«à¦Ÿà¦¿ OTP à¦šà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à¦¬à§‡"});return
                code=f"{secrets.randbelow(1000000):06d}"; oid=secrets.token_urlsafe(18)
                c.execute("INSERT INTO otp_codes(id,phone,purpose,code_hash,expires_at,created_at) VALUES(?,?,?,?,?,?)",(oid,phone,purpose,hash_text(code),now+OTP_TTL,now))
                c.execute("INSERT INTO otp_outbox(id,phone,code,expires_at,created_at) VALUES(?,?,?,?,?)",(oid,phone,code,now+OTP_TTL,now))
            self.send_json(202,{"ok":True,"message":"WhatsApp OTP queue-à¦¤à§‡ à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à§« à¦®à¦¿à¦¨à¦¿à¦Ÿà§‡à¦° à¦®à¦§à§à¦¯à§‡ à¦•à§‹à¦¡ à¦¦à¦¿à¦¨à¥¤","expiresIn":OTP_TTL});return
        if p=="/api/auth/verify-otp":
            try: phone=normalize_phone(data.get("phone"))
            except ValueError as e:self.send_json(400,{"error":str(e)});return
            code=str(data.get("code","")).strip()
            if not re.fullmatch(r"\d{6}",code):self.send_json(400,{"error":"à§¬ à¦¸à¦‚à¦–à§à¦¯à¦¾à¦° OTP à¦¦à¦¿à¦¨"});return
            now=int(time.time()); purpose=str(data.get("purpose","login")); name=str(data.get("name","")).strip()[:100]
            with db() as c:
                c.execute("BEGIN IMMEDIATE")
                row=c.execute("SELECT * FROM otp_codes WHERE phone=? AND purpose=? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1",(phone,purpose)).fetchone()
                if not row or row["expires_at"]<now or row["attempts"]>=5 or not hmac.compare_digest(row["code_hash"],hash_text(code)):
                    if row:c.execute("UPDATE otp_codes SET attempts=attempts+1 WHERE id=?",(row["id"],))
                    self.send_json(400,{"error":"OTP à¦­à§à¦² à¦…à¦¥à¦¬à¦¾ à¦®à§‡à§Ÿà¦¾à¦¦ à¦¶à§‡à¦·"});return
                user=c.execute("SELECT * FROM users WHERE phone=?",(phone,)).fetchone()
                if purpose=="register" and user:
                    self.send_json(409,{"error":"à¦à¦‡ à¦¨à¦®à§à¦¬à¦°à§‡ à¦…à§à¦¯à¦¾à¦•à¦¾à¦‰à¦¨à§à¦Ÿ à¦†à¦—à§‡ à¦¥à§‡à¦•à§‡à¦‡ à¦†à¦›à§‡"});return
                if purpose=="register" and not name:
                    self.send_json(400,{"error":"à¦¨à¦¾à¦® à¦²à¦¿à¦–à§à¦¨"});return
                if purpose not in ("register","login"):
                    self.send_json(400,{"error":"Invalid purpose"});return
                if purpose=="login" and not user:
                    self.send_json(404,{"error":"à¦…à§à¦¯à¦¾à¦•à¦¾à¦‰à¦¨à§à¦Ÿ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿"});return
                c.execute("UPDATE otp_codes SET consumed_at=? WHERE id=?",(now,row["id"]))
                c.execute("DELETE FROM otp_outbox WHERE id=?",(row["id"],))
                if purpose=="register":
                    cur=c.execute("INSERT INTO users(phone,name,created_at,updated_at) VALUES(?,?,?,?)",(phone,name,now,now))
                    user=c.execute("SELECT * FROM users WHERE id=?",(cur.lastrowid,)).fetchone()
                if user["status"]!="active":self.send_json(403,{"error":"à¦…à§à¦¯à¦¾à¦•à¦¾à¦‰à¦¨à§à¦Ÿ à¦¸à§à¦¥à¦—à¦¿à¦¤"});return
                token=secrets.token_urlsafe(40)
                c.execute("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)",(hash_text(token),user["id"],now+SESSION_TTL,now))
            self.send_json(200,{"ok":True,"user":safe_user(user),"token":token},{"Set-Cookie":self.session_cookie(token)});return
        if p=="/api/admin/bootstrap":
            if not INTERNAL_KEY or not hmac.compare_digest(str(data.get("key","")),INTERNAL_KEY):self.send_json(403,{"error":"Bootstrap key invalid"});return
            try:phone=normalize_phone(data.get("phone"))
            except ValueError as e:self.send_json(400,{"error":str(e)});return
            now=int(time.time())
            with db() as c:
                if c.execute("SELECT 1 FROM users WHERE role='admin' LIMIT 1").fetchone():self.send_json(409,{"error":"Admin already exists"});return
                existing=c.execute("SELECT id FROM users WHERE phone=?",(phone,)).fetchone()
                if existing:
                    c.execute("UPDATE users SET role='admin',name=CASE WHEN name='' THEN ? ELSE name END,updated_at=? WHERE id=?",(str(data.get("name","Administrator"))[:100],now,existing["id"]))
                else:
                    c.execute("INSERT INTO users(phone,name,role,created_at,updated_at) VALUES(?,?, 'admin',?,?)",(phone,str(data.get("name","Administrator"))[:100],now,now))
            self.send_json(201,{"ok":True,"message":"à¦ªà§à¦°à¦¥à¦® Admin à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà§‡à¦›à§‡"});return
        if p=="/api/internal/bot/credit":
            if not self.internal():self.send_json(403,{"error":"Forbidden"});return
            try: admin_phone=normalize_phone(data.get("adminPhone")); phone=normalize_phone(data.get("phone")); amount=int(data.get("amountPaisa",0))
            except Exception:self.send_json(400,{"error":"Invalid credit request"});return
            if amount<=0:self.send_json(400,{"error":"Amount must be positive"});return
            now=int(time.time())
            with db() as c:
                admin=c.execute("SELECT id,role FROM users WHERE phone=? AND status='active'",(admin_phone,)).fetchone()
                if not admin or admin["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
                target=c.execute("SELECT id FROM users WHERE phone=? AND status='active'",(phone,)).fetchone()
                if not target:self.send_json(404,{"error":"User not found"});return
                c.execute("UPDATE users SET balance_paisa=balance_paisa+?,updated_at=? WHERE id=?",(amount,now,target["id"]))
                bal=c.execute("SELECT balance_paisa FROM users WHERE id=?",(target["id"],)).fetchone()["balance_paisa"]
                c.execute("INSERT INTO wallet_ledger(user_id,direction,amount_paisa,balance_after,reason,idempotency_key,created_at) VALUES(?,?,?,?,?,?,?)",(target["id"],"credit",amount,bal,"admin_bot_topup","adminbot:"+secrets.token_urlsafe(16),now))
            self.send_json(200,{"ok":True,"balancePaisa":bal});return
        if p=="/api/internal/bot/resolve-user":
            if not self.internal():self.send_json(403,{"error":"Forbidden"});return
            try:phone=normalize_phone(data.get("phone"))
            except ValueError as e:self.send_json(400,{"error":str(e)});return
            with db() as c: u=c.execute("SELECT * FROM users WHERE phone=?",(phone,)).fetchone()
            self.send_json(200,{"registered":bool(u and u["status"]=="active"),"user":safe_user(u) if u else None});return
        if p=="/api/internal/bot/settle":
            if not self.internal():self.send_json(403,{"error":"Forbidden"});return
            self.wallet_settle(data);return
        if p=="/api/internal/bot/hold":
            if not self.internal():self.send_json(403,{"error":"Forbidden"});return
            self.wallet_hold(data);return
        if p=="/api/internal/bot/otp-sent":
            if not self.internal():self.send_json(403,{"error":"Forbidden"});return
            oid=str(data.get("id",""))
            with db() as c:c.execute("UPDATE otp_outbox SET status='sent',sent_at=? WHERE id=?",(int(time.time()),oid))
            self.send_json(200,{"ok":True});return
        if p=="/api/admin/wallet/credit":
            u=self.current_user()
            if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
            try: phone=normalize_phone(data.get("phone")); amount=int(data.get("amountPaisa",0))
            except Exception:self.send_json(400,{"error":"Invalid phone or amount"});return
            if amount<=0:self.send_json(400,{"error":"Amount must be positive"});return
            self.credit(phone,amount,"admin_topup",str(data.get("reference",""))[:120]);return
        self.send_json(404,{"error":"Not found"})
    def wallet_hold(self,data):
        try: amount=int(data.get("amountPaisa",0)); service=str(data.get("serviceCode","")); key=str(data.get("idempotencyKey",""))
        except Exception:self.send_json(400,{"error":"Invalid hold request"});return
        if amount<=0 or not key or not service:self.send_json(400,{"error":"Invalid hold request"});return
        user_id=None
        if data.get("userId") is not None:
            try:user_id=int(data.get("userId"))
            except Exception:self.send_json(400,{"error":"Invalid wallet user"});return
        else:
            try: phone=normalize_phone(data.get("phone"))
            except Exception:self.send_json(400,{"error":"Invalid wallet phone"});return
        now=int(time.time()); hid=secrets.token_urlsafe(16)
        with db() as c:
            c.execute("BEGIN IMMEDIATE")
            old=c.execute("SELECT * FROM wallet_holds WHERE idempotency_key=?",(key,)).fetchone()
            u=c.execute("SELECT * FROM users WHERE id=? AND status='active'",(user_id,)).fetchone() if user_id is not None else None
            if not u and data.get("phone"):
                try: phone=normalize_phone(data.get("phone"))
                except Exception: phone=None
                if phone: u=c.execute("SELECT * FROM users WHERE phone=? AND status='active'",(phone,)).fetchone()
            if not u and user_id is None and phone:
                u=c.execute("SELECT * FROM users WHERE phone=? AND status='active'",(phone,)).fetchone()
            if not u:self.send_json(404,{"error":"এই Platform Account পাওয়া যায়নি। আগে Unified Platform-এ নতুন Account খুলুন: https://desktop-18jqpvf.tail3c7dea.ts.net/?mode=register"});return
            if old:
                if old["user_id"]!=u["id"] or old["service_code"]!=service:
                    self.send_json(409,{"error":"Idempotency key already used for a different wallet hold"});return
                self.send_json(200,{"ok":True,"holdId":old["id"],"status":old["status"],"duplicate":True,"amountPaisa":old["amount_paisa"]});return
            pricing_code={"make_pdf":"make","make":"make","v153_application_submit":"react-parser","react-parser":"react-parser"}.get(service)
            if pricing_code:
                configured=c.execute("SELECT price_paisa,enabled FROM services WHERE code=?",(pricing_code,)).fetchone()
                if not configured or not configured["enabled"]:
                    self.send_json(403,{"error":"Service is disabled in Unified Platform"});return
                amount=int(configured["price_paisa"] or 0)
                if amount<=0:
                    self.send_json(503,{"error":"Service price is not configured"});return
            if u["balance_paisa"]<amount:self.send_json(402,{"error":"Insufficient balance","requiredPaisa":amount,"balancePaisa":u["balance_paisa"]});return
            c.execute("UPDATE users SET balance_paisa=balance_paisa-?,updated_at=? WHERE id=?",(amount,now,u["id"]))
            c.execute("INSERT INTO wallet_holds(id,user_id,service_code,amount_paisa,status,idempotency_key,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",(hid,u["id"],service,amount,"held",key,now,now))
        self.send_json(200,{"ok":True,"holdId":hid,"status":"held","amountPaisa":amount} )
    def wallet_settle(self,data):
        hid=str(data.get("holdId","")); success=bool(data.get("success"))
        now=int(time.time())
        with db() as c:
            c.execute("BEGIN IMMEDIATE")
            h=c.execute("SELECT * FROM wallet_holds WHERE id=?",(hid,)).fetchone()
            if not h:self.send_json(404,{"error":"Hold not found"});return
            if data.get("userId") is not None:
                try: owner_id=int(data.get("userId"))
                except Exception:self.send_json(400,{"error":"Invalid wallet owner"});return
                if owner_id!=h["user_id"]:self.send_json(403,{"error":"Wallet hold owner mismatch"});return
            elif data.get("phone"):
                try: owner_phone=normalize_phone(data.get("phone"))
                except ValueError:self.send_json(400,{"error":"Invalid wallet owner"});return
                owner=c.execute("SELECT phone FROM users WHERE id=?",(h["user_id"],)).fetchone()
                if not owner or owner["phone"]!=owner_phone:self.send_json(403,{"error":"Wallet hold owner mismatch"});return
            if h["status"]!="held":self.send_json(200,{"ok":True,"status":h["status"],"duplicate":True});return
            if success:
                c.execute("UPDATE wallet_holds SET status='settled',updated_at=? WHERE id=?",(now,hid))
                c.execute("INSERT INTO wallet_ledger(user_id,direction,amount_paisa,balance_after,reason,service_code,job_id,idempotency_key,created_at) SELECT user_id,'debit',amount_paisa,(SELECT balance_paisa FROM users WHERE id=wallet_holds.user_id),'service_charge',service_code,?,? ,? FROM wallet_holds WHERE id=?",(str(data.get("jobId",""))[:120],"settle:"+hid,now,hid))
                c.execute("INSERT OR IGNORE INTO service_usage(user_id,service_code,job_id,amount_paisa,status,created_at) SELECT user_id,service_code,?,amount_paisa,'success',? FROM wallet_holds WHERE id=?",(str(data.get("jobId",""))[:120] or hid,now,hid))
            else:
                c.execute("UPDATE users SET balance_paisa=balance_paisa+?,updated_at=? WHERE id=?",(h["amount_paisa"],now,h["user_id"]))
                balance=c.execute("SELECT balance_paisa FROM users WHERE id=?",(h["user_id"],)).fetchone()["balance_paisa"]
                c.execute("UPDATE wallet_holds SET status='released',updated_at=? WHERE id=?",(now,hid))
                c.execute("INSERT INTO wallet_ledger(user_id,direction,amount_paisa,balance_after,reason,service_code,job_id,idempotency_key,created_at) VALUES(?,?,?,?,?,?,?,?,?)",(h["user_id"],"credit",h["amount_paisa"],balance,"failed_job_refund",h["service_code"],str(data.get("jobId",""))[:120],"release:"+hid,now))
        self.send_json(200,{"ok":True,"status":"settled" if success else "released"})
    def credit(self,phone,amount,reason,ref):
        now=int(time.time())
        with db() as c:
            c.execute("BEGIN IMMEDIATE")
            u=c.execute("SELECT * FROM users WHERE phone=?",(phone,)).fetchone()
            if not u:self.send_json(404,{"error":"User not found"});return
            c.execute("UPDATE users SET balance_paisa=balance_paisa+?,updated_at=? WHERE id=?",(amount,now,u["id"]))
            balance=c.execute("SELECT balance_paisa FROM users WHERE id=?",(u["id"],)).fetchone()["balance_paisa"]
            c.execute("INSERT INTO wallet_ledger(user_id,direction,amount_paisa,balance_after,reason,idempotency_key,created_at) VALUES(?,?,?,?,?,?,?)",(u["id"],"credit",amount,balance,reason,"credit:"+secrets.token_urlsafe(18),now))
        self.send_json(200,{"ok":True,"balancePaisa":balance,"balanceBdt":balance/100})
    def do_PATCH(self):
        p=urlparse(self.path).path
        if p=="/platform": p="/"
        elif p.startswith("/platform/"): p=p[len("/platform"): ]
        u=self.current_user()
        if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
        try:data=self.read_json()
        except Exception:self.send_json(400,{"error":"Invalid JSON"});return
        m=re.fullmatch(r"/api/admin/services/([a-z0-9-]+)",p)
        if not m:self.send_json(404,{"error":"Not found"});return
        if m.group(1)=="data-store":
            self.send_json(409,{"error":"Data Store প্রথম পর্যায়ে নিষ্ক্রিয় থাকবে"});return
        with db() as c:
            cur=c.execute("UPDATE services SET price_paisa=?,enabled=? WHERE code=?",(max(0,int(data.get("pricePaisa",0))),1 if data.get("enabled",True) else 0,m.group(1)))
            if not cur.rowcount:self.send_json(404,{"error":"Service not found"});return
        self.send_json(200,{"ok":True})
    def do_DELETE(self):
        p=urlparse(self.path).path
        if p.startswith("/platform/"):p=p[len("/platform"):]
        u=self.current_user()
        if not u or u["role"]!="admin":self.send_json(403,{"error":"Admin permission required"});return
        m=re.fullmatch(r"/api/admin/users/([0-9]+)",p)
        if not m:self.send_json(404,{"error":"Not found"});return
        uid=int(m.group(1))
        if uid==u["id"]:self.send_json(400,{"error":"à¦¨à¦¿à¦œà§‡à¦° Admin account à¦®à§à¦›à¦¤à§‡ à¦ªà¦¾à¦°à¦¬à§‡à¦¨ à¦¨à¦¾"});return
        with db() as c:
            target=c.execute("SELECT role FROM users WHERE id=?",(uid,)).fetchone()
            if not target or target["role"]!="user":self.send_json(404,{"error":"User not found"});return
            c.execute("DELETE FROM sessions WHERE user_id=?",(uid,))
            c.execute("UPDATE users SET status='suspended',name=name||' [REMOVED]',updated_at=? WHERE id=?",(int(time.time()),uid))
        self.send_json(200,{"ok":True,"status":"removed"})
    def do_HEAD(self): self.send_response(200); self.end_headers()

def main():
    init_db()
    print(f"[Unified Platform] http://{HOST}:{PORT}")
    print(f"[Database] {DB_PATH}")
    print("[OTP] WhatsApp delivery waits for bot adapter; OTPs are queued, not sent until adapter is connected.")
    ThreadingHTTPServer((HOST,PORT),Handler).serve_forever()

if __name__=="__main__": main()

