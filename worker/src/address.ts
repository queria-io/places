// 住所の候補。住所の途中入力はジオコーダー (geocoder.queria.io の /v1/autocomplete) の規則で引き、
// 場所の候補と同じ形にして後ろに足す。ジオコーダーにはサービスバインディング (GEOCODER) で問い合わせる
import { placeUuid } from "./place-id";
import type { Place } from "./search";
import { typeFilter } from "./types";

/** 住所の候補。都道府県・市区町村・町字 (丁目の無いもの) はこのデータセットの場所の ID を持つ。番地と丁目は ID を持たない */
export type AddressPlace = Omit<Place, "place_id" | "kind"> & {
  place_id: string | null;
  kind: "address";
};

/** ジオコーダーの /v1/autocomplete の候補 1 件のうち、使う項目 */
type GeocoderSuggestion = {
  address: string;
  level: "pref" | "city" | "machiaza" | "block" | "parcel";
  prefecture_code: string;
  lg_code: string | null;
  machiaza_id: string | null;
  lat: number | null;
  lng: number | null;
};

const TYPE_BY_LEVEL: Record<GeocoderSuggestion["level"], string> = {
  pref: "prefecture",
  city: "municipality",
  machiaza: "machiaza",
  block: "address",
  parcel: "address",
};

/** 住所の候補の種類。種類で絞った問い合わせは、このどれかを含むときだけジオコーダーに問い合わせる */
export const ADDRESS_TYPES: ReadonlySet<string> = new Set(Object.values(TYPE_BY_LEVEL));

/** ジオコーダーの最大の件数 */
const GEOCODER_MAX_LIMIT = 10;
/** 住所の候補を待つ時間 (ms)。過ぎたら場所の候補だけを返す */
const TIMEOUT_MS = 1500;

/** このデータセットの場所の種類と元のコード (place.sql の source_key)。町字は丁目の無いもの (町字 ID の下 3 桁が 000) だけ */
const sourceKeyOf = (s: GeocoderSuggestion): [string, string] | null => {
  if (s.level === "pref") return ["pref", `pref-${s.prefecture_code}`];
  if (s.level === "city" && s.lg_code) return ["city", `city-${s.lg_code}`];
  if (s.level === "machiaza" && s.lg_code && s.machiaza_id?.endsWith("000"))
    return ["town", `town-${s.lg_code}-${s.machiaza_id.slice(0, 4)}`];
  return null;
};

const addressFields = (s: GeocoderSuggestion & { lat: number; lng: number }) => ({
  kind: "address" as const,
  name: s.address,
  address: null,
  lng: s.lng,
  lat: s.lat,
  primary_type: TYPE_BY_LEVEL[s.level],
  importance: 0,
});

export const addressPlace = async (
  s: GeocoderSuggestion & { lat: number; lng: number },
): Promise<AddressPlace> => {
  const sourceKey = sourceKeyOf(s);
  return {
    place_id: sourceKey ? await placeUuid(`jp-${sourceKey[1]}`) : null,
    source: sourceKey ? sourceKey[0] : "address",
    ...addressFields(s),
  };
};

export const wantsAddress = (types?: readonly string[]): boolean =>
  types === undefined || types.some((t) => ADDRESS_TYPES.has(t));

/** 住所の候補を引く。ジオコーダーが無い・答えない・誤りを返すときは空 */
export const addresses = async (
  geocoder: Fetcher | undefined,
  input: string,
  limit: number,
  types?: readonly string[],
  excludeTypes?: readonly string[],
): Promise<AddressPlace[]> => {
  if (geocoder === undefined || !wantsAddress(types)) return [];
  const params = new URLSearchParams({
    address: input,
    limit: String(Math.min(limit, GEOCODER_MAX_LIMIT)),
  });
  try {
    const res = await geocoder.fetch(`https://geocoder.queria.io/v1/autocomplete?${params}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { results: GeocoderSuggestion[] };
    const located = body.results.filter(
      (s): s is GeocoderSuggestion & { lat: number; lng: number } =>
        s.lat !== null && s.lng !== null,
    );
    return (await Promise.all(located.map(addressPlace))).filter((p) =>
      typeFilter(types, excludeTypes)(p.primary_type),
    );
  } catch (e) {
    // 住所の候補は足すだけなので、引けなくても場所の候補は返す
    console.error("places: geocoder", e);
    return [];
  }
};

/** 場所の候補の後ろに、同じ場所でない住所の候補を足して limit 件にする */
export const withAddresses = (
  places: readonly Place[],
  found: readonly AddressPlace[],
  limit: number,
): (Place | AddressPlace)[] => {
  const ids = new Set(places.map((p) => p.place_id));
  return [...places, ...found.filter((a) => a.place_id === null || !ids.has(a.place_id))].slice(
    0,
    limit,
  );
};
