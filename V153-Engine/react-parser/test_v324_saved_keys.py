import json,tempfile,threading,unittest
from pathlib import Path
from http.server import ThreadingHTTPServer
from urllib.request import Request,urlopen
from unittest.mock import patch
import server
class Test(unittest.TestCase):
 def test_saved_new_provider_keys(self):
  httpd=ThreadingHTTPServer(('127.0.0.1',0),server.Handler);threading.Thread(target=httpd.serve_forever,daemon=True).start()
  origin='http://127.0.0.1:'+str(httpd.server_port)
  def post(path,data):
   with urlopen(Request(origin+path,data=json.dumps(data).encode(),headers={'Content-Type':'application/json'}),timeout=5) as response:return json.load(response)
  try:
   with tempfile.TemporaryDirectory() as temp,patch.object(server,'ROOT',Path(temp)):
    for provider in ('mistral','cloudflare','sambanova'):
     post('/api/local-'+provider+'-key',{'apiKey':'test-'+provider,'accountId':'a'*32})
     post('/api/local-ai-config',{'provider':provider})
     with urlopen(origin+'/api/local-ai-config') as response:self.assertEqual(json.load(response)['provider'],provider)
     def extract(raw,key,p,account):
      self.assertEqual(p,provider);self.assertEqual(key,'test-'+provider)
      if p=='cloudflare':self.assertEqual(account,'a'*32)
      return {'person.nameEn':'AMIN','person.birthDate':'01/02/2000'},[]
     with patch.object(server,'compatible_extract',side_effect=extract):
      result=post('/api/parse',{'raw':'Name: AMIN\nDOB: 01/02/2000','provider':provider,'useLocalSavedKey':True})
     self.assertEqual(result['data']['person']['firstNameEn'],'AMIN')
  finally:httpd.shutdown();httpd.server_close()
if __name__=='__main__':unittest.main()
