import importlib.util
import json
from pathlib import Path

from places_search.fold import fold

ROOT = Path(__file__).resolve().parents[1]


def _place_key():
    spec = importlib.util.spec_from_file_location("place_key", ROOT / "models/main/mart/place_key.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_fold_cases():
    for text, want in json.loads((ROOT / "cases/fold.json").read_text()):
        assert fold(text) == want, text


def read(text: str) -> str:
    return {"新宿": "シンジュク", "スターバックス 新宿南口店": "スターバックスシンジュクミナミグチテン"}.get(text, "")


def test_keys_of_short_forms():
    keys_of = _place_key().keys_of
    assert keys_of("city", "新宿区", "シンジュクク", read) == [
        ("新宿区", True),
        ("シンシユクク", True),
        ("新宿", True),
        ("シンシユク", True),
    ]
    assert dict(keys_of("town", "大字三沢", "ミサワ", read)) == {"大字三沢": True, "ミサワ": True, "三沢": True}
    assert dict(keys_of("station", "新宿駅", None, read)) == {"新宿": True, "シンシユク": True, "新宿駅": True}


def test_keys_of_later_words_of_a_facility():
    keys = dict(_place_key().keys_of("poi", "スターバックス 新宿南口店", None, read))
    assert keys["新宿南口店"] is False
    assert keys["スタハツクス新宿南口店"] is True


def test_keys_of_former_city_without_reading():
    keys = dict(_place_key().keys_of("former_city", "新宿町", None, read))
    assert keys == {"新宿": True, "シンシユク": True, "新宿町": True}


def test_keys_of_later_words_by_sudachi():
    module = _place_key()
    keys = dict(module.keys_of("poi", "東京大学医学部附属病院", None, read, module._splitter()))
    assert keys["病院"] is False
    assert keys["附属病院"] is False


def test_same_places():
    from places_search.same import same_places

    places = [
        ("poi-1", "新宿区役所", 139.7037, 35.6939, 0.9, "government_office", False),
        ("public-1", "新宿区役所", 139.7036, 35.6938, 1.5, "city_hall", True),
        ("public-2", "新宿区役所", 139.7300, 35.6938, 1.5, "city_hall", True),
        ("poi-2", "ｾﾌﾞﾝｲﾚﾌﾞﾝ", 139.70, 35.69, 0.5, "convenience_store", False),
        ("bus-1", "東京駅", 139.7671, 35.6812, 1.0, "bus_stop", True),
        ("station-1", "東京駅", 139.7672, 35.6812, 0.5, "train_station", False),
        # importance が同じなら、ID を出典のコードから作った方を残す
        ("a-medical_nlftp", "新宿病院", 139.70, 35.70, 1.5, "hospital", True),
        ("b-medical", "新宿病院", 139.7001, 35.70, 1.5, "hospital", False),
    ]
    # 300m 以内の同じ名前は、importance の高い方を残す。2.4km 離れた同じ名前、駅とバス停は別の場所
    assert same_places(places) == [("poi-1", "public-1"), ("a-medical_nlftp", "b-medical")]
