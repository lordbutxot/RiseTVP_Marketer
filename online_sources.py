import json
import math
import re
import time
import warnings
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


def _request_bytes(url):
    request = Request(url, headers={"User-Agent": "RiseTVP-Marketer/1.0"})
    for attempt in range(REQUEST_MAX_ATTEMPTS):
        try:
            with urlopen(request, timeout=20) as response:
                return response.read()
        except HTTPError as exc:
            retryable = exc.code in RETRYABLE_HTTP_CODES or exc.code >= 500
            if not retryable or attempt == REQUEST_MAX_ATTEMPTS - 1:
                raise
        except (URLError, TimeoutError):
            if attempt == REQUEST_MAX_ATTEMPTS - 1:
                raise
        time.sleep(0.5 * (2**attempt))
    raise RuntimeError("Request retry loop ended unexpectedly.")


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


def fetch_portal_passenger_demand():
    return parse_portal_passenger_demand(_request_json(PORTAL_PASSENGER_DEMAND_URL))


def fetch_public_sources():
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
