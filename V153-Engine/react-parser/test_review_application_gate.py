import unittest
import server

class ReviewApplicationGateTests(unittest.TestCase):
    def complete(self):
        return {
            'person': {'firstNameBn':'রহিম','lastNameBn':'','firstNameEn':'RAHIM','lastNameEn':'','birthDate':'2012-01-02','gender':'','childOrder':''},
            'father': {'nameBn':'পিতা','nameEn':'FATHER','birthDate':'','brn':''},
            'mother': {'nameBn':'মাতা','nameEn':'MOTHER','birthDate':'','brn':''},
        }

    def test_2012_and_earlier_needs_only_requested_names_and_dob(self):
        data=self.complete()
        self.assertEqual(server.review_application_missing(data), [])

    def test_2013_or_later_requires_both_parent_brns_only(self):
        data=self.complete(); data['person']['birthDate']='03/03/2013'
        missing=server.review_application_missing(data)
        self.assertEqual(len(missing), 2)
        self.assertTrue(any('পিতার' in item and 'নিবন্ধন' in item for item in missing))
        self.assertTrue(any('মাতার' in item and 'নিবন্ধন' in item for item in missing))
        data['father']['brn']='12345678901234567'
        data['mother']['brn']='12345678901234567'
        self.assertEqual(server.review_application_missing(data), [])

    def test_parent_dob_and_address_are_not_required(self):
        data=self.complete()
        data['birthPlace']={}; data['permanentAddress']={}; data['presentAddress']={}
        self.assertEqual(server.review_application_missing(data), [])

    def test_required_names_and_applicant_dob_block(self):
        data=self.complete(); data['person']['firstNameBn']=''; data['father']['nameEn']=''; data['person']['birthDate']=''
        missing=server.review_application_missing(data)
        self.assertIn('আবেদনকারীর বাংলা প্রথম নাম', missing)
        self.assertIn('আবেদনকারীর জন্মতারিখ', missing)
        self.assertIn('পিতার English name', missing)

if __name__=='__main__': unittest.main()
