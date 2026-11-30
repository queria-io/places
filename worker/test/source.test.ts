import type { Store } from "@queria-io/fdl-js";
import { describe, expect, it } from "vitest";

import { makeApp } from "../src/index";
import { backgroundRefresh, datasetStore, Unavailable } from "../src/source";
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

describe("backgroundRefresh", () => {
  it("期限を過ぎても前の値をすぐ返し、裏で読み直す", async () => {
    let clock = 0;
    let n = 0;
    let release = () => {};
    const load = () =>
      ++n === 1 ? Promise.resolve(1) : new Promise<number>((r) => (release = () => r(n)));
    const get = backgroundRefresh(load, 100, () => clock);
    expect(await get()).toBe(1);
    clock = 200;
    const pending: Promise<unknown>[] = [];
    expect(await get((w) => pending.push(w))).toBe(1);
    expect(await get()).toBe(1);
    expect(n).toBe(2);
    release();
    await Promise.all(pending);
    expect(await get()).toBe(2);
  });

  it("読み直しに失敗したら前の値を使い続ける", async () => {
    let clock = 0;
    let n = 0;
    const load = () => (++n === 1 ? Promise.resolve("a") : Promise.reject(new Error("down")));
    const get = backgroundRefresh(load, 100, () => clock);
    expect(await get()).toBe("a");
    clock = 200;
    const pending: Promise<unknown>[] = [];
    expect(await get((w) => pending.push(w))).toBe("a");
    await Promise.all(pending);
    expect(await get()).toBe("a");
  });
});
