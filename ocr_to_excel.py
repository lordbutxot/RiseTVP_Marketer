import argparse
import itertools
import json
import os
import platform
import re
import time
from dataclasses import dataclass, field
from typing import Optional
import logging
import sys
import openpyxl
import catalog_exports
import online_sources
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

# --- CONSTANTS ---
COMMODITY_CATEGORIES = ["Rare/Precious", "Foodstuffs", "Natural Materials", "Fuel Ore", "Consumer Goods", "Fabricated Material", "Refined Fuel"]
COMMODITY_ORDER = COMMODITY_CATEGORIES

GRADE_STYLES = {
    "A": {"fill": "00B050", "font": "FFFFFF"},
    "B": {"fill": "92D050", "font": "000000"},
    "C": {"fill": "FFC000", "font": "000000"},
    "D": {"fill": "A6A6A6", "font": "FFFFFF"},
}

SHIPS = {
    "AIR AND SPACE": {
        "E-10 Saint": {"cargo_base": 7, "max_containers": 6, "container_mt": 17, "passenger_container_capacity": 20, "rental_cost_per_day": None,
                       "wiki_cargo_bays": 6, "wiki_avionics_bays": 4, "wiki_internal_stowage": "7 MT",
                       "wiki_fuel_capacity": "", "wiki_maximum_speed": "", "wiki_cruising_speed": "",
                       "wiki_source_url": "https://www.risetvp.com/E-10_Saint"},
        "E-11 Saint": {"cargo_base": 7, "max_containers": 6, "container_mt": 17, "passenger_container_capacity": 20, "rental_cost_per_day": None,
                       "wiki_cargo_bays": 6, "wiki_avionics_bays": 5, "wiki_internal_stowage": "7 MT",
                       "wiki_fuel_capacity": "", "wiki_maximum_speed": "", "wiki_cruising_speed": "",
                       "wiki_source_url": "https://www.risetvp.com/E-11_Saint"},
        "P-13 Prowler": {"cargo_base": 1, "max_containers": 0, "container_mt": 17, "passenger_container_capacity": 20, "rental_cost_per_day": None,
                         "wiki_cargo_bays": 0, "wiki_avionics_bays": 3, "wiki_internal_stowage": "1 MT",
                         "wiki_fuel_capacity": "", "wiki_maximum_speed": "", "wiki_cruising_speed": "",
                         "wiki_source_url": "https://www.risetvp.com/P-13_Prowler"},
        "W-6 Manx": {"cargo_base": 7, "max_containers": 3, "container_mt": 17, "passenger_container_capacity": 20, "rental_cost_per_day": None,
                     "cruise_speed_km_per_min": 32.34,
                     "passenger_capacity": 6,
                     "wiki_cargo_bays": 3, "wiki_avionics_bays": 4, "wiki_internal_stowage": "7 MT",
                     "wiki_fuel_capacity": "", "wiki_maximum_speed": "94 m/s IAS at MSL",
                     "wiki_cruising_speed": "539 m/s at 15 km",
                     "wiki_source_url": "https://www.risetvp.com/W-6_Manx"},
    },
    "ONLY AIR": {
        "A-4 Wanderer": {"cargo_base": 1, "max_containers": 1, "container_mt": 17, "passenger_container_capacity": 20, "rental_cost_per_day": None,
                         "wiki_cargo_bays": 1, "wiki_avionics_bays": 2, "wiki_internal_stowage": "1 MT",
                         "wiki_fuel_capacity": "", "wiki_maximum_speed": "",
                         "wiki_cruising_speed": "", "wiki_source_url": "https://www.risetvp.com/A-4_Wanderer"},
        "T-19 Stratomaster": {"cargo_base": 1, "max_containers": 1, "container_mt": 17, "passenger_container_capacity": 20, "rental_cost_per_day": None,
                             "wiki_cargo_bays": 1, "wiki_avionics_bays": 4, "wiki_internal_stowage": "1 MT",
                             "wiki_fuel_capacity": "", "wiki_maximum_speed": "", "wiki_cruising_speed": "",
                             "wiki_source_url": "https://www.risetvp.com/T-19_Stratomaster"},
    },
    "GROUND VEHICLES": {
        "T-120 Steerhead": {
            "cargo_base": "",
            "max_containers": 1,
            "container_mt": 17,
            "passenger_container_capacity": 20,
            "takeoff_min": "",
            "landing_min": "",
            "rental_cost_per_day": None,
            "wiki_cargo_bays": 1,
            "wiki_avionics_bays": "",
            "wiki_internal_stowage": "",
            "wiki_fuel_capacity": "",
            "wiki_maximum_speed": "",
            "wiki_cruising_speed": "",
            "wiki_source_url": "https://www.risetvp.com/ARJ",
        },
    },
}

CITY_LIST = sorted(
    (
        "Alphaville", "Comstock", "Deadwood", "Ederar", "Erie", "Freedom",
        "Gettysburg", "Kansas", "Lancaster", "Pimlico", "SovietUnion",
        "Terrazul", "Sharney 1", "Bethleham", "Deois", "Outer D", "Papanui",
        "Sharney", "Solaris", "Vegapoint", "CapeW",
    )
)
TAKEOFF_TIME, LANDING_TIME = 5, 10
DOCUMENTED_FLIGHT_TIMES = {
    "Deois": {
        "Alphaville": 60, "Comstock": 55, "Deadwood": 60, "Ederar": 60,
        "Erie": 60, "Freedom": 150, "Gettysburg": 60, "Kansas": 150,
        "Lancaster": 120, "Pimli": 35, "SovietUnion": 60, "Terrazul": 60,
        "Sharney 1": 60, "Sharney 2": 120, "Sharney 3": 180,
    },
    "Kansas": {
        "Alphaville": 35, "Comstock": 30, "Deadwood": 25, "Ederar": 20,
        "Erie": 45, "Freedom": 15, "Gettysburg": 40, "Lancaster": 50,
        "Pimli": 10, "SovietUnion": 65, "Terrazul": 60, "Sharney 1": 30,
        "Sharney 2": 60, "Sharney 3": 90,
    },
}

def _normalize_city_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())

logger = logging.getLogger(__name__)

# FORZAR stdout a UTF-8
if sys.stdout is not None and hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
logger = logging.getLogger(__name__)

@dataclass
class CommodityRow:
    commodity: str
    quantity_mt: int = 0
    reserve_mt: int = 0
    sell_price: Optional[int] = None  # Price YOU pay to BUY from city (city is selling)
    buy_price: Optional[int] = None   # Price city pays YOU when you SELL to them (city is buying)
    maximum_mt: int = 0
    sell_locked: bool = False
    buy_locked: bool = False
    
    @property
    def sell_capacity(self) -> int: 
        """MT available for YOU to BUY from this city"""
        return max(self.quantity_mt - self.reserve_mt, 0)

    @property
    def buy_capacity(self) -> int:
        """MT this city will BUY from YOU"""
        return max(self.maximum_mt - self.quantity_mt, 0)

@dataclass
class CitySnapshot:
    city_name: str
    commodities: list[CommodityRow] = field(default_factory=list)
    credit_balance: Optional[int] = None


