"""Optional loopback FreeLLMAPI router settings; no provider keys here."""
import json,os
from pathlib import Path
from urllib.parse import urlsplit,urlunsplit

def validate(base_url='http://127.0.0.1:3001/v1',model='auto:fast'):
 u=urlsplit(str(base_url).strip())
 if u.scheme not in ('http','https') or u.hostname not in ('127.0.0.1','localhost','::1') or u.username or u.password or u.query or u.fragment:
  raise ValueError('FreeLLMAPI URL এই PC-এর localhost/127.0.0.1 হতে হবে')
 try:port=u.port
 except ValueError:raise ValueError('FreeLLMAPI port সঠিক নয়') from None
 path=u.path.rstrip('/') or '/v1'
 if path!='/v1':raise ValueError('FreeLLMAPI Base URL শেষে /v1 দিন')
 if not isinstance(model,str) or not model.strip() or len(model)>150 or any(ord(c)<32 for c in model):raise ValueError('সঠিক model লিখুন')
 return {'baseUrl':urlunsplit((u.scheme,u.netloc,path,'','')),'model':model.strip()}

def load(root=None):
 root=Path(root) if root else Path(__file__).resolve().parent
 try:cfg=json.loads((root/'freellmapi-config.local').read_text())
 except (OSError,ValueError):cfg={}
 return validate(os.environ.get('FREELLMAPI_BASE_URL') or cfg.get('baseUrl','http://127.0.0.1:3001/v1'),os.environ.get('FREELLMAPI_MODEL') or cfg.get('model','auto:fast'))

# A local router must not redirect the unified Authorization key elsewhere.
from urllib.request import HTTPRedirectHandler,build_opener
class NoRedirect(HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl):return None
def local_open(request,timeout=30):return build_opener(NoRedirect()).open(request,timeout=timeout)
