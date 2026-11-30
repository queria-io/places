import type { Store } from "@queria-io/fdl-js";
import { describe, expect, it } from "vitest";

import { makeApp } from "../src/index";
import { datasetStore, latest, Unavailable } from "../src/source";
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

describe("latest", () => {
  /** 呼ばれるたびに次の値を返す read と、渡された裏の処理 */
  const counting = (fail = false) => {
    let n = 0;
    const read = async () => {
      n += 1;
      if (fail && n > 1) throw new Error("refs を読めない");
      return n;
    };
    const pending: Promise<unknown>[] = [];
    return {
      read,
      waitUntil: (p: Promise<unknown>) => {
        pending.push(p);
      },
      pending,
    };
  };

  it("最初は読み終わるのを待ち、そのあとは覚えた値をすぐ返して裏で読み直す", async () => {
    const { read, waitUntil, pending } = counting();
    const get = latest(read);
    expect(await get(waitUntil)).toBe(1);
    expect(pending).toHaveLength(0);
    expect(await get(waitUntil)).toBe(1);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(await get(waitUntil)).toBe(2);
  });

  it("最初の読みに失敗したら、次の呼び出しで読み直す", async () => {
    let n = 0;
    const get = latest(async () => {
      n += 1;
      if (n === 1) throw new Error("refs を読めない");
      return n;
    });
    await expect(get()).rejects.toThrow("refs を読めない");
    expect(await get()).toBe(2);
  });

  it("裏の読み直しは同時に 1 本だけ走らせる", async () => {
    const { read, waitUntil, pending } = counting();
    const get = latest(read);
    await get(waitUntil);
    await Promise.all([get(waitUntil), get(waitUntil), get(waitUntil)]);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(await get(waitUntil)).toBe(2);
    expect(pending).toHaveLength(2);
  });

  it("裏の読み直しに失敗したら、覚えた値を使い続ける", async () => {
    const { read, waitUntil, pending } = counting(true);
    const get = latest(read);
    expect(await get(waitUntil)).toBe(1);
    expect(await get(waitUntil)).toBe(1);
    await Promise.all(pending);
    expect(await get(waitUntil)).toBe(1);
  });
});
