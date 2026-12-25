// test/index/ の小さな索引 (pnpm index:test が作る) を開く
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { type Files, type Index, indexOpener } from "../src/source";

const at = (path: string) => fileURLToPath(new URL("index/out/", import.meta.url).href) + path;

/** 索引のファイルを手元から読む。ファイル全体を読むたびに、そのパスを reads に足す */
export const fixtureFiles = (reads: string[] = []): Files => ({
  files: async (path) => {
    reads.push(path);
    return readFile(at(path)).then(
      (b) => new Uint8Array(b).buffer,
      () => null,
    );
  },
  range: async (path, offset, length) =>
    new Uint8Array((await readFile(at(path))).subarray(offset, offset + length)).buffer,
});

export const fixture = (files: Files = fixtureFiles()): Promise<Index> => indexOpener()(files);
