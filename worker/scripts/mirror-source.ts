// pnpm mirror で手元に写した places データセットを、索引の元にする。
// data.queria.io から直接読むと、1 分あたりの回数の上限を超えるため、先に写す (pnpm mirror)
import { open, tableFiles, type Version } from "@queria-io/fdl-files";
import { fileStore, parquetRelation } from "@queria-io/fdl-files/node";
import { describeSource, type SourcePlugin, type SourceTable } from "static-db-builder/build";

/** 0 行の表はファイルを持たないので、バージョンにある列の定義から作る。型は Iceberg の名前で、DuckDB もそのまま読める */
const emptyTable = ({ manifest }: Version, name: string): string => {
  const fields = manifest.resources.find((r) => r.name === `search.${name}`)?.schema?.fields ?? [];
  const columns = fields.map((f) => `NULL::${f["fdl:type"]} AS "${f.name}"`);
  return `(SELECT ${columns.join(", ")} WHERE false)`;
};

/** folder に写したデータセットの、最新のバージョンの表 (スキーマは search) */
export const mirrorSource = (folder: string): SourcePlugin => ({
  async snapshot({ db, table, requested }) {
    const version = await open(fileStore(folder));
    const names = [...new Set([...(table ? [table] : []), ...requested])];
    const tables: Record<string, SourceTable> = {};
    for (const name of names) {
      const files = tableFiles(version, `search.${name}`);
      if (!files) throw new Error(`search.${name} がありません`);
      const relation = `mirror_${name}`;
      const rows = files.length ? parquetRelation(folder, files) : emptyTable(version, name);
      await db.run(`CREATE OR REPLACE TEMP VIEW ${relation} AS SELECT * FROM ${rows}`);
      tables[name] = { relation, schema: await describeSource(db, relation), stored: true };
    }
    return { version: version.commit, primary: table ?? names[0] ?? "", tables };
  },
});
