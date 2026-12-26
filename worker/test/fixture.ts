// test/index/ の小さな索引 (pnpm index:test が作る) を開く
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { type Index, indexOpener } from "../src/source";

const at = (path: string) => fileURLToPath(new URL("index/out/", import.meta.url).href) + path;

type Range = { offset: number; length: number };

/** 手元の索引を返す R2 のバケット。読むたびに、そのパスを reads に足す */
export const fixtureBucket = (reads: string[] = []) => ({
  get: async (path: string, options?: { range: Range }) => {
    reads.push(path);
    const data = await readFile(at(path)).catch(() => null);
    if (!data) return null;
    const { offset, length } = options?.range ?? { offset: 0, length: data.length };
    return {
      arrayBuffer: async () => new Uint8Array(data.subarray(offset, offset + length)).buffer,
    };
  },
});

export const fixture = (from = fixtureBucket()): Promise<Index> => indexOpener()({ from });
