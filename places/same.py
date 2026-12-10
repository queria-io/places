"""Places that several sources hold twice (a city hall in the public facility list and in Overture).

A place is the same as another when its folded name is the same, it lies within SAME_PLACE_M of a
place that ranks higher (higher importance, then an ID made from the source's code before one made
from the name, then smaller place_id), and both are of the same type or
neither is a stop. A station or a bus stop is often named after the place it serves (東京駅 the bus stop,
練馬区役所 the bus stop), so a stop is the same only as a stop of the same type. The search indexes leave out the
lower one; the place table keeps both, so both IDs still resolve.

A government office named only in English (Soka City Hall, from Overture) is also the same as the nearest
Japanese-named city, ward, town or village office or prefectural office within HALL_M (草加市役所).
Only whole offices are matched; an English name for a department or a desk stays a place of its own.
"""

import math
import re
from collections import defaultdict

from places.fold import fold

SAME_PLACE_M = 300
HALL_M = 500
_HALL_EN = re.compile(
    r"[A-Za-z-]+ (City|Town|Village|Ward) (Hall|Office)|[A-Za-z-]+ Prefectural (Office|Government)", re.IGNORECASE
)
_HALL_JA = re.compile(r".+(市役所|区役所|町役場|村役場|[都道府県]庁)")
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
    """(place_id, same_as) for each place that a higher-ranked place with the same name already covers,
    then for each government office named in English that a Japanese-named office covers.

    places: iterable of (place_id, name, lng, lat, importance, primary_type, id_from_name)
    """
    places = list(places)
    out = _same_names(places)
    left_out = {p for p, _ in out}
    return out + _english_halls([p for p in places if p[0] not in left_out])


def _english_halls(places) -> list[tuple[str, str]]:
    offices = [p for p in places if p[5] == "government_office"]
    halls = [p for p in offices if _HALL_JA.fullmatch(p[1])]
    out = []
    for place_id, name, lng, lat, *_ in offices:
        if not _HALL_EN.fullmatch(name):
            continue
        near = min(((distance_m((lng, lat), (h[2], h[3])), h[0]) for h in halls), default=None)
        if near and near[0] < HALL_M:
            out.append((place_id, near[1]))
    return out


def _same_names(places) -> list[tuple[str, str]]:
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
