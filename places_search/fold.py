"""Search key normalization. Keep in sync with worker/src/fold.ts (both are tested with cases/fold.json)."""

import re
import unicodedata

_SMALL = str.maketrans("ァィゥェォッャュョヮヵヶ", "アイウエオツヤユヨワカケ")
# Spaces, the long vowel mark, the middle dot, dashes, brackets and punctuation
_DROP = re.compile(r"[\sー・\-‐-―−~〜.,'\"()\[\]、。「-』【】/]")


def _katakana(c: str) -> str:
    return chr(ord(c) + 0x60) if "ぁ" <= c <= "ゖ" else c


def fold(s: str) -> str:
    """NFKC, lower case, hiragana to katakana, no combining marks (voicing marks, accents),
    large kana, no spaces or symbols."""
    s = "".join(map(_katakana, unicodedata.normalize("NFKC", s).lower()))
    s = "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")
    return _DROP.sub("", unicodedata.normalize("NFC", s).translate(_SMALL))
