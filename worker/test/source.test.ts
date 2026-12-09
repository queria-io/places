import type { Store } from "@queria-io/fdl-js";
import { describe, expect, it } from "vitest";

import { makeApp } from "../src/index";
import { cachedStore, datasetStore, datasetUrl, loadTables, Unavailable } from "../src/source";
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
    const store = datasetStore("queria/places", {
      fetch,
      headers: { Authorization: "Bearer qk_test" },
    });
    expect(await store.text("refs/heads/main")).toBe("01a22a7f");
    expect(calls[0]?.url).toBe("https://data.queria.io/datasets/queria/places/refs/heads/main");
    expect(calls[0]?.headers.get("Authorization")).toBe("Bearer qk_test");
  });

  it("自分の R2 バケットを渡すと、datasets/<データセット>/ の下を読み、data.queria.io は読まない", async () => {
    const keys: string[] = [];
    const bucket = {
      head: async () => null,
      get: async (key: string) => {
        keys.push(key);
        return { text: async () => "01a22a7f" };
      },
    } as unknown as R2Bucket;
    const store = datasetStore("queria/places", bucket);
    expect(await store.text("refs/heads/main")).toBe("01a22a7f");
    expect(keys).toEqual(["datasets/queria/places/refs/heads/main"]);
  });

  it.each([401, 403, 429, 503])("%i は Unavailable にする", async (status) => {
    const { fetch } = recording(status);
    const store = datasetStore("queria/places", { fetch });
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
    const app = makeApp(async () => ({ version: "places-20261130-test", tables }));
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
    expect(first.version).toBe("places-20261130-01a22e95");
    expect(await load()).toBe(first);
    await Promise.all(pending);
    state.main = V2;
    expect(await load()).toBe(first);
    await Promise.all(pending);
    expect((await load()).version).toBe("places-20261201-01a22e95");
  });
});

describe("cachedStore", () => {
  /** match と put だけを持つ、メモリの Cache */
  const memoryCache = () => {
    const kept = new Map<string, Response>();
    const cache = {
      match: async (url: RequestInfo | URL) => kept.get(String(url))?.clone(),
      put: async (url: RequestInfo | URL, res: Response) => {
        kept.set(String(url), res);
      },
    };
    return { cache, kept };
  };
  /** 読んだキーを覚える store */
  const counting = () => {
    const reads: string[] = [];
    const store: Store = {
      text: async (key) => {
        reads.push(key);
        return `text of ${key}`;
      },
      size: async () => 8,
      range: async (key, offset, length) => {
        reads.push(`${key}@${offset}+${length}`);
        return new Uint8Array(length).fill(offset).buffer;
      },
    };
    return { store, reads };
  };

  it("中身の変わらないオブジェクトは 2 回目から Cache API から読む", async () => {
    const { store, reads } = counting();
    const { cache } = memoryCache();
    const s = cachedStore(store, cache, "https://fdl.invalid/object/test/");
    const file = "tables/main/place_key/key_bucket=2/a.parquet";
    expect(new Uint8Array(await s.range(file, 3, 2))).toEqual(new Uint8Array([3, 3]));
    expect(new Uint8Array(await s.range(file, 3, 2))).toEqual(new Uint8Array([3, 3]));
    expect(await s.text("versions/v1/tables.json")).toBe("text of versions/v1/tables.json");
    expect(await s.text("versions/v1/tables.json")).toBe("text of versions/v1/tables.json");
    expect(reads).toEqual([`${file}@3+2`, "versions/v1/tables.json"]);
  });

  it("無いファイルは置かず、毎回読む", async () => {
    const { cache, kept } = memoryCache();
    const reads: string[] = [];
    const missing: Store = {
      text: async (key) => {
        reads.push(key);
        return null;
      },
      size: async () => null,
      range: async () => new ArrayBuffer(0),
    };
    const s = cachedStore(missing, cache, "https://fdl.invalid/object/test/");
    expect(await s.text("versions/v1/version.json")).toBeNull();
    expect(await s.text("versions/v1/version.json")).toBeNull();
    expect(reads).toHaveLength(2);
    expect(kept.size).toBe(0);
  });

  it("Cache API に失敗したら store から読む", async () => {
    const { store, reads } = counting();
    const broken = {
      match: async () => {
        throw new Error("cache is down");
      },
      put: async () => {
        throw new Error("cache is down");
      },
    };
    const s = cachedStore(store, broken, "https://fdl.invalid/object/test/");
    expect(await s.text("versions/v1/tables.json")).toBe("text of versions/v1/tables.json");
    expect(new Uint8Array(await s.range("tables/a.parquet", 1, 1))).toEqual(new Uint8Array([1]));
    expect(reads).toHaveLength(2);
  });

  it("refs は 60 秒置き、無い expired.json は無いまま置く", async () => {
    const { store, reads } = counting();
    const { cache, kept } = memoryCache();
    const s = cachedStore(store, cache, "https://fdl.invalid/object/test/");
    const absent: Store = { ...store, text: async (key) => (reads.push(key), null) };
    const a = cachedStore(absent, cache, "https://fdl.invalid/object/test/");
    for (let i = 0; i < 2; i++) {
      expect(await s.text("refs/heads/main")).toBe("text of refs/heads/main");
      expect(await a.text("versions/v1/expired.json")).toBeNull();
    }
    expect(reads).toEqual(["refs/heads/main", "versions/v1/expired.json"]);
    const ttl = (key: string) =>
      kept.get(`https://fdl.invalid/object/test/text/${key}`)?.headers.get("cache-control");
    expect(ttl("refs/heads/main")).toBe("public, max-age=60");
    expect(ttl("versions/v1/expired.json")).toBe("public, max-age=60");
  });
});
