import importlib.util
import json
from pathlib import Path

from places.fold import fold

ROOT = Path(__file__).resolve().parents[1]


def _place_key():
    spec = importlib.util.spec_from_file_location("place_key", ROOT / "models/search/mart/place_keys.py")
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


def test_former_city_has_no_keys():
    module = _place_key()
    assert not module.has_keys("former_city")
    assert module.has_keys("city")


def test_keys_of_later_words_by_sudachi():
    module = _place_key()
    keys = dict(module.keys_of("poi", "東京大学医学部附属病院", None, read, module._splitter()))
    assert keys["病院"] is False
    assert keys["附属病院"] is False


def test_same_places():
    from places.same import same_places

    places = [
        ("poi-1", "新宿区役所", 139.7037, 35.6939, 0.9, "government_office", False),
        ("public-1", "新宿区役所", 139.7036, 35.6938, 1.5, "government_office", True),
        ("public-2", "新宿区役所", 139.7300, 35.6938, 1.5, "government_office", True),
        ("poi-2", "ｾﾌﾞﾝｲﾚﾌﾞﾝ", 139.70, 35.69, 0.5, "convenience_store", False),
        ("bus-1", "東京駅", 139.7671, 35.6812, 1.0, "bus_stop", True),
        ("station-1", "東京駅", 139.7672, 35.6812, 0.5, "train_station", False),
        # importance が同じなら、ID を出典のコードから作った方を残す
        ("a-medical", "新宿病院", 139.70, 35.70, 1.5, "hospital", True),
        ("b-medical_net", "新宿病院", 139.7001, 35.70, 1.5, "hospital", False),
    ]
    # 300m 以内の同じ名前は、importance の高い方を残す。2.4km 離れた同じ名前、駅とバス停は別の場所
    assert same_places(places) == [("poi-1", "public-1"), ("a-medical", "b-medical_net")]


def test_same_places_english_halls():
    from places.same import same_places

    places = [
        ("public-1", "草加市役所", 139.8056, 35.8251, 1.5, "government_office", True),
        ("public-2", "草加市役所", 139.8057, 35.8251, 0.9, "government_office", False),
        ("ov-1", "Soka City Hall", 139.8057, 35.8252, 0.9, "government_office", False),
        # 部署の英語名と、離れた役所は残す
        ("ov-2", "Soka City Hall Tax Division", 139.8057, 35.8252, 0.9, "government_office", False),
        ("ov-3", "Yashio City Hall", 139.8400, 35.8200, 0.9, "government_office", False),
    ]
    assert same_places(places) == [("public-2", "public-1"), ("ov-1", "public-1")]


def test_brand_keys():
    """A chain's store gets keys for the chain's name and other names, counted as fully as its own name."""
    place_key = _place_key()
    aliases = {fold("スターバックス"): ["スタバ"]}
    keys = dict(place_key.keys_of("poi", "スターバックス 新宿南口店", None, lambda t: "", brand="スターバックス", aliases=aliases))
    assert keys[fold("スタバ")] is True
    assert keys[fold("スターバックス 新宿南口店")] is True
    assert fold("スタバ") not in dict(place_key.keys_of("poi", "タリーズコーヒー", None, lambda t: ""))
    # A store whose name does not have the chain's name in it (matched to the wrong chain) gets no chain keys
    wrong = dict(place_key.keys_of("poi", "鳥玉 豊崎店", None, lambda t: "", brand="スターバックス", aliases=aliases))
    assert fold("スタバ") not in wrong


def test_brand_alias_file():
    from places.brand import brand_aliases

    aliases = brand_aliases(ROOT / "reference/brand_alias.csv")
    assert "スタバ" in aliases[fold("スターバックス")]
    # A store named by the chain's other name (ドコモショップ for NTTドコモ) gets the chain's keys
    place_key = _place_key()
    keys = dict(place_key.keys_of("poi", "ドコモショップ 新宿店", None, lambda t: "", brand="NTTドコモ", aliases=aliases))
    assert keys[fold("ドコモ")] is True


def test_keys_of_names_in_other_languages():
    keys = dict(
        _place_key().keys_of(
            "poi", "両国国技館", None, lambda t: "", other_names=["Ryōgoku Kokugikan", "两国国技馆", None, "료고쿠 국기관"]
        )
    )
    assert keys["ryogokukokugikan"] is True
    assert keys["kokugikan"] is False
    assert keys["两国国技馆"] is True
    assert keys["료고쿠국기관"] is True
