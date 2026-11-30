import { defineConfig } from "vitest/config";

// 正規化と並べ方は Worker の外 (Node) で試す。索引は test/fixture/ (test/make-fixture.py) を手元のファイルから読む
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
