import os,sys,time,json,threading,urllib.request,urllib.error,sqlite3,importlib.util,tempfile,shutil
from pathlib import Path
ROOT=str(Path(__file__).resolve().parent)
dbfile=os.path.join(ROOT,"data","platform-test.sqlite3")
try: os.remove(dbfile)
except FileNotFoundError: pass
os.environ["PLATFORM_DB"]=dbfile;os.environ["PORT"]="3411";os.environ["HOST"]="127.0.0.1";os.environ["PLATFORM_INTERNAL_KEY"]="test-internal-key"
spec=importlib.util.spec_from_file_location("platform_test_server",os.path.join(ROOT,"server.py"));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
m.STATIC=Path(ROOT)/"test-static"
os.makedirs(m.STATIC,exist_ok=True)
m.init_db()
now=int(time.time()); admin_token="test-admin-token"; user_token="test-user-token"
with m.db() as c:
 a=c.execute("INSERT INTO users(phone,name,role,created_at,updated_at) VALUES(?,?,?,?,?)",("+8801331167629","Admin","admin",now,now)).lastrowid
 u=c.execute("INSERT INTO users(phone,name,role,created_at,updated_at) VALUES(?,?,?,?,?)",("+8801712345678","Test User","user",now,now)).lastrowid
 c.execute("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)",(m.hash_text(admin_token),a,now+3600,now))
 c.execute("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)",(m.hash_text(user_token),u,now+3600,now))
server=m.ThreadingHTTPServer(("127.0.0.1",3411),m.Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
def req(path,body=None,token=None,key=None,method=None):
 data=None if body is None else json.dumps(body).encode()
 headers={}
 if data is not None: headers["Content-Type"]="application/json"
 if token:headers["Authorization"]="Bearer "+token
 if key:headers["X-Platform-Key"]=key
 r=urllib.request.Request("http://127.0.0.1:3411"+path,data=data,headers=headers,method=method)
 try:
  with urllib.request.urlopen(r,timeout=5) as x:return x.status,json.loads(x.read() or b"{}")
 except urllib.error.HTTPError as e:return e.code,json.loads(e.read() or b"{}")
checks=[]
def ck(name,ok,detail=""):checks.append((name,bool(ok),detail))
try:
 code,d=req("/api/health");ck("health",code==200)
 code,d=req("/api/payments/methods");ck("payment methods seeded",code==200 and len(d["methods"])==4)
 png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/2ZkAAAAASUVORK5CYII="
 code,d=req("/api/admin/payments/qr",{"code":"bkash_merchant","dataUrl":"data:image/png;base64,"+png},admin_token);ck("admin QR upload",code==200 and d.get("qrPath","").endswith(".png"))
 code,d=req("/api/topups",{"amountPaisa":25000,"method":"bkash_merchant","reference":"TXN-TEST-001"},user_token);ck("topup request",code==201);tid=d.get("id")
 code,d=req("/api/topups",{"amountPaisa":25000,"method":"bkash_merchant","reference":"TXN-TEST-001"},user_token);ck("duplicate trx rejected",code==409)
 code,d=req("/api/admin/topups/review",{"id":tid,"decision":"approve"},admin_token);ck("admin approves topup",code==200)
 code,d=req("/api/internal/bot/hold",{"phone":"01712345678","amountPaisa":500,"serviceCode":"test_service","idempotencyKey":"job-success-1"},key="test-internal-key");hid=d.get("holdId")
 ck("wallet hold",code==200 and d.get("status")=="held")
 code,d=req("/api/internal/bot/settle",{"holdId":hid,"success":True,"jobId":"job-success-1"},key="test-internal-key");ck("wallet settle",code==200 and d.get("status")=="settled")
 code,d=req("/api/internal/bot/hold",{"phone":"01712345678","amountPaisa":300,"serviceCode":"test_service","idempotencyKey":"job-fail-1"},key="test-internal-key");hid2=d.get("holdId")
 code,d=req("/api/internal/bot/settle",{"holdId":hid2,"success":False,"jobId":"job-fail-1"},key="test-internal-key");ck("failed job releases hold",code==200 and d.get("status")=="released")
 code,d=req("/api/admin/reports",token=admin_token);ck("usage report tracks only success",code==200 and d["totalUsage"]["uses"]==1 and d["totalUsage"]["amount_paisa"]==500)
 code,d=req("/api/admin/users/"+str(u)+"/ledger",token=admin_token);ck("admin per-user transaction history",code==200 and len(d["transactions"])>=2)
 code,d=req("/api/internal/bot/credit",{"adminPhone":"01331167629","phone":"01712345678","amountPaisa":1000},key="test-internal-key");ck("bot admin credit writes central wallet",code==200 and d["balancePaisa"]>=1000)
 code,d=req("/api/admin/users/status",{"userId":u,"status":"suspended"},admin_token);ck("admin suspends user",code==200)
 code,d=req("/api/admin/users/"+str(u),token=admin_token,method="DELETE");ck("admin remove user",code==200)
finally:
 server.shutdown();server.server_close()
 try:os.remove(dbfile)
 except:pass
 shutil.rmtree(os.path.join(ROOT,"test-static"),ignore_errors=True)
for n,ok,d in checks:print(("PASS" if ok else "FAIL"),n,d)
if not all(x[1] for x in checks):sys.exit(1)
print("ALL PLATFORM PAYMENT/BILLING TESTS PASSED",len(checks))

