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

    def test_allows_live_deois_feed_below_portal_coverage_threshold(self):
        previous = {"markets": [{"source": "Portal"} for _ in range(20)]}
        sources = {
            "portal_markets": [],
            "deois_commodities": [{"commodity": "Foodstuffs"}],
        }

        self.assertEqual(validate_portal_market_coverage(previous, sources), 0)

    def test_accepts_nonempty_authoritative_economy_snapshot(self):
        previous = {"markets": [{"source": "Portal"} for _ in range(40)]}
        sources = {
            "economy_api_snapshot": True,
            "portal_markets": [{"city_name": "Current market"}],
        }

        self.assertEqual(validate_portal_market_coverage(previous, sources), 1)

    def test_rejects_empty_authoritative_economy_snapshot(self):
        with self.assertRaisesRegex(RuntimeError, "contains no live markets"):
            validate_portal_market_coverage(
                {"markets": [{"source": "Portal"}]},
                {"economy_api_snapshot": True, "portal_markets": []},
            )
