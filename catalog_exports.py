import csv
import hashlib
import json
import math
import os
import re
import tempfile
import unicodedata
from datetime import datetime, timedelta, timezone


PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
COMMODITIES = (
    "Rare/Precious",
    "Foodstuffs",
    "Natural Materials",
    "Fuel Ore",
    "Consumer Goods",
    "Fabricated Material",
    "Refined Fuel",
)

MARKET_FIELDS = (
    "fetched_at",
    "last_success_at",
    "source",
    "territory_id",
    "settlement",
    "commodity",
    "status",
    "credit_balance",
    "quantity_mt",
    "reserve_mt",
    "sell_price",
    "buy_price",
    "maximum_mt",
    "last_error",
)
SETTLEMENT_FIELDS = (
    "territory_id",
    "settlement",
    "status",
    "fetched_at",
    "last_success_at",
    "credit_balance",
    "last_error",
    "center_longitude",
    "center_latitude",
    "geometry_json",
)
VIENEO_RADIUS_KM = 2939.6
MAP_FEATURE_FIELDS = (
    "fetched_at",
    "feature_index",
    "feature_type",
    "feature_id",
    "name",
    "territory_id",
    "geometry_type",
    "properties_json",
)
MARKET_INDEX_FIELDS = (
    "fetched_at",
    "scope",
    "commodity",
    "value_cr_per_mt",
    "change",
    "open_interest_mt",
    "settlement_cr",
    "unrealized_cr",
)
DEOIS_CONTRACT_FIELDS = (
    "fetched_at",
    "name",
    "apn",
    "distance_km",
    "commodity",
    "quantity_mt",
    "profit_each_cr",
    "atm",
)
PORTAL_CONTRACT_FIELDS = (
    "fetched_at",
    "id",
    "created",
    "type",
    "destination",
    "apn",
    "units_required",
    "limit_per_contract",
    "reward_per_unit_cr",
    "taxable_reward_per_unit_cr",
    "pay_on_completion",
    "time_to_finish_days",
)
SHIP_PERFORMANCE_FIELDS = (
    "ship",
    "base_cargo_mt",
    "max_containers",
    "container_mt",
    "passenger_capacity",
    "max_passenger_containers",
    "passenger_container_capacity",
    "passenger_container_rental_cost_per_day",
    "cruise_speed_km_per_min",
    "fuel_burn_empty_per_min",
    "fuel_burn_per_mt_per_min",
    "takeoff_min",
    "landing_min",
    "rental_cost_per_day",
    "container_rental_cost_per_day",
    "wiki_cargo_bays",
    "wiki_avionics_bays",
    "wiki_internal_stowage",
    "wiki_fuel_capacity",
    "wiki_maximum_speed",
    "wiki_cruising_speed",
    "wiki_source_url",
)
OCR_SNAPSHOT_FIELDS = (
    "fetched_at",
    "city_name",
    "commodity",
    "quantity_mt",
    "reserve_mt",
    "sell_price",
    "sell_locked",
    "buy_price",
    "buy_locked",
    "maximum_mt",
    "sell_capacity_mt",
    "buy_capacity_mt",
    "mt_occupied",
    "mt_available",
    "cr_balance",
)
ARJ_CONTAINER_TYPES = (
    {
        "name": "Cargo",
        "capacity": "Configuration-specific",
        "detail": "No unrestricted generic Cargo ARJ payload is specified; use the documented loading types below.",
        "trade_capacity_mt": None,
        "allowed_commodities": [],
        "excluded_commodities": [],
    },
    {
        "name": "Aft-loading",
        "capacity": "17 MT",
        "detail": "Any commodity except Refined Fuel.",
        "trade_capacity_mt": 17,
        "allowed_commodities": [],
        "excluded_commodities": ["Refined Fuel"],
    },
    {
        "name": "Top-loading",
        "capacity": "24 MT",
        "detail": "Rare/Precious, Natural Materials, or Fuel Ore only.",
        "trade_capacity_mt": 24,
        "allowed_commodities": [
            "Rare/Precious",
            "Natural Materials",
            "Fuel Ore",
        ],
        "excluded_commodities": [],
    },
    {
        "name": "Passenger",
        "capacity": "20 passengers maximum",
        "detail": "102.5 kg statistical weight per passenger, including carry-on baggage.",
    },
    {
        "name": "Auxiliary Fuel",
        "capacity": "Approximately 17,000 kg",
        "detail": "Refined Iagreous fuel; containment and warning beacon burn about 1 kg per day.",
    },
    {
        "name": "Munitions",
        "capacity": "Up to 8 Longarm missiles",
        "detail": "Ordnance storage.",
    },
)
LEGACY_SHIP_PERFORMANCE_FIELDS = (
    "ship",
    "base_cargo_mt",
    "max_containers",
    "container_mt",
    "cruise_speed_units_per_min",
    "fuel_burn_empty_per_min",
    "fuel_burn_per_mt_per_min",
    "takeoff_min",
    "landing_min",
)


