"""Other names of chains (スタバ for スターバックス), read from reference/brand_alias.csv.

The brand is the AllThePlaces brand that the poi dataset matched to the store (alltheplaces_brand).
"""

import csv
from pathlib import Path

ALIAS_FILE = Path("reference/brand_alias.csv")


def brand_aliases(path: Path = ALIAS_FILE) -> dict[str, list[str]]:
    """Brand → its other names, in the order of the file."""
    aliases: dict[str, list[str]] = {}
    with path.open(encoding="utf-8") as f:
        for row in csv.DictReader(f):
            aliases.setdefault(row["brand"], []).append(row["alias"])
    return aliases
