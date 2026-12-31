// 実際のローカル公開先とミラーを一時フォルダ内で作る。外部のデータは読まない。
import { DuckDBInstance } from "@duckdb/node-api";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { mirrorSource } from "../scripts/mirror-source.ts";

const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

it.each(["old", "new"])(
  "reads a %s mirror, including an empty table and position deletes",
  async (mode) => {
    const root = await mkdtemp(join(tmpdir(), "places-"));
    const work = join(root, "work"),
      site = join(root, "site"),
      folder = join(root, "copy");
    const url = pathToFileURL(site).href + "/";
    const run = (...args: string[]) =>
      execFileSync("fdl", args, {
        cwd: work,
        encoding: "utf8",
        env: { ...process.env, HOME: root, FDL_AUTHOR_NAME: "Test" },
      }).trim();
    const instance = await DuckDBInstance.create(":memory:");
    const db = await instance.connect();
    try {
      await mkdir(site);
      await mkdir(work);
      run("init", "--name", "shop");
      run("host", "add", site, "--url", url);
      const source = join(work, "datapackage.json");
      await writeFile(
        source,
        JSON.stringify({
          ...(await json(source)),
          "fdl:ducklake": { catalog: "metadata.db", path: "tables/" },
          licenses: ["CC0-1.0"],
        }),
      );
      const home = work.replaceAll("'", "''");
      await db.run("INSTALL ducklake; LOAD ducklake");
      await db.run(
        `ATTACH 'ducklake:${home}/metadata.db' AS lake (DATA_PATH '${home}/tables/', DATA_INLINING_ROW_LIMIT 0)`,
      );
      await db.run(
        "CREATE SCHEMA lake.search; CREATE TABLE lake.search.pin AS SELECT range::INTEGER AS id FROM range(1,4);CREATE TABLE lake.search.blank(id INTEGER);DELETE FROM lake.search.pin WHERE id=2;DETACH lake",
      );
      const commit = run("commit", "-m", "test");
      run("publish", commit);
      const file = join(site, "datapackage-" + commit + ".json");
      const manifest = await json(file);
      expect(
        manifest.resources.find((r: { name: string }) => r.name === "search.pin")["fdl:files"],
      ).toBeDefined();
      {
        if (mode === "new") {
          for (const resource of manifest.resources)
            if (resource.type === "table") {
              delete resource.path;
              delete resource["fdl:files"];
            }
          const content = JSON.stringify(manifest);
          await writeFile(file, content);
          const path = join(site, "datapackage.json");
          const listing = await json(path);
          listing.resources[0].hash =
            "sha256:" + createHash("sha256").update(content).digest("hex");
          await writeFile(path, JSON.stringify(listing));
        }
        const target = join(folder, mode);
        run("mirror", url, target, "--interval-ms", "0");
        const snapshot = await mirrorSource(target).snapshot({ db, requested: ["pin", "blank"] });
        expect(snapshot.version).toEqual(commit);
        const rows = await db.runAndReadAll(
          "select id from " + snapshot.tables.pin.relation + " order by id",
        );
        expect(rows.getRows()).toEqual([[1], [3]]);
        expect(
          (await db.runAndReadAll("select * from " + snapshot.tables.blank.relation)).getRows(),
        ).toEqual([]);
      }
    } finally {
      db.closeSync();
      instance.closeSync();
      await rm(root, { recursive: true, force: true });
    }
  },
  90000,
);
