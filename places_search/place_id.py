"""Place IDs. Same rule as macros/place_uuid.sql and worker/src/place-id.ts (tested with cases/place_id.json)."""

import uuid

# uuid5(NAMESPACE_URL, "https://places-search.queria.io/")
NAMESPACE = uuid.UUID("2793c141-cbcf-5565-9130-086d989b3960")


def place_uuid(name: str) -> str:
    """The ID of a place from its country, kind and source code (jp-station-003766)."""
    return str(uuid.uuid5(NAMESPACE, name))
