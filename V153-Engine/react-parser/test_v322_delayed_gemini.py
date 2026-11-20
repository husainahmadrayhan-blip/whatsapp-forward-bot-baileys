"""Delayed local mock: verifies >12-second responses survive the new deadlines."""
import json,time,threading,unittest
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.request import Request,urlopen
from unittest.mock import patch
import server,gemini_bridge
class SlowGemini(BaseHTTPRequestHandler):
 def do_POST(self):
  self.rfile.read(int(self.headers.get('Content-Length',0)));time.sleep(13)
  fields={'person.nameEn':{'value':'AMIN','source':'Name: AMIN'},'person.birthDate':{'value':'01/02/2000','source':'DOB: 01/02/2000'}}
  body=json.dumps({'candidates':[{'content':{'parts':[{'text':json.dumps({'fields':fields})}]}}]}).encode()
  self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
 def log_message(self,*args):pass
class Test(unittest.TestCase):
 def test_delayed_response_through_parser(self):
  mock=ThreadingHTTPServer(('127.0.0.1',0),SlowGemini);parser=ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
  for httpd in (mock,parser):threading.Thread(target=httpd.serve_forever,daemon=True).start()
  observed=[]
  def transport(req,timeout):
   observed.append(timeout)
   return urlopen(Request('http://127.0.0.1:'+str(mock.server_port),data=req.data,headers={'Content-Type':'application/json'}),timeout=timeout)
  original=gemini_bridge.extract;started=time.monotonic()
  try:
   with patch.object(server,'gemini_extract',side_effect=lambda raw,key,**kw:original(raw,key,transport,**kw)):
    req=Request('http://127.0.0.1:'+str(parser.server_port)+'/api/parse',data=json.dumps({'raw':'Name: AMIN\nDOB: 01/02/2000','provider':'gemini','apiKey':'test-key'}).encode(),headers={'Content-Type':'application/json'})
    with urlopen(req,timeout=40) as response:result=json.load(response)
   self.assertEqual(observed,[30]);self.assertEqual(result['method'],'gemini');self.assertEqual(result['data']['person']['firstNameEn'],'AMIN');self.assertGreater(time.monotonic()-started,12)
   print('Delayed Gemini mock accepted after %.1f seconds; no premature fallback'%(time.monotonic()-started))
  finally:
   for httpd in (mock,parser):httpd.shutdown();httpd.server_close()
if __name__=='__main__':unittest.main()
