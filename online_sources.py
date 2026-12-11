import json
import math
import re
import time
import warnings
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


REQUEST_MAX_ATTEMPTS = 4
RETRYABLE_HTTP_CODES = {408, 425, 429}

DEOIS_URL = "https://www.deois.com/"
MARKET_URL = "https://market.risetvp.com/"
PORTAL_MAP_URL = (
    "https://vlm.risetvp.com/GeoJson.aspx"
    "?bbox=-90,-180,90,180&zoom=13"
    "&token=00000000-0000-0000-0000-000000000000"
)
PORTAL_MARKET_URL = "https://api.risetvp.com/Get/PlotDataInternal"
PORTAL_CONTRACTS_URL = (
    "https://api.risetvp.com/ContractOfferings/Available"
    "?token=00000000-0000-0000-0000-000000000000"
)
PORTAL_PASSENGER_DEMAND_URL = (
    "https://api.risetvp.com/Command/GetTicketing"
    "?token=00000000-0000-0000-0000-000000000000"
)
PUBLIC_ECONOMY_SNAPSHOT_URL = "https://api.risetvp.com/v1/economy/snapshot"

DEOIS_COMMODITIES = {
    "rare materials": "Rare/Precious",
    "foodstuffs": "Foodstuffs",
    "common materials": "Natural Materials",
    "unrefined fuel ore": "Fuel Ore",
    "consumer goods": "Consumer Goods",
    "fabricated materials": "Fabricated Material",
    "refined fuel": "Refined Fuel",
}

PORTAL_COMMODITY_FIELDS = (
    ("Rare/Precious", "A", "procstorA"),
    ("Foodstuffs", "B", "procstorfood"),
    ("Natural Materials", "C", "procstorC"),
    ("Fuel Ore", "D", "procstorfuelore"),
    ("Consumer Goods", "E", "procstorgoods"),
    ("Fabricated Material", "F", "procstormaterials"),
    ("Refined Fuel", "G", "procstorfuel"),
)
ECONOMY_COMMODITIES = {
    "A": "Rare/Precious",
    "B": "Foodstuffs",
    "C": "Natural Materials",
    "D": "Fuel Ore",
    "E": "Consumer Goods",
    "F": "Fabricated Material",
    "G": "Refined Fuel",
}
ECONOMY_INDEX_REGIONS = {"Vieneo": "Local", "Zygus": "Offworld"}


class _TableParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables = []
        self.table_stack = []
        self.current_cell = None

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "table":
            classes = set(attributes.get("class", "").split())
            table = {"classes": classes, "rows": [], "row": None}
            self.tables.append(table)
            self.table_stack.append(table)
        elif tag == "tr" and self.table_stack:
            self.table_stack[-1]["row"] = []
        elif (
            tag in ("td", "th")
            and self.table_stack
            and self.table_stack[-1].get("row") is not None
        ):
            self.current_cell = []

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.current_cell is not None:
            if self.table_stack:
                row = self.table_stack[-1].get("row")
                if row is not None:
                    row.append(" ".join(" ".join(self.current_cell).split()))
            self.current_cell = None
        elif tag == "tr" and self.table_stack:
            table = self.table_stack[-1]
            row = table.get("row")
            if row is not None:
                table["rows"].append(row)
                table["row"] = None
        elif tag == "table" and self.table_stack:
            self.table_stack.pop()

    def handle_data(self, data):
        if self.current_cell is not None:
            self.current_cell.append(data)


def _table_rows(html, class_name=None):
    parser = _TableParser()
    parser.feed(html)
    rows = []
    for table in parser.tables:
        if class_name is None or class_name in table["classes"]:
            rows.extend(table["rows"])
    return rows


def _number(text, default=None):
    value = str(text).strip() if text is not None else ""
    if not value or value == "-":
        return default
    negative = value.startswith("(") and value.endswith(")")
    match = re.search(r"-?\d[\d,]*(?:\.\d+)?", value)
    if not match:
        return default
    parsed = float(match.group().replace(",", ""))
    if negative:
        parsed = -abs(parsed)
    return int(parsed) if parsed.is_integer() else parsed


