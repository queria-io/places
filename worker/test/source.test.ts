import { afterEach, describe, expect, it, vi } from "vitest";

import { makeApp } from "../src/index";
import { indexOpener, versionName } from "../src/source";
import { fixture, fixtureBucket } from "./fixture";

const VERSION = "places-20261130-01a22e95";

describe("索引のファイルを読めないとき", () => {
  it("500 internal を返す", async () => {
    const { get } = fixtureBucket();
    let broken = false;
    const index = await fixture({
      get: (...args) => (broken ? Promise.reject(new Error("R2 を読めません")) : get(...args)),
    });
    broken = true;
    const app = makeApp(async () => index);
    const res = await app.request("/v1/autocomplete?q=しんじゅく");
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: { code: "internal" } });
  });
});

describe("versionName", () => {
  it("データセットのバージョンの ID から、日付と短い ID を取る", () => {
    expect(versionName("01a22e95-0000-7000-8000-000000000001")).toBe(VERSION);
  });
});

describe("indexOpener", () => {
  afterEach(() => vi.useRealTimers());

  it("目録と broad_prefixes を覚え、1 分たったら使用中のバージョンを裏で確かめ直す", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    const reads: string[] = [];
    const from = fixtureBucket(reads);
    const open = indexOpener();
    expect((await open({ from })).version).toBe(VERSION);
    const opened = reads.length;
    await open({ from });
    expect(reads).toHaveLength(opened);

    vi.advanceTimersByTime(60_001);
    const waiting: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => void waiting.push(p);
    expect((await open({ from, waitUntil })).version).toBe(VERSION);
    await Promise.all(waiting);
    expect(waiting).toHaveLength(1);
    const checked = reads.slice(opened);
    expect(checked[0]).toMatch(/^current\//);
    expect(checked.some((path) => path.includes("broad_prefixes"))).toBe(false);
  });

  it("確かめ直しに失敗したら、覚えているバージョンで答え続ける", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    const { get } = fixtureBucket();
    let down = false;
    const from: ReturnType<typeof fixtureBucket> = {
      get: (...args) => (down ? Promise.reject(new Error("down")) : get(...args)),
    };
    const open = indexOpener();
    await open({ from });
    vi.advanceTimersByTime(60_001);
    down = true;
    expect((await open({ from })).version).toBe(VERSION);
  });

  it("新しい isolate は、使用中のバージョンを指すファイルだけをバケットから読む", async () => {
    const kept = new Map<string, Response>();
    const cache = {
      match: async (url: string) => kept.get(url)?.clone(),
      put: async (url: string, res: Response) => void kept.set(url, res),
    };
    const reads: string[] = [];
    const from = fixtureBucket(reads);
    await indexOpener()({ from, cache });
    const opened = reads.length;
    expect((await indexOpener()({ from, cache })).version).toBe(VERSION);
    expect(reads.slice(opened).every((path) => path.startsWith("current/"))).toBe(true);
  });
});
