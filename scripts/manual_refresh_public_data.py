import shutil
import subprocess
import tempfile
from pathlib import Path

import refresh_public_data


def main():
    repository_root = Path(__file__).resolve().parents[1]
    status = subprocess.run(
        ["git", "status", "--porcelain", "--", "data", "docs/data"],
        cwd=repository_root,
        check=True,
        capture_output=True,
        text=True,
    )
    if status.stdout.strip():
        raise RuntimeError(
            "Commit or discard existing changes under data/ and docs/data/ "
            "before refreshing."
        )

    with tempfile.TemporaryDirectory(prefix="rtvp-manual-refresh-") as temporary:
        output_directory = Path(temporary)
        refresh_public_data.refresh(output_directory)
        shutil.copytree(
            output_directory / "data",
            repository_root / "data",
            dirs_exist_ok=True,
        )
        shutil.copytree(
            output_directory / "docs-data",
            repository_root / "docs" / "data",
            dirs_exist_ok=True,
        )

    legacy_catalog = repository_root / "data" / "ocr_city_snapshots.csv"
    if legacy_catalog.exists():
        legacy_catalog.unlink()

    print("Refreshed data is in the working tree; nothing was staged or committed.")
    print("Review with: git status --short -- data docs/data")
    print("Then stage, commit, and push manually when ready.")


if __name__ == "__main__":
    main()
