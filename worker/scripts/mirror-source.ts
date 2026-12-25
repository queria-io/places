// fdl mirror で手元に写した places データセットを、索引の元にする。
// data.queria.io から直接読むと、1 分あたりの回数の上限を超えるため、先に写す (pnpm mirror)
import { readVersion, resolve, tableFiles } from "@queria-io/fdl";
import { fileStore } from "@queria-io/fdl/node";
import { describeSource, type SourcePlugin, type SourceTable } from "static-db-builder/build";

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** folder に写したデータセットの、refs/heads/main が指すバージョンの表 (スキーマは search) */
export const mirrorSource = (folder: string): SourcePlugin => ({
  async snapshot({ db, table, requested }) {
    const store = fileStore(folder);
    const version = await readVersion(store, await resolve(store, "refs/heads/main"));
    const names = [...new Set([...(table ? [table] : []), ...requested])];
    const tables: Record<string, SourceTable> = {};
    for (const name of names) {
      const files = tableFiles(version, `search.${name}`);
      if (!files?.length) throw new Error(`search.${name} がありません`);
      if (files.some((f) => f.deletes)) throw new Error(`search.${name} に削除ファイルがあります`);
      const relation = `mirror_${name}`;
      const paths = files.map((f) => quote(`${folder}/${f.key}`)).join(", ");
      await db.run(
        `CREATE OR REPLACE TEMP VIEW ${relation} AS SELECT * FROM read_parquet([${paths}], hive_partitioning = false)`,
      );
      tables[name] = { relation, schema: await describeSource(db, relation), stored: true };
    }
    return { version: version.record.id, primary: table ?? names[0] ?? "", tables };
  },
});