def parse_deois_html(html):
    commodities = []
    for cells in _table_rows(html, "commodity-table"):
        if len(cells) < 6:
            continue
        category = DEOIS_COMMODITIES.get(cells[0].casefold())
        if category is None:
            continue
        commodities.append(
            {
                "commodity": category,
                "on_hand_mt": _number(cells[1], 0),
                "buying_mt": _number(cells[2], 0),
                "buy_price": _number(cells[3]),
                "selling_mt": _number(cells[4], 0),
                "sell_price": _number(cells[5]),
            }
        )
    if not commodities:
        raise ValueError("Deois commodity table was not found or contained no rows.")
    return commodities


def parse_deois_contracts(html):
    contracts = []
    for cells in _table_rows(html, "contract-table"):
        if len(cells) < 7 or cells[0].casefold() == "name":
            continue
        contracts.append(
            {
                "name": cells[0],
                "apn": cells[1],
                "distance_km": _number(cells[2]),
                "commodity": cells[3],
                "quantity_mt": _number(cells[4]),
                "profit_each_cr": _number(cells[5]),
                "atm": cells[6],
            }
        )
    return contracts


def parse_market_html(html):
    local_index = html.casefold().find("local commodities")
    offworld_index = html.casefold().find("offworld commodities")
    if local_index < 0 or offworld_index < 0 or offworld_index <= local_index:
        raise ValueError("Market board sections were not found.")

    sections = (
        ("Local", html[local_index:offworld_index]),
        ("Offworld", html[offworld_index:]),
    )
    rows = []
    for scope, section_html in sections:
        for cells in _table_rows(section_html):
            if len(cells) < 7:
                continue
            commodity = cells[0].casefold()
            if commodity not in DEOIS_COMMODITIES:
                continue
            rows.append(
                {
                    "scope": scope,
                    "commodity": DEOIS_COMMODITIES[commodity],
                    "value_cr_per_mt": _number(cells[1]),
                    "change": cells[3],
                    "open_interest_mt": _number(cells[4]),
                    "settlement_cr": _number(cells[5]),
                    "unrealized_cr": _number(cells[6]),
                }
            )
    if not rows:
        raise ValueError("Market board contained no commodity rows.")
    return rows


def _contract_type(contract):
    if contract.get("loadType") == 10:
        return "prisoners"
    if contract.get("inventoryType") == 1 and contract.get("inventorySubType") == 9:
        return "colony uplink"
    load_type = contract.get("loadType")
    if load_type is not None:
        return f"Load type {load_type}"
    return f"Inventory type {contract.get('inventoryType', 'unknown')}"


def parse_portal_contracts(payload):
    if not isinstance(payload, list):
        raise ValueError("Portal contract response must be a JSON list.")

    contracts = []
    for contract in payload:
        colony = contract.get("ColonyTerritory1") or {}
        contracts.append(
            {
                "id": contract.get("id"),
                "created": contract.get("creationDate"),
                "type": _contract_type(contract),
                "destination": colony.get("Name") or "Unnamed Territory",
                "apn": colony.get("APN"),
                "units_required": contract.get("totalUnitsRequired"),
                "limit_per_contract": contract.get("loadLimitPerContract"),
                "reward_per_unit_cr": _number(contract.get("loadRewardPerUnit")),
                "taxable_reward_per_unit_cr": _number(
                    contract.get("taxableRewardPerUnit")
                ),
                "pay_on_completion": bool(contract.get("payOnCompletion")),
                "time_to_finish_days": contract.get("timeToFinishAfterStartDays"),
            }
        )
    return contracts


def _request_bytes(url, headers=None):
    request_headers = {"User-Agent": "RiseTVP-Marketer/1.0"}
    request_headers.update(headers or {})
    request = Request(url, headers=request_headers)
    for attempt in range(REQUEST_MAX_ATTEMPTS):
        try:
            with urlopen(request, timeout=20) as response:
                return response.read()
        except HTTPError as exc:
            retryable = exc.code in RETRYABLE_HTTP_CODES or exc.code >= 500
            if not retryable or attempt == REQUEST_MAX_ATTEMPTS - 1:
                raise
            retry_after = exc.headers.get("Retry-After") if exc.headers else None
            delay = _retry_after_seconds(retry_after)
            time.sleep(delay if delay is not None else 0.5 * (2**attempt))
        except (URLError, TimeoutError):
            if attempt == REQUEST_MAX_ATTEMPTS - 1:
                raise
            time.sleep(0.5 * (2**attempt))
    raise RuntimeError("Request retry loop ended unexpectedly.")


