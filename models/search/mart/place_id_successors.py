"""Previous place IDs and the current ID of the same place (places/successors.py).

One row is one place ID that is no longer in places. The Worker resolves these IDs in /v1/places.
"""

from places.successors import EMPTY_RECORDED, PREVIOUS, RECORDED, successors_sql

PUBLISHED = "places_published.search"


def model(dbt, session):
    dbt.config(materialized="table")
    columns = {
        tuple(row)
        for row in session.execute(
            "SELECT table_name, column_name FROM information_schema.columns"
            " WHERE table_catalog = 'places_published' AND table_schema = 'search'"
        ).fetchall()
    }
    # 前のビルドに poi_id の列や対応表が無いとき (この表を初めて作るとき) は、無いものとして作る
    previous = PREVIOUS if ("places", "poi_id") in columns else PREVIOUS.replace("poi_id", "NULL::VARCHAR AS poi_id")
    recorded = (
        f"SELECT {RECORDED} FROM {PUBLISHED}.place_id_successors"
        if ("place_id_successors", "place_id") in columns
        else EMPTY_RECORDED
    )
    dbt.ref("places").project("place_id, poi_id").create_view("current_places", replace=True)
    return session.sql(
        successors_sql(
            previous=f"(SELECT {previous} FROM {PUBLISHED}.places)",
            recorded=f"({recorded})",
            places="current_places",
            source_ids="poi.places.place_source_ids",
            poi_successors="poi.places.place_id_successors",
        )
    )
