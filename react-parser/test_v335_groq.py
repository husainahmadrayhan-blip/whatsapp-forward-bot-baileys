import io,json,unittest
from urllib.error import HTTPError
from email.message import Message
import server
from groq_bridge import api_error_detail,MODEL
class Reply(io.BytesIO):
    def __enter__(self):return self
    def __exit__(self,*args):self.close()
def reply(x):return Reply(json.dumps(x).encode())
def err(code,body,typ='text/html'):
    headers=Message();headers['Content-Type']=typ;headers['x-request-id']='req-test-123';headers['Retry-After']='60'
    return HTTPError('https://api.groq.com/openai/v1/models',code,'error',headers,io.BytesIO(body.encode()))
class Tests(unittest.TestCase):
    def test_success(self):
        calls=[]
        def transport(req,timeout):
            calls.append(req)
            self.assertEqual(req.get_header('Authorization'),'Bearer gsk_TESTSECRET')
            if req.get_method()=='GET':return reply({'data':[{'id':MODEL}]})
            self.assertEqual(req.full_url,'https://api.groq.com/openai/v1/chat/completions')
            self.assertEqual(json.loads(req.data)['model'],MODEL)
            return reply({'choices':[{'message':{'content':'{"ok":true}'}}]})
        r=server.probe_provider_key('groq','gsk_TESTSECRET',transport)
        self.assertTrue(r['generationTested']);self.assertEqual(len(calls),2)
    def test_missing_model(self):
        with self.assertRaisesRegex(ValueError,'model পাওয়া যায়নি'):
            server.probe_provider_key('groq','gsk_TESTSECRET',lambda *a,**k:reply({'data':[]}))
    def test_block_details_redacted(self):
        detail=api_error_detail(err(403,'<html><script>evil()</script><h1>Access denied gsk_TESTSECRET</h1></html>'),'gsk_TESTSECRET')
        self.assertIn('Access denied',detail);self.assertIn('req-test-123',detail)
        self.assertNotIn('gsk_TESTSECRET',detail);self.assertNotIn('evil()',detail);self.assertNotIn('<',detail)
    def test_statuses(self):
        for code in [401,403,404,429,500,502,503]:
            def transport(*a,**k):raise err(code,'blocked')
            with self.assertRaisesRegex(ValueError,'HTTP '+str(code)):
                server.probe_provider_key('groq','gsk_TESTSECRET',transport)
    def test_generation_block(self):
        def transport(req,**kw):
            if req.get_method()=='GET':return reply({'data':[{'id':MODEL}]})
            raise err(404,'{"error":{"code":"model_not_found","message":"Unknown model"}}','application/json')
        with self.assertRaisesRegex(ValueError,'model_not_found'):
            server.probe_provider_key('groq','gsk_TESTSECRET',transport)
    def test_bad_json(self):
        with self.assertRaisesRegex(ValueError,'response JSON নয়'):
            server.probe_provider_key('groq','gsk_TESTSECRET',lambda *a,**k:Reply(b'not json'))
if __name__=='__main__':unittest.main()