def _retry_after_seconds(value):
    if not value:
        return None
    try:
        return max(0, float(value))
    except ValueError:
        try:
            retry_at = datetime.strptime(
                value, "%a, %d %b %Y %H:%M:%S GMT"
            ).replace(tzinfo=timezone.utc)
        except ValueError:
            return None
        return max(0, (retry_at - datetime.now(timezone.utc)).total_seconds())


def _request_text(url):
    return _request_bytes(url).decode("utf-8", errors="replace")


def _request_json(url):
    return json.loads(_request_bytes(url).decode("utf-8"))


def _rounded_int(value, field_name):
    if value is None:
        return 0
    try:
        return int(round(float(value)))
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"Portal returned an invalid {field_name} value.") from exc


def fetch_portal_map():
    geojson = _request_json(PORTAL_MAP_URL)
    if not isinstance(geojson, dict) or not isinstance(geojson.get("features"), list):
        raise ValueError("Portal map response is not a GeoJSON feature collection.")

    map_features = []
    boundaries = []
    for feature_index, feature in enumerate(geojson["features"], 1):
        properties = feature.get("properties") or {}
        territory_id = properties.get("id")
        name = properties.get("name")
        feature_type = properties.get("type")
        if not feature_type:
            continue
        map_feature = {
            "feature_index": feature_index,
            "feature_type": feature_type,
            "feature_id": territory_id,
            "name": name or f"Unnamed {feature_type} {feature_index}",
            "territory_id": (
                territory_id
                if feature_type == "boundary"
                and isinstance(territory_id, int)
                and territory_id > 0
                else None
            ),
            "properties": properties,
            "geometry": feature.get("geometry"),
        }
        map_features.append(map_feature)
        if map_feature["territory_id"] is not None and name:
            boundaries.append(
                {
                    "territory_id": territory_id,
                    "name": name,
                    "geometry": feature.get("geometry"),
                }
            )
    if not boundaries:
        raise ValueError("Portal map response contained no settlement boundaries.")
    return map_features, boundaries


def fetch_portal_boundaries():
    return fetch_portal_map()[1]


def _fetch_portal_market_data(boundaries):
    markets = []
    unavailable = []
    names_seen = set()
    for boundary in boundaries:
        territory_id = boundary["territory_id"]
        boundary_name = boundary["name"]
        url = (
            f"{PORTAL_MARKET_URL}?territoryId={territory_id}"
            "&token=00000000-0000-0000-0000-000000000000"
        )
        try:
            response_body = _request_bytes(url)
        except HTTPError as exc:
            if exc.code != 403:
                raise
            error = f"Portal denied market data (HTTP 403) for {boundary_name}."
            unavailable.append(
                {
                    "territory_id": territory_id,
                    "city_name": boundary_name,
                    "error": error,
                }
            )
            warnings.warn(
                f"{error} The settlement will be marked unavailable or its last "
                "successful snapshot preserved as stale.",
                RuntimeWarning,
                stacklevel=2,
            )
            continue
        except (URLError, TimeoutError) as exc:
            raise RuntimeError(
                f"Could not fetch Portal market data for {boundary_name} "
                f"(territory {territory_id})."
            ) from exc
        try:
            payload = json.loads(response_body.decode("utf-8"))
        except json.JSONDecodeError as exc:
            error_text = response_body.decode("utf-8", errors="replace").strip()
            if error_text == "Failure reason not enumerated!":
                unavailable.append(
                    {
                        "territory_id": territory_id,
                        "city_name": boundary_name,
                        "error": error_text,
                    }
                )
                warnings.warn(
                    f"Portal returned no readable market data for {boundary_name} "
                    f"(territory {territory_id}); this settlement was skipped.",
                    RuntimeWarning,
                    stacklevel=2,
                )
                continue
            raise RuntimeError(
                f"Portal returned invalid market data for {boundary_name} "
                f"(territory {territory_id})."
            ) from exc

        packet = payload.get("DataPacket") if isinstance(payload, dict) else None
        if not isinstance(packet, dict):
            raise ValueError(
                f"Portal returned no commodity data for {boundary_name} "
                f"(territory {territory_id})."
            )

        city_name = packet.get("territoryName") or boundary_name
        normalized_name = city_name.casefold()
        if normalized_name in names_seen:
            city_name = f"{city_name} ({territory_id})"
        names_seen.add(normalized_name)
        credit_balance = packet.get("cashbalance")

        commodity_rows = []
        for commodity, suffix, stock_field in PORTAL_COMMODITY_FIELDS:
            stock = packet.get(stock_field)
            commodity_rows.append(
                {
                    "commodity": commodity,
                    "quantity_mt": _rounded_int(stock, stock_field),
                    "reserve_mt": _rounded_int(
                        packet.get(f"min{suffix}"), f"min{suffix}"
                    ),
                    "sell_price": (
                        None
                        if packet.get(f"sell{suffix}") is None
                        else _rounded_int(
                            packet.get(f"sell{suffix}"), f"sell{suffix}"
                        )
                    ),
                    "buy_price": (
                        None
                        if packet.get(f"buy{suffix}") is None
                        else _rounded_int(
                            packet.get(f"buy{suffix}"), f"buy{suffix}"
                        )
                    ),
                    "maximum_mt": _rounded_int(
                        packet.get(f"max{suffix}"), f"max{suffix}"
                    ),
                }
            )
        markets.append(
            {
                "city_name": city_name,
                "territory_id": territory_id,
                "credit_balance": (
                    None
                    if credit_balance is None
                    else _rounded_int(credit_balance, "cashbalance")
                ),
                "commodities": commodity_rows,
            }
        )
    return markets, unavailable


