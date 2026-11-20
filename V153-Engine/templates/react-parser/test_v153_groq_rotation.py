import io, json, unittest
from urllib.error import HTTPError
from email.message import Message
import groq_bridge as gb
from groq_bridge import extract, list_live_models, _groq_model_cooldowns, _groq_cooldown_guard, GROQ_MODELS

class Reply(io.BytesIO):
    def __enter__(self): return self
    def __exit__(self,*a): self.close()
def ok(obj): return Reply(json.dumps(obj).encode())
def http(code, body):
    h=Message(); h['Retry-After']='1'
    return HTTPError('https://api.groq.com',code,'error',h,io.BytesIO(body.encode()))

class RotationTests(unittest.TestCase):
    def setUp(self):
        with _groq_cooldown_guard: _groq_model_cooldowns.clear()
        gb._groq_last_request_at=0.0
        gb.GROQ_REQUEST_INTERVAL=0

    def test_only_three_configured_models_are_used(self):
        expected=['openai/gpt-oss-20b','openai/gpt-oss-120b','qwen/qwen3.8-27b']
        self.assertEqual(list_live_models('gsk_TEST'), expected)
        self.assertEqual(tuple(GROQ_MODELS), tuple(expected))

    def test_project_403_skips_model_and_rotates(self):
        calls=[]
        def transport(req,timeout):
            body=json.loads(req.data); model=body['model']; calls.append((model,body))
            if model==GROQ_MODELS[0]:
                raise http(403,'{"error":{"code":"model_permission_blocked_project"}}')
            content={'fields':{'person.nameEn':{'value':'RAYHAN','source':'Name: RAYHAN'}}}
            return ok({'choices':[{'message':{'content':json.dumps(content)}}]})
        accepted,rejected=extract('Name: RAYHAN',['person.nameEn'],'gsk_TEST',transport)
        self.assertEqual([m for m,_ in calls],list(GROQ_MODELS[:2]))
        self.assertEqual(accepted,{'person.nameEn':'RAYHAN'})
        self.assertEqual(rejected,[])
        self.assertEqual(calls[0][1]['response_format'],{'type':'json_object'})
        self.assertIn('শুধুমাত্র বৈধ JSON',calls[0][1]['messages'][0]['content'])
        self.assertIn('Return ONLY valid JSON. No explanation, no markdown.',calls[0][1]['messages'][0]['content'])
        self.assertEqual(calls[0][1]['reasoning_effort'],'low')
        self.assertEqual(calls[0][1]['temperature'],0)

    def test_flat_root_json_is_normalized_and_source_checked(self):
        def transport(req,timeout):
            flat={'person.nameEn':{'value':'RAYHAN','source':'Name: RAYHAN'}}
            return ok({'choices':[{'message':{'content':json.dumps(flat)}}]})
        accepted,rejected=extract('Name: RAYHAN',['person.nameEn'],'gsk_TEST',transport)
        self.assertEqual(accepted,{'person.nameEn':'RAYHAN'})
        self.assertEqual(rejected,[])

    def test_flat_root_unrequested_keys_are_not_promoted(self):
        calls=[]
        def transport(req,timeout):
            calls.append(json.loads(req.data)['model'])
            return ok({'choices':[{'message':{'content':json.dumps({'name':'RAYHAN','address':'Dhaka'})}}]})
        with self.assertRaisesRegex(ValueError,'সব সক্রিয়'):
            extract('Name: RAYHAN',['person.nameEn'],'gsk_TEST',transport)
        self.assertEqual(calls,list(GROQ_MODELS))

    def test_invalid_json_rotates_to_next_model(self):
        calls=[]
        def transport(req,timeout):
            model=json.loads(req.data)['model']; calls.append(model)
            if model==GROQ_MODELS[0]:
                return ok({'choices':[{'message':{'content':'not valid json'}}]})
            return ok({'choices':[{'message':{'content':json.dumps({'fields':{'person.nameEn':{'value':'RAYHAN','source':'Name: RAYHAN'}}})}}]})
        accepted,_=extract('Name: RAYHAN',['person.nameEn'],'gsk_TEST',transport)
        self.assertEqual(calls,list(GROQ_MODELS[:2]))
        self.assertEqual(accepted,{'person.nameEn':'RAYHAN'})

if __name__=='__main__': unittest.main()
