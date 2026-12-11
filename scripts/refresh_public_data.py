import argparse
import json
import math
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import catalog_exports
import online_sources

ECONOMY_ADAPTER_VERSION = 2


def _read_snapshot(path):
    with path.open(encoding="utf-8") as handle:
        snapshot = json.load(handle)
    if not isinstance(snapshot, dict):
        raise ValueError(f"Market snapshot must be a JSON object: {path}")
    return snapshot


def validate_portal_market_coverage(previous_snapshot, sources):
    current_count = len(sources.get("portal_markets") or [])
    if sources.get("economy_api_snapshot"):
        if current_count == 0:
            raise RuntimeError("Public economy snapshot contains no live markets.")
        return current_count

    previous_count = sum(
        market.get("source") == "Portal"
        for market in previous_snapshot.get("markets", [])
    )
    minimum_count = max(1, math.ceil(previous_count / 2))
    if current_count < minimum_count:
        if sources.get("deois_commodities"):
            print(
                "Portal coverage is below the replacement threshold "
                f"({current_count}/{minimum_count} live markets). "
                "Continuing with the live Deois feed and preserving unavailable "
                "Portal markets as stale."
            )
            return current_count
        raise RuntimeError(
            "Portal refresh returned "
            f"{current_count} live markets; at least {minimum_count} are required "
            "to replace the published snapshot. Keeping the last good snapshot."
        )
    return current_count


def refresh(output_directory):
    repository_root = Path(__file__).resolve().parents[1]
    output_directory = Path(output_directory).resolve()
    output_directory.mkdir(parents=True, exist_ok=True)
    if any(output_directory.iterdir()):
        raise ValueError(f"Refresh output directory must be empty: {output_directory}")

    staging_root = output_directory / "staging"
    staging_data = staging_root / "data"
    staging_docs_data = staging_root / "docs" / "data"
    shutil.copytree(repository_root / "data", staging_data)
    shutil.copytree(repository_root / "docs" / "data", staging_docs_data)

    previous_snapshot = _read_snapshot(staging_docs_data / "market-data.json")
    legacy_ocr_catalog = staging_data / "ocr_city_snapshots.csv"
    if legacy_ocr_catalog.exists():
        legacy_ocr_catalog.unlink()
    legacy_etag_path = staging_data / "economy-api-etag.txt"
    if legacy_etag_path.exists():
        legacy_etag_path.unlink()

    etag_path = staging_data / "economy-api-etag.json"
    previous_etag = None
    if etag_path.exists():
        etag_state = json.loads(etag_path.read_text(encoding="utf-8"))
        if etag_state.get("adapter_version") == ECONOMY_ADAPTER_VERSION:
            previous_etag = etag_state.get("etag")
    sources = online_sources.fetch_public_sources(previous_etag=previous_etag)
    if sources.get("economy_not_modified"):
        shutil.copytree(staging_data, output_directory / "data")
        shutil.copytree(staging_docs_data, output_directory / "docs-data")
        summary = {
            "source": "public economy API",
            "not_modified": True,
            "live_portal_markets": sum(
                market.get("source") in ("Portal", "Economy API")
                for market in previous_snapshot.get("markets", [])
            ),
            "portal_coverage_threshold": None,
            "live_markets": len(previous_snapshot.get("markets", [])),
            "stale_markets": len(previous_snapshot.get("stale_markets", [])),
            "settlements": len(previous_snapshot.get("settlements", [])),
            "snapshot_timestamp": previous_snapshot.get("generated_at"),
            "deois_commodities": 0,
        }
        with (output_directory / "summary.json").open("w", encoding="utf-8") as handle:
            json.dump(summary, handle, indent=2)
        print(json.dumps(summary, indent=2))
        return

    live_portal_count = validate_portal_market_coverage(previous_snapshot, sources)
    result = catalog_exports.export_public_catalog(
        sources,
        ship_models=None,
        catalog_dir=staging_data,
        pages_data_path=staging_docs_data / "market-data.json",
        flight_schedules=previous_snapshot.get("flight_schedules", {}),
    )
    if sources.get("economy_api_snapshot"):
        if sources.get("economy_etag"):
            etag_path.write_text(
                json.dumps(
                    {
                        "adapter_version": ECONOMY_ADAPTER_VERSION,
                        "etag": sources["economy_etag"],
                    },
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )
        elif etag_path.exists():
            etag_path.unlink()
    updated_snapshot = _read_snapshot(staging_docs_data / "market-data.json")
    if "image_snapshots" in updated_snapshot:
        raise RuntimeError("Published snapshot unexpectedly contains image OCR data.")

    shutil.copytree(staging_data, output_directory / "data")
    shutil.copytree(staging_docs_data, output_directory / "docs-data")
    summary = {
        "source": (
            "public economy API"
            if sources.get("economy_api_snapshot")
            else "legacy public sources"
        ),
        "not_modified": False,
        "live_portal_markets": live_portal_count,
        "portal_coverage_threshold": None if sources.get("economy_api_snapshot") else max(
            1,
            math.ceil(
                sum(
                    market.get("source") == "Portal"
                    for market in previous_snapshot.get("markets", [])
                )
                / 2
            ),
        ),
        "live_markets": len(updated_snapshot.get("markets", [])),
        "stale_markets": len(updated_snapshot.get("stale_markets", [])),
        "settlements": result["settlement_count"],
        "snapshot_timestamp": updated_snapshot.get("generated_at"),
        "deois_commodities": len(sources.get("deois_commodities") or []),
    }
    with (output_directory / "summary.json").open("w", encoding="utf-8") as handle:
        json.dump(summary, handle, indent=2)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Fetch Portal and public market data into an isolated staging directory."
    )
    parser.add_argument("--output-dir", required=True)
    arguments = parser.parse_args()
    refresh(arguments.output_dir)
