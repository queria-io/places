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
  level: "prefecture" | "city" | "street_address" | "block_number" | "land_number";
  prefecture_code: string;
  local_government_code: string | null;
  street_address_id: string | null;
  latitude: number | null;
  longitude: number | null;
};

type Located = GeocoderSuggestion & { latitude: number; longitude: number };

const TYPE_BY_LEVEL: Record<GeocoderSuggestion["level"], string> = {
  prefecture: "prefecture",
  city: "municipality",
  street_address: "machiaza",
  block_number: "address",
  land_number: "address",
};

/** 住所の候補の種類。種類で絞った問い合わせは、このどれかを含むときだけジオコーダーに問い合わせる */
export const ADDRESS_TYPES: ReadonlySet<string> = new Set(Object.values(TYPE_BY_LEVEL));

/** ジオコーダーの最大の件数 */
const GEOCODER_MAX_LIMIT = 10;
/** 住所の候補を待つ時間 (ms)。過ぎたら問い合わせを打ち切る */
const TIMEOUT_MS = 1500;
/**
 * 場所の候補が出てから住所の候補を待つ時間 (ms)。打つ途中の補完なので、住所が遅れたら場所の候補だけを返す
 * (住所は足すだけの候補)
 */
export const ADDRESS_GRACE_MS = 150;
/**
 * この文字数以下の入力では住所の候補を引かない。2 文字までで住所として出るのは都道府県・市区町村・町字の名前で、
 * 場所の索引 (pref・city・town) に同じものがある。短い入力はジオコーダーで前方一致が広くなり重い
 */
const MIN_ADDRESS_INPUT = 2;

/** このデータセットの場所の種類と元のコード (place.sql の source_key)。町字は丁目の無いもの (町字 ID の下 3 桁が 000) だけ */
const sourceKeyOf = (s: GeocoderSuggestion): [string, string] | null => {
  if (s.level === "prefecture") return ["pref", `pref-${s.prefecture_code}`];
  if (s.level === "city" && s.local_government_code)
    return ["city", `city-${s.local_government_code}`];
  if (
    s.level === "street_address" &&
    s.local_government_code &&
    s.street_address_id?.endsWith("000")
  )
    return ["town", `town-${s.local_government_code}-${s.street_address_id.slice(0, 4)}`];
  return null;
};

const addressFields = (s: Located) => ({
  kind: "address" as const,
  name: s.address,
  address: null,
  lng: s.longitude,
  lat: s.latitude,
  primary_type: TYPE_BY_LEVEL[s.level],
  importance: 0,
});

export const addressPlace = async (s: Located): Promise<AddressPlace> => {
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
  if (
    geocoder === undefined ||
    !wantsAddress(types) ||
    [...input.trim()].length <= MIN_ADDRESS_INPUT
  ) {
    return [];
  }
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
      (s): s is Located => s.latitude !== null && s.longitude !== null,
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

/**
 * 場所の候補と住所の候補を並べて引く。住所の候補は、場所の候補が出てから graceMs だけ待ち、
 * 間に合わなければ空にする (問い合わせは TIMEOUT_MS まで後ろで続き、答えは捨てる)
 */
export const alongside = async <T>(
  places: Promise<T>,
  found: Promise<AddressPlace[]>,
  graceMs = ADDRESS_GRACE_MS,
): Promise<[T, AddressPlace[]]> => {
  const first = await places;
  const late = new Promise<AddressPlace[]>((resolve) => setTimeout(() => resolve([]), graceMs));
  return [first, await Promise.race([found, late])];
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
