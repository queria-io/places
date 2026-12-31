// FDL 0.51.0 and bcc0182. Each dataset contains rows 1, 2 and 3 with row 2 deleted.
// The old fixture has only the delete Parquet. The new one has only the Puffin vector.
import { expect, it } from "vitest";
import objects from "./fdl-objects.json";
import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileStore, parquetRelation } from "@queria-io/fdl-files/node";
import { open, tableFiles, readTable } from "@queria-io/fdl-files";
it.each(["old", "new"] as const)("mirror %s", async (kind) => {
  const folder = await mkdtemp(join(tmpdir(), "places-"));
  try {
    for (const [key, value] of Object.entries(objects[kind])) {
      const dest = join(folder, key);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, Buffer.from(value, "base64"));
    }
    const store = fileStore(folder);
    const version = await open(store);
    const rows = await readTable<{ id: bigint }>(store, version, "search.pin");
    expect(rows.map((r) => Number(r.id))).toEqual([1, 3]);
    const sql = parquetRelation(folder, tableFiles(version, "search.pin") ?? []);
    expect(sql).toContain("QUALIFY row_number() OVER () - 1 NOT IN");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
