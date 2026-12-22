import type { Store } from "@queria-io/fdl";
import { datasetUrl } from "../src/api/dataset";
import { Unavailable } from "../src/api/errors";
import { describe, expect, it } from "vitest";

import { makeApp } from "../src/index";
import { loadTables } from "../src/source";
import { fixture, fixtureStore } from "./fixture";

describe("行グループを読めないとき", () => {
  it("500 internal を返す", async () => {
    // フッターまでは読め、そのあとの行グループの読みだけ失敗する (上限の超過やトークンの失効)
    const files = fixtureStore();
    let broken = false;
    const store: Store = {
      text: (key) => files.text(key),
      size: (key) => files.size(key),
      range: (key, offset, length) =>
        broken
          ? Promise.reject(new Unavailable("索引を読めません"))
          : files.range(key, offset, length),
    };
    const tables = await fixture(store);
    broken = true;
    const app = makeApp(async () => ({ version: "places-20261130-test", tables }));
    const res = await app.request("/v1/autocomplete?q=しんじゅく", {}, { DATASET: "" });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: { code: "internal" } });
  });
});

describe("loadTables", () => {
  const V1 = "01a22e95-0000-7000-8000-000000000001";
  const V2 = "01a22e95-0000-7000-8000-000000000002";
  /** refs/heads/main が main を指す、表の無いデータセットを返す fetch */
  const repo = (state: { main: string }) => async (input: RequestInfo | URL) => {
    const key = String(input).replace(datasetUrl("test/refs"), "");
    const body: Record<string, string> = {
      "fdl.json": JSON.stringify({ fdl: "0.1", id: "test" }),
      "refs/heads/main": state.main,
      [`versions/${V1}/version.json`]: JSON.stringify({
        fdl: "0.1",
        id: V1,
        created_at: "2026-11-30T00:00:00Z",
      }),
      [`versions/${V2}/version.json`]: JSON.stringify({
        fdl: "0.1",
        id: V2,
        created_at: "2026-12-01T00:00:00Z",
      }),
      [`versions/${V1}/tables.json`]: JSON.stringify({ tables: {} }),
      [`versions/${V2}/tables.json`]: JSON.stringify({ tables: {} }),
    };
    return key in body ? new Response(body[key]) : new Response(null, { status: 404 });
  };
  const noCache = { get: async () => undefined, put: async () => {} };

  it("覚えたバージョンで答え、refs/heads/main は裏で読み直して次から新しいバージョンを読む", async () => {
    const state = { main: V1 };
    const pending: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => {
      pending.push(p);
    };
    const load = () => loadTables("test/refs", { fetch: repo(state) }, noCache, waitUntil);
    const first = await load();
    expect(first.version).toBe("places-20261130-01a22e95");
    expect(await load()).toBe(first);
    await Promise.all(pending);
    state.main = V2;
    expect(await load()).toBe(first);
    await Promise.all(pending);
    expect((await load()).version).toBe("places-20261201-01a22e95");
  });
});
