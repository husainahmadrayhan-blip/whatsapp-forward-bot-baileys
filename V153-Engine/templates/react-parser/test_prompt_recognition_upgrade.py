import unittest
from date_utils import normalize_date, date_matches
import server
from rules import extract as rules_extract

class PromptRecognitionUpgradeTests(unittest.TestCase):
    def test_numeric_and_iso_dates(self):
        self.assertEqual(normalize_date('৩১---০১---২০০৪'),'31/01/2004')
        self.assertEqual(normalize_date('2004-01-31'),'31/01/2004')
        self.assertEqual(normalize_date('31.01.2004'),'31/01/2004')

    def test_english_and_bengali_month_dates(self):
        self.assertEqual(normalize_date('30-JUNE-2023'),'30/06/2023')
        self.assertEqual(normalize_date('২৩ নভেম্বর ২০০৭'),'23/11/2007')
        self.assertEqual(normalize_date('02 april 1971'),'02/04/1971')

    def test_invalid_dates_rejected(self):
        for value in ('34/01/2015','15/00/2100','00/01/2017','31/02/2020','61/01/2101'):
            self.assertEqual(normalize_date(value),'',value)

    def test_parent_dob_and_brn_are_separate(self):
        raw='''পিতার জন্মঃ 19796517627015424\nDate of birth : 23-03-1979\nFather Name: MD HADAYET MOLLAH\nমাতার জন্মঃ 19826517627015421\nDate of Birth: 07-08-1982\nMother Name: MST JESMIN BEGUM'''
        data=server.blank();server.fill_parent_documents(raw,data)
        self.assertEqual(data['father']['brn'],'19796517627015424')
        self.assertEqual(data['father']['birthDate'],'23/03/1979')
        self.assertEqual(data['mother']['brn'],'19826517627015421')
        self.assertEqual(data['mother']['birthDate'],'07/08/1982')

    def test_explicit_parent_dob_aliases(self):
        raw="Father DOB: 10 JUN 1979\nMother's Date of Birth: 15 Mar 1991"
        data=server.blank();server.fill_parent_documents(raw,data)
        self.assertEqual(data['father']['birthDate'],'10/06/1979')
        self.assertEqual(data['mother']['birthDate'],'15/03/1991')

    def test_month_first_date_format(self):
        self.assertEqual(normalize_date('April 15, 1979'),'15/04/1979')
        self.assertEqual(normalize_date('Month DD, YYYY'),'')

    def test_local_rules_compact_and_typo_dob_labels(self):
        self.assertEqual(rules_extract('DOB: 08091989')[0]['person']['birthDate'],'08/09/1989')
        self.assertEqual(rules_extract('Date Off Birth: 01--05--2014')[0]['person']['birthDate'],'01/05/2014')

    def test_compact_date_requires_explicit_label(self):
        raw='DOB: 08091989'
        data=server.blank();server.fill_parent_documents('Father\n'+raw,data)
        self.assertEqual(data['father']['birthDate'],'08/09/1989')

if __name__=='__main__':unittest.main()
