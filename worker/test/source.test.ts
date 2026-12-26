import { describe, expect, it, vi } from "vitest";

import { makeApp } from "../src/index";
import { cachedFiles, type Files, indexOpener, versionName } from "../src/source";
import { fixture, fixtureFiles } from "./fixture";

const VERSION = "places-20261130-01a22e95";

describe("索引のファイルを読めないとき", () => {
  it("500 internal を返す", async () => {
    const files = fixtureFiles();
    let broken = false;
    const read =
      <A extends unknown[], T>(f: (...args: A) => Promise<T>) =>
      (...args: A) =>
        broken ? Promise.reject(new Error("R2 を読めません")) : f(...args);
    const index = await fixture({ files: read(files.files), range: read(files.range) });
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
  it("目録と broad_prefixes を覚え、1 分たったら使用中のバージョンを裏で確かめ直す", async () => {
    const reads: string[] = [];
    const files = fixtureFiles(reads);
    let time = 0;
    const open = indexOpener(() => time);
    expect((await open(files)).version).toBe(VERSION);
    const opened = reads.length;
    await open(files);
    expect(reads).toHaveLength(opened);

    time = 60_001;
    const waiting: Promise<unknown>[] = [];
    expect((await open(files, (p) => waiting.push(p))).version).toBe(VERSION);
    await Promise.all(waiting);
    expect(reads.slice(opened).some((path) => path.startsWith("current/"))).toBe(true);
  });

  it("確かめ直しに失敗したら、覚えているバージョンで答え続ける", async () => {
    const files = fixtureFiles();
    let time = 0;
    const open = indexOpener(() => time);
    await open(files);
    time = 60_001;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const waiting: Promise<unknown>[] = [];
    const down: Files = { ...files, files: () => Promise.reject(new Error("down")) };
    expect((await open(down, (p) => waiting.push(p))).version).toBe(VERSION);
    await Promise.all(waiting);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("cachedFiles", () => {
  it("later を渡すと、キャッシュへの書き込みを待たずに返す", async () => {
    const bytes = new Uint8Array([1]).buffer;
    const writes: Promise<unknown>[] = [];
    const files = cachedFiles(
      { files: async () => bytes, range: async () => bytes },
      { match: async () => undefined, put: () => new Promise<void>(() => {}) },
      (p) => void writes.push(p),
    );
    expect(await files.range("builds/a", 0, 1)).toBe(bytes);
    expect(writes).toHaveLength(1);
  });

  const cache = () => {
    const kept = new Map<string, Response>();
    return {
      match: async (url: RequestInfo | URL) => kept.get(String(url))?.clone(),
      put: async (url: RequestInfo | URL, res: Response) => void kept.set(String(url), res),
    };
  };

  it("変わらないファイルは 1 回だけ読み、使用中のバージョンは毎回読む", async () => {
    const read: string[] = [];
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const files = cachedFiles(
      {
        files: async (path) => (read.push(path), path.endsWith("none") ? null : bytes),
        range: async (path, offset) => (read.push(`${path}@${offset}`), bytes),
      },
      cache(),
    );
    for (const path of ["builds/a", "current/b.json", "builds/none"]) {
      expect(await files.files(path)).toEqual(await files.files(path));
    }
    await files.range("builds/a", 1, 2);
    await files.range("builds/a", 1, 2);
    expect(read).toEqual([
      "builds/a",
      "current/b.json",
      "current/b.json",
      "builds/none",
      "builds/none",
      "builds/a@1",
    ]);
  });

  it("途中で切れて置かれた中身は使わず、読み直して置き直す", async () => {
    const bytes = new Uint8Array([1, 2]).buffer;
    const range = vi.fn<Files["range"]>(async () => bytes);
    const broken = cache();
    const cut = (url: RequestInfo | URL, res: Response) =>
      broken.put(url, new Response(new ArrayBuffer(0), res));
    const io = { files: async () => null, range };
    await cachedFiles(io, { ...broken, put: cut }).range("builds/a", 0, 2);
    const files = cachedFiles(io, broken);
    expect(await files.range("builds/a", 0, 2)).toEqual(bytes);
    expect(await files.range("builds/a", 0, 2)).toEqual(bytes);
    expect(range).toHaveBeenCalledTimes(2);
  });

  it("キャッシュが失敗しても読める", async () => {
    const down = {
      match: () => Promise.reject(new Error()),
      put: () => Promise.reject(new Error()),
    };
    expect(await cachedFiles(fixtureFiles(), down).files("current/none")).toBeNull();
    expect((await indexOpener()(cachedFiles(fixtureFiles(), down))).version).toBe(VERSION);
  });
});
