import csv
import json
import math
import os
import tempfile
import unittest
from types import SimpleNamespace

import numpy as np

import catalog_exports


def _sources(boundaries, live_ids, unavailable_ids=()):
    market_rows = []
    for territory_id, name in live_ids.items():
        market_rows.append(
            {
                "city_name": name,
                "territory_id": territory_id,
                "credit_balance": 72500,
                "commodities": [
                    {
                        "commodity": "Foodstuffs",
                        "quantity_mt": 100,
                        "reserve_mt": 10,
                        "sell_price": 20,
                        "buy_price": 15,
                        "maximum_mt": 200,
                    }
                ],
            }
        )
    return {
        "portal_boundaries": boundaries,
        "portal_map_features": [
            {
                "feature_index": index,
                "feature_type": "boundary",
                "feature_id": boundary["territory_id"],
                "name": boundary["name"],
                "territory_id": boundary["territory_id"],
                "properties": {
                    "type": "boundary",
                    "id": boundary["territory_id"],
                    "name": boundary["name"],
                },
                "geometry": boundary["geometry"],
            }
            for index, boundary in enumerate(boundaries, 1)
        ] + [
            {
                "feature_index": len(boundaries) + 1,
                "feature_type": "POI",
                "feature_id": "relay-1",
                "name": "Relay One",
                "territory_id": None,
                "properties": {"type": "POI", "id": "relay-1", "name": "Relay One"},
                "geometry": {"type": "Point", "coordinates": [1, 2]},
            }
        ],
        "portal_markets": market_rows,
        "unavailable_portal_markets": [
            {
                "territory_id": territory_id,
                "city_name": name,
                "error": "market endpoint unavailable",
            }
            for territory_id, name in unavailable_ids
        ],
        "deois_commodities": [
            {
                "commodity": "Foodstuffs",
                "on_hand_mt": 40,
                "buying_mt": 20,
                "buy_price": 12,
                "selling_mt": 10,
                "sell_price": 18,
            }
        ],
        "market_rows": [],
        "deois_contracts": [],
        "portal_contracts": [],
    }


