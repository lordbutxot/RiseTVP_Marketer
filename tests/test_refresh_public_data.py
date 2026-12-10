import unittest

from scripts.refresh_public_data import validate_portal_market_coverage


class PortalCoverageTests(unittest.TestCase):
    def test_requires_half_of_the_previous_live_portal_markets(self):
        previous = {
            "markets": [{"source": "Portal"} for _ in range(20)]
            + [{"source": "Deois"}]
        }
        sources = {"portal_markets": [{"city_name": str(index)} for index in range(9)]}

        with self.assertRaisesRegex(RuntimeError, "at least 10 are required"):
            validate_portal_market_coverage(previous, sources)

        sources["portal_markets"].append({"city_name": "Tenth"})
        self.assertEqual(validate_portal_market_coverage(previous, sources), 10)

    def test_requires_a_portal_market_for_an_empty_baseline(self):
        with self.assertRaisesRegex(RuntimeError, "at least 1 are required"):
            validate_portal_market_coverage({}, {"portal_markets": []})
