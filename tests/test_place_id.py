import json
from pathlib import Path

import duckdb
import jinja2

from places_search.place_id import place_uuid

ROOT = Path(__file__).resolve().parents[1]
CASES = json.loads((ROOT / "cases/place_id.json").read_text())


def test_place_uuid():
    assert [place_uuid(c["name"]) for c in CASES] == [c["place_id"] for c in CASES]


def test_place_uuid_sql():
    """The dbt macro makes the same IDs."""
    macro = jinja2.Environment().from_string((ROOT / "macros/place_uuid.sql").read_text()).module.place_uuid
    names = [c["name"] for c in CASES]
    rows = duckdb.execute(f"SELECT {macro('name')} FROM unnest(?) AS t(name)", [names]).fetchall()
    assert [r[0] for r in rows] == [c["place_id"] for c in CASES]
