import unittest
import io, json
import server
import gemini_bridge

SAMPLE = """আবেদনকারীর তথ্য
বাংলা নাম: মরজিনা আক্তার
English Name: Morjina Akter
জন্ম তারিখ: 01/02/2007
পিতার তথ্য
বাংলা: মোঃ রঙ্গুঁ মিয়া
English: Rongo Miah
মাতার তথ্য
বাংলা: নেহেরা খাতুন
English: Nehera Khatun
"""

class MandatoryCoreFieldTests(unittest.TestCase):
    def test_detects_all_source_present_core_fields(self):
        self.assertEqual(set(server.required_core_paths(SAMPLE)), {
            'person.nameBn','person.nameEn','person.birthDate',
            'father.nameBn','father.nameEn','mother.nameBn','mother.nameEn'
        })

    def test_missing_required_fields_are_blocked(self):
        data = server.blank()
        self.assertEqual(set(server.mandatory_core_missing(SAMPLE, data)),
            set(server.required_core_paths(SAMPLE)))

    def test_complete_data_passes(self):
        data = server.blank()
        data['person'].update({'firstNameBn':'মরজিনা','lastNameBn':'আক্তার',
                               'firstNameEn':'Morjina','lastNameEn':'Akter',
                               'birthDate':'01/02/2007'})
        data['father'].update({'nameBn':'মোঃ রঙ্গুঁ মিয়া','nameEn':'Rongo Miah'})
        data['mother'].update({'nameBn':'নেহেরা খাতুন','nameEn':'Nehera Khatun'})
        self.assertEqual(server.mandatory_core_missing(SAMPLE, data), [])

    def test_second_pass_schema_contains_only_requested_missing_fields(self):
        fields=('father.nameBn','person.birthDate')
        payload=gemini_bridge.payload(SAMPLE, fields)
        schema=payload['generationConfig']['responseJsonSchema']
        self.assertEqual(set(schema['properties']['fields']['properties']), set(fields))
        prompt=payload['contents'][0]['parts'][0]['text']
        self.assertIn('SECOND-PASS MISSING-FIELD RECOVERY', prompt)
        self.assertIn('father.nameBn', prompt)

    def test_targeted_gemini_extraction_uses_mocked_second_pass_schema(self):
        fields=('father.nameBn',)
        reply={'candidates':[{'content':{'parts':[{'text':json.dumps({'fields':{
            'father.nameBn':{'value':'মোঃ রঙ্গুঁ মিয়া','source':'বাংলা: মোঃ রঙ্গুঁ মিয়া'}
        }},ensure_ascii=False)}]}}]}
        class Response(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self,*args): self.close()
        def transport(request,timeout):
            sent=json.loads(request.data.decode('utf-8'))
            self.assertEqual(set(sent['generationConfig']['responseJsonSchema']['properties']['fields']['properties']),set(fields))
            return Response(json.dumps(reply,ensure_ascii=False).encode('utf-8'))
        accepted,rejected=gemini_bridge.extract(SAMPLE,'fake-test-key',transport=transport,requested_fields=fields)
        self.assertEqual(accepted,{'father.nameBn':'মোঃ রঙ্গুঁ মিয়া'})
        self.assertEqual(rejected,[])

    def test_unknown_format_does_not_force_unseen_parent_fields(self):
        raw='নাম বাংলা: রহিম\nEnglish Name: Rahim\nDOB: 01/01/2000'
        self.assertEqual(set(server.required_core_paths(raw)),
                         {'person.nameBn','person.nameEn','person.birthDate'})

if __name__ == '__main__':
    unittest.main()