def fetch_portal_markets(boundaries=None):
    if boundaries is None:
        boundaries = fetch_portal_boundaries()
    markets, _ = _fetch_portal_market_data(boundaries)
    return markets


def parse_portal_passenger_demand(payload):
    if not isinstance(payload, dict):
        raise ValueError("Portal Ticketing response must be an object.")

    destinations = payload.get("destinations")
    destination_codes = payload.get("destinationCodes")
    passengers = payload.get("passengers")
    rate_table = payload.get("rateTable")
    size = len(destinations) if isinstance(destinations, list) else 0
    if not size or not isinstance(destination_codes, list) or len(destination_codes) != size:
        raise ValueError("Portal Ticketing response has invalid destinations.")
    if not isinstance(passengers, list) or len(passengers) != size:
        raise ValueError("Portal Ticketing response has invalid passenger counts.")
    if not isinstance(rate_table, list) or len(rate_table) != size:
        raise ValueError("Portal Ticketing response has invalid fare rows.")

    normalized_destinations = []
    normalized_codes = []
    normalized_passengers = []
    normalized_rates = []
    for index, name in enumerate(destinations):
        if not isinstance(name, str) or not name.strip():
            raise ValueError(f"Portal Ticketing destination {index} is invalid.")
        codes = destination_codes[index]
        passenger_row = passengers[index]
        rate_row = rate_table[index]
        if not isinstance(codes, list) or not isinstance(passenger_row, list) or not isinstance(rate_row, list):
            raise ValueError(f"Portal Ticketing row {index} is invalid.")
        if len(passenger_row) != size or len(rate_row) != size:
            raise ValueError(f"Portal Ticketing row {index} has an invalid width.")

        normalized_destinations.append(name.strip().strip("[]").strip())
        normalized_codes.append([str(code).strip() for code in codes if str(code).strip()])
        normalized_passengers.append(
            [_ticketing_number(value, "passenger count") for value in passenger_row]
        )
        normalized_rates.append(
            [_ticketing_number(value, "fare") for value in rate_row]
        )

    return {
        "destinations": normalized_destinations,
        "destination_codes": normalized_codes,
        "passengers": normalized_passengers,
        "rate_table": normalized_rates,
    }


def _ticketing_number(value, field):
    if value in (None, ""):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Portal Ticketing {field} is not numeric.") from exc
    if not math.isfinite(number) or number < 0:
        raise ValueError(f"Portal Ticketing {field} must be finite and non-negative.")
    return int(number) if number.is_integer() else number


