"""OpenRouter local integration checks; no real API key needed."""
import io,json,tempfile,threading,unittest
from pathlib import Path
from http.server import ThreadingHTTPServer
from urllib.request import Request,urlopen
from unittest.mock import patch
import server,openrouter_bridge
class Response(io.BytesIO):
 def __enter__(self):return self
 def __exit__(self,*args):self.close()
def response(data):return Response(json.dumps(data).encode())
class Tests(unittest.TestCase):
 def test_extract_accepts_array_content(self):
  raw='Name: AMIN\\nDOB: 01/02/2000'
  fields={'person.nameEn':{'value':'AMIN','source':'Name: AMIN'}}
  def transport(req,timeout):
   return response({'choices':[{'finish_reason':'stop','message':{'content':[{'type':'text','text':json.dumps({'fields':fields})}]}}]})
  accepted,rejected=openrouter_bridge.extract(raw,'test-key',transport,requested_fields=('person.nameEn',))
  self.assertEqual(accepted,{'person.nameEn':'AMIN'});self.assertEqual(rejected,[])
 def test_extract_accepts_root_fields_json(self):
  raw='Name: AMIN\\nDOB: 01/02/2000'
  fields={'person.nameEn':{'value':'AMIN','source':'Name: AMIN'}}
  def transport(req,timeout):
   return response({'choices':[{'message':{'content':json.dumps(fields)}}]})
  accepted,rejected=openrouter_bridge.extract(raw,'test-key',transport,requested_fields=('person.nameEn',))
  self.assertEqual(accepted,{'person.nameEn':'AMIN'});self.assertEqual(rejected,[])
 def test_key_probe(self):
  def transport(req,timeout):
   self.assertEqual(req.full_url,'https://openrouter.ai/api/v1/key')
   self.assertEqual(req.headers['Authorization'],'Bearer test-key')
   return response({'data':{'free_model_daily_requests':{'remaining':50}}})
  result=server.probe_provider_key('openrouter','test-key',transport)
  self.assertEqual(result['model'],'openrouter/free');self.assertFalse(result['generationTested'])
 def test_extract_rejects_invented_name(self):
  raw='Name: AMIN\nDOB: 01/02/2000'
  fields={'person.nameEn':{'value':'AMIN','source':'Name: AMIN'},'father.nameEn':{'value':'INVENTED','source':'Name: AMIN'}}
  def transport(req,timeout):
   self.assertEqual(json.loads(req.data)['model'],openrouter_bridge.MODELS[0]);self.assertEqual(timeout,3)
   return response({'choices':[{'message':{'content':json.dumps({'fields':fields})}}]})
  accepted,rejected=openrouter_bridge.extract(raw,'test-key',transport)
  self.assertEqual(accepted['person.nameEn'],'AMIN');self.assertIn('father.nameEn',rejected)
 def test_persistent_key_provider_and_parse(self):
  httpd=ThreadingHTTPServer(('127.0.0.1',0),server.Handler);threading.Thread(target=httpd.serve_forever,daemon=True).start()
  origin='http://127.0.0.1:'+str(httpd.server_port)
  def post(path,data):
   with urlopen(Request(origin+path,data=json.dumps(data).encode(),headers={'Content-Type':'application/json'}),timeout=10) as res:return json.load(res)
  try:
   with tempfile.TemporaryDirectory() as temp,patch.object(server,'ROOT',Path(temp)):
    self.assertTrue(post('/api/local-openrouter-key',{'apiKey':'test-key'})['ok'])
    self.assertEqual(Path(temp,'openrouter-key.local').read_text(),'test-key')
    post('/api/local-ai-config',{'provider':'openrouter'})
    with urlopen(origin+'/api/local-ai-config') as res:self.assertEqual(json.load(res)['provider'],'openrouter')
    def extract(raw,key):
     self.assertEqual(key,'test-key');return {'person.nameBn':'আমিন','person.nameEn':'AMIN','person.birthDate':'01/02/2000'},[]
    with patch.object(server,'openrouter_extract',side_effect=extract):
     result=post('/api/parse',{'raw':'নাম: আমিন\nName: AMIN\nDOB: 01/02/2000','provider':'openrouter','useLocalSavedKey':True})
    self.assertEqual(result['data']['person']['firstNameEn'],'AMIN');self.assertEqual(result['method'],'openrouter')
    post('/api/local-openrouter-key',{'delete':True});self.assertFalse(Path(temp,'openrouter-key.local').exists())
  finally:httpd.shutdown();httpd.server_close()
if __name__=='__main__':unittest.main()
