import unittest
from address_geo import DISTRICTS
from address_choices import tree

class OfficeBuilderGeoTests(unittest.TestCase):
    def test_all_64_districts_have_selectable_geo_tree(self):
        self.assertEqual(len(DISTRICTS), 64)
        for _division, district in DISTRICTS:
            result = tree(district['id'])
            self.assertIsNotNone(result, district['nameBn'])
            self.assertTrue(result['upazilas'], district['nameBn'])
            self.assertTrue(any(u['unions'] for u in result['upazilas']), district['nameBn'])
            self.assertTrue(any(w for u in result['upazilas'] for un in u['unions'] for w in un['wards']), district['nameBn'])

if __name__ == '__main__':
    unittest.main()