def _economy_number(value, field, *, required=False, allow_negative=False):
    if value is None:
        if required:
            raise ValueError(f"Economy snapshot is missing {field}.")
        return None
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Economy snapshot {field} is not numeric.") from exc
    if not math.isfinite(number) or (number < 0 and not allow_negative):
        requirement = "finite" if allow_negative else "finite and non-negative"
        raise ValueError(f"Economy snapshot {field} must be {requirement}.")
    return int(number) if number.is_integer() else number


def _location_center(location):
    center = location.get("center")
    if isinstance(center, dict):
        longitude = center.get("longitude", center.get("lon"))
        latitude = center.get("latitude", center.get("lat"))
    elif isinstance(center, (list, tuple)) and len(center) >= 2:
        longitude, latitude = center[0], center[1]
    else:
        longitude = next(
            (
                location[key]
                for key in ("centerLongitude", "centerLon", "longitude", "lon")
                if key in location
            ),
            None,
        )
        latitude = next(
            (
                location[key]
                for key in ("centerLatitude", "centerLat", "latitude", "lat")
                if key in location
            ),
            None,
        )
    if longitude is None or latitude is None:
        return None
    longitude = _economy_number(
        longitude, "location longitude", allow_negative=True
    )
    latitude = _economy_number(latitude, "location latitude", allow_negative=True)
    if abs(longitude) > 180 or abs(latitude) > 90:
        raise ValueError("Economy snapshot location coordinates are out of range.")
    return longitude, latitude


def _location_codes(location):
    codes = location.get("airportCodes") or location.get("airportAliases") or []
    if isinstance(codes, str):
        codes = [codes]
    if not isinstance(codes, list):
        raise ValueError("Economy snapshot airport codes must be a list.")
    if location.get("code"):
        codes = [location["code"], *codes]
    return list(dict.fromkeys(str(code).strip() for code in codes if str(code).strip()))


def _economy_market(location, market, location_name):
    commodities = market.get("commodities")
    if not isinstance(commodities, list):
        raise ValueError(f"Economy snapshot market for {location_name} has no commodities.")
    rows = []
    seen_codes = set()
    for commodity in commodities:
        if not isinstance(commodity, dict):
            raise ValueError(f"Economy snapshot market for {location_name} has an invalid row.")
        code = str(commodity.get("code", "")).upper()
        name = ECONOMY_COMMODITIES.get(code)
        if not name or code in seen_codes:
            raise ValueError(f"Economy snapshot market for {location_name} has invalid grade {code!r}.")
        seen_codes.add(code)
        rows.append(
            {
                "commodity": name,
                "quantity_mt": _economy_number(
                    commodity.get("stockMt"), f"{location_name}/{code} stockMt",
                    required=True,
                ),
                "reserve_mt": _economy_number(
                    commodity.get("reserveMt"), f"{location_name}/{code} reserveMt",
                    required=True,
                ),
                "sell_price": _economy_number(
                    commodity.get("playerBuysAtCrPerMt"),
                    f"{location_name}/{code} playerBuysAtCrPerMt",
                ),
                "buy_price": _economy_number(
                    commodity.get("playerSellsAtCrPerMt"),
                    f"{location_name}/{code} playerSellsAtCrPerMt",
                ),
                "maximum_mt": _economy_number(
                    commodity.get("maximumMt"),
                    f"{location_name}/{code} maximumMt",
                    required=True,
                ),
                "sell_capacity_mt": _economy_number(
                    commodity.get("playerCanBuyMt"),
                    f"{location_name}/{code} playerCanBuyMt",
                    required=True,
                ),
                "buy_capacity_mt": _economy_number(
                    commodity.get("playerCanSellMt"),
                    f"{location_name}/{code} playerCanSellMt",
                    required=True,
                ),
            }
        )
        rows[-1]["sell_capacity_mt"] = math.floor(rows[-1]["sell_capacity_mt"])
        rows[-1]["buy_capacity_mt"] = math.floor(rows[-1]["buy_capacity_mt"])
    if seen_codes != set(ECONOMY_COMMODITIES):
        raise ValueError(f"Economy snapshot market for {location_name} is missing commodity grades.")
    location_id = location["id"]
    return {
        "city_name": location_name,
        "territory_id": location_id,
        "storage_capacity_mt": _economy_number(
            market.get("storageCapacityMt"),
            f"{location_name} storageCapacityMt",
            required=True,
        ),
        "credit_balance": _economy_number(
            market.get("cashCr"), f"{location_name} cashCr", required=True
        ),
        "commodities": rows,
    }


