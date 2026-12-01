"""Places that several sources hold twice (a city hall in the public facility list and in Overture).

A place is the same as another when its folded name is the same, it lies within SAME_PLACE_M of a
place that ranks higher (higher importance, then an ID made from the source's code before one made
from the name, then smaller place_id), and both are of the same type or
neither is a stop. A station or a bus stop is often named after the place it serves (東京駅 the bus stop,
練馬区役所 the bus stop), so a stop is the same only as a stop of the same type. The search indexes leave out the
lower one; the place table keeps both, so both IDs still resolve.
"""

import math
from collections import defaultdict

from places_search.fold import fold

SAME_PLACE_M = 300
# Grid cell size in degrees of latitude. A cell is at least SAME_PLACE_M wide, so a match is in a neighbor cell
_CELL = SAME_PLACE_M / 111_320


def distance_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Equirectangular distance between (lng, lat) points. Same as distanceKm in worker/src/search.ts."""
    x = (a[0] - b[0]) * math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot(x, a[1] - b[1]) * 111_320


_STOPS = {"train_station", "bus_stop"}


def _comparable(a: tuple[str, str], b: tuple[str, str]) -> bool:
    """Same type, or neither is a stop. a and b are (place_id, primary_type)."""
    return a[1] == b[1] or (a[1] not in _STOPS and b[1] not in _STOPS)


def same_places(places) -> list[tuple[str, str]]:
    """(place_id, same_as) for each place that a higher-ranked place with the same name already covers.

    places: iterable of (place_id, name, lng, lat, importance, primary_type, id_from_name)
    """
    groups = defaultdict(list)
    for p in places:
        groups[fold(p[1])].append(p)
    out = []
    for group in groups.values():
        if len(group) < 2:
            continue
        kept = defaultdict(list)
        for place_id, _, lng, lat, _, kind, _ in sorted(group, key=lambda p: (-p[4], p[6], p[0])):
            x, y = math.floor(lng * math.cos(math.radians(lat)) / _CELL), math.floor(lat / _CELL)
            near = [
                k
                for dx in (-1, 0, 1)
                for dy in (-1, 0, 1)
                for k in kept[(x + dx, y + dy)]
                if distance_m((lng, lat), k[1]) < SAME_PLACE_M and _comparable((place_id, kind), k[2])
            ]
            if near:
                out.append((place_id, near[0][0]))
            else:
                kept[(x, y)].append((place_id, (lng, lat), (place_id, kind)))
    return out
