import json
import unittest
import os
from contextlib import redirect_stdout
from io import StringIO
from groq_bridge import clean_json, _debug_groq_raw

class CleanJsonTests(unittest.TestCase):
    def test_plain_json(self):
        expected={'fields': {'person.nameEn': {'value':'RAYHAN','source':'Name: RAYHAN'}}}
        self.assertEqual(clean_json(json.dumps(expected), ['person.nameEn']), expected)

    def test_reasoning_preamble_and_trailing_text(self):
        expected={'fields': {'person.nameEn': {'value':'RAYHAN','source':'Name: RAYHAN'}}}
        text='আচ্ছা, আমি এখন JSON বানাবো...\n'+json.dumps(expected)+'\nশেষ।'
        self.assertEqual(clean_json(text, ['person.nameEn']), expected)

    def test_markdown_fence(self):
        expected={'fields': {'person.nameEn': {'value':'RAYHAN','source':'Name: RAYHAN'}}}
        text='```json\n'+json.dumps(expected)+'\n```'
        self.assertEqual(clean_json(text, ['person.nameEn']), expected)

    def test_braces_inside_string(self):
        expected={'fields': {'person.nameEn': {'value':'RAYHAN {A}','source':'Name: RAYHAN {A}'}}}
        text='Thinking {not json}\n'+json.dumps(expected)
        self.assertEqual(clean_json(text, ['person.nameEn']), expected)

    def test_prefers_object_matching_expected_fields(self):
        first={'fields': {'person.nameBn': {'value':'রায়হান','source':'নাম: রায়হান'}}}
        second={'fields': {'person.nameEn': {'value':'RAYHAN','source':'Name: RAYHAN'}}}
        text=json.dumps(first)+'\n'+json.dumps(second)
        self.assertEqual(clean_json(text, ['person.nameEn']), second)

    def test_flat_root_json_is_extractable(self):
        flat={'person.nameEn': {'value':'RAYHAN','source':'Name: RAYHAN'}}
        self.assertEqual(clean_json(json.dumps(flat), ['person.nameEn']), flat)

    def test_no_json_rejected(self):
        with self.assertRaises(ValueError):
            clean_json('আচ্ছা, আমি এখন JSON বানাবো...')

    def test_non_string_rejected(self):
        with self.assertRaises(ValueError):
            clean_json(None)

    def test_raw_debug_is_opt_in_and_prints_response_metadata(self):
        old = os.environ.get('GROQ_DEBUG_RAW')
        try:
            os.environ['GROQ_DEBUG_RAW'] = '1'
            output = StringIO()
            with redirect_stdout(output):
                _debug_groq_raw('test-model', {'finish_reason': 'stop'},
                                {'content': 'not json', 'reasoning': 'thinking'}, 'not json')
            logged = output.getvalue()
            self.assertIn('FINISH REASON: stop', logged)
            self.assertIn('MESSAGE KEYS:', logged)
            self.assertIn('RAW CONTENT:', logged)
            self.assertIn('CONTENT LENGTH: 8', logged)
        finally:
            if old is None:
                os.environ.pop('GROQ_DEBUG_RAW', None)
            else:
                os.environ['GROQ_DEBUG_RAW'] = old

if __name__ == '__main__':
    unittest.main()
