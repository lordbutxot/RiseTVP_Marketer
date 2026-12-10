import os
import tempfile
import unittest
from unittest.mock import patch

import openpyxl
import ocr_to_excel as trade


class TradeCalculationTests(unittest.TestCase):
    def test_t19_uses_its_single_arj_bay_for_container_slots(self):
        ship = trade.SHIPS["ONLY AIR"]["T-19 Stratomaster"]

        self.assertEqual(ship["max_containers"], 1)
        self.assertEqual(ship["wiki_avionics_bays"], 4)

    def test_w6_passenger_capacity_matches_published_vehicle_stats(self):
        ship = trade.SHIPS["AIR AND SPACE"]["W-6 Manx"]

        self.assertEqual(ship["passenger_capacity"], 6)

    def test_locked_prices_are_not_tradeable(self):
        catalog = {
            "Source": {
                "Foodstuffs": {
                    "sell_price": 10,
                    "buy_price": 5,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                    "sell_locked": True,
                }
            },
            "Destination": {
                "Foodstuffs": {
                    "sell_price": 20,
                    "buy_price": 30,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                    "buy_locked": False,
                }
            },
        }

        self.assertEqual(trade.find_trade_opportunities(catalog, 5), [])

    def test_locked_destination_buy_price_is_not_tradeable(self):
        catalog = {
            "Source": {
                "Foodstuffs": {
                    "sell_price": 10,
                    "buy_price": 5,
                    "sell_capacity": 10,
                    "sell_locked": False,
                }
            },
            "Destination": {
                "Foodstuffs": {
                    "sell_price": 40,
                    "buy_price": 30,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                    "buy_locked": True,
                }
            },
        }

        self.assertEqual(trade.find_trade_opportunities(catalog, 5), [])

    def test_zero_budget_produces_no_opportunities(self):
        catalog = {
            "Source": {
                "Foodstuffs": {
                    "sell_price": 10,
                    "buy_price": 5,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                }
            },
            "Destination": {
                "Foodstuffs": {
                    "sell_price": 20,
                    "buy_price": 30,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                }
            },
        }

        self.assertEqual(trade.find_trade_opportunities(catalog, 5, budget=0), [])

    def test_known_flight_time_includes_takeoff_and_landing(self):
        self.assertEqual(trade.get_flight_time("Kansas", "Freedom"), 30)

    def test_unknown_flight_time_is_not_invented(self):
        self.assertIsNone(trade.get_flight_time("Unknown Origin", "Unknown Destination"))

    def test_origin_sell_and_destination_buy_prices_determine_profit(self):
        catalog = {
            "Alphaville": {
                "Consumer Goods": {
                    "sell_price": 2000,
                    "buy_price": 1000,
                    "sell_capacity": 50,
                    "buy_capacity": 0,
                }
            },
            "Deois": {
                "Consumer Goods": {
                    "sell_price": 9000,
                    "buy_price": 5000,
                    "sell_capacity": 50,
                    "buy_capacity": 10,
                    "credit_balance": 10000,
                }
            },
        }

        opportunities = trade.find_trade_opportunities(catalog, ship_capacity=100)
        graded = trade.assign_grades(opportunities, ship_capacity=100)

        self.assertEqual(graded[0]["profit_per_mt"], 3000)
        self.assertEqual(graded[0]["destination_credit_capacity"], 2)
        self.assertEqual(graded[0]["_qty_trip"], 2)
        self.assertEqual(graded[0]["_profit_trip"], 6000)

    def test_market_credit_balance_is_in_trade_catalog(self):
        market_snapshot = trade.CitySnapshot(
            city_name="Destination",
            commodities=[
                trade.CommodityRow(
                    commodity="Goods",
                    quantity_mt=10,
                    reserve_mt=0,
                    sell_price=20,
                    buy_price=30,
                    maximum_mt=20,
                )
            ],
            credit_balance=500,
        )

        catalog = trade.build_trade_catalog([market_snapshot])

        self.assertEqual(catalog["Destination"]["Goods"]["credit_balance"], 500)

    def test_unknown_route_times_remain_unknown_in_route_totals(self):
        catalog = {
            "First": {
                "Goods": {
                    "sell_price": 10,
                    "buy_price": 20,
                    "sell_capacity": 5,
                    "buy_capacity": 5,
                }
            },
            "Second": {
                "Goods": {
                    "sell_price": 10,
                    "buy_price": 20,
                    "sell_capacity": 5,
                    "buy_capacity": 5,
                }
            },
        }

        routes = trade.compute_trade_routes(
            catalog,
            origin="First",
            allowed_commodities=["Goods"],
            ship_capacity=1,
            budget=100,
            max_hops=1,
        )

        self.assertTrue(routes)
        self.assertIsNone(routes[0]["total_time"])
        self.assertIsNone(routes[0]["cr_per_hour"])

    def test_grades_are_even_quartiles(self):
        opportunities = [
            {
                "source_available": 1,
                "destination_capacity": 1,
                "source_selling": 1,
                "profit_per_mt": profit,
            }
            for profit in range(8, 0, -1)
        ]

        graded = trade.assign_grades(opportunities, ship_capacity=1)

        self.assertEqual([item["grade"] for item in graded], ["A", "A", "B", "B", "C", "C", "D", "D"])

    def test_route_cannot_spend_unearned_future_cash(self):
        catalog = {
            "Origin": {
                "Goods": {
                    "sell_price": 10,
                    "buy_price": 0,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                }
            },
            "First": {
                "Goods": {
                    "sell_price": 80,
                    "buy_price": 20,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                }
            },
            "Second": {
                "Goods": {
                    "sell_price": 90,
                    "buy_price": 90,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                }
            },
        }

        routes = trade.compute_trade_routes(
            catalog,
            origin="Origin",
            allowed_commodities=["Goods"],
            ship_capacity=1,
            budget=60,
            max_hops=2,
        )

        self.assertNotIn(["Origin", "First", "Second", "Origin"], [route["stops"] for route in routes])

    def test_route_can_reuse_cash_earned_on_a_prior_leg(self):
        catalog = {
            "Origin": {
                "Goods": {
                    "sell_price": 10,
                    "buy_price": 0,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                }
            },
            "First": {
                "Goods": {
                    "sell_price": 65,
                    "buy_price": 20,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                }
            },
            "Second": {
                "Goods": {
                    "sell_price": 100,
                    "buy_price": 75,
                    "sell_capacity": 10,
                    "buy_capacity": 10,
                }
            },
        }

        routes = trade.compute_trade_routes(
            catalog,
            origin="Origin",
            allowed_commodities=["Goods"],
            ship_capacity=1,
            budget=60,
            max_hops=2,
        )

        self.assertIn(["Origin", "First", "Second", "Origin"], [route["stops"] for route in routes])


