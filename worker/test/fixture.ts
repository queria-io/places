// test/fixture/ の Parquet (make-fixture.py が作る小さな索引) を開く
import { openParquet } from "@queria-io/fdl-js";
import { fileStore } from "@queria-io/fdl-js/node";

import type { Tables } from "../src/source";

const store = fileStore("test/fixture");

const open = async (key: string) => {
  const bytes = await store.size(key);
  if (bytes === null)
    throw new Error(`${key} が無い。uv run python worker/test/make-fixture.py で作る`);
  return [await openParquet(store, { key, bytes, rows: 0 })];
};

export const fixture = async (): Promise<Tables> => ({
  key: await open("place_key.parquet"),
  top: await open("place_top.parquet"),
  near: await open("place_near.parquet"),
  place: await open("place.parquet"),
});