def _economy_passenger_demand(locations, routes):
    names = [location["name"] for location in locations]
    location_indexes = {location["id"]: index for index, location in enumerate(locations)}
    size = len(locations)
    passengers = [[None if row == column else 0 for column in range(size)] for row in range(size)]
    fares = [[None for _ in range(size)] for _ in range(size)]
    for route in routes:
        origin_id = route.get("originId")
        destination_id = route.get("destinationId")
        if origin_id not in location_indexes or destination_id not in location_indexes:
            continue
        origin = location_indexes[origin_id]
        destination = location_indexes[destination_id]
        if origin == destination:
            continue
        passengers[origin][destination] = _economy_number(
            route.get("waitingPassengers"),
            "passengerRoutes waitingPassengers",
            required=True,
        )
        fares[origin][destination] = _economy_number(
            route.get("averageFareCrPerPassenger"),
            "passengerRoutes averageFareCrPerPassenger",
        )
    return {
        "destinations": names,
        "destination_codes": [
            _location_codes(location) for location in locations
        ],
        "passengers": passengers,
        "rate_table": fares,
    }


def parse_public_economy_snapshot(payload):
    if not isinstance(payload, dict) or payload.get("schemaVersion") != 1:
        raise ValueError("Public economy snapshot must use schemaVersion 1.")
    locations = payload.get("locations")
    routes = payload.get("passengerRoutes")
    offers = payload.get("contractOffers")
    indices = payload.get("marketIndices")
    if not isinstance(locations, list) or not locations:
        raise ValueError("Public economy snapshot contains no locations.")
    if not all(isinstance(value, list) for value in (routes, offers, indices)):
        raise ValueError("Public economy snapshot is missing a routes, offers, or indices list.")

    normalized_locations = []
    locations_by_id = {}
    names_seen = set()
    for index, location in enumerate(locations):
        if not isinstance(location, dict):
            raise ValueError(f"Public economy location {index} is invalid.")
        location_id = location.get("id")
        name = location.get("name")
        if not isinstance(location_id, str) or not location_id.strip():
            raise ValueError(f"Public economy location {index} has no persistent string ID.")
        if not isinstance(name, str) or not name.strip():
            raise ValueError(f"Public economy location {location_id} has no display name.")
        if location_id in locations_by_id:
            raise ValueError(f"Public economy snapshot repeats location ID {location_id}.")
        normalized = dict(location)
        normalized["id"] = location_id.strip()
        normalized["name"] = name.strip()
        key = normalized["name"].casefold()
        if key in names_seen:
            normalized["name"] = f"{normalized['name']} ({location_id})"
        names_seen.add(key)
        normalized_locations.append(normalized)
        locations_by_id[normalized["id"]] = normalized

    boundaries = []
    features = []
    markets = []
    for index, location in enumerate(normalized_locations, 1):
        center = _location_center(location)
        geometry = (
            {"type": "Point", "coordinates": list(center)}
            if center is not None
            else None
        )
        location_id = location["id"]
        name = location["name"]
        properties = dict(location)
        boundaries.append(
            {"territory_id": location_id, "name": name, "geometry": geometry}
        )
        features.append(
            {
                "feature_index": len(features) + 1,
                "feature_type": "boundary",
                "feature_id": location_id,
                "name": name,
                "territory_id": location_id,
                "properties": {
                    key: properties[key]
                    for key in ("id", "name", "code", "apn", "kind", "type")
                    if key in properties
                },
                "geometry": geometry,
            }
        )
        for site_index, site in enumerate(location.get("sites") or [], 1):
            if not isinstance(site, dict):
                raise ValueError(f"Public economy location {location_id} has an invalid site.")
            site_center = _location_center(site)
            site_geometry = (
                {"type": "Point", "coordinates": list(site_center)}
                if site_center is not None
                else None
            )
            site_name = site.get("name") or site.get("apn") or f"Site {site_index}"
            features.append(
                {
                    "feature_index": len(features) + 1,
                    "feature_type": "site",
                    "feature_id": site.get("apn") or f"{location_id}:site:{site_index}",
                    "name": site_name,
                    "territory_id": location_id,
                    "properties": dict(site),
                    "geometry": site_geometry,
                }
            )
        market = location.get("market")
        if not isinstance(market, dict):
            raise ValueError(f"Public economy location {location_id} has no market.")
        markets.append(_economy_market(location, market, name))

    market_rows = []
    for region_row in indices:
        if not isinstance(region_row, dict):
            raise ValueError("Public economy market index row is invalid.")
        region = region_row.get("region")
        code = str(region_row.get("code", "")).upper()
        if region not in ECONOMY_INDEX_REGIONS or code not in ECONOMY_COMMODITIES:
            continue
        change_percent = region_row.get("changePercent")
        market_rows.append(
            {
                "scope": ECONOMY_INDEX_REGIONS[region],
                "commodity": ECONOMY_COMMODITIES[code],
                "value_cr_per_mt": _economy_number(
                    region_row.get("priceCrPerMt"), "marketIndices priceCrPerMt"
                ),
                "change": (
                    f"{change_percent}%"
                    if change_percent is not None
                    else region_row.get("changeCrPerMt")
                ),
                "change_cr_per_mt": _economy_number(
                    region_row.get("changeCrPerMt"),
                    "marketIndices changeCrPerMt",
                    allow_negative=True,
                ),
                "change_percent": _economy_number(
                    change_percent,
                    "marketIndices changePercent",
                    allow_negative=True,
                ),
                "open_interest_mt": _economy_number(
                    region_row.get("openInterestMt"), "marketIndices openInterestMt"
                ),
                "settlement_cr": _economy_number(
                    region_row.get("settlementCr"), "marketIndices settlementCr"
                ),
                "unrealized_cr": _economy_number(
                    region_row.get("unrealizedCr"),
                    "marketIndices unrealizedCr",
                    allow_negative=True,
                ),
                "close_date": region_row.get("closeDateUtc")
                or region_row.get("asOfUtc"),
            }
        )

    normalized_offers = []
    active_raw_offers = []
    for offer in offers:
        if not isinstance(offer, dict):
            raise ValueError("Public economy contract offer is invalid.")
        expires_at = offer.get("expiresAtUtc")
        if expires_at:
            try:
                expiry = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
            except (AttributeError, TypeError, ValueError) as exc:
                raise ValueError("Public economy offer has an invalid expiresAtUtc.") from exc
            if expiry.tzinfo is None:
                expiry = expiry.replace(tzinfo=timezone.utc)
            if expiry <= datetime.now(timezone.utc):
                continue
        active_raw_offers.append(dict(offer))
        destination = locations_by_id.get(offer.get("destinationId"))
        offer_row = dict(offer)
        offer_row.update(
            {
                "created": offer.get("createdAtUtc"),
                "type": (
                    offer.get("loadName")
                    or offer.get("inventoryName")
                    or (
                        f"Load type {offer['loadType']}"
                        if offer.get("loadType") is not None
                        else f"Inventory type {offer.get('inventoryType', 'unknown')}"
                    )
                ),
                "destination": (
                    destination["name"] if destination else "Unspecified"
                ),
                "apn": destination.get("apn") if destination else None,
                "units_required": offer.get("totalUnitsRequired"),
                "limit_per_contract": offer.get("loadLimitPerContract"),
                "reward_per_unit_cr": _economy_number(
                    offer.get("rewardCrPerUnit"), "contract rewardCrPerUnit"
                ),
                "taxable_reward_per_unit_cr": _economy_number(
                    offer.get("taxableRewardCrPerUnit"),
                    "contract taxableRewardCrPerUnit",
                ),
                "pay_on_completion": bool(offer.get("payOnCompletion")),
                "time_to_finish_days": offer.get("timeToFinishAfterStartDays"),
            }
        )
        normalized_offers.append(offer_row)

    return {
        "economy_api_snapshot": True,
        "economy_snapshot_as_of": payload.get("asOfUtc", ""),
        "directory_and_offers_as_of": payload.get("directoryAndOffersAsOfUtc", ""),
        "passenger_routes_as_of": payload.get("passengerRoutesAsOfUtc", ""),
        "portal_boundaries": boundaries,
        "portal_map_features": features,
        "portal_markets": markets,
        "unavailable_portal_markets": [],
        "deois_commodities": [],
        "deois_contracts": [],
        "market_rows": market_rows,
        "portal_contracts": normalized_offers,
        "portal_contracts_error": "",
        "economy_contract_offers": active_raw_offers,
        "passenger_demand": _economy_passenger_demand(normalized_locations, routes),
        "passenger_demand_error": "",
    }