def build_trade_catalog(
    city_snapshots: list[CitySnapshot],
) -> dict[str, dict[str, dict]]:
    """
    CRITICAL FIX: Properly labels buy/sell prices:
    - sell_price: What YOU pay to BUY from city (city selling price)
    - buy_price: What city PAYS YOU when you sell (city buying price)
    
    Returns:
        catalog[city_name][commodity] = {
            "sell_price":    int | None,  # Price to BUY from city
            "buy_price":     int | None,  # Price city pays when you SELL
            "sell_capacity": int,         # MT available for purchase
            "buy_capacity":  int,         # MT city will accept
        }

    Trade logic:
        Source city  → use sell_price (you BUY from source)
        Destination  → use buy_price  (you SELL to destination)
        Profit/MT    = destination.buy_price - source.sell_price
    """
    catalog: dict = {}

    # ── City screenshots ──────────────────────────────────────────────────────
    for snap in city_snapshots:
        city = catalog.setdefault(snap.city_name, {})
        for row in snap.commodities:
            city[row.commodity] = {
                "sell_price": row.sell_price,      # What YOU pay to BUY
                "buy_price":  row.buy_price,       # What city PAYS YOU
                "sell_capacity": row.sell_capacity, # MT you can buy
                "buy_capacity":  row.buy_capacity,  # MT city will buy
                "credit_balance": snap.credit_balance,
                "sell_locked": row.sell_locked,
                "buy_locked": row.buy_locked
            }

    return catalog

# ─────────────────────────────────────────────────────────────────────────────
# FLIGHT TIME
# ─────────────────────────────────────────────────────────────────────────────


def _flight_city_key(city: str) -> str:
    normalized = _normalize_city_name(city)
    aliases = {
        "deloisspot": "deois",
        "pimlico": "pimli",
        "capewyndmid": "capew",
        "3mcomstock": "comstock",
        "ederaroutpost": "ederar",
    }
    return aliases.get(normalized, normalized)

def get_flight_time(origin: str, destination: str) -> Optional[float]:
    if _flight_city_key(origin) == _flight_city_key(destination):
        return 0.0

    origin_key = _flight_city_key(origin)
    destination_key = _flight_city_key(destination)
    for scheduled_origin, destinations in DOCUMENTED_FLIGHT_TIMES.items():
        if _flight_city_key(scheduled_origin) == origin_key:
            for scheduled_destination, flight_minutes in destinations.items():
                if _flight_city_key(scheduled_destination) == destination_key:
                    return float(TAKEOFF_TIME + flight_minutes + LANDING_TIME)

    return None

# ─────────────────────────────────────────────────────────────────────────────
# LAYER 3 — OPTIMIZER
# ─────────────────────────────────────────────────────────────────────────────

