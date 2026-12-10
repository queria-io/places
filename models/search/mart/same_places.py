"""Places the search indexes leave out because another source holds the same place (places/same.py).

One row is one left-out place and the place that stands for it. place_keys and nearby_places leave these out.
"""

import pyarrow as pa

from places.same import same_places


def model(dbt, session):
    dbt.config(materialized="table")
    columns = ("place_id", "name", "longitude", "latitude", "importance", "primary_type", "id_from_name")
    places = dbt.ref("places").project(", ".join(columns)).to_arrow_table()
    rows = same_places(zip(*(places[c].to_pylist() for c in columns)))
    rows.sort()
    return pa.table(
        {"place_id": pa.array([r[0] for r in rows], pa.string()), "same_as": pa.array([r[1] for r in rows], pa.string())}
    )