def fetch_portal_passenger_demand():
    return parse_portal_passenger_demand(_request_json(PORTAL_PASSENGER_DEMAND_URL))


def _request_economy_snapshot(etag=None):
    headers = {"User-Agent": "RiseTVP-Marketer/1.0", "Accept": "application/json"}
    if etag:
        headers["If-None-Match"] = etag
    request = Request(PUBLIC_ECONOMY_SNAPSHOT_URL, headers=headers)
    for attempt in range(REQUEST_MAX_ATTEMPTS):
        try:
            with urlopen(request, timeout=20) as response:
                body = response.read()
                response_etag = response.headers.get("ETag")
                return json.loads(body.decode("utf-8")), response_etag, False
        except HTTPError as exc:
            if exc.code == 304:
                response_etag = exc.headers.get("ETag") if exc.headers else None
                return None, response_etag or etag, True
            retryable = exc.code in RETRYABLE_HTTP_CODES or exc.code >= 500
            if not retryable or attempt == REQUEST_MAX_ATTEMPTS - 1:
                raise
            retry_after = exc.headers.get("Retry-After") if exc.headers else None
            delay = _retry_after_seconds(retry_after)
            time.sleep(delay if delay is not None else 0.5 * (2**attempt))
        except (URLError, TimeoutError):
            if attempt == REQUEST_MAX_ATTEMPTS - 1:
                raise
            time.sleep(0.5 * (2**attempt))
    raise RuntimeError("Economy snapshot retry loop ended unexpectedly.")


