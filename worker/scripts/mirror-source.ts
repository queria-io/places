// 配信元に繰り返し接続せず、fdl mirror が作成したローカル Iceberg から索引を作る。
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describeSource, type SourcePlugin, type SourceTable } from "static-db-builder/build";

export const mirrorSource = (folder: string): SourcePlugin => ({
  async snapshot({ db, table, requested }) {
    const list = JSON.parse(await readFile(resolve(folder, "datapackage.json"), "utf8"));
    const commit = list.resources[0]?.["fdl:commit"];
    if (
      list.resources.length !== 1 ||
      typeof commit !== "string" ||
      !/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(commit)
    )
      throw Error("Invalid mirror");
    const names = [...new Set([...(table ? [table] : []), ...requested])];
    const tables: Record<string, SourceTable> = {};
    await db.run("INSTALL iceberg; LOAD iceberg");
    for (const name of names) {
      if (!/^[a-zA-Z0-9_]+$/.test(name)) throw Error("Invalid table: " + name);
      const relation = "mirror_" + name;
      const path = resolve(
        folder,
        ".fdl-mirror",
        commit,
        "search." + name,
        "metadata/v1.metadata.json",
      ).replaceAll("'", "''");
      await db.run(
        "CREATE OR REPLACE TEMP VIEW " +
          relation +
          " AS SELECT * FROM iceberg_scan('" +
          path +
          "')",
      );
      tables[name] = { relation, schema: await describeSource(db, relation), stored: true };
    }
    return { version: commit, primary: table ?? names[0] ?? "", tables };
  },
});
