import json,os,subprocess,tempfile,threading,unittest
from pathlib import Path
from http.server import ThreadingHTTPServer
from urllib.request import Request,urlopen
from unittest.mock import patch
import server
class Test(unittest.TestCase):
 def test_react_save_to_running_node_gateway(self):
  source=(Path(__file__).resolve().parents[2]/'ai_provider_gateway.js').read_text()
  with tempfile.TemporaryDirectory() as temp,patch.object(server,'ROOT',Path(temp)):
   httpd=ThreadingHTTPServer(('127.0.0.1',0),server.Handler);threading.Thread(target=httpd.serve_forever,daemon=True).start()
   origin='http://127.0.0.1:'+str(httpd.server_port)
   def post(route,data):
    with urlopen(Request(origin+route,data=json.dumps(data).encode(),headers={'Content-Type':'application/json'}),timeout=5) as response:return json.load(response)
   def get(route):
    with urlopen(origin+route) as response:return json.load(response)
   worker=Path(temp)/'gateway.cjs'
   source=source.replace("const ROOT=path.join(__dirname,'V153-Engine','react-parser');","const ROOT=__dirname;")
   worker.write_text(source+'''
const gateway=createGateway({log:{log(){},warn(){}}});
const lines=require('readline').createInterface({input:process.stdin});
lines.on('line',async line=>{const expected=JSON.parse(line);try{const result=await gateway.runTask({operation:async(p,key)=>({correct:p==='groq'&&key===expected})});process.stdout.write(JSON.stringify(result.value)+'\\n');}catch(e){process.stdout.write(JSON.stringify({error:true})+'\\n');}});
''')
   child=subprocess.Popen(['node',str(worker)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env={**os.environ,'GROQ_API_KEY':'environment-old'})
   def check(expected):
    child.stdin.write(json.dumps(expected)+'\n');child.stdin.flush();self.assertTrue(json.loads(child.stdout.readline())['correct'])
   try:
    post('/api/local-ai-config',{'provider':'groq'});check('environment-old')
    for key in ['fake-live-one','fake-live-two']:
     saved=post('/api/local-groq-key',{'apiKey':key});self.assertTrue(saved['configured']);check(key)
     status=get('/api/local-ai-config');self.assertEqual(status['providers']['groq']['source'],'saved')
     self.assertEqual(get('/api/health')['installationId'],status['installationId']);self.assertNotIn(key,json.dumps(status));self.assertEqual((Path(temp)/'groq-key.local').read_text(),key)
    post('/api/local-groq-key',{'delete':True});check('environment-old')
    self.assertFalse((Path(temp)/'groq-key.local').exists())
   finally:
    child.terminate();child.communicate(timeout=5);httpd.shutdown();httpd.server_close()
if __name__=='__main__':unittest.main()
