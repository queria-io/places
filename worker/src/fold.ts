// 検索キーの正規化。places_search/fold.py と同じ規則にする (どちらも cases/fold.json で試す)
const SMALL = "ァィゥェォッャュョヮヵヶ";
const LARGE = "アイウエオツヤユヨワカケ";
/** 結合文字 (濁点・半濁点・アクセント) */
const MARKS = /\p{Mn}/gu;
/** 空白・長音符・中黒・ダッシュ・括弧・句読点 */
const DROP = /[\sー・\-‐-―−~〜.,'"()[\]、。「-』【】/]/g;

const katakana = (c: string): string => {
  const code = c.codePointAt(0) ?? 0;
  return code >= 0x3041 && code <= 0x3096 ? String.fromCodePoint(code + 0x60) : c;
};

const large = (c: string): string => {
  const i = SMALL.indexOf(c);
  return i < 0 ? c : LARGE[i];
};

/** NFKC・小文字・ひらがなをカタカナ・結合文字を外す・小書きの仮名を大きく・空白と記号を除く */
export const fold = (s: string): string =>
  Array.from(
    Array.from(s.normalize("NFKC").toLowerCase(), katakana)
      .join("")
      .normalize("NFD")
      .replace(MARKS, "")
      .normalize("NFC"),
    large,
  )
    .join("")
    .replace(DROP, "");
