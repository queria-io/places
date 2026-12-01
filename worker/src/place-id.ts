// 場所の ID。国・種類・元のコード (jp-station-003766) から UUID v5 (RFC 9562) を作る。
// dbt (macros/place_uuid.sql) と places_search/place_id.py も同じ規則で作り、cases/place_id.json で試験する

/** 名前空間。uuid5(NAMESPACE_URL, "https://places-search.queria.io/")。変えない */
const NAMESPACE = "2793c141cbcf55659130086d989b3960";

const hexBytes = (hex: string): number[] =>
  Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(2 * i, 2 * i + 2), 16));

const hexOf = (buf: ArrayBuffer): string =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** 文字列から UUID v5 を作る。版の 4 ビットを 5、変種の 2 ビットを 10 にする */
export const placeUuid = async (name: string): Promise<string> => {
  const data = new Uint8Array([...hexBytes(NAMESPACE), ...new TextEncoder().encode(name)]);
  const h = hexOf(await crypto.subtle.digest("SHA-1", data));
  const variant = ((parseInt(h.slice(16, 17), 16) & 3) | 8).toString(16);
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    `5${h.slice(13, 16)}`,
    `${variant}${h.slice(17, 20)}`,
    h.slice(20, 32),
  ].join("-");
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 渡された ID を place の place_id にする。UUID は小文字にそろえる。UUID にする前の ID も引けるようにする:
 * poi-<GERS ID> は GERS ID、ほか (station-003766 など) は国を付けた jp-station-003766 の UUID v5
 */
export const currentPlaceId = async (id: string): Promise<string> => {
  if (UUID.test(id)) return id.toLowerCase();
  if (id.startsWith("poi-")) return id.slice("poi-".length);
  if (/^[a-z]+-./.test(id)) return placeUuid(`jp-${id}`);
  return id;
};
