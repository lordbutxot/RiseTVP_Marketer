import json
import io
import os
import tempfile
import unittest
from urllib.error import HTTPError, URLError
from unittest.mock import patch

import catalog_exports
import online_sources


class PublicSourceParserTests(unittest.TestCase):
    def test_public_economy_snapshot_maps_markets_routes_indices_and_sites(self):
        commodities = [
            {
                "code": code,
                "stockMt": 100,
                "reserveMt": 10,
                "maximumMt": 200,
                "playerBuysAtCrPerMt": 20,
                "playerCanBuyMt": 90.8 if code == "A" else 90,
                "playerSellsAtCrPerMt": 15,
                "playerCanSellMt": 40.3 if code == "A" else 40,
            }
            for code in "ABCDEFG"
        ]
        payload = {
            "schemaVersion": 1,
            "asOfUtc": "2026-12-11T09:00:00Z",
            "directoryAndOffersAsOfUtc": "2026-12-11T08:59:30Z",
            "passengerRoutesAsOfUtc": "2026-12-11T08:59:00Z",
            "locations": [
                {
                    "id": "territory:29",
                    "name": "Deois",
                    "airportCodes": ["VDEO", "VDE1"],
                    "centerLatitude": -4.13,
                    "centerLongitude": -26.14,
                    "sites": [
                        {
                            "name": "Industrial",
                            "apn": "APN35573139",
                            "latitude": -4.132,
                            "longitude": -26.136,
                            "uplinkActive": True,
                        }
                    ],
                    "market": {
                        "cashCr": 500000,
                        "storageCapacityMt": 30000,
                        "commodities": commodities,
                    },
                },
                {
                    "id": "dock:0",
                    "name": "Deois Dock",
                    "code": "D0",
                    "sites": [],
                    "center": None,
                    "market": {
                        "cashCr": 1000,
                        "storageCapacityMt": 500,
                        "commodities": commodities,
                    },
                },
            ],
            "passengerRoutes": [
                {
                    "originId": "territory:29",
                    "destinationId": "dock:0",
                    "waitingPassengers": 7,
                    "averageFareCrPerPassenger": 125,
                }
            ],
            "contractOffers": [
                {
                    "id": 8,
                    "createdAtUtc": "2026-12-11T08:00:00Z",
                    "expiresAtUtc": "2026-12-12T00:00:00Z",
                    "destinationId": "dock:0",
                    "loadType": 10,
                    "loadName": "Prisoners",
                    "totalUnitsRequired": 1200,
                    "loadLimitPerContract": 120,
                    "rewardCrPerUnit": 500,
                    "taxableRewardCrPerUnit": 500,
                    "payOnCompletion": False,
                    "timeToFinishAfterStartDays": 5,
                }
            ],
            "marketIndices": [
                {
                    "region": "Vieneo",
                    "code": "A",
                    "closeDateUtc": "2026-12-10",
                    "priceCrPerMt": 100,
                    "changeCrPerMt": -5,
                    "changePercent": -4.8,
                    "openInterestMt": 50,
                    "settlementCr": 5000,
                    "unrealizedCr": -100,
                }
            ],
        }

        sources = online_sources.parse_public_economy_snapshot(payload)

        self.assertEqual(len(sources["portal_markets"]), 2)
        deois = sources["portal_markets"][0]
        self.assertEqual(deois["territory_id"], "territory:29")
        self.assertEqual(deois["commodities"][0]["sell_price"], 20)
        self.assertEqual(deois["commodities"][0]["buy_price"], 15)
        self.assertEqual(deois["commodities"][0]["sell_capacity_mt"], 90)
        self.assertEqual(deois["commodities"][0]["buy_capacity_mt"], 40)
        self.assertEqual(sources["portal_map_features"][1]["properties"]["apn"], "APN35573139")
        self.assertEqual(sources["passenger_demand"]["passengers"][0][1], 7)
        self.assertEqual(
            sources["passenger_demand"]["destination_codes"][0],
            ["VDEO", "VDE1"],
        )
        self.assertEqual(sources["passenger_demand"]["rate_table"][0][1], 125)
        self.assertEqual(sources["market_rows"][0]["change_cr_per_mt"], -5)
        self.assertEqual(sources["economy_contract_offers"][0]["id"], 8)
        self.assertEqual(sources["portal_contracts"][0]["destination"], "Deois Dock")
        self.assertEqual(sources["portal_contracts"][0]["units_required"], 1200)
        self.assertEqual(
            sources["portal_contracts"][0]["taxable_reward_per_unit_cr"], 500
        )
        self.assertEqual(sources["market_rows"][0]["close_date"], "2026-12-10")

        with tempfile.TemporaryDirectory() as temporary:
            snapshot_path = os.path.join(temporary, "docs", "market-data.json")
            catalog_exports.export_public_catalog(
                sources,
                ship_models=None,
                catalog_dir=os.path.join(temporary, "data"),
                pages_data_path=snapshot_path,
            )
            with open(snapshot_path, encoding="utf-8") as handle:
                exported = json.load(handle)
        exported_deois = next(
            market for market in exported["markets"]
            if market["city_name"] == "Deois"
        )
        self.assertEqual(exported_deois["source"], "Economy API")
        self.assertEqual(exported_deois["territory_id"], "territory:29")
        self.assertEqual(exported_deois["storage_capacity_mt"], 30000)
        self.assertEqual(exported_deois["commodities"][0]["sell_capacity_mt"], 90)
        self.assertEqual(exported_deois["commodities"][0]["buy_capacity_mt"], 40)
        self.assertEqual(exported["passenger_routes_as_of"], "2026-12-11T08:59:00Z")
        self.assertEqual(exported["economy_contract_offers"][0]["id"], 8)

    def test_public_economy_snapshot_rejects_invalid_or_incomplete_markets(self):
        with self.assertRaisesRegex(ValueError, "schemaVersion 1"):
            online_sources.parse_public_economy_snapshot({"schemaVersion": 2})

    def test_request_retries_transient_network_errors(self):
        with patch(
            "online_sources.urlopen",
            side_effect=[URLError("temporary network issue"), io.BytesIO(b"ok")],
        ) as request, patch("online_sources.time.sleep") as sleep:
            response = online_sources._request_bytes("https://example.com/data")

        self.assertEqual(response, b"ok")
        self.assertEqual(request.call_count, 2)
        sleep.assert_called_once_with(0.5)

    def test_request_does_not_retry_permanent_http_errors(self):
        error = HTTPError(
            "https://example.com/data", 404, "not found", None, None
        )
        with patch("online_sources.urlopen", side_effect=error) as request, patch(
            "online_sources.time.sleep"
        ) as sleep:
            with self.assertRaises(HTTPError):
                online_sources._request_bytes("https://example.com/data")

        request.assert_called_once()
        sleep.assert_not_called()

    def test_request_respects_retry_after_on_service_unavailable(self):
        unavailable = HTTPError(
            "https://example.com/data",
            503,
            "unavailable",
            {"Retry-After": "12"},
            None,
        )
        with patch(
            "online_sources.urlopen",
            side_effect=[unavailable, io.BytesIO(b"ok")],
        ), patch("online_sources.time.sleep") as sleep:
            response = online_sources._request_bytes("https://example.com/data")

        self.assertEqual(response, b"ok")
        sleep.assert_called_once_with(12.0)

    def test_economy_request_sends_etag_and_accepts_not_modified(self):
        not_modified = HTTPError(
            online_sources.PUBLIC_ECONOMY_SNAPSHOT_URL,
            304,
            "not modified",
            {"ETag": '"snapshot-v1"'},
            None,
        )
        with patch("online_sources.urlopen", side_effect=not_modified) as request:
            payload, etag, unchanged = online_sources._request_economy_snapshot(
                '"snapshot-v0"'
            )

        self.assertIsNone(payload)
        self.assertEqual(etag, '"snapshot-v1"')
        self.assertTrue(unchanged)
        self.assertEqual(
            request.call_args.args[0].get_header("If-none-match"),
            '"snapshot-v0"',
        )

    def test_request_stops_after_bounded_transient_failures(self):
        with patch(
            "online_sources.urlopen",
            side_effect=URLError("temporary network issue"),
        ) as request, patch("online_sources.time.sleep") as sleep:
            with self.assertRaises(URLError):
                online_sources._request_bytes("https://example.com/data")

        self.assertEqual(request.call_count, online_sources.REQUEST_MAX_ATTEMPTS)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [0.5, 1, 2])

    def test_portal_map_keeps_all_feature_types_and_separates_boundaries(self):
        geojson = {
            "type": "FeatureCollection",
            "features": [
                {
                    "id": "territory-7",
                    "properties": {"type": "boundary", "id": 7, "name": "Neu Leuna"},
                    "geometry": {"type": "Polygon", "coordinates": []},
                },
                {
                    "properties": {"type": "POI", "id": "poi-4", "name": "Relay"},
                    "geometry": {"type": "Point", "coordinates": [1, 2]},
                },
            ],
        }
        with patch("online_sources._request_json", return_value=geojson):
            features, boundaries = online_sources.fetch_portal_map()

        self.assertEqual([feature["feature_type"] for feature in features], ["boundary", "POI"])
        self.assertEqual(features[1]["name"], "Relay")
        self.assertEqual(boundaries, [{
            "territory_id": 7,
            "name": "Neu Leuna",
            "geometry": {"type": "Polygon", "coordinates": []},
        }])

    def test_deois_rows_map_to_trade_fields(self):
        html = """
        <table class="commodity-table"><tbody>
          <tr><th>Rare Materials</th><td>30,000</td><td></td><td></td>
              <td>30,000</td><td>6350</td></tr>
          <tr><th>Foodstuffs</th><td>1,736</td><td>28,264</td><td>901</td>
              <td>603</td><td>1081</td></tr>
        </tbody></table>
        """

        rows = online_sources.parse_deois_html(html)

        self.assertEqual(rows[0]["commodity"], "Rare/Precious")
        self.assertEqual(rows[0]["buying_mt"], 0)
        self.assertIsNone(rows[0]["buy_price"])
        self.assertEqual(rows[1]["buy_price"], 901)
        self.assertEqual(rows[1]["sell_price"], 1081)

    def test_deois_contracts_parse_units_and_profit(self):
        html = """
        <table class="contract-table"><tbody>
          <tr><td>Name</td><td>APN</td><td>Distance</td><td>Commodity</td>
              <td>Quantity</td><td>Profit each</td><td>ATM</td></tr>
          <tr><td>Outer D Farm</td><td>35603139</td><td>7.0 km</td>
              <td>Foodstuffs</td><td>12,962 MT</td><td>201 CR</td><td>✓</td></tr>
        </tbody></table>
        """

        rows = online_sources.parse_deois_contracts(html)

        self.assertEqual(rows, [{
            "name": "Outer D Farm",
            "apn": "35603139",
            "distance_km": 7,
            "commodity": "Foodstuffs",
            "quantity_mt": 12962,
            "profit_each_cr": 201,
            "atm": "✓",
        }])

    def test_market_rows_keep_local_and_offworld_separate(self):
        html = """
        <h2>Local Commodities</h2>
        <table><tr><td><table>
          <tr><td><a>Foodstuffs</a></td><td>796</td><td>~</td><td></td>
              <td>97</td><td>77,212</td><td align="right">(6,462)</td></tr>
        </table></td></tr></table>
        <h2>Offworld Commodities</h2>
        <table><tr><td><table>
          <tr><td><a>Foodstuffs</a></td><td>1050</td><td>up</td><td>0.48%</td>
              <td>123</td><td>128,535</td><td align="right">3,619</td></tr>
        </table></td></tr></table>
        """

        rows = online_sources.parse_market_html(html)

        self.assertEqual([row["scope"] for row in rows], ["Local", "Offworld"])
        self.assertEqual(rows[0]["unrealized_cr"], -6462)
        self.assertEqual(rows[1]["change"], "0.48%")

    def test_portal_market_fields_match_trade_catalog_semantics(self):
        geojson = {
            "type": "FeatureCollection",
            "features": [{
                "properties": {
                    "type": "boundary",
                    "id": 67,
                    "name": "Freedom",
                }
            }],
        }
        response = {
            "DataPacket": {
                "territoryName": "Freedom",
                "procstorA": 12825.0176,
                "minA": 0,
                "sellA": 9000,
                "buyA": 4500,
                "maxA": 500000,
                "cashbalance": 2617729.4,
                "procstorfood": 310.192322,
                "minB": 350,
                "sellB": 1200,
                "buyB": 600,
                "maxB": 30000,
            }
        }
        with patch("online_sources._request_json", return_value=geojson), patch(
            "online_sources._request_bytes",
            return_value=json.dumps(response).encode("utf-8"),
        ):
            markets = online_sources.fetch_portal_markets()

        self.assertEqual(markets[0]["city_name"], "Freedom")
        self.assertEqual(markets[0]["commodities"][0]["quantity_mt"], 12825)
        self.assertEqual(markets[0]["commodities"][0]["sell_price"], 9000)
        self.assertEqual(markets[0]["commodities"][0]["buy_price"], 4500)
        self.assertEqual(markets[0]["credit_balance"], 2617729)
        self.assertEqual(markets[0]["commodities"][1]["reserve_mt"], 350)

    def test_portal_credit_balance_is_unknown_when_missing(self):
        geojson = {
            "type": "FeatureCollection",
            "features": [{
                "properties": {"type": "boundary", "id": 67, "name": "Freedom"},
            }],
        }
        response = {"DataPacket": {"territoryName": "Freedom"}}
        with patch("online_sources._request_json", return_value=geojson), patch(
            "online_sources._request_bytes",
            return_value=json.dumps(response).encode("utf-8"),
        ):
            markets = online_sources.fetch_portal_markets()

        self.assertIsNone(markets[0]["credit_balance"])

    def test_ticketing_parser_normalizes_fares_and_passenger_demand(self):
        parsed = online_sources.parse_portal_passenger_demand({
            "destinations": ["[Alphaville]", "[Deois]"],
            "destinationCodes": [["VALP", "VAPE"], ["VDEO"]],
            "passengers": [[None, 12], [8, None]],
            "rateTable": [[None, 95], [104, None]],
        })

        self.assertEqual(parsed, {
            "destinations": ["Alphaville", "Deois"],
            "destination_codes": [["VALP", "VAPE"], ["VDEO"]],
            "passengers": [[None, 12], [8, None]],
            "rate_table": [[None, 95], [104, None]],
        })

    def test_ticketing_parser_rejects_mismatched_matrices(self):
        with self.assertRaisesRegex(ValueError, "invalid fare rows"):
            online_sources.parse_portal_passenger_demand({
                "destinations": ["Alphaville", "Deois"],
                "destinationCodes": [[], []],
                "passengers": [[None, 12], [8, None]],
                "rateTable": [[None, 95]],
            })

    def test_ticketing_fetch_uses_anonymous_public_endpoint(self):
        payload = {
            "destinations": ["[Alphaville]"],
            "destinationCodes": [["VALP"]],
            "passengers": [[None]],
            "rateTable": [[None]],
        }
        with patch("online_sources._request_json", return_value=payload) as request:
            result = online_sources.fetch_portal_passenger_demand()

        request.assert_called_once_with(online_sources.PORTAL_PASSENGER_DEMAND_URL)
        self.assertEqual(result["destinations"], ["Alphaville"])

    def test_ticketing_failure_is_reported_without_breaking_market_refresh(self):
        with patch("online_sources._request_text", return_value=""), patch(
            "online_sources._request_economy_snapshot",
            side_effect=HTTPError(
                online_sources.PUBLIC_ECONOMY_SNAPSHOT_URL, 404, "not found", {}, None
            ),
        ), patch(
            "online_sources.parse_deois_html",
            return_value=[],
        ), patch(
            "online_sources.parse_deois_contracts",
            return_value=[],
        ), patch(
            "online_sources.parse_market_html",
            return_value=[],
        ), patch(
            "online_sources.fetch_portal_map",
            return_value=([], []),
        ), patch(
            "online_sources._fetch_portal_market_data",
            return_value=([], []),
        ), patch(
            "online_sources.fetch_portal_passenger_demand",
            side_effect=URLError("Ticketing unavailable"),
        ), patch("online_sources._request_json", return_value=[]):
            with self.assertWarnsRegex(RuntimeWarning, "Ticketing data is unavailable"):
                sources = online_sources.fetch_public_sources()

        self.assertIsNone(sources["passenger_demand"])
        self.assertIn("Ticketing unavailable", sources["passenger_demand_error"])
        self.assertEqual(sources["portal_contracts"], [])

    def test_contract_failure_is_reported_without_breaking_market_refresh(self):
        forbidden = HTTPError(
            "https://portal.example/contracts", 403, "forbidden", None, None
        )
        with patch("online_sources._request_text", return_value=""), patch(
            "online_sources._request_economy_snapshot",
            side_effect=HTTPError(
                online_sources.PUBLIC_ECONOMY_SNAPSHOT_URL, 404, "not found", {}, None
            ),
        ), patch(
            "online_sources.parse_deois_html",
            return_value=[],
        ), patch(
            "online_sources.parse_deois_contracts",
            return_value=[],
        ), patch(
            "online_sources.parse_market_html",
            return_value=[],
        ), patch(
            "online_sources.fetch_portal_map",
            return_value=([], []),
        ), patch(
            "online_sources._fetch_portal_market_data",
            return_value=([], []),
        ), patch(
            "online_sources.fetch_portal_passenger_demand",
            return_value=None,
        ), patch(
            "online_sources._request_json",
            side_effect=forbidden,
        ):
            with self.assertWarnsRegex(
                RuntimeWarning, "contract data is unavailable"
            ):
                sources = online_sources.fetch_public_sources()

        self.assertIsNone(sources["portal_contracts"])
        self.assertIn("HTTP Error 403", sources["portal_contracts_error"])

    def test_portal_skips_unreadable_settlement_with_warning(self):
        geojson = {
            "type": "FeatureCollection",
            "features": [
                {"properties": {"type": "boundary", "id": 35, "name": "Epsilon Ridge"}},
                {"properties": {"type": "boundary", "id": 67, "name": "Freedom"}},
            ],
        }
        response = {"DataPacket": {"territoryName": "Freedom"}}
        with patch("online_sources._request_json", return_value=geojson), patch(
            "online_sources._request_bytes",
            side_effect=[
                b"Failure reason not enumerated!",
                json.dumps(response).encode("utf-8"),
            ],
        ):
            with self.assertWarnsRegex(RuntimeWarning, "Epsilon Ridge.*was skipped"):
                markets = online_sources.fetch_portal_markets()

        self.assertEqual([market["city_name"] for market in markets], ["Freedom"])

    def test_portal_forbidden_settlement_is_reported_as_unavailable(self):
        forbidden = HTTPError(
            "https://portal.example/market", 403, "forbidden", None, None
        )
        response = {
            "DataPacket": {
                "territoryName": "Freedom",
                "grain": 1,
            }
        }
        boundaries = [
            {"territory_id": 29, "name": "Deois"},
            {"territory_id": 67, "name": "Freedom"},
        ]
        with patch(
            "online_sources._request_bytes",
            side_effect=[forbidden, json.dumps(response).encode("utf-8")],
        ):
            with self.assertWarnsRegex(RuntimeWarning, "HTTP 403.*Deois"):
                markets, unavailable = online_sources._fetch_portal_market_data(
                    boundaries
                )

        self.assertEqual([market["city_name"] for market in markets], ["Freedom"])
        self.assertEqual(
            unavailable,
            [
                {
                    "territory_id": 29,
                    "city_name": "Deois",
                    "error": "Portal denied market data (HTTP 403) for Deois.",
                }
            ],
        )

    def test_contract_type_labels_known_public_offers(self):
        contracts = online_sources.parse_portal_contracts([
            {
                "id": 47,
                "loadType": 10,
                "ColonyTerritory1": {"Name": "Arcridge", "APN": "APN83863888"},
                "totalUnitsRequired": 1200,
                "loadLimitPerContract": 120,
                "loadRewardPerUnit": 500,
                "taxableRewardPerUnit": 500,
                "payOnCompletion": False,
                "timeToFinishAfterStartDays": 5,
            },
            {
                "id": 54,
                "inventoryType": 1,
                "inventorySubType": 9,
                "ColonyTerritory1": {"Name": None, "APN": "APN35663634"},
                "totalUnitsRequired": 1,
                "loadLimitPerContract": 1,
                "loadRewardPerUnit": 616,
                "taxableRewardPerUnit": 167,
                "payOnCompletion": True,
                "timeToFinishAfterStartDays": 2,
            },
        ])

        self.assertEqual([item["type"] for item in contracts], ["prisoners", "colony uplink"])
        self.assertEqual(contracts[1]["destination"], "Unnamed Territory")
        self.assertEqual(contracts[1]["apn"], "APN35663634")


if __name__ == "__main__":
    unittest.main()