def find_trade_opportunities(catalog, ship_capacity, budget=None):
    """
    CRITICAL FIX: Correct profit calculation
    Profit = destination.buy_price - source.sell_price
    (You BUY at source, SELL at destination)
    """
    opps = []
    for s_name, s_data in catalog.items():
        for d_name, d_data in catalog.items():
            if s_name == d_name: continue
            for comm, s_info in s_data.items():
                if comm not in d_data: continue
                d_info = d_data[comm]
                
                # CRITICAL FIX: Correct price assignment
                source_sell = s_info["sell_price"]  # What you PAY to buy from source
                dest_buy = d_info["buy_price"]      # What destination PAYS you
                
                if source_sell is None or source_sell <= 0 or s_info.get("sell_locked", False):
                    continue
                if dest_buy is None or dest_buy <= 0 or d_info.get("buy_locked", False):
                    continue
                if dest_buy <= source_sell:  # No profit
                    continue
                
                profit_mt = dest_buy - source_sell  # FIXED: destination pays - source cost
                avail = min(s_info["sell_capacity"], d_info["buy_capacity"], ship_capacity)
                credit_balance = d_info.get("credit_balance")
                credit_capacity = (
                    None
                    if credit_balance is None
                    else max(0, int(credit_balance // dest_buy))
                )
                if credit_capacity is not None:
                    avail = min(avail, credit_capacity)
                
                if budget is not None:
                    avail = min(avail, budget // source_sell)
                
                if avail > 0:
                    opps.append({
                        "commodity": comm, 
                        "source": s_name, 
                        "destination": d_name,
                        "source_selling": source_sell,      # You BUY at this price
                        "destination_buying": dest_buy,     # Destination PAYS this
                        "profit_per_mt": profit_mt,
                        "source_available": s_info["sell_capacity"],
                        "destination_capacity": d_info["buy_capacity"],
                        "destination_credit_balance": credit_balance,
                        "destination_credit_capacity": credit_capacity,
                        "travel_time": get_flight_time(s_name, d_name)
                    })
    return opps

def assign_grades(opportunities, ship_capacity, budget=None, is_rental=False, rental_cost_per_day=None):
    for op in opportunities:
        qty = min(ship_capacity, op["source_available"], op["destination_capacity"])
        credit_capacity = op.get("destination_credit_capacity")
        if credit_capacity is not None:
            qty = min(qty, credit_capacity)
        if budget is not None:
            qty = min(qty, budget // op["source_selling"])
        
        op["_qty_trip"] = qty
        op["_cost_trip"] = qty * op["source_selling"]
        op["_profit_trip"] = qty * op["profit_per_mt"]
        op["total_profit"] = op["_profit_trip"] 
        op["_roi"] = (op["_profit_trip"] / op["_cost_trip"] * 100) if op["_cost_trip"] > 0 else 0
        op["grade"] = "D"
    
    opportunities.sort(key=lambda x: x["_profit_trip"], reverse=True)
    profitable = [op for op in opportunities if op["_profit_trip"] > 0]
    for i, op in enumerate(profitable):
        pct = i / len(profitable)
        op["grade"] = "A" if pct < 0.25 else "B" if pct < 0.5 else "C" if pct < 0.75 else "D"
    return opportunities


def compute_trade_routes(catalog, origin, allowed_commodities,
                         ship_capacity, budget, max_hops=5, top_n=20) -> list:
    """
    Multi-hop chained route optimizer.
    FIXED: Uses correct buy/sell price logic.
    """
    locations = [loc for loc in catalog if loc != origin]
    all_routes, seen = [], set()

    def _best_leg(src, dst, available_budget):
        travel_time = get_flight_time(src, dst)
        best = None
        for commodity in allowed_commodities:
            s_data = catalog.get(src, {}).get(commodity)
            d_data = catalog.get(dst, {}).get(commodity)
            if not s_data or not d_data:
                continue
            
            # CRITICAL FIX: Correct price extraction
            source_sell = s_data.get("sell_price")  # What you pay to BUY
            dest_buy = d_data.get("buy_price")      # What dest PAYS you
            
            if not source_sell or source_sell <= 0: continue
            if not dest_buy or dest_buy <= 0: continue
            if s_data.get("sell_locked", False) or d_data.get("buy_locked", False): continue
            
            ppm = dest_buy - source_sell  # FIXED: Correct profit calc
            if ppm <= 0: continue
            
            avail = s_data.get("sell_capacity", 0)
            cap   = d_data.get("buy_capacity",  0)
            if avail <= 0 or cap <= 0: continue
            credit_balance = d_data.get("credit_balance")
            credit_capacity = (
                None
                if credit_balance is None
                else max(0, int(credit_balance // dest_buy))
            )
            if credit_capacity is not None:
                cap = min(cap, credit_capacity)
            
            max_by_budget = int(available_budget / source_sell) if available_budget is not None else float("inf")
            qty    = max(min(ship_capacity, avail, cap, max_by_budget), 0)
            if qty <= 0: continue
            
            cost   = qty * source_sell
            profit = qty * ppm
            if best is None or profit > best["profit"]:
                best = dict(commodity=commodity, src=src, dst=dst,
                            buy_price=source_sell,   # You BUY at source
                            sell_price=dest_buy,     # You SELL at destination
                            profit_per_mt=ppm,
                            qty=qty, cost=cost, profit=profit,
                            destination_credit_balance=credit_balance,
                            destination_credit_capacity=credit_capacity,
                            roi=(profit/cost*100) if cost else 0,
                            flight_min=travel_time)
                            
        return best or dict(commodity="— empty —", src=src, dst=dst,
                            buy_price=0, sell_price=0, profit_per_mt=0,
                            qty=0, cost=0, profit=0, roi=0, flight_min=travel_time)

    locations = [
        loc for loc in locations
        if _best_leg(origin, loc, budget)["profit"] > 0
    ]
    if not locations:
        return []

    for n_stops in range(1, max_hops+1):
        for stops in itertools.permutations(locations, n_stops):
            seq = [origin] + list(stops) + [origin]
            legs, total_profit, total_cost = [], 0, 0
            flight_times = []
            remaining, valid = budget, True
            for i in range(len(seq)-1):
                leg = _best_leg(seq[i], seq[i+1], remaining)
                if leg["profit"] == 0 and i < len(seq)-2:
                    valid = False; break
                legs.append(leg)
                total_profit += leg["profit"]
                total_cost   += leg["cost"]
                if leg["flight_min"] is not None:
                    flight_times.append(leg["flight_min"])
                if remaining is not None:
                    remaining += leg["profit"]
            if not valid or total_profit <= 0:
                continue
            total_time = sum(flight_times) if len(flight_times) == len(legs) else None
            roi         = (total_profit / total_cost * 100) if total_cost else 0
            cr_per_hour = (
                (total_profit / total_time * 60)
                if total_time is not None and total_time > 0
                else None
            )
            key = tuple(seq)
            if key not in seen:
                seen.add(key)
                all_routes.append(dict(stops=seq, legs=legs, n_hops=len(legs),
                                       total_profit=total_profit, total_cost=total_cost,
                                       total_time=total_time, roi=roi, cr_per_hour=cr_per_hour))
            if len(all_routes) >= top_n * 5:
                break
        if len(all_routes) >= top_n * 5:
            break
    return sorted(all_routes, key=lambda x: x["total_profit"], reverse=True)[:top_n]

# ─────────────────────────────────────────────────────────────────────────────
# MACRO DATA
# ─────────────────────────────────────────────────────────────────────────────

def calculate_macro_data(catalog: dict, opportunities: list) -> dict:
    city_profits, city_commodities, city_lucrative = {}, {}, {}
    for op in opportunities:
        src = op["source"]
        p = op.get("total_profit", 0) 
        
        city_profits.setdefault(src, 0)
        city_commodities.setdefault(src, set())
        city_lucrative.setdefault(src, set())
        
        city_profits[src] += p
        city_commodities[src].add(op["commodity"])
        if p > 0:
            city_lucrative[src].add(op["commodity"])

    city_summary = sorted(
        [{"city": c,
          "total_profit":    city_profits.get(c, 0),
          "num_commodities": len(city_commodities.get(c, set())),
          "num_lucrative":   len(city_lucrative.get(c, set()))}
         for c in catalog],
        key=lambda x: x["total_profit"], reverse=True,
    )

    commodity_best_sellers, commodity_best_buyers = {}, {}
    for commodity in COMMODITY_CATEGORIES:
        sellers, buyers = [], []
        for city, data in catalog.items():
            if commodity not in data:
                continue
            item = data[commodity]
            
            sp = item.get("sell_price")
            bp = item.get("buy_price")
            
            if sp and sp > 0 and item.get("sell_capacity", 0) > 0:
                sellers.append({"city": city, "price": sp, "capacity": item["sell_capacity"]})
            if bp and bp > 0 and item.get("buy_capacity", 0) > 0:
                buyers.append({"city": city, "price": bp, "capacity": item["buy_capacity"]})
        
        commodity_best_sellers[commodity] = sorted(sellers, key=lambda x: x["price"])[:5]
        commodity_best_buyers[commodity]  = sorted(buyers,  key=lambda x: x["price"], reverse=True)[:5]

    return {
        "city_summary":                    city_summary,
        "commodity_best_sellers":          commodity_best_sellers,
        "commodity_best_buyers":           commodity_best_buyers,
        "top_cities_by_profit":            city_summary[:10],
        "cities_by_lucrative_commodities": sorted(city_summary,
                                                   key=lambda x: x["num_lucrative"],
                                                   reverse=True)[:10],
    }

# ─────────────────────────────────────────────────────────────────────────────
# COLOR REGISTRY
# ─────────────────────────────────────────────────────────────────────────────

import hashlib
_CITY_COLOR_MAP:      dict[str, PatternFill] = {}
_COMMODITY_COLOR_MAP: dict[str, PatternFill] = {}
_COLOR_MAPS_FILE = "color_maps.json"

def _hex_from_name(name: str) -> str:
    return hashlib.md5(name.encode()).hexdigest()[:6].upper()

def _get_fill(name: str, registry: dict) -> PatternFill:
    if name not in registry:
        c = _hex_from_name(name)
        registry[name] = PatternFill(start_color=c, end_color=c, fill_type="solid")
    return registry[name]

def get_city_fill(city: str) -> PatternFill:      return _get_fill(city,      _CITY_COLOR_MAP)
def get_commodity_fill(c: str) -> PatternFill:    return _get_fill(c,         _COMMODITY_COLOR_MAP)

def save_color_maps():
    data = {"cities":      {k: v.start_color.rgb for k, v in _CITY_COLOR_MAP.items()},
            "commodities": {k: v.start_color.rgb for k, v in _COMMODITY_COLOR_MAP.items()}}
    with open(_COLOR_MAPS_FILE, "w") as fh:
        json.dump(data, fh)

def load_color_maps():
    try:
        with open(_COLOR_MAPS_FILE) as fh:
            data = json.load(fh)
        for k, v in data.get("cities",      {}).items():
            _CITY_COLOR_MAP[k]      = PatternFill(start_color=v, end_color=v, fill_type="solid")
        for k, v in data.get("commodities", {}).items():
            _COMMODITY_COLOR_MAP[k] = PatternFill(start_color=v, end_color=v, fill_type="solid")
    except (FileNotFoundError, json.JSONDecodeError):
        pass

# ─────────────────────────────────────────────────────────────────────────────
# LAYER 4 — EXCEL STYLE HELPERS
# ─────────────────────────────────────────────────────────────────────────────

def _contrast(hex_color: str) -> str:
    hx = hex_color.strip().lstrip("#").ljust(6, "0")[:6]
    try:
        r, g, b = int(hx[0:2], 16), int(hx[2:4], 16), int(hx[4:6], 16)
    except ValueError:
        return "000000"
    return "000000" if (r*299 + g*587 + b*114)/1000 > 160 else "FFFFFF"

def _thin_border():
    s = Side(style="thin")
    return Border(left=s, right=s, top=s, bottom=s)

def _style_header_row(cells):
    for cell in cells:
        cell.font      = Font(bold=True)
        cell.fill      = PatternFill(start_color="D9D9D9", end_color="D9D9D9", fill_type="solid")
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border    = _thin_border()

def _style_section_title(cells):
    for cell in cells:
        cell.font      = Font(bold=True, size=14)
        cell.fill      = PatternFill(start_color="D3D3D3", end_color="D3D3D3", fill_type="solid")
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border    = _thin_border()

def _style_subsection_title(cells, color="E6E6FA"):
    for cell in cells:
        cell.font      = Font(bold=True, size=12)
        cell.fill      = PatternFill(start_color=color, end_color=color, fill_type="solid")
        cell.alignment = Alignment(horizontal="left", vertical="center")
        cell.border    = _thin_border()

def _style_commodity_separator(cells, color):
    thick = Side(style="thick")
    for cell in cells:
        cell.fill   = PatternFill(start_color=color, end_color=color, fill_type="solid")
        cell.border = Border(left=Side(style="thin"), right=Side(style="thin"),
                             top=thick, bottom=thick)

def _auto_size_columns(ws, min_width=10, max_width=50):
    from openpyxl.cell.cell import MergedCell
    for col_cells in ws.columns:
        if isinstance(col_cells[0], MergedCell):
            continue
        max_len = max(
            (len(str(c.value)) if c.value is not None and not isinstance(c, MergedCell) else 0)
            for c in col_cells)
        ws.column_dimensions[col_cells[0].column_letter].width = min(max_width, max(min_width, max_len+2))

def _apply_roi_color(cell, roi_pct: float):
    if roi_pct > 100:   fill, fc = "00B050", "FFFFFF"
    elif roi_pct >= 50: fill, fc = "70AD47", "FFFFFF"
    elif roi_pct >= 20: fill, fc = "FFD700", "000000"
    elif roi_pct >= 0:  fill, fc = "FFA500", "FFFFFF"
    else:               fill, fc = "FF0000", "FFFFFF"
    cell.fill = PatternFill(start_color=fill, end_color=fill, fill_type="solid")
    cell.font = Font(color=fc, bold=True)

def sanitize_sheet_name(name: str) -> str:
    return "".join("-" if ch in r'\/?*[]:"' else ch for ch in name)[:31]

# ─────────────────────────────────────────────────────────────────────────────
# LAYER 4 — SHEET WRITERS
# ─────────────────────────────────────────────────────────────────────────────

def _write_cities_sheet(wb, city_snapshots):
    ws = wb.create_sheet("Cities")

    headers = ["City", "Commodity", "Quantity", "Reserve", "Sell Price (You Pay)", "Buy Price (City Pays)", "Max"]
    ws.append(headers)
    _style_header_row(ws[1])

    for snap in city_snapshots:
        city_name = snap.city_name
        city_dict = {c.commodity: c for c in snap.commodities}

        for commodity in COMMODITY_ORDER:
            if commodity not in city_dict:
                continue

            row = city_dict[commodity]

            # Formateamos los precios para añadir (Locked) solo en la vista de Excel
            display_sell = f"{row.sell_price} (Locked)" if row.sell_locked and row.sell_price else row.sell_price
            display_buy = f"{row.buy_price} (Locked)" if row.buy_locked and row.buy_price else row.buy_price

            ws.append([
                city_name,
                commodity,
                row.quantity_mt,
                row.reserve_mt,
                display_sell,
                display_buy,
                row.maximum_mt,
            ])

    _auto_size_columns(ws)


def _write_opportunities_sheet(ws, opportunities: list[dict],
                                is_rental: bool, rental_cost_per_day: Optional[int],
                                ship_capacity: int):
    """
    Trade prices are labeled from the market's perspective to match the catalog.
    """
    cols = [
        "Grade", "Commodity",
        "Source City", "Source Sell Price (CR/MT)",
        "Destination City", "Destination Buy Price (CR/MT)",
        "Profit/MT (CR)",
        "Src Stock (MT)", "Dst Capacity (MT)",
        "Dst Credit Balance (CR)",
        "MT Loaded", "Trip Cost (CR)", "Trip Profit (CR)", "Trip ROI (%)",
        "Travel Time (min)",
    ]
    if is_rental and rental_cost_per_day is not None:
        cols += ["Rental Cost (CR)", "Covers Rental?"]

    ws.append(cols)
    _style_header_row(ws[1])

    green_fill = PatternFill(start_color="00B050", end_color="00B050", fill_type="solid")
    red_fill   = PatternFill(start_color="FF0000", end_color="FF0000", fill_type="solid")
    roi_col    = cols.index("Trip ROI (%)") + 1

    for op in opportunities:
        grade = op.get("grade", "D")
        row   = [
            grade,
            op["commodity"],
            op["source"],
            op["source_selling"],      # You BUY at this price
            op["destination"],
            op["destination_buying"],  # Destination PAYS you this
            op["profit_per_mt"],
            op["source_available"],
            op["destination_capacity"],
            op.get("destination_credit_balance"),
            op.get("_qty_trip", 0),
            op.get("_cost_trip", 0),
            op.get("_profit_trip", 0),
            round(op.get("_roi", 0), 2),
            op["travel_time"],
        ]
        if is_rental and rental_cost_per_day is not None:
            covers = op.get("_profit_trip", 0) >= rental_cost_per_day
            row += [rental_cost_per_day, "Yes" if covers else "No"]

        ws.append(row)
        cur = ws.max_row

        # Grade cell
        gs = GRADE_STYLES[grade]
        gc = ws.cell(row=cur, column=1)
        gc.fill = PatternFill(start_color=gs["fill"], end_color=gs["fill"], fill_type="solid")
        gc.font = Font(color=gs["font"], bold=True)
        gc.alignment = Alignment(horizontal="center")

        # Commodity
        cf = get_commodity_fill(op["commodity"])
        cc = ws.cell(row=cur, column=2)
        cc.fill = cf
        cc.font = Font(color=_contrast(cf.start_color.rgb), bold=True)

        # Source city
        sf = get_city_fill(op["source"])
        sc = ws.cell(row=cur, column=3)
        sc.fill = sf
        sc.font = Font(color=_contrast(sf.start_color.rgb), bold=True)

        # Destination city
        df = get_city_fill(op["destination"])
        dc = ws.cell(row=cur, column=5)
        dc.fill = df
        dc.font = Font(color=_contrast(df.start_color.rgb), bold=True)

        _apply_roi_color(ws.cell(row=cur, column=roi_col), op.get("_roi", 0))

        if is_rental and rental_cost_per_day is not None:
            rc = ws.cell(row=cur, column=len(cols))
            rc.fill = green_fill if rc.value == "Yes" else red_fill
            rc.font = Font(color="FFFFFF", bold=True)

    ws.freeze_panes = "B2"
    _auto_size_columns(ws)


def _write_trade_routes_sheet(ws, routes: list, origin: str):
    alt_fill = PatternFill(start_color="F0F0F0", end_color="F0F0F0", fill_type="solid")
    if not routes:
        ws.append(["No profitable routes found from", origin])
        return
    for rank, route in enumerate(routes, 1):
        time_label = (
            f"{route['total_time']} min" if route["total_time"] is not None else "Unknown time"
        )
        efficiency_label = (
            f"{route['cr_per_hour']:,.0f} CR/h"
            if route["cr_per_hour"] is not None
            else "Unknown efficiency"
        )
        summary = (f"Route #{rank}  |  {' → '.join(route['stops'])}  |  "
                   f"Profit: {route['total_profit']:,.0f} CR  |  ROI: {route['roi']:.1f}%  |  "
                   f"Time: {time_label}  |  Efficiency: {efficiency_label}")
        ws.append([summary])
        r = ws.max_row
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=12)
        c = ws.cell(row=r, column=1)
        c.font      = Font(bold=True, size=12, color="FFFFFF")
        c.fill      = get_city_fill(origin)
        c.alignment = Alignment(horizontal="left", vertical="center")
        ws.append([
            "Hop", "From", "To", "Commodity", "Source Sell Price (CR/MT)",
            "Destination Buy Price (CR/MT)", "Profit/MT", "MT", "Leg Cost (CR)",
            "Leg Profit (CR)", "Flight (min)", "Leg ROI (%)",
        ])
        _style_header_row(ws[ws.max_row])
        for hop_i, leg in enumerate(route["legs"], 1):
            ws.append([hop_i, leg["src"], leg["dst"], leg["commodity"],
                       leg["buy_price"], leg["sell_price"], leg["profit_per_mt"],
                       leg["qty"], leg["cost"], leg["profit"], leg["flight_min"], round(leg["roi"], 2)])
            cur = ws.max_row
            for col, city_key in ((2, leg["src"]), (3, leg["dst"])):
                fill = get_city_fill(city_key)
                cell = ws.cell(row=cur, column=col)
                cell.fill = fill
                cell.font = Font(color=_contrast(fill.start_color.rgb), bold=True)
            _apply_roi_color(ws.cell(row=cur, column=12), leg["roi"])
            if hop_i % 2 == 0:
                for col in (1, 4, 5, 6, 7, 8, 9, 10, 11):
                    ws.cell(row=cur, column=col).fill = alt_fill
        ws.append(["", "", "", "TOTAL", "", "", "", "",
                   route["total_cost"], route["total_profit"], route["total_time"], round(route["roi"], 2)])
        tot = ws.max_row
        for col in range(1, 13):
            ws.cell(row=tot, column=col).font = Font(bold=True)
            ws.cell(row=tot, column=col).fill = PatternFill(start_color="D9D9D9", end_color="D9D9D9", fill_type="solid")
        _apply_roi_color(ws.cell(row=tot, column=12), route["roi"])
        ws.append([])
    ws.freeze_panes = "A2"
    _auto_size_columns(ws)


def _write_macro_sheet(wb, macro_data: dict):
    alt2 = PatternFill(start_color="F0F0F0", end_color="F0F0F0", fill_type="solid")
    ws   = wb.create_sheet("MACRO")

    def _section(title):
        ws.append([title])
        _style_section_title(ws[ws.max_row])

    _section("SUMMARY BY CITY")
    ws.append(["City", "Total Potential Profit (CR)", "Num Commodities", "Num Lucrative"])
    _style_header_row(ws[ws.max_row])
    for i, item in enumerate(macro_data["city_summary"], start=ws.max_row+1):
        ws.append([item["city"], item["total_profit"], item["num_commodities"], item["num_lucrative"]])
        if i % 2 == 0:
            for cell in ws[i]: cell.fill = alt2

    ws.append([])
    _section("TOP 10 CITIES BY TOTAL PROFIT")
    ws.append(["City", "Total Profit (CR)", "Num Lucrative"])
    _style_header_row(ws[ws.max_row])
    for i, item in enumerate(macro_data["top_cities_by_profit"], start=ws.max_row+1):
        ws.append([item["city"], item["total_profit"], item["num_lucrative"]])
        if i % 2 == 0:
            for cell in ws[i]: cell.fill = alt2

    ws.append([])
    _section("TOP 10 CITIES BY LUCRATIVE COMMODITIES")
    ws.append(["City", "Num Lucrative", "Total Profit (CR)"])
    _style_header_row(ws[ws.max_row])
    for i, item in enumerate(macro_data["cities_by_lucrative_commodities"], start=ws.max_row+1):
        ws.append([item["city"], item["num_lucrative"], item["total_profit"]])
        if i % 2 == 0:
            for cell in ws[i]: cell.fill = alt2

    ws.append([])
    _section("BEST SELLERS AND BUYERS BY COMMODITY")
    for commodity in COMMODITY_CATEGORIES:
        color_fill = get_commodity_fill(commodity)
        color = color_fill.start_color.rgb if color_fill.start_color else "E6E6FA"
        ws.append([])
        ws.append([f"--- {commodity.upper()} ---"])
        _style_commodity_separator(ws[ws.max_row], color)
        for section_label, key in (
            ("Best Sellers (lowest price — where to buy)",  "commodity_best_sellers"),
            ("Best Buyers  (highest price — where to sell)", "commodity_best_buyers"),
        ):
            ws.append([])
            ws.append([f"{commodity} — {section_label}"])
            _style_subsection_title(ws[ws.max_row], color)
            ws.append(["City",
                       "Selling Price (CR/MT)" if "Seller" in section_label else "Buying Price (CR/MT)",
                       "Capacity (MT)"])
            _style_header_row(ws[ws.max_row])
            for i, entry in enumerate(macro_data[key].get(commodity, []), start=ws.max_row+1):
                ws.append([entry["city"], entry["price"], entry["capacity"]])
                if i % 2 == 0:
                    for cell in ws[i]: cell.fill = alt2

    _auto_size_columns(ws)


def _write_source_sheet(wb, title, headers, rows):
    ws = wb.create_sheet(title)
    ws.append(headers)
    _style_header_row(ws[1])
    for row in rows:
        ws.append(row)
    _auto_size_columns(ws)


# ─────────────────────────────────────────────────────────────────────────────
# LAYER 4 — MAIN SAVE FUNCTION
# ─────────────────────────────────────────────────────────────────────────────

def save_to_excel(
    city_snapshots:      list[CitySnapshot],
    opportunities:       list[dict],
    catalog:             dict,
    selected_ship:       str,
    ship_capacity:       int,
    output_file:         str,
    is_rental:           bool,
    rental_cost_per_day: Optional[int],
    origin:              str,
    budget:              Optional[int],
    containers_used:     Optional[int],
    mode:                str,
    trade_route_params:  Optional[dict],
    market_rows:         Optional[list[dict]] = None,
    deois_contracts:     Optional[list[dict]] = None,
    portal_contracts:    Optional[list[dict]] = None,
):
    wb = openpyxl.Workbook()
    wb.remove(wb.active)

    # ── Config ────────────────────────────────────────────────────────────────
    ws_cfg = wb.create_sheet("Config")
    ws_cfg.append(["Parameter", "Value"])
    _style_header_row(ws_cfg[1])
    ship_data, ship_cat = None, ""
    for cat, ships in SHIPS.items():
        if selected_ship in ships:
            ship_data, ship_cat = ships[selected_ship], cat
            break
    max_c   = ship_data["max_containers"] if ship_data else 0
    c_used  = containers_used if containers_used is not None else max_c
    c_mt    = ship_data["container_mt"] if ship_data else 17
    cargo_b = ship_data["cargo_base"] if ship_data else 0
    cargo_base_unknown = cargo_b in ("", None)
    cargo_b_display = "Not specified" if cargo_base_unknown else cargo_b
    total_capacity_display = (
        f"At least {ship_capacity} MT from ARJs; built-in cargo unspecified"
        if cargo_base_unknown
        else f"{cargo_b} + {c_used} x {c_mt} = {ship_capacity}"
    )
    config_rows = [
        ("Ship",                  selected_ship),
        ("Category",              ship_cat),
        ("Base cargo (fixed MT)", cargo_b_display),
        ("Containers carried",    f"{c_used} / {max_c} max"),
        ("MT per container",      c_mt),
        ("Total Capacity (MT)",   total_capacity_display),
        ("Origin",                origin),
        ("OS",                    platform.system()),
        ("Status",                "Rented" if is_rental else "Purchased"),
    ]
    if is_rental and rental_cost_per_day is not None:
        config_rows += [
            ("Rental cost/day",                f"{rental_cost_per_day} CR/day (14 h)"),
            ("Min profit/day to cover rental", f"{rental_cost_per_day} CR"),
            ("Min profit/hour",                f"{rental_cost_per_day/14:.2f} CR/h"),
        ]
    if budget is not None:
        config_rows.append(("Initial Budget", f"{budget} CR"))
    if trade_route_params:
        config_rows += [
            ("Mode",               "Trade Route"),
            ("Max hops",           trade_route_params.get("max_hops", 5)),
            ("Allowed commodities", ", ".join(trade_route_params.get("allowed_commodities", ["ALL"]))),
        ]
    for row in config_rows:
        ws_cfg.append(list(row))
    _auto_size_columns(ws_cfg)

    # ── Cities ────────────────────────────────────────────────────────────────
    if city_snapshots:
        _write_cities_sheet(wb, city_snapshots)

    if market_rows is not None:
        _write_source_sheet(
            wb,
            "Market Board",
            ["Scope", "Commodity", "Index (CR/MT)", "Change", "Open Interest (MT)",
             "Settlement (CR)", "Unrealized (CR)"],
            [
                [
                    row["scope"], row["commodity"], row["value_cr_per_mt"],
                    row["change"], row["open_interest_mt"], row["settlement_cr"],
                    row["unrealized_cr"],
                ]
                for row in market_rows
            ],
        )

    if deois_contracts is not None:
        _write_source_sheet(
            wb,
            "Deois Contracts",
            ["Contract", "APN", "Distance (km)", "Commodity", "Quantity (MT)",
             "Profit Each (CR)", "ATM"],
            [
                [
                    row["name"], row["apn"], row["distance_km"], row["commodity"],
                    row["quantity_mt"], row["profit_each_cr"], row["atm"],
                ]
                for row in deois_contracts
            ],
        )

    if portal_contracts is not None:
        _write_source_sheet(
            wb,
            "Portal Contracts",
            ["ID", "Created", "Contract", "Destination", "APN", "Units Required",
             "Limit per Contract", "Reward per Unit (CR)", "Taxable Reward (CR)",
             "Paid on Completion", "Time to Finish (days)"],
            [
                [
                    row["id"], row["created"], row["type"], row["destination"],
                    row["apn"], row["units_required"], row["limit_per_contract"],
                    row["reward_per_unit_cr"], row["taxable_reward_per_unit_cr"],
                    row["pay_on_completion"], row["time_to_finish_days"],
                ]
                for row in portal_contracts
            ],
        )

    # ── Global Opportunities (all cities) ─────────────────────────────────────
    if opportunities:
        ws_op = wb.create_sheet("Opportunities")
        _write_opportunities_sheet(ws_op, opportunities, is_rental, rental_cost_per_day, ship_capacity)
        _write_source_sheet(
            wb,
            "Top 10 Deals",
            [
                "Rank", "Commodity", "Source", "Buy Price (CR/MT)",
                "Destination", "Sell Price (CR/MT)", "Profit (CR/MT)",
                "Quantity (MT)", "Destination CR Balance",
                "Trip Profit (CR)", "ROI (%)",
                "Travel Time (min)",
            ],
            [
                [
                    rank,
                    opportunity["commodity"],
                    opportunity["source"],
                    opportunity["source_selling"],
                    opportunity["destination"],
                    opportunity["destination_buying"],
                    opportunity["profit_per_mt"],
                    opportunity.get("_qty_trip", 0),
                    opportunity.get("destination_credit_balance"),
                    opportunity.get("_profit_trip", 0),
                    round(opportunity.get("_roi", 0), 2),
                    opportunity["travel_time"],
                ]
                for rank, opportunity in enumerate(opportunities[:10], 1)
            ],
        )

        # City-mode filtered sub-sheet
        if mode == "city" and origin:
            city_opps = [o for o in opportunities if o["source"] == origin]
            if city_opps:
                ws_city = wb.create_sheet(sanitize_sheet_name(f"From {origin}"))
                _write_opportunities_sheet(ws_city, city_opps, is_rental,
                                           rental_cost_per_day, ship_capacity)

    # ── Trade Routes ──────────────────────────────────────────────────────────
    if mode == "route" and trade_route_params:
        allowed  = trade_route_params.get("allowed_commodities", COMMODITY_CATEGORIES)
        max_hops = trade_route_params.get("max_hops", 3)
        print(f"\n  Computing trade routes from {origin} (max {max_hops} hops)…")
        routes = compute_trade_routes(catalog, origin, allowed, ship_capacity, budget, max_hops, top_n=20)
        ws_routes = wb.create_sheet(sanitize_sheet_name(f"Trade Routes {origin}"))
        _write_trade_routes_sheet(ws_routes, routes, origin)
        print(f"  Found {len(routes)} profitable routes.")
        if routes:
            best = routes[0]
            print(f"  Best: {' → '.join(best['stops'])} | "
                  f"Profit: {best['total_profit']:,.0f} CR | ROI: {best['roi']:.1f}%")

    # ── MACRO ─────────────────────────────────────────────────────────────────
    macro_data = calculate_macro_data(catalog, opportunities or [])
    _write_macro_sheet(wb, macro_data)

    # ── Save ──────────────────────────────────────────────────────────────────
    save_color_maps()
    try:
        wb.save(output_file)
        print(f"\n✔  Saved: {output_file}")
        print(f"   Ship: {selected_ship} | Capacity: {ship_capacity} MT | Origin: {origin}")
        saved_path = output_file
    except PermissionError:
        ts = int(time.time())
        base, ext = os.path.splitext(output_file)
        alt_path  = f"{base}_{ts}{ext}"
        wb.save(alt_path)
        print(f"⚠  '{output_file}' was in use — saved as '{alt_path}'")
        saved_path = alt_path
    return saved_path

# ─────────────────────────────────────────────────────────────────────────────
# PROMPT HELPERS
# ─────────────────────────────────────────────────────────────────────────────

def _prompt_city(prompt_text: str) -> str:
    print(f"\n{prompt_text}")
    for i, city in enumerate(CITY_LIST, 1):
        print(f"  {i:>2}. {city}")
    while True:
        try:
            choice = int(input("City number: ").strip())
            if 1 <= choice <= len(CITY_LIST):
                return CITY_LIST[choice - 1]
        except ValueError:
            pass
        print(f"  Enter a number between 1 and {len(CITY_LIST)}.")


def _prompt_commodities() -> list:
    print("\n  Select commodities to trade (comma-separated numbers, or 0 for all):")
    print("   0. ALL commodities")
    for i, cat in enumerate(COMMODITY_CATEGORIES, 1):
        print(f"  {i:>2}. {cat}")
    while True:
        raw = input("  Choice: ").strip()
        if raw == "0":
            return list(COMMODITY_CATEGORIES)
        try:
            indices  = [int(p) for p in raw.split(",") if p.strip()]
            selected = [COMMODITY_CATEGORIES[i-1] for i in indices
                        if 1 <= i <= len(COMMODITY_CATEGORIES)]
            if selected:
                print(f"  Selected: {', '.join(selected)}")
                return selected
        except (ValueError, IndexError):
            pass
        print("  Enter valid comma-separated numbers or 0.")


def _prompt_max_hops() -> int:
    print("\n  Max intermediate stops? (2–5)")
    while True:
        try:
            n = int(input("  Max stops (2-5): ").strip())
            if 2 <= n <= 5:
                return n
        except ValueError:
            pass
        print("  Enter a number between 2 and 5.")

# ─────────────────────────────────────────────────────────────────────────────
# CALIBRATION TOOL
# ─────────────────────────────────────────────────────────────────────────────

def main(selected_ship=None, output_file="final_trade.xlsx",
         budget=None, containers_used=None, origin=None, mode="regular",
         rental_status=None, rental_cost_per_day=None, commodities=None,
         max_hops=None, interactive=True, include_online_sources=False,
         pdf_output="TVI_Output/The_Vieneo_Index.pdf", catalog_dir="data",
         pages_data_path="docs/data/market-data.json"):

    print("\n====================================")
    print("  RISE TVP — ship configuration")
    print(f"  OS: {platform.system()}")
    print("====================================")

    if not include_online_sources:
        raise ValueError("This utility now requires public API data; run with --auto.")

    print("\nFetching public Market, Deois, and Portal data...")
    online_data = online_sources.fetch_public_sources()
    ship_models = {
        ship_name: model
        for ship_group in SHIPS.values()
        for ship_name, model in ship_group.items()
    }

    ship_data = None
    category = None
    if selected_ship:
        for ship_category, ships in SHIPS.items():
            if selected_ship in ships:
                category = ship_category
                ship_data = ships[selected_ship]
                break
        if ship_data is None:
            raise ValueError(f"Unknown ship: {selected_ship}")
    else:
        if not interactive:
            raise ValueError("--ship is required in non-interactive mode.")
        categories = list(SHIPS)
        print("\nCategory:")
        for index, ship_category in enumerate(categories, 1):
            print(f"  {index}. {ship_category}")
        while True:
            try:
                choice = int(input("Category number: ").strip())
                if 1 <= choice <= len(categories):
                    category = categories[choice - 1]
                    break
            except ValueError:
                pass
            print(f"  Enter 1 or {len(categories)}.")

        ships = SHIPS[category]
        ship_list = list(ships.keys())
        print(f"\nAvailable ships in {category}:")
        for i, ship_name in enumerate(ship_list, 1):
            ship = ships[ship_name]
            base_cargo = ship["cargo_base"]
            known_capacity = (
                (base_cargo or 0)
                + ship["max_containers"] * ship["container_mt"]
            )
            if base_cargo in ("", None):
                capacity_label = (
                    f"built-in cargo unspecified; at least {known_capacity} MT "
                    "from ARJs"
                )
            else:
                capacity_label = (
                    f"{base_cargo} + {ship['max_containers']}×"
                    f"{ship['container_mt']} MT (max {known_capacity} MT)"
                )
            print(f"  {i}. {ship_name}  —  {capacity_label}")
        while True:
            try:
                choice = int(input("Model number: ").strip())
                if 1 <= choice <= len(ship_list):
                    selected_ship = ship_list[choice - 1]
                    ship_data = ships[selected_ship]
                    break
            except ValueError:
                pass
            print(f"  Enter 1–{len(ship_list)}.")

    max_c     = ship_data["max_containers"]

    # 3. Containers
    if containers_used is None:
        if max_c == 0:
            containers_used = 0
        elif not interactive:
            raise ValueError(f"--containers is required for {selected_ship}.")
        else:
            print(f"\n  {selected_ship} supports up to {max_c} container(s) × {ship_data['container_mt']} MT each.")
            while True:
                try:
                    n = int(input(f"  Containers today (0–{max_c}): ").strip())
                    if 0 <= n <= max_c:
                        containers_used = n; break
                except ValueError:
                    pass
                print(f"  Enter 0–{max_c}.")
    if not isinstance(containers_used, int) or not 0 <= containers_used <= max_c:
        raise ValueError(f"Container count must be between 0 and {max_c} for {selected_ship}.")

    base_cargo = ship_data["cargo_base"]
    ship_capacity = (
        (base_cargo or 0) + containers_used * ship_data["container_mt"]
    )
    if base_cargo in ("", None):
        print(
            f"  Known capacity: at least {ship_capacity} MT from ARJs; "
            "built-in cargo capacity is unspecified and excluded."
        )
    else:
        print(
            f"  Capacity: {base_cargo} + {containers_used}×"
            f"{ship_data['container_mt']} = {ship_capacity} MT"
        )

    # 4. Rental
    if rental_status is None:
        if interactive:
            print("\n  Rented (A) or Purchased (C)?")
            while True:
                choice = input("  Choice: ").strip().upper()
                if choice in ("A", "C"):
                    rental_status = "rented" if choice == "A" else "purchased"
                    break
                print("  Enter A or C.")
        else:
            rental_status = "purchased"
    if rental_status not in ("purchased", "rented"):
        raise ValueError("Rental status must be 'purchased' or 'rented'.")
    is_rental = rental_status == "rented"
    ship_rental_cost = rental_cost_per_day
    if ship_rental_cost is None:
        ship_rental_cost = ship_data.get("rental_cost_per_day")
    if is_rental and ship_rental_cost is None:
        if not interactive:
            raise ValueError("--rental-cost-per-day is required for a rented ship.")
        while True:
            try:
                ship_rental_cost = int(input("  Rental cost per day (CR): ").strip())
                if ship_rental_cost >= 0:
                    break
            except ValueError:
                pass
            print("  Enter a non-negative number.")
    if ship_rental_cost is not None and ship_rental_cost < 0:
        raise ValueError("Rental cost must be non-negative.")

    # 5. Origin
    if origin is None:
        if interactive:
            origin = _prompt_city("SELECT ORIGIN CITY:")
        elif mode in ("city", "route"):
            raise ValueError("--origin is required for city and route modes.")
        else:
            origin = "Unspecified"

    # 6. Budget
    if budget is None and interactive:
        b_input = input("\n  Initial budget CR (Enter to skip): ").strip()
        if b_input:
            try:
                budget = int(b_input)
            except ValueError:
                print("  Invalid — skipped.")
    if budget is not None and budget < 0:
        raise ValueError("Budget must be non-negative.")
    if budget is not None:
        print(f"  Budget: {budget:,} CR")

    # 7. Trade Route extra prompts
    trade_route_params = None
    if mode == "route":
        if commodities is None:
            commodities = _prompt_commodities() if interactive else list(COMMODITY_CATEGORIES)
        if not commodities:
            raise ValueError("At least one commodity must be selected.")
        unknown_commodities = set(commodities) - set(COMMODITY_CATEGORIES)
        if unknown_commodities:
            raise ValueError(f"Unknown commodities: {', '.join(sorted(unknown_commodities))}")
        if max_hops is None:
            max_hops = _prompt_max_hops() if interactive else 3
        if not 2 <= max_hops <= 5:
            raise ValueError("Maximum route stops must be between 2 and 5.")
        trade_route_params = {
            "allowed_commodities": commodities,
            "max_hops": max_hops,
        }

    # ── Process images ────────────────────────────────────────────────────────
    load_color_maps()

    city_snapshots_dict = {}
    for market in online_data["portal_markets"]:
        rows = [
            CommodityRow(
                commodity=row["commodity"],
                quantity_mt=row["quantity_mt"],
                reserve_mt=row["reserve_mt"],
                sell_price=row["sell_price"],
                buy_price=row["buy_price"],
                maximum_mt=row["maximum_mt"],
            )
            for row in market["commodities"]
        ]
        city_snapshots_dict[market["city_name"]] = CitySnapshot(
            city_name=market["city_name"],
            commodities=rows,
            credit_balance=market.get("credit_balance"),
        )

    deois_snapshot = CitySnapshot(
        city_name="Deois",
        commodities=[
            CommodityRow(
                commodity=row["commodity"],
                quantity_mt=row["on_hand_mt"],
                reserve_mt=max(row["on_hand_mt"] - row["selling_mt"], 0),
                sell_price=row["sell_price"],
                buy_price=row["buy_price"],
                maximum_mt=row["on_hand_mt"] + row["buying_mt"],
            )
            for row in online_data["deois_commodities"]
        ],
    )
    city_snapshots_dict["Deois"] = deois_snapshot
    city_snapshots = list(city_snapshots_dict.values())
    if not city_snapshots:
        raise ValueError("No live market data was returned by the public sources.")

    catalog_status = catalog_exports.export_public_catalog(
        online_data,
        ship_models=ship_models,
        catalog_dir=catalog_dir,
        pages_data_path=pages_data_path,
        flight_schedules=DOCUMENTED_FLIGHT_TIMES,
    )
    portal_contracts = online_data["portal_contracts"]
    portal_contract_count = (
        "unavailable" if portal_contracts is None else len(portal_contracts)
    )
    print(
        f"  Portal markets: {len(online_data['portal_markets'])} | "
        f"Market board rows: {len(online_data['market_rows'])} | "
        f"Portal contracts: {portal_contract_count}"
    )
    print(
        f"  Map boundaries: {catalog_status['settlement_count']} | "
        f"Pages snapshot: {catalog_status['pages_snapshot']}"
    )

    catalog = build_trade_catalog(city_snapshots)

    # ── Layer 3: global opportunities + grading ───────────────────────────────
    raw_opps    = find_trade_opportunities(catalog, ship_capacity, budget)
    graded_opps = assign_grades(
        raw_opps, 
        ship_capacity=ship_capacity, 
        budget=budget,
        is_rental=is_rental, 
        rental_cost_per_day=ship_rental_cost
    )
    graded_opps.sort(key=lambda x: x.get("_profit_trip", 0), reverse=True)

    print(f"\n{'='*60}")
    print(f"   Total opportunities found: {len(graded_opps)}")
    if origin:
        from_origin = sum(1 for o in graded_opps if o["source"] == origin)
        print(f"   From {origin}: {from_origin}")
    print(f"{'='*60}")

    # ── Layer 4: export ───────────────────────────────────────────────────────
    saved_workbook = save_to_excel(
        city_snapshots      = city_snapshots,
        opportunities       = graded_opps,
        catalog             = catalog,
        selected_ship       = selected_ship,
        ship_capacity       = ship_capacity,
        output_file         = output_file,
        is_rental           = is_rental,
        rental_cost_per_day = ship_rental_cost,
        origin              = origin,
        budget              = budget,
        containers_used     = containers_used,
        mode                = mode,
        trade_route_params  = trade_route_params,
        market_rows         = online_data["market_rows"] if online_data else None,
        deois_contracts     = online_data["deois_contracts"] if online_data else None,
        portal_contracts    = online_data["portal_contracts"] if online_data else None,
    )
    if include_online_sources:
        from generate_news_pdf import build_news_from_workbook

        build_news_from_workbook(
            workbook_path=saved_workbook,
            output_file=pdf_output,
        )
        print(f"  ✔ Saved newspaper PDF: {pdf_output}")


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.DEBUG,
        format="%(asctime)s [%(levelname)s] %(message)s",
        handlers=[
            logging.FileHandler("debug_log.txt", mode="w", encoding="utf-8"),
            logging.StreamHandler(sys.stdout),
        ],
    )
    parser = argparse.ArgumentParser(description="Rise TVP Trade Route Optimizer")
    parser.add_argument("--ship",       default=None,               help="Ship name")
    parser.add_argument("--output",     default="final_trade.xlsx", help="Output Excel file")
    parser.add_argument("--auto", action="store_true",
                        help="Fetch public web data, then create the workbook and newspaper PDF")
    parser.add_argument("--pdf-output", default="TVI_Output/The_Vieneo_Index.pdf",
                        help="Newspaper PDF path used with --auto")
    parser.add_argument("--catalog-dir", default="data",
                        help="Directory for CSV source catalog files used with --auto")
    parser.add_argument("--pages-data", default="docs/data/market-data.json",
                        help="JSON snapshot path for the static web app used with --auto")
    parser.add_argument("--budget",     default=None, type=int,     help="Initial budget in CR")
    parser.add_argument("--containers", default=None, type=int,     help="Number of cargo containers")
    parser.add_argument("--origin",     default=None,               help="Origin city")
    parser.add_argument("--status", choices=["purchased", "rented"], default=None,
                        help="Whether the selected ship is rented or purchased")
    parser.add_argument("--rental-cost-per-day", default=None, type=int,
                        help="Ship rental cost per in-game day, in CR")
    parser.add_argument("--commodities", default=None,
                        help="Comma-separated commodity names for route mode")
    parser.add_argument("--max-hops", default=None, type=int,
                        help="Maximum intermediate stops in route mode (2-5)")
    parser.add_argument("--non-interactive", action="store_true",
                        help="Disable prompts; provide required configuration arguments")
    parser.add_argument("--mode",       default="regular",
                        choices=["regular", "city", "route"],       help="Analysis mode")

    args = parser.parse_args()

    # Modo normal
    try:
        logger.info("--- Iniciando optimizador Rise TVP (Versión Mejorada) ---")
        
        main(
            selected_ship=args.ship, 
            output_file=args.output,
            budget=args.budget, 
            containers_used=args.containers,
            origin=args.origin, 
            mode=args.mode,
            rental_status=args.status,
            rental_cost_per_day=args.rental_cost_per_day,
            commodities=([item.strip() for item in args.commodities.split(",") if item.strip()]
                         if args.commodities is not None else None),
            max_hops=args.max_hops,
            interactive=not args.non_interactive,
            include_online_sources=args.auto,
            pdf_output=args.pdf_output,
            catalog_dir=args.catalog_dir,
            pages_data_path=args.pages_data,
        )
        
        logger.info("--- Proceso finalizado con éxito ---")

    except Exception as e:
        logger.error(f"FALLO CRÍTICO EN EL SCRIPT: {str(e)}", exc_info=True)
        print("\n" + "="*50)
        print(" SE HA DETECTADO UN ERROR. REVISA 'debug_log.txt'")
        print("="*50)
        if args.non_interactive:
            sys.exit(1)
        input("\nPresiona Enter para cerrar...")