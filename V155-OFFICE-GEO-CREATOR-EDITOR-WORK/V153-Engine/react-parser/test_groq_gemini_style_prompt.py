import unittest
from groq_bridge import payload, GROQ_FIELDS

class GroqGeminiStylePromptTests(unittest.TestCase):
    def test_prompt_has_gemini_style_semantic_extraction_rules(self):
        fields=['person.nameBn','person.nameEn','person.birthDate','father.nameBn','mother.nameEn']
        body=payload('নাম: রায়হান', fields)
        prompt=body['messages'][0]['content']
        for phrase in (
            'strict source-first information extraction engine',
            'MASTER NAME-LABEL RECOGNITION',
            'SECTION CONTEXT AND UNLABELLED DATA',
            'whole document',
            'exact verbatim substring',
            'Root key MUST be `fields`',
            'REQUESTED FIELDS',
        ):
            self.assertIn(phrase, prompt)
        self.assertIn('ORIGINAL SOURCE TEXT', body['messages'][1]['content'])

    def test_schema_and_api_settings_remain_strict(self):
        fields=['person.nameBn','person.birthDate']
        body=payload('নাম: রায়হান', fields)
        self.assertEqual(body['response_format'], {'type':'json_object'})
        self.assertEqual(body['temperature'], 0)
        self.assertEqual(body['reasoning_effort'], 'low')
        self.assertIn('fields', body['messages'][0]['content'])
        self.assertTrue(all(x in body['messages'][0]['content'] for x in fields))

    def test_unsupported_fields_rejected(self):
        with self.assertRaises(ValueError):
            payload('x', ['presentAddress.district'])

if __name__ == '__main__':
    unittest.main()
