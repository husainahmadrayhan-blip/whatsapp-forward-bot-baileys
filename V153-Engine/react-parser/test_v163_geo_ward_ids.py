import unittest
from address_choices import candidates, attach_geo_identity_from_address

class GeoWardIdentityTests(unittest.TestCase):
    def test_combined_locality_label_keeps_actual_bdris_id(self):
        raw = "জন্মস্থান: কক্সবাজার\nউপজেলা: ঈদগাঁও\nইউনিয়ন: ইসলামাবাদ\nওয়ার্ড: ২. পাহাশিয়াখালী, সিকদার পাড়া, উত্তর লরাবাগ"
        result = candidates(raw)
        self.assertEqual(len(result), 1)
        address = result[0]["address"]
        self.assertEqual(address["ward"], "2")
        self.assertEqual(address["wardId"], "7056")
        self.assertEqual(address["wardLabel"], "২. পাহাশিয়াখালী, সিকদার পাড়া, উত্তর লরাবাগ")
        self.assertEqual(address["wardParentId"], "1984")

    def test_other_address_role_is_enriched_only_on_exact_parent_chain(self):
        address = {"district":"কক্সবাজার", "upazila":"ঈদগাঁও", "union":"ইসলামাবাদ", "ward":"9"}
        attach_geo_identity_from_address(address)
        self.assertEqual(address["wardId"], "7063")
        self.assertEqual(address["wardLabel"], "৯. পশ্চিম গজালিয়া, পূর্ব গজালিয়া, মধ্যম গজালিয়া")

    def test_wrong_parent_does_not_guess_ward_id(self):
        address = {"district":"কক্সবাজার", "upazila":"ঈদগাঁও", "union":"অন্য ইউনিয়ন", "ward":"2"}
        attach_geo_identity_from_address(address)
        self.assertNotIn("wardId", address)

if __name__ == "__main__":
    unittest.main()