def fetch_public_sources(previous_etag=None):
    try:
        economy_payload, economy_etag, not_modified = _request_economy_snapshot(
            previous_etag
        )
    except HTTPError as exc:
        if exc.code != 404:
            raise
        warnings.warn(
            "Public economy snapshot is not available yet (HTTP 404); "
            "using the legacy public-source collector.",
            RuntimeWarning,
            stacklevel=2,
        )
    else:
        if not_modified:
            return {
                "economy_api_snapshot": True,
                "economy_not_modified": True,
                "economy_etag": economy_etag or "",
            }
        sources = parse_public_economy_snapshot(economy_payload)
        sources["economy_etag"] = economy_etag or ""
        return sources

    deois_html = _request_text(DEOIS_URL)
    market_html = _request_text(MARKET_URL)
    portal_map_features, portal_boundaries = fetch_portal_map()
    portal_markets, unavailable_portal_markets = _fetch_portal_market_data(
        portal_boundaries
    )
    passenger_demand_error = ""
    try:
        passenger_demand = fetch_portal_passenger_demand()
    except (URLError, TimeoutError, ValueError) as exc:
        passenger_demand = None
        passenger_demand_error = f"{type(exc).__name__}: {exc}"
        warnings.warn(
            f"Portal Ticketing data is unavailable: {passenger_demand_error}",
            RuntimeWarning,
            stacklevel=2,
        )
    portal_contracts_error = ""
    try:
        portal_contracts = parse_portal_contracts(
            _request_json(PORTAL_CONTRACTS_URL)
        )
    except (URLError, TimeoutError, ValueError) as exc:
        portal_contracts = None
        portal_contracts_error = f"{type(exc).__name__}: {exc}"
        warnings.warn(
            f"Portal contract data is unavailable: {portal_contracts_error}",
            RuntimeWarning,
            stacklevel=2,
        )
    return {
        "deois_commodities": parse_deois_html(deois_html),
        "deois_contracts": parse_deois_contracts(deois_html),
        "market_rows": parse_market_html(market_html),
        "portal_map_features": portal_map_features,
        "portal_boundaries": portal_boundaries,
        "portal_markets": portal_markets,
        "unavailable_portal_markets": unavailable_portal_markets,
        "portal_contracts": portal_contracts,
        "portal_contracts_error": portal_contracts_error,
        "passenger_demand": passenger_demand,
        "passenger_demand_error": passenger_demand_error,
    }
