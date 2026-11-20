import json,tempfile,threading,unittest
from pathlib import Path
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from unittest.mock import patch
import server,freellmapi_config
class Router(BaseHTTPRequestHandler):
 calls=[]
 def do_POST(self):
  body=json.loads(self.rfile.read(int(self.headers['Content-Length'])));self.calls.append((self.path,self.headers.get('Authorization'),body))
  text=body['messages'][0]['content']
  reply={'ok':True} if 'Return only JSON:' in text else {'fields':{'person.nameEn':{'value':'AMIN','source':'AMIN'},'person.birthDate':{'value':'01/02/2000','source':'01/02/2000'},'father.nameEn':{'value':'INVENTED','source':'INVENTED'}}}
  self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(json.dumps({'choices':[{'message':{'content':json.dumps(reply)}}]}).encode())
 def log_message(self,*args):pass
class Test(unittest.TestCase):
 def test_router_roundtrip(self):
  router=ThreadingHTTPServer(('127.0.0.1',0),Router);threading.Thread(target=router.serve_forever,daemon=True).start()
  parser=ThreadingHTTPServer(('127.0.0.1',0),server.Handler);threading.Thread(target=parser.serve_forever,daemon=True).start()
  origin='http://127.0.0.1:'+str(parser.server_port);base='http://127.0.0.1:'+str(router.server_port)+'/v1'
  def post(path,body):
   with urlopen(Request(origin+path,data=json.dumps(body).encode(),headers={'Content-Type':'application/json'}),timeout=5) as r:return json.load(r)
  try:
   with tempfile.TemporaryDirectory() as temp,patch.object(server,'ROOT',Path(temp)):
    post('/api/local-freellmapi-key',{'apiKey':'freellmapi-test','baseUrl':base,'routerModel':'auto:fast'})
    self.assertEqual(freellmapi_config.load(temp)['baseUrl'],base)
    with urlopen(origin+'/api/local-freellmapi-config') as r:cfg=json.load(r)
    self.assertTrue(cfg['keySaved']);self.assertNotIn('apiKey',cfg)
    self.assertTrue(post('/api/provider/test',{'provider':'freellmapi','apiKey':'freellmapi-test','baseUrl':base,'routerModel':'auto:fast'})['generationTested'])
    post('/api/local-ai-config',{'provider':'freellmapi'})
    r=post('/api/parse',{'raw':'Name: AMIN\nDOB: 01/02/2000','provider':'freellmapi','useLocalSavedKey':True})
    self.assertEqual(r['data']['person']['firstNameEn'],'AMIN');self.assertFalse(r['data']['father']['nameEn'])
    self.assertEqual(Router.calls[-1][0],'/v1/chat/completions');self.assertEqual(Router.calls[-1][1],'Bearer freellmapi-test');self.assertEqual(Router.calls[-1][2]['model'],'auto:fast')
    with self.assertRaises(HTTPError):post('/api/local-freellmapi-key',{'apiKey':'x','baseUrl':'https://example.com/v1'})
    self.assertEqual((Path(temp)/'freellmapi-key.local').read_text(),'freellmapi-test')
    post('/api/local-freellmapi-key',{'delete':True});self.assertFalse((Path(temp)/'freellmapi-key.local').exists())
  finally:parser.shutdown();parser.server_close();router.shutdown();router.server_close()
if __name__=='__main__':unittest.main()
