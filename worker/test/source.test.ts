import type { Store } from "@queria-io/fdl-js";
import { describe, expect, it } from "vitest";

import { makeApp } from "../src/index";
import { datasetStore, datasetUrl, loadTables, Unavailable } from "../src/source";
import { fixture, fixtureStore } from "./fixture";

/** 呼ばれた URL とヘッダーを覚え、status を返す fetch */
const recording = (status: number) => {
  const calls: { url: string; headers: Headers }[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers) });
    return new Response(status === 200 ? "01a22a7f" : null, { status });
  };
  return { calls, fetch };
};

describe("datasetStore", () => {
  it("data.queria.io のデータセットの URL を、渡したヘッダーを付けて読む", async () => {
    const { calls, fetch } = recording(200);
    const store = datasetStore("queria/places_search", {
      fetch,
      headers: { Authorization: "Bearer qk_test" },
    });
    expect(await store.text("refs/heads/main")).toBe("01a22a7f");
    expect(calls[0]?.url).toBe(
      "https://data.queria.io/datasets/queria/places_search/refs/heads/main",
    );
    expect(calls[0]?.headers.get("Authorization")).toBe("Bearer qk_test");
  });

  it.each([401, 403, 429, 503])("%i は Unavailable にする", async (status) => {
    const { fetch } = recording(status);
    const store = datasetStore("queria/places_search", { fetch });
    await expect(store.range("data/a.parquet", 0, 8)).rejects.toBeInstanceOf(Unavailable);
  });
});

describe("行グループを読めないとき", () => {
  it("502 internal を返す", async () => {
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
    const app = makeApp(async () => ({ version: "places_search-20261130-test", tables }));
    const res = await app.request("/v1/autocomplete?q=しんじゅく", {}, { DATASET: "" });
    expect(res.status).toBe(502);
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
    expect(first.version).toBe("places_search-20261130-01a22e95");
    expect(await load()).toBe(first);
    await Promise.all(pending);
    state.main = V2;
    expect(await load()).toBe(first);
    await Promise.all(pending);
    expect((await load()).version).toBe("places_search-20261201-01a22e95");
  });
});
