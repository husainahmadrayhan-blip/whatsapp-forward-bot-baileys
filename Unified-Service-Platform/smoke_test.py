import os, json, urllib.request, urllib.error, pathlib, sys
BASE=os.environ.get("PLATFORM_TEST_BASE","http://127.0.0.1:3400")
env={}
for line in pathlib.Path(".env").read_text(encoding="utf-8").splitlines():
    if "=" in line and not line.lstrip().startswith("#"):
        k,v=line.split("=",1);env[k.strip()]=v.strip()
KEY=env["PLATFORM_INTERNAL_KEY"]
def call(path,method="GET",data=None,token=None,internal=False,expected=200):
    headers={}
    if data is not None:headers["Content-Type"]="application/json"
    if token:headers["Authorization"]="Bearer "+token
    if internal:headers["X-Platform-Key"]=KEY
    req=urllib.request.Request(BASE+path,data=json.dumps(data).encode() if data is not None else None,headers=headers,method=method)
    try:
        with urllib.request.urlopen(req,timeout=5) as r: code=r.status; body=json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e: code=e.code; body=json.loads(e.read() or b"{}")
    assert code==expected,(path,code,body,expected)
    return body
def otp_for(phone,purpose,name=""):
    call("/api/auth/request-otp","POST",{"phone":phone,"purpose":purpose,"name":name},expected=202)
    q=call("/api/internal/otp/queue",internal=True)
    row=next(x for x in q["items"] if x["phone"]=="+880"+phone[1:])
    return row["code"],row["id"]
def main():
    assert call("/api/health")["ok"]
    with urllib.request.urlopen(BASE+"/",timeout=5) as r:
        html=r.read().decode();assert "Unified Platform" in html
    code,oid=otp_for("01700000000","register","Test User")
    u=call("/api/auth/verify-otp","POST",{"phone":"01700000000","purpose":"register","name":"Test User","code":code})
    user_token=u["token"];assert u["user"]["phone"]=="+8801700000000"
    call("/api/auth/request-otp","POST",{"phone":"01700000000","purpose":"register","name":"Dup"},expected=409)
    call("/api/auth/request-otp","POST",{"phone":"01700000000","purpose":"login"},expected=429)
    admin_phone="01700000000"
    call("/api/admin/bootstrap","POST",{"key":KEY,"phone":admin_phone,"name":"Test Admin"},expected=201)
    admin=call("/api/me",token=user_token)
    admin_token=user_token;assert admin["user"]["role"]=="admin"
    call("/api/admin/wallet/credit","POST",{"phone":"01700000000","amountPaisa":1000},token=admin_token)
    hold=call("/api/internal/bot/hold","POST",{"phone":"01700000000","serviceCode":"make","amountPaisa":500,"idempotencyKey":"test-job-1"},internal=True)
    dup=call("/api/internal/bot/hold","POST",{"phone":"01700000000","serviceCode":"make","amountPaisa":500,"idempotencyKey":"test-job-1"},internal=True)
    assert dup["holdId"]==hold["holdId"] and dup["duplicate"]
    call("/api/internal/bot/hold","POST",{"phone":"01700000000","serviceCode":"make","amountPaisa":400,"idempotencyKey":"test-job-1"},internal=True,expected=409)
    bal=call("/api/me",token=user_token)["user"]["balancePaisa"];assert bal==500,bal
    call("/api/internal/bot/settle","POST",{"holdId":hold["holdId"],"success":True,"jobId":"smoke-success"},internal=True)
    hold2=call("/api/internal/bot/hold","POST",{"phone":"01700000000","serviceCode":"react-parser","amountPaisa":200,"idempotencyKey":"test-job-2"},internal=True)
    call("/api/internal/bot/settle","POST",{"holdId":hold2["holdId"],"success":False,"jobId":"smoke-failed"},internal=True)
    bal=call("/api/me",token=user_token)["user"]["balancePaisa"];assert bal==500,bal
    ledger=call("/api/wallet/ledger",token=user_token)["transactions"];assert len(ledger)==3,len(ledger)
    services=call("/api/services")["services"];assert {x["code"] for x in services}>={"make","react-parser","data-store"}
    health=call("/api/services/health")["services"];assert all(x["reachable"] for x in health),health
    call("/api/admin/services/make","PATCH",{"pricePaisa":400,"enabled":True},token=admin_token)
    assert next(x for x in call("/api/services")["services"] if x["code"]=="make")["pricePaisa"]==400
    print("PASS: health, UI, unique phone registration, OTP verify, admin bootstrap/login, wallet credit, idempotent hold, success settle, failed-job release, ledger, service registry, admin pricing")
if __name__=="__main__":main()
