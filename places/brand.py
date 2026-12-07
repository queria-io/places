"""Other names of chains (スタバ for スターバックス), read from reference/brand_alias.csv.

The brand is the AllThePlaces brand that the poi dataset matched to the store (alltheplaces_brand).
"""

import csv
from pathlib import Path

from places.fold import fold

ALIAS_FILE = Path("reference/brand_alias.csv")


def brand_aliases(path: Path = ALIAS_FILE) -> dict[str, list[str]]:
    """Folded brand → its other names, in the order of the file. Keyed by fold(brand), so that a brand written
    with other widths or marks (ドン･キホーテ, ドン・キホーテ) finds the same row."""
    aliases: dict[str, list[str]] = {}
    with path.open(encoding="utf-8") as f:
        for row in csv.DictReader(f):
            aliases.setdefault(fold(row["brand"]), []).append(row["alias"])
    return aliases
