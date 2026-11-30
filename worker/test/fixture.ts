// test/fixture/ の Parquet (make-fixture.py が作る小さな索引) を開く
import { openParquet, type Store } from "@queria-io/fdl-js";
import { fileStore } from "@queria-io/fdl-js/node";

import type { Tables } from "../src/source";

export const fixtureStore = (): Store => fileStore("test/fixture");

const open = async (store: Store, key: string) => {
  const bytes = await store.size(key);
  if (bytes === null)
    throw new Error(`${key} が無い。uv run python worker/test/make-fixture.py で作る`);
  return [await openParquet(store, { key, bytes, rows: 0 })];
};

/** store を渡すと、行グループもそこから読む */
export const fixture = async (store: Store = fixtureStore()): Promise<Tables> => ({
  key: await open(store, "place_key.parquet"),
  top: await open(store, "place_top.parquet"),
  near: await open(store, "place_near.parquet"),
  place: await open(store, "place.parquet"),
});
