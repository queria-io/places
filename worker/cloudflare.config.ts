// Worker の設定。--mode で出し先を選ぶ
// - 指定なし (cf deploy・cf build は production): 本番 (places.queria.io)
// - stg: stg (places.stg.queria.io)。pnpm run deploy:stg
// - development: 手元の開発 (pnpm dev)。cf dev の既定
// - self-host: 自分の Cloudflare アカウントへのデプロイ (pnpm self-host)
import { bindings, defineConfig } from "cf/config";

const compatibilityDate = "2025-12-01";
const entrypoint = "src/index.ts";
// 索引を置く R2 のバケット。pnpm index (sdb.config.ts) が書き、使用中のバージョンを src/source.ts が読む
const STG_INDEX = "places-index-stg";
// 呼び出しのログ (URL に検索語が入る) は Workers Logs に残さない。console.log は残る
const observability = {
  enabled: true,
  headSamplingRate: 1,
  redactQueryString: true,
  logs: { invocationLogs: false },
  issues: { enabled: true },
};

export default defineConfig(({ mode }) => {
  switch (mode) {
    // stg のキーの照合は queria-api-keys-stg。
    // workers.dev と preview URL は出さない（入口は stg のドメインだけ）
    case "stg":
      return {
        worker: {
          name: "queria-places-stg",
          compatibilityDate,
          entrypoint,
          workersDev: false,
          previewUrls: false,
          observability,
          domains: ["places.stg.queria.io"],
          env: {
            INDEX: bindings.r2({ name: STG_INDEX }),
            KEYS: bindings.worker({ worker: "queria-api-keys-stg" }),
          },
        },
      };
    // 索引は、手元に作らずに済むよう stg のバケットをそのまま読む (remote)。別のアカウントでは R2_INDEX_BUCKET に
    // 自分のバケットを入れる。API キーの照合 (KEYS) は置かない
    case "development":
      return {
        worker: {
          name: "places",
          compatibilityDate,
          entrypoint,
          workersDev: true,
          env: {
            INDEX: bindings.r2({ name: process.env.R2_INDEX_BUCKET ?? STG_INDEX, remote: true }),
          },
        },
      };
    // 索引は、自分の R2 バケット places-index を読む。R2_INDEX_BUCKET=places-index pnpm index で作る。
    // API キーの照合 (KEYS) は置かない
    case "self-host":
      return {
        worker: {
          name: "places",
          compatibilityDate,
          entrypoint,
          // https://places.<アカウントのサブドメイン>.workers.dev で出す
          workersDev: true,
          env: { INDEX: bindings.r2({ name: "places-index" }) },
        },
      };
    case undefined:
    case "production":
    case "test":
      return {
        worker: {
          name: "queria-places",
          compatibilityDate,
          entrypoint,
          // places.queria.io で出す。workers.dev は計測用に残す
          workersDev: true,
          previewUrls: true,
          observability,
          domains: ["places.queria.io"],
          env: {
            INDEX: bindings.r2({ name: "places-index" }),
            // API キーの照合と回数の上限 (src/api/keys.ts)。queria.io の queria-api-keys
            KEYS: bindings.worker({ worker: "queria-api-keys" }),
          },
        },
      };
    // 知らない mode (打ち間違い) で本番の Worker を出さない
    default:
      throw new Error(`Unknown mode: ${mode}`);
  }
});