class WorkbookExportTests(unittest.TestCase):
    def test_exports_the_ten_highest_ranked_deals(self):
        opportunities = [
            {
                "commodity": "Foodstuffs",
                "source": f"Source {rank}",
                "source_selling": 10,
                "destination": f"Destination {rank}",
                "destination_buying": 20,
                "profit_per_mt": 10,
                "source_available": 10,
                "destination_capacity": 10,
                "travel_time": 30,
                "_qty_trip": 5,
                "_cost_trip": 50,
                "_profit_trip": 100 - rank,
                "_roi": 200 - rank,
            }
            for rank in range(1, 13)
        ]
        with tempfile.TemporaryDirectory() as temporary_directory:
            output_path = os.path.join(temporary_directory, "trade.xlsx")
            with (
                patch("ocr_to_excel._write_opportunities_sheet"),
                patch("ocr_to_excel._write_macro_sheet"),
                patch("ocr_to_excel.calculate_macro_data", return_value={}),
                patch("ocr_to_excel.save_color_maps"),
            ):
                trade.save_to_excel(
                    city_snapshots=[],
                    opportunities=opportunities,
                    catalog={},
                    selected_ship="E-10 Saint",
                    ship_capacity=24,
                    output_file=output_path,
                    is_rental=False,
                    rental_cost_per_day=None,
                    origin="Kansas",
                    budget=None,
                    containers_used=1,
                    mode="regular",
                    trade_route_params=None,
                )
            workbook = openpyxl.load_workbook(output_path, read_only=True, data_only=True)
            try:
                sheet = workbook["Top 10 Deals"]
                self.assertEqual(sheet.max_row, 11)
                self.assertEqual(sheet.cell(2, 1).value, 1)
                self.assertEqual(sheet.cell(11, 1).value, 10)
            finally:
                workbook.close()


if __name__ == "__main__":
    unittest.main()