class PublicCatalogExportTests(unittest.TestCase):
    def test_direct_deois_market_keeps_live_portal_credit_balance(self):
        markets = catalog_exports._prefer_direct_deois(
            [
                {
                    "city_name": "Deois",
                    "source": "Portal",
                    "credit_balance": 250000,
                },
                {
                    "city_name": "Deois",
                    "source": "Deois",
                    "credit_balance": None,
                },
            ]
        )

        self.assertEqual(len(markets), 1)
        self.assertEqual(markets[0]["source"], "Deois")
        self.assertEqual(markets[0]["credit_balance"], 250000)

    def test_unavailable_portal_feeds_preserve_last_successful_snapshot(self):
        sources = _sources([], {})
        sources["portal_contracts"] = None
        sources["portal_contracts_error"] = "HTTPError: HTTP Error 403: Forbidden"
        sources["passenger_demand"] = None
        sources["passenger_demand_error"] = "HTTPError: HTTP Error 403: Forbidden"
        previous_contract = {
            "fetched_at": "2026-12-09T12:00:00+00:00",
            "id": "contract-1",
            "created": "2026-12-09",
            "type": "cargo",
            "destination": "Deois",
            "apn": "APN123",
            "units_required": "5",
            "limit_per_contract": "10",
            "reward_per_unit_cr": "100",
            "taxable_reward_per_unit_cr": "0",
            "pay_on_completion": "False",
            "time_to_finish_days": "2",
        }
        previous_demand = {"destinations": ["Deois"], "passengers": [[4]]}

        with tempfile.TemporaryDirectory() as temporary_directory:
            snapshot_path = os.path.join(temporary_directory, "market-data.json")
            contracts_path = os.path.join(
                temporary_directory, "portal_contracts.csv"
            )
            with open(contracts_path, "w", newline="", encoding="utf-8") as handle:
                writer = csv.DictWriter(
                    handle, fieldnames=catalog_exports.PORTAL_CONTRACT_FIELDS
                )
                writer.writeheader()
                writer.writerow(previous_contract)
            with open(snapshot_path, "w", encoding="utf-8") as handle:
                json.dump(
                    {
                        "portal_contracts": [previous_contract],
                        "passenger_demand": previous_demand,
                        "passenger_demand_fetched_at": "2026-12-09T12:00:00+00:00",
                    },
                    handle,
                )

            catalog_exports.export_public_catalog(
                sources,
                {},
                catalog_dir=temporary_directory,
                pages_data_path=snapshot_path,
            )

            with open(snapshot_path, encoding="utf-8") as handle:
                snapshot = json.load(handle)
            with open(contracts_path, newline="", encoding="utf-8") as handle:
                contract_rows = list(csv.DictReader(handle))

        self.assertEqual(snapshot["portal_contracts"], [previous_contract])
        self.assertEqual(
            snapshot["portal_contracts_error"],
            sources["portal_contracts_error"],
        )
        self.assertEqual(snapshot["passenger_demand"], previous_demand)
        self.assertEqual(
            snapshot["passenger_demand_fetched_at"],
            "2026-12-09T12:00:00+00:00",
        )
        self.assertEqual(contract_rows, [previous_contract])

    def test_boundary_centroid_uses_polygon_coordinates(self):
        centroid = catalog_exports._geometry_centroid(
            {
                "type": "Polygon",
                "coordinates": [[
                    [0, 0],
                    [2, 0],
                    [2, 1],
                    [0, 1],
                    [0, 0],
                ]],
            }
        )

        self.assertAlmostEqual(centroid[0], 1)
        self.assertAlmostEqual(centroid[1], 0.5)

    def test_export_includes_ocr_rows_totals_and_exact_flight_schedules(self):
        screenshot = SimpleNamespace(
            city_name="Test City",
            commodities=[
                SimpleNamespace(
                    commodity="Foodstuffs",
                    quantity_mt=70,
                    reserve_mt=5,
                    sell_price=12,
                    sell_locked=np.bool_(False),
                    buy_price=10,
                    buy_locked=np.bool_(True),
                    maximum_mt=100,
                    sell_capacity=65,
                    buy_capacity=30,
                )
            ],
            footer=SimpleNamespace(
                mt_occupied=400,
                mt_available=500,
                cr_balance=2500,
            ),
        )
        sources = _sources(
            [{
                "territory_id": 1,
                "name": "Test City",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[
                        [0, 0],
                        [2, 0],
                        [2, 1],
                        [0, 1],
                        [0, 0],
                    ]],
                },
            }],
            {1: "Test City"},
        )
        sources["passenger_demand"] = {
            "destinations": ["Test City", "Other City"],
            "destination_codes": [[], []],
            "passengers": [[None, 4], [3, None]],
            "rate_table": [[None, 100], [90, None]],
        }
        with tempfile.TemporaryDirectory() as temporary_directory:
            snapshot_path = os.path.join(temporary_directory, "market-data.json")
            catalog_exports.export_public_catalog(
                sources,
                {},
                catalog_dir=temporary_directory,
                pages_data_path=snapshot_path,
                image_snapshots=[screenshot],
                flight_schedules={"Test City": {"Other City": 15}},
            )

            with open(snapshot_path, encoding="utf-8") as handle:
                snapshot = json.load(handle)
            with open(
                os.path.join(temporary_directory, "ocr_city_snapshots.csv"),
                newline="",
                encoding="utf-8",
            ) as handle:
                rows = list(csv.DictReader(handle))
            with open(
                os.path.join(temporary_directory, "market_catalog.csv"),
                newline="",
                encoding="utf-8",
            ) as handle:
                market_rows = list(csv.DictReader(handle))
            with open(
                os.path.join(temporary_directory, "portal_settlements.csv"),
                newline="",
                encoding="utf-8",
            ) as handle:
                settlement_rows = list(csv.DictReader(handle))

        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["sell_capacity_mt"], "65")
        self.assertEqual(rows[0]["buy_locked"], "True")
        self.assertEqual(snapshot["image_snapshots"][0]["totals"]["mt_free"], 100)
        test_city = next(
            market for market in snapshot["markets"] if market["city_name"] == "Test City"
        )
        self.assertEqual(test_city["credit_balance"], 72500)
        market_row = next(
            row for row in market_rows if row["settlement"] == "Test City"
        )
        self.assertEqual(market_row["credit_balance"], "72500")
        settlement = next(
            item for item in snapshot["settlements"]
            if item["settlement"] == "Test City"
        )
        self.assertEqual(settlement["credit_balance"], 72500)
        settlement_row = next(
            row for row in settlement_rows if row["settlement"] == "Test City"
        )
        self.assertEqual(settlement_row["credit_balance"], "72500")
        self.assertIn("processed_at", snapshot["image_snapshots"][0])
        self.assertEqual(snapshot["image_snapshots"][0]["commodities"][0]["quantity_mt"], 70)
        self.assertIs(snapshot["image_snapshots"][0]["commodities"][0]["sell_locked"], False)
        self.assertIs(snapshot["image_snapshots"][0]["commodities"][0]["buy_locked"], True)
        self.assertEqual(snapshot["settlement_centers"]["Test City"]["longitude"], 1)
        self.assertEqual(snapshot["settlement_centers"]["Test City"]["latitude"], 0.5)
        self.assertEqual(snapshot["flight_schedules"]["Test City"]["Other City"], 15)
        self.assertEqual(snapshot["passenger_demand"], sources["passenger_demand"])
        self.assertEqual(
            snapshot["passenger_demand_fetched_at"], snapshot["generated_at"]
        )
        self.assertTrue(test_city["history_key"])
        self.assertEqual(
            snapshot["arj_container_types"],
            list(catalog_exports.ARJ_CONTAINER_TYPES),
        )
        arj_types = {
            item["name"]: item for item in snapshot["arj_container_types"]
        }
        self.assertIsNone(arj_types["Cargo"]["trade_capacity_mt"])
        self.assertEqual(
            arj_types["Aft-loading"]["excluded_commodities"],
            ["Refined Fuel"],
        )
        self.assertEqual(
            arj_types["Top-loading"]["allowed_commodities"],
            ["Rare/Precious", "Natural Materials", "Fuel Ore"],
        )

    def test_market_history_appends_and_expires_old_observations(self):
        market = {
            "city_name": "Test City",
            "source": "Portal",
            "commodities": [{
                "commodity": "Foodstuffs",
                "quantity_mt": 100,
                "reserve_mt": 10,
                "sell_price": 20,
                "buy_price": 15,
            }],
        }
        with tempfile.TemporaryDirectory() as temporary_directory:
            history_key = catalog_exports._market_history_key("Test City")
            history_path = os.path.join(temporary_directory, f"{history_key}.json")
            offline_path = os.path.join(temporary_directory, "offline-city.json")
            with open(history_path, "w", encoding="utf-8") as handle:
                json.dump({
                    "city_name": "Test City",
                    "observations": [{
                        "fetched_at": "2026-01-01T00:00:00+00:00",
                        "source": "Portal",
                        "commodities": {},
                    }],
                }, handle)
            with open(offline_path, "w", encoding="utf-8") as handle:
                json.dump({
                    "city_name": "Offline City",
                    "observations": [{
                        "fetched_at": "2026-01-01T00:00:00+00:00",
                        "source": "Portal",
                        "commodities": {},
                    }],
                }, handle)

            catalog_exports._append_market_history(
                temporary_directory,
                [market],
                "2026-12-10T10:00:00+00:00",
            )
            market["commodities"][0]["quantity_mt"] = 95
            catalog_exports._append_market_history(
                temporary_directory,
                [market],
                "2026-12-10T11:00:00+00:00",
            )
            with open(history_path, encoding="utf-8") as handle:
                history = json.load(handle)
            with open(offline_path, encoding="utf-8") as handle:
                offline_history = json.load(handle)

        self.assertEqual(len(history["observations"]), 2)
        self.assertEqual(
            history["observations"][1]["commodities"]["Foodstuffs"]["stock_mt"],
            95,
        )
        self.assertEqual(offline_history["observations"], [])

    def test_unavailable_markets_preserve_last_good_csv_rows(self):
        ship_models = {
            "Test Ship": {
                "cargo_base": 1,
                "max_containers": 2,
                "container_mt": 5,
            }
        }
        with tempfile.TemporaryDirectory() as temporary_directory:
            catalog_dir = os.path.join(temporary_directory, "catalog")
            snapshot_path = os.path.join(temporary_directory, "web", "market-data.json")
            boundaries = [
                {"territory_id": 1, "name": "Live City", "geometry": None},
                {"territory_id": 2, "name": "Cached City", "geometry": None},
                {"territory_id": 4, "name": "Deois", "geometry": None},
                {"territory_id": 3, "name": "New City", "geometry": None},
            ]
            initial = _sources(
                boundaries[:3],
                {1: "Live City", 2: "Cached City", 4: "Deois"},
            )
            catalog_exports.export_public_catalog(
                initial,
                ship_models,
                catalog_dir=catalog_dir,
                pages_data_path=snapshot_path,
            )

            performance_path = os.path.join(catalog_dir, "ship_performance.csv")
            with open(performance_path, newline="", encoding="utf-8") as handle:
                performance_rows = list(csv.DictReader(handle))
            performance_rows[0]["fuel_burn_empty_per_min"] = "2.5"
            with open(performance_path, "w", newline="", encoding="utf-8") as handle:
                writer = csv.DictWriter(handle, fieldnames=catalog_exports.SHIP_PERFORMANCE_FIELDS)
                writer.writeheader()
                writer.writerows(performance_rows)

            refreshed = _sources(
                boundaries,
                {1: "Live City", 4: "Deois"},
                unavailable_ids=[(2, "Cached City"), (3, "New City")],
            )
            catalog_exports.export_public_catalog(
                refreshed,
                ship_models,
                catalog_dir=catalog_dir,
                pages_data_path=snapshot_path,
            )

            with open(
                os.path.join(catalog_dir, "market_catalog.csv"),
                newline="",
                encoding="utf-8",
            ) as handle:
                market_rows = list(csv.DictReader(handle))
            cached_rows = [
                row for row in market_rows
                if row["territory_id"] == "2" and row["source"] == "Portal"
            ]
            new_rows = [
                row for row in market_rows
                if row["territory_id"] == "3" and row["source"] == "Portal"
            ]
            self.assertEqual(cached_rows[0]["status"], "stale")
            self.assertEqual(cached_rows[0]["quantity_mt"], "100")
            self.assertTrue(cached_rows[0]["last_success_at"])
            self.assertEqual({row["status"] for row in new_rows}, {"unavailable"})

            with open(performance_path, newline="", encoding="utf-8") as handle:
                saved_performance = list(csv.DictReader(handle))
            self.assertEqual(saved_performance[0]["fuel_burn_empty_per_min"], "2.5")

            with open(snapshot_path, encoding="utf-8") as handle:
                snapshot = json.load(handle)
            map_features_path = os.path.join(catalog_dir, "portal_map_features.csv")
            with open(map_features_path, newline="", encoding="utf-8") as handle:
                map_features = list(csv.DictReader(handle))
            self.assertEqual(len(map_features), len(boundaries) + 1)
            self.assertEqual(map_features[-1]["feature_type"], "POI")
            self.assertNotIn("geometry_json", map_features[-1])
            with open(
                os.path.join(catalog_dir, "portal_map_features.geojson"),
                encoding="utf-8",
            ) as handle:
                geojson = json.load(handle)
            self.assertEqual(geojson["features"][-1]["geometry"]["type"], "Point")
            self.assertEqual(snapshot["map_features"][-1]["name"], "Relay One")
            self.assertNotIn("geometry", snapshot["map_features"][-1])
            self.assertNotIn("geometry_json", snapshot["settlements"][0])
            self.assertEqual(snapshot["stale_markets"][0]["city_name"], "Cached City")
            self.assertEqual(snapshot["stale_markets"][0]["commodities"][0]["quantity_mt"], 100)
            deois_markets = [
                market for market in snapshot["markets"] if market["city_name"] == "Deois"
            ]
            self.assertEqual(len(deois_markets), 1)
            self.assertEqual(deois_markets[0]["source"], "Deois")

    def test_ship_performance_migrates_legacy_csv_and_exports_wiki_stats(self):
        ship_models = {
            "T-19 Stratomaster": {
                "cargo_base": 1,
                "max_containers": 1,
                "container_mt": 17,
                "wiki_cargo_bays": 1,
                "wiki_avionics_bays": 4,
                "wiki_internal_stowage": "1 MT",
                "wiki_source_url": "https://www.risetvp.com/T-19_Stratomaster",
            }
        }
        with tempfile.TemporaryDirectory() as temporary_directory:
            catalog_dir = os.path.join(temporary_directory, "catalog")
            os.makedirs(catalog_dir)
            performance_path = os.path.join(catalog_dir, "ship_performance.csv")
            with open(performance_path, "w", newline="", encoding="utf-8") as handle:
                writer = csv.DictWriter(
                    handle, fieldnames=catalog_exports.LEGACY_SHIP_PERFORMANCE_FIELDS
                )
                writer.writeheader()
                writer.writerow({
                    "ship": "T-19 Stratomaster",
                    "base_cargo_mt": 1,
                    "max_containers": 1,
                    "container_mt": 17,
                    "cruise_speed_units_per_min": "1",
                    "fuel_burn_empty_per_min": "2",
                    "fuel_burn_per_mt_per_min": "",
                    "takeoff_min": 5,
                    "landing_min": 10,
                })

            rows = catalog_exports._ship_performance_rows(performance_path, ship_models)

            self.assertEqual(rows[0]["max_containers"], 1)
            self.assertEqual(rows[0]["fuel_burn_empty_per_min"], "2")
            self.assertAlmostEqual(
                float(rows[0]["cruise_speed_km_per_min"]),
                math.pi * 2939.6 / 180,
            )
            self.assertEqual(rows[0]["wiki_avionics_bays"], 4)
            self.assertEqual(rows[0]["wiki_source_url"], ship_models["T-19 Stratomaster"]["wiki_source_url"])

    def test_ship_performance_keeps_unspecified_vehicle_capacity_blank(self):
        ship_models = {
            "T-120 Steerhead": {
                "cargo_base": "",
                "max_containers": 1,
                "container_mt": 17,
                "takeoff_min": "",
                "landing_min": "",
                "wiki_cargo_bays": 1,
                "wiki_source_url": "https://www.risetvp.com/ARJ",
            }
        }

        with tempfile.TemporaryDirectory() as temporary_directory:
            performance_path = os.path.join(
                temporary_directory, "ship_performance.csv"
            )
            rows = catalog_exports._ship_performance_rows(
                performance_path, ship_models
            )

        self.assertEqual(rows[0]["base_cargo_mt"], "")
        self.assertEqual(rows[0]["max_containers"], 1)
        self.assertEqual(rows[0]["wiki_cargo_bays"], 1)
        self.assertEqual(rows[0]["takeoff_min"], "")
        self.assertEqual(rows[0]["landing_min"], "")
        self.assertEqual(
            rows[0]["wiki_source_url"], "https://www.risetvp.com/ARJ"
        )

    def test_ship_performance_preserves_rental_rates(self):
        ship_models = {
            "Test Ship": {
                "cargo_base": 1,
                "max_containers": 2,
                "container_mt": 5,
            }
        }
        with tempfile.TemporaryDirectory() as temporary_directory:
            performance_path = os.path.join(temporary_directory, "ship_performance.csv")
            with open(performance_path, "w", newline="", encoding="utf-8") as handle:
                writer = csv.DictWriter(handle, fieldnames=catalog_exports.SHIP_PERFORMANCE_FIELDS)
                writer.writeheader()
                writer.writerow({
                    "ship": "Test Ship",
                    "base_cargo_mt": 1,
                    "max_containers": 2,
                    "container_mt": 5,
                    "rental_cost_per_day": "125.5",
                    "container_rental_cost_per_day": "8",
                })

            rows = catalog_exports._ship_performance_rows(performance_path, ship_models)

        self.assertEqual(rows[0]["rental_cost_per_day"], "125.5")
        self.assertEqual(rows[0]["container_rental_cost_per_day"], "8")

    def test_ship_performance_preserves_passenger_capacity_and_zero_values(self):
        ship_models = {
            "Test Ship": {
                "cargo_base": 1,
                "max_containers": 2,
                "container_mt": 5,
                "passenger_capacity": 6,
                "max_passenger_containers": 3,
                "passenger_container_capacity": 4,
            }
        }
        with tempfile.TemporaryDirectory() as temporary_directory:
            performance_path = os.path.join(
                temporary_directory, "ship_performance.csv"
            )
            with open(performance_path, "w", newline="", encoding="utf-8") as handle:
                writer = csv.DictWriter(
                    handle, fieldnames=catalog_exports.SHIP_PERFORMANCE_FIELDS
                )
                writer.writeheader()
                writer.writerow({
                    "ship": "Test Ship",
                    "base_cargo_mt": 1,
                    "max_containers": 2,
                    "container_mt": 5,
                    "passenger_capacity": "0",
                    "max_passenger_containers": "0",
                    "passenger_container_capacity": "0",
                })

            rows = catalog_exports._ship_performance_rows(performance_path, ship_models)

        self.assertEqual(rows[0]["passenger_capacity"], "0")
        self.assertEqual(rows[0]["max_passenger_containers"], "0")
        self.assertEqual(rows[0]["passenger_container_capacity"], "0")

    def test_ship_performance_uses_configured_passenger_capacity(self):
        ship_models = {
            "W-6 Manx": {
                "cargo_base": 7,
                "max_containers": 3,
                "container_mt": 17,
                "passenger_capacity": 6,
                "passenger_container_capacity": 20,
            }
        }

        with tempfile.TemporaryDirectory() as temporary_directory:
            rows = catalog_exports._ship_performance_rows(
                os.path.join(temporary_directory, "ship_performance.csv"),
                ship_models,
            )

        self.assertEqual(rows[0]["passenger_capacity"], 6)
        self.assertEqual(rows[0]["max_passenger_containers"], "")
        self.assertEqual(rows[0]["passenger_container_capacity"], 20)


if __name__ == "__main__":
    unittest.main()
