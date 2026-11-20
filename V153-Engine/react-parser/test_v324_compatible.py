import io,json,unittest
from urllib.error import HTTPError
import compatible_bridge
class Response(io.BytesIO):
 def __enter__(self):return self
 def __exit__(self,*args):self.close()
class Tests(unittest.TestCase):
 def test_both_providers_source_checked(self):
  raw='Name: AMIN\nDOB: 01/02/2000'
  fields={'person.nameEn':{'value':'AMIN','source':'Name: AMIN'},'father.nameEn':{'value':'INVENTED','source':'Name: AMIN'}}
  for provider in ('mistral','cloudflare'):
   def transport(req,timeout):
    self.assertEqual(timeout,12)
    self.assertIn('mistral.ai' if provider=='mistral' else 'cloudflare.com',req.full_url)
    return Response(json.dumps({'choices':[{'message':{'content':json.dumps({'fields':fields})}}]}).encode())
   accepted,rejected=compatible_bridge.extract(raw,'test-key',provider,'a'*32,transport)
   self.assertEqual(accepted['person.nameEn'],'AMIN');self.assertIn('father.nameEn',rejected)
 def test_account_id_validation_before_network(self):
  def transport(*args,**kw):raise AssertionError('must not make network request')
  with self.assertRaisesRegex(ValueError,'Account ID'):compatible_bridge.extract('Name: AMIN','key','cloudflare','https://evil',transport)
if __name__=='__main__':unittest.main()