def _absolute_path(path):
    if os.path.isabs(path):
        return path
    return os.path.join(PROJECT_ROOT, path)


def _write_csv(path, headers, rows):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    temporary_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            newline="",
            encoding="utf-8",
            dir=directory,
            prefix=".catalog-",
            suffix=".tmp",
            delete=False,
        ) as handle:
            temporary_path = handle.name
            writer = csv.DictWriter(handle, fieldnames=headers, extrasaction="ignore")
            writer.writeheader()
            writer.writerows(rows)
        os.replace(temporary_path, path)
    finally:
        if temporary_path and os.path.exists(temporary_path):
            os.remove(temporary_path)


def _write_json(path, payload):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    temporary_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=directory,
            prefix=".snapshot-",
            suffix=".tmp",
            delete=False,
        ) as handle:
            temporary_path = handle.name
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        os.replace(temporary_path, path)
    finally:
        if temporary_path and os.path.exists(temporary_path):
            os.remove(temporary_path)


def _read_csv(path, required_fields):
    if not os.path.exists(path):
        return []
    with open(path, newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames or not set(required_fields).issubset(reader.fieldnames):
            raise ValueError(f"CSV file has an invalid header: {path}")
        return list(reader)


def _read_json_object(path):
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as handle:
        payload = json.load(handle)
    if not isinstance(payload, dict):
        raise ValueError(f"JSON file must contain an object: {path}")
    return payload


def _read_ship_performance_csv(path):
    if not os.path.exists(path):
        return []
    with open(path, newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        fields = set(reader.fieldnames or ())
        required = set(LEGACY_SHIP_PERFORMANCE_FIELDS) - {
            "cruise_speed_units_per_min"
        }
        speed_fields = {
            "cruise_speed_units_per_min",
            "cruise_speed_km_per_min",
        }
        if not required.issubset(fields) or not fields.intersection(speed_fields):
            raise ValueError(f"CSV file has an invalid header: {path}")
        return list(reader)


def _ring_centroid(ring):
    if not ring or len(ring) < 3:
        return None
    points = ring if ring[0] == ring[-1] else [*ring, ring[0]]
    area_twice = 0.0
    centroid_x = 0.0
    centroid_y = 0.0
    for first, second in zip(points, points[1:]):
        cross = first[0] * second[1] - second[0] * first[1]
        area_twice += cross
        centroid_x += (first[0] + second[0]) * cross
        centroid_y += (first[1] + second[1]) * cross
    if area_twice == 0:
        return None
    return (
        area_twice / 2,
        centroid_x / (3 * area_twice),
        centroid_y / (3 * area_twice),
    )


def _polygon_centroid(rings):
    measurements = [_ring_centroid(ring) for ring in rings]
    measurements = [measurement for measurement in measurements if measurement]
    if not measurements:
        return None
    area = sum(measurement[0] for measurement in measurements)
    if area == 0:
        return None
    return (
        sum(signed_area * longitude for signed_area, longitude, _ in measurements) / area,
        sum(signed_area * latitude for signed_area, _, latitude in measurements) / area,
        area,
    )


def _geometry_centroid(geometry):
    if not isinstance(geometry, dict):
        return None
    geometry_type = geometry.get("type")
    coordinates = geometry.get("coordinates") or []
    if geometry_type == "Point" and len(coordinates) >= 2:
        return coordinates[0], coordinates[1]
    polygons = [coordinates] if geometry_type == "Polygon" else (
        coordinates if geometry_type == "MultiPolygon" else []
    )
    centroids = [
        _polygon_centroid(polygon)
        for polygon in polygons
    ]
    centroids = [centroid for centroid in centroids if centroid]
    total_area = sum(abs(centroid[2]) for centroid in centroids)
    if total_area == 0:
        return None
    return (
        sum(centroid[0] * abs(centroid[2]) for centroid in centroids) / total_area,
        sum(centroid[1] * abs(centroid[2]) for centroid in centroids) / total_area,
    )


def _ship_performance_rows(path, ship_models):
    existing = _read_ship_performance_csv(path)
    existing_by_ship = {row["ship"]: row for row in existing if row.get("ship")}
    rows = []
    for ship, model in ship_models.items():
        old = existing_by_ship.get(ship, {})
        def configured_value(field):
            old_value = old.get(field)
            if old_value not in ("", None):
                return old_value
            return model.get(field, "")

        cruise_speed = old.get("cruise_speed_km_per_min")
        if cruise_speed in ("", None):
            legacy_speed = old.get("cruise_speed_units_per_min")
            if legacy_speed not in ("", None):
                try:
                    cruise_speed = (
                        float(legacy_speed) * math.pi * VIENEO_RADIUS_KM / 180
                    )
                except (TypeError, ValueError) as error:
                    raise ValueError(
                        f"Invalid legacy angular cruise speed for {ship}: {legacy_speed}"
                    ) from error
        rows.append(
            {
                "ship": ship,
                "base_cargo_mt": model["cargo_base"],
                "max_containers": model["max_containers"],
                "container_mt": model["container_mt"],
                "passenger_capacity": configured_value("passenger_capacity"),
                "max_passenger_containers": configured_value(
                    "max_passenger_containers"
                ),
                "passenger_container_capacity": configured_value(
                    "passenger_container_capacity"
                ),
                "passenger_container_rental_cost_per_day": configured_value(
                    "passenger_container_rental_cost_per_day"
                ),
                "cruise_speed_km_per_min": cruise_speed
                if cruise_speed not in ("", None)
                else model.get("cruise_speed_km_per_min", ""),
                "fuel_burn_empty_per_min": old.get("fuel_burn_empty_per_min", ""),
                "fuel_burn_per_mt_per_min": old.get("fuel_burn_per_mt_per_min", ""),
                "takeoff_min": old.get("takeoff_min")
                or model.get("takeoff_min", 5),
                "landing_min": old.get("landing_min")
                or model.get("landing_min", 10),
                "rental_cost_per_day": old.get("rental_cost_per_day")
                or model.get("rental_cost_per_day")
                or "",
                "container_rental_cost_per_day": old.get(
                    "container_rental_cost_per_day"
                )
                or model.get("container_rental_cost_per_day")
                or "",
                "wiki_cargo_bays": model.get("wiki_cargo_bays", ""),
                "wiki_avionics_bays": model.get("wiki_avionics_bays", ""),
                "wiki_internal_stowage": model.get("wiki_internal_stowage", ""),
                "wiki_fuel_capacity": model.get("wiki_fuel_capacity", ""),
                "wiki_maximum_speed": model.get("wiki_maximum_speed", ""),
                "wiki_cruising_speed": model.get("wiki_cruising_speed", ""),
                "wiki_source_url": model.get("wiki_source_url", ""),
            }
        )
    return rows


def _catalog_market_rows(sources, fetched_at, previous_rows):
    rows = []
    previous_by_id = {}
    for row in previous_rows:
        if row.get("source") != "Portal" or not row.get("territory_id"):
            continue
        previous_by_id.setdefault(row["territory_id"], []).append(row)

    live_ids = set()
    for market in sources["portal_markets"]:
        territory_id = str(market["territory_id"])
        live_ids.add(territory_id)
        for commodity in market["commodities"]:
            rows.append(
                {
                    "fetched_at": fetched_at,
                    "last_success_at": fetched_at,
                    "source": "Portal",
                    "territory_id": territory_id,
                    "settlement": market["city_name"],
                    "commodity": commodity["commodity"],
                    "status": "live",
                    "credit_balance": market.get("credit_balance", ""),
                    "quantity_mt": commodity["quantity_mt"],
                    "reserve_mt": commodity["reserve_mt"],
                    "sell_price": commodity["sell_price"],
                    "buy_price": commodity["buy_price"],
                    "maximum_mt": commodity["maximum_mt"],
                    "last_error": "",
                }
            )

    for unavailable in sources.get("unavailable_portal_markets", []):
        territory_id = str(unavailable["territory_id"])
        cached_rows = [
            row
            for row in previous_by_id.get(territory_id, [])
            if row.get("last_success_at")
        ]
        if cached_rows:
            for old in cached_rows:
                cached = dict(old)
                cached.update(
                    {
                        "fetched_at": fetched_at,
                        "status": "stale",
                        "last_success_at": cached.get("last_success_at")
                        or cached.get("fetched_at", ""),
                        "last_error": unavailable["error"],
                    }
                )
                rows.append(cached)
        else:
            for commodity in COMMODITIES:
                rows.append(
                    {
                        "fetched_at": fetched_at,
                        "last_success_at": "",
                        "source": "Portal",
                        "territory_id": territory_id,
                        "settlement": unavailable["city_name"],
                        "commodity": commodity,
                        "status": "unavailable",
                        "credit_balance": "",
                        "quantity_mt": "",
                        "reserve_mt": "",
                        "sell_price": "",
                        "buy_price": "",
                        "maximum_mt": "",
                        "last_error": unavailable["error"],
                    }
                )

    unavailable_ids = {
        str(item["territory_id"])
        for item in sources.get("unavailable_portal_markets", [])
    }
    for old in previous_rows:
        territory_id = old.get("territory_id", "")
        if (
            old.get("source") == "Portal"
            and territory_id
            and territory_id not in live_ids
            and territory_id not in unavailable_ids
        ):
            cached = dict(old)
            cached.update({"fetched_at": fetched_at, "status": "not_in_current_map"})
            rows.append(cached)

    portal_credit_by_name = {
        market["city_name"].casefold(): market.get("credit_balance", "")
        for market in sources["portal_markets"]
    }
    for commodity in sources["deois_commodities"]:
        stock = commodity["on_hand_mt"]
        rows.append(
            {
                "fetched_at": fetched_at,
                "last_success_at": fetched_at,
                "source": "Deois",
                "territory_id": "",
                "settlement": "Deois",
                "commodity": commodity["commodity"],
                "status": "live",
                "credit_balance": portal_credit_by_name.get("deois", ""),
                "quantity_mt": stock,
                "reserve_mt": max(stock - commodity["selling_mt"], 0),
                "sell_price": commodity["sell_price"],
                "buy_price": commodity["buy_price"],
                "maximum_mt": stock + commodity["buying_mt"],
                "last_error": "",
            }
        )
    return rows


def _settlement_rows(sources, fetched_at, market_rows):
    status_by_id = {}
    success_by_id = {}
    credit_by_id = {}
    error_by_id = {}
    for row in market_rows:
        territory_id = row.get("territory_id", "")
        status_by_id[territory_id] = row["status"]
        if row.get("credit_balance") not in ("", None):
            credit_by_id[territory_id] = row["credit_balance"]
        if row.get("last_success_at"):
            success_by_id[territory_id] = row["last_success_at"]
        if row.get("last_error"):
            error_by_id[territory_id] = row["last_error"]

    rows = []
    for boundary in sources["portal_boundaries"]:
        territory_id = str(boundary["territory_id"])
        center = _geometry_centroid(boundary.get("geometry"))
        rows.append(
            {
                "territory_id": territory_id,
                "settlement": boundary["name"],
                "status": status_by_id.get(territory_id, "unavailable"),
                "fetched_at": fetched_at,
                "last_success_at": success_by_id.get(territory_id, ""),
                "credit_balance": credit_by_id.get(territory_id, ""),
                "last_error": error_by_id.get(territory_id, ""),
                "center_longitude": center[0] if center else "",
                "center_latitude": center[1] if center else "",
                "geometry_json": json.dumps(
                    boundary.get("geometry"), separators=(",", ":"), ensure_ascii=False
                ),
            }
        )
    return rows


def _map_feature_rows(sources, fetched_at):
    return [
        {
            "fetched_at": fetched_at,
            "feature_index": feature["feature_index"],
            "feature_type": feature["feature_type"],
            "feature_id": feature.get("feature_id") or "",
            "name": feature["name"],
            "territory_id": feature.get("territory_id") or "",
            "geometry_type": (feature.get("geometry") or {}).get("type", ""),
            "properties_json": json.dumps(
                feature.get("properties"), separators=(",", ":"), ensure_ascii=False
            ),
        }
        for feature in sources["portal_map_features"]
    ]


def _map_feature_geojson(sources):
    features = []
    for feature in sources["portal_map_features"]:
        properties = dict(feature.get("properties") or {})
        properties["feature_index"] = feature["feature_index"]
        features.append(
            {
                "type": "Feature",
                "id": feature.get("feature_id"),
                "geometry": feature.get("geometry"),
                "properties": properties,
            }
        )
    return {"type": "FeatureCollection", "features": features}


def _ocr_snapshot_rows(image_snapshots, fetched_at):
    rows = []
    for snapshot in image_snapshots:
        totals = snapshot.footer
        for commodity in snapshot.commodities:
            rows.append(
                {
                    "fetched_at": fetched_at,
                    "city_name": snapshot.city_name,
                    "commodity": commodity.commodity,
                    "quantity_mt": commodity.quantity_mt,
                    "reserve_mt": commodity.reserve_mt,
                    "sell_price": commodity.sell_price,
                    "sell_locked": bool(commodity.sell_locked),
                    "buy_price": commodity.buy_price,
                    "buy_locked": bool(commodity.buy_locked),
                    "maximum_mt": commodity.maximum_mt,
                    "sell_capacity_mt": commodity.sell_capacity,
                    "buy_capacity_mt": commodity.buy_capacity,
                    "mt_occupied": totals.mt_occupied if totals else "",
                    "mt_available": totals.mt_available if totals else "",
                    "cr_balance": totals.cr_balance if totals else "",
                }
            )
    return rows


def _ocr_snapshot_payload(image_snapshots, fetched_at):
    snapshots = []
    for snapshot in image_snapshots:
        totals = snapshot.footer
        snapshots.append(
            {
                "city_name": snapshot.city_name,
                "source": "Screenshot OCR",
                "processed_at": fetched_at,
                "commodities": [
                    {
                        "commodity": commodity.commodity,
                        "quantity_mt": commodity.quantity_mt,
                        "reserve_mt": commodity.reserve_mt,
                        "sell_price": commodity.sell_price,
                        "sell_locked": bool(commodity.sell_locked),
                        "buy_price": commodity.buy_price,
                        "buy_locked": bool(commodity.buy_locked),
                        "maximum_mt": commodity.maximum_mt,
                        "sell_capacity_mt": commodity.sell_capacity,
                        "buy_capacity_mt": commodity.buy_capacity,
                    }
                    for commodity in snapshot.commodities
                ],
                "totals": (
                    {
                        "mt_occupied": totals.mt_occupied,
                        "mt_available": totals.mt_available,
                        "mt_free": totals.mt_available - totals.mt_occupied,
                        "cr_balance": totals.cr_balance,
                    }
                    if totals
                    else None
                ),
            }
        )
    return snapshots


def _market_index_rows(sources, fetched_at):
    return [
        {"fetched_at": fetched_at, **row}
        for row in sources["market_rows"]
    ]


def _deois_contract_rows(sources, fetched_at):
    return [
        {"fetched_at": fetched_at, **row}
        for row in sources["deois_contracts"]
    ]


def _portal_contract_rows(sources, fetched_at):
    return [
        {"fetched_at": fetched_at, **row}
        for row in sources["portal_contracts"]
    ]


def _group_markets(rows, status):
    grouped = {}
    for row in rows:
        if row["status"] != status:
            continue
        key = (row["source"], row["territory_id"], row["settlement"])
        market = grouped.setdefault(
            key,
            {
                "city_name": row["settlement"],
                "territory_id": int(row["territory_id"]) if row["territory_id"] else None,
                "source": row["source"],
                "status": row["status"],
                "credit_balance": _as_number(row.get("credit_balance")),
                "commodities": [],
            },
        )
        if row["quantity_mt"] == "" and row["status"] == "unavailable":
            continue
        market["commodities"].append(
            {
                "commodity": row["commodity"],
                "quantity_mt": _as_number(row["quantity_mt"]),
                "reserve_mt": _as_number(row["reserve_mt"]),
                "sell_price": _as_number(row["sell_price"]),
                "buy_price": _as_number(row["buy_price"]),
                "maximum_mt": _as_number(row["maximum_mt"]),
            }
        )
    return list(grouped.values())


def _as_number(value):
    if value in ("", None):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return value
    return int(number) if number.is_integer() else number


def _market_history_key(city_name):
    normalized = unicodedata.normalize("NFKD", str(city_name))
    slug = normalized.encode("ascii", "ignore").decode("ascii").casefold()
    slug = re.sub(r"[^a-z0-9]+", "-", slug).strip("-") or "market"
    digest = hashlib.sha256(str(city_name).casefold().encode("utf-8")).hexdigest()[:8]
    return f"{slug}-{digest}"


def _retained_market_observations(observations, path, cutoff):
    retained = []
    for observation in observations:
        if not isinstance(observation, dict):
            raise ValueError(f"Invalid observation in market history file: {path}")
        timestamp = observation.get("fetched_at")
        try:
            observed_at = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
        except (AttributeError, TypeError, ValueError) as exc:
            raise ValueError(f"Invalid timestamp in market history file: {path}") from exc
        if observed_at.tzinfo is None:
            observed_at = observed_at.replace(tzinfo=timezone.utc)
        if observed_at >= cutoff:
            retained.append((observed_at, observation))
    retained.sort(key=lambda item: item[0])
    return [observation for _, observation in retained[-744:]]


def _append_market_history(history_directory, markets, fetched_at):
    history_directory = _absolute_path(history_directory)
    os.makedirs(history_directory, exist_ok=True)
    current_time = datetime.fromisoformat(fetched_at.replace("Z", "+00:00"))
    if current_time.tzinfo is None:
        current_time = current_time.replace(tzinfo=timezone.utc)
    cutoff = current_time - timedelta(days=30)
    observation_count = 0
    active_history_keys = {
        _market_history_key(market["city_name"]) for market in markets
    }

    for filename in os.listdir(history_directory):
        if not filename.endswith(".json") or filename[:-5] in active_history_keys:
            continue
        path = os.path.join(history_directory, filename)
        with open(path, encoding="utf-8") as handle:
            history = json.load(handle)
        if (
            not isinstance(history, dict)
            or not isinstance(history.get("city_name"), str)
            or not isinstance(history.get("observations"), list)
        ):
            raise ValueError(f"Invalid market history file: {path}")
        observations = _retained_market_observations(
            history["observations"],
            path,
            cutoff,
        )
        if observations != history["observations"]:
            _write_json(path, {"city_name": history["city_name"], "observations": observations})
        observation_count += len(observations)

    for market in markets:
        city_name = market["city_name"]
        history_key = _market_history_key(city_name)
        market["history_key"] = history_key
        path = os.path.join(history_directory, f"{history_key}.json")
        history = {"city_name": city_name, "observations": []}
        if os.path.exists(path):
            with open(path, encoding="utf-8") as handle:
                history = json.load(handle)
            if (
                not isinstance(history, dict)
                or history.get("city_name") != city_name
                or not isinstance(history.get("observations"), list)
            ):
                raise ValueError(f"Invalid market history file: {path}")

        observations = _retained_market_observations(
            history["observations"],
            path,
            cutoff,
        )

        if not any(item.get("fetched_at") == fetched_at for item in observations):
            commodities = {}
            for item in market.get("commodities", []):
                values = {}
                for field, key in (
                    ("quantity_mt", "stock_mt"),
                    ("reserve_mt", "reserve_mt"),
                    ("sell_price", "sell_price"),
                    ("buy_price", "buy_price"),
                ):
                    value = _as_number(item.get(field))
                    if value is not None and (
                        not isinstance(value, (int, float)) or not math.isfinite(value)
                    ):
                        raise ValueError(
                            f"Invalid {field} for {city_name}/{item.get('commodity')}."
                        )
                    values[key] = value
                commodities[item["commodity"]] = values
            observations.append(
                {
                    "fetched_at": fetched_at,
                    "source": market.get("source", ""),
                    "commodities": commodities,
                }
            )

        observations = _retained_market_observations(observations, path, cutoff)
        _write_json(
            path,
            {"city_name": city_name, "observations": observations},
        )
        observation_count += len(observations)

    return observation_count


def _prefer_direct_deois(markets):
    unique = {}
    for market in markets:
        key = market["city_name"].casefold()
        existing = unique.get(key)
        if existing is None:
            unique[key] = market
        elif market["source"] == "Deois":
            direct_market = dict(market)
            direct_market["credit_balance"] = (
                market.get("credit_balance")
                if market.get("credit_balance") is not None
                else existing.get("credit_balance")
            )
            unique[key] = direct_market
    return list(unique.values())


def export_public_catalog(
    sources,
    ship_models,
    catalog_dir="data",
    pages_data_path="docs/data/market-data.json",
    image_snapshots=(),
    flight_schedules=None,
    pages_history_dir=None,
):
    fetched_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    catalog_directory = _absolute_path(catalog_dir)
    os.makedirs(catalog_directory, exist_ok=True)
    snapshot_path = _absolute_path(pages_data_path)
    previous_snapshot = _read_json_object(snapshot_path)

    market_path = os.path.join(catalog_directory, "market_catalog.csv")
    previous_market_rows = _read_csv(
        market_path, set(MARKET_FIELDS) - {"credit_balance"}
    )
    market_rows = _catalog_market_rows(sources, fetched_at, previous_market_rows)
    settlement_rows = _settlement_rows(sources, fetched_at, market_rows)
    map_feature_rows = _map_feature_rows(sources, fetched_at)
    market_index_rows = _market_index_rows(sources, fetched_at)
    deois_contract_rows = _deois_contract_rows(sources, fetched_at)
    portal_contract_path = os.path.join(catalog_directory, "portal_contracts.csv")
    if sources.get("portal_contracts") is None:
        portal_contract_rows = _read_csv(
            portal_contract_path, set(PORTAL_CONTRACT_FIELDS)
        )
        if not portal_contract_rows:
            portal_contract_rows = previous_snapshot.get("portal_contracts", [])
    else:
        portal_contract_rows = _portal_contract_rows(sources, fetched_at)
    ocr_rows = _ocr_snapshot_rows(image_snapshots, fetched_at)
    passenger_demand = sources.get("passenger_demand")
    if passenger_demand is None:
        passenger_demand = previous_snapshot.get("passenger_demand")
        passenger_demand_fetched_at = previous_snapshot.get(
            "passenger_demand_fetched_at", ""
        )
    else:
        passenger_demand_fetched_at = fetched_at
    settlement_centers = {
        row["settlement"]: {
            "longitude": row["center_longitude"],
            "latitude": row["center_latitude"],
        }
        for row in settlement_rows
        if row["center_longitude"] != "" and row["center_latitude"] != ""
    }

    ship_performance_path = os.path.join(catalog_directory, "ship_performance.csv")
    ship_performance_rows = _ship_performance_rows(
        ship_performance_path, ship_models
    )

    _write_csv(market_path, MARKET_FIELDS, market_rows)
    _write_csv(
        os.path.join(catalog_directory, "portal_settlements.csv"),
        SETTLEMENT_FIELDS,
        settlement_rows,
    )
    _write_csv(
        os.path.join(catalog_directory, "portal_map_features.csv"),
        MAP_FEATURE_FIELDS,
        map_feature_rows,
    )
    _write_json(
        os.path.join(catalog_directory, "portal_map_features.geojson"),
        _map_feature_geojson(sources),
    )
    _write_csv(
        os.path.join(catalog_directory, "market_index.csv"),
        MARKET_INDEX_FIELDS,
        market_index_rows,
    )
    _write_csv(
        os.path.join(catalog_directory, "deois_contracts.csv"),
        DEOIS_CONTRACT_FIELDS,
        deois_contract_rows,
    )
    _write_csv(
        portal_contract_path,
        PORTAL_CONTRACT_FIELDS,
        portal_contract_rows,
    )
    _write_csv(
        os.path.join(catalog_directory, "ocr_city_snapshots.csv"),
        OCR_SNAPSHOT_FIELDS,
        ocr_rows,
    )
    _write_csv(
        ship_performance_path,
        SHIP_PERFORMANCE_FIELDS,
        ship_performance_rows,
    )

    live_markets = _prefer_direct_deois(_group_markets(market_rows, "live"))
    stale_markets = _group_markets(market_rows, "stale")
    for market in live_markets + stale_markets:
        market["history_key"] = _market_history_key(market["city_name"])
    history_directory = pages_history_dir or os.path.join(
        os.path.dirname(_absolute_path(pages_data_path)),
        "market-history",
    )
    history_observation_count = _append_market_history(
        history_directory,
        live_markets,
        fetched_at,
    )
    snapshot = {
        "generated_at": fetched_at,
        "settlements": [
            {key: value for key, value in row.items() if key != "geometry_json"}
            for row in settlement_rows
        ],
        "settlement_centers": settlement_centers,
        "map_features": [
            {
                key: feature[key]
                for key in (
                    "feature_index",
                    "feature_type",
                    "feature_id",
                    "name",
                    "territory_id",
                )
            }
            for feature in sources["portal_map_features"]
        ],
        "markets": live_markets,
        "stale_markets": stale_markets,
        "market_index": market_index_rows,
        "deois_contracts": deois_contract_rows,
        "portal_contracts": portal_contract_rows,
        "portal_contracts_error": sources.get("portal_contracts_error", ""),
        "passenger_demand": passenger_demand,
        "passenger_demand_error": sources.get("passenger_demand_error", ""),
        "passenger_demand_fetched_at": passenger_demand_fetched_at,
        "arj_container_types": ARJ_CONTAINER_TYPES,
        "ship_performance": ship_performance_rows,
        "image_snapshots": _ocr_snapshot_payload(image_snapshots, fetched_at),
        "flight_schedules": flight_schedules or {},
    }
    _write_json(snapshot_path, snapshot)
    return {
        "catalog_dir": catalog_directory,
        "market_catalog": market_path,
        "pages_snapshot": snapshot_path,
        "pages_history_dir": _absolute_path(history_directory),
        "history_observation_count": history_observation_count,
        "settlement_count": len(settlement_rows),
        "map_feature_count": len(map_feature_rows),
        "image_snapshot_city_count": len(image_snapshots),
        "image_snapshot_row_count": len(ocr_rows),
        "live_market_count": sum(
            1 for row in market_rows if row["source"] == "Portal" and row["status"] == "live"
        ),
        "stale_market_count": len(stale_markets),
    }
