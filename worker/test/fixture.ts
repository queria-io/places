// test/fixture/ の Parquet (make-fixture.py が作る小さな索引) を開く
import { openParquet, type Store } from "@queria-io/fdl-js";
import { fileStore } from "@queria-io/fdl-js/node";

import type { Tables } from "../src/source";

export const fixtureStore = (): Store => fileStore("test/fixture");

const MISSING = "uv run python worker/test/make-fixture.py で作る";

/** ファイルがあれば開く。無ければ空 */
const openIfAny = async (store: Store, key: string) => {
  const bytes = await store.size(key);
  return bytes === null ? [] : [await openParquet(store, { key, bytes, rows: 0 })];
};

const open = async (store: Store, key: string) => {
  const files = await openIfAny(store, key);
  if (files.length === 0) throw new Error(`${key} が無い。${MISSING}`);
  return files;
};

/** store を渡すと、フッターと行グループもそこから読む。place_keys は key_bucket ごとのファイル */
export const fixture = async (store: Store = fixtureStore()): Promise<Tables> => {
  await open(store, "prefix_places.parquet");
  return {
    key: (bucket) => openIfAny(store, `place_keys/key_bucket=${bucket}/data_0.parquet`),
    top: () => open(store, "prefix_places.parquet"),
    near: () => open(store, "nearby_places.parquet"),
    place: () => open(store, "places.parquet"),
  };
};
