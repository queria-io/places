// Worker の設定。--mode で出し先を選ぶ
// - 指定なし (cf deploy・cf build は production): 本番 (places.queria.io)
// - stg: stg (places.stg.queria.io)。pnpm run deploy:stg
// - development: 手元の開発 (pnpm dev)。cf dev の既定
// - self-host: 自分の Cloudflare アカウントへのデプロイ (pnpm self-host)
import { bindings, defineConfig } from "cf/config";

const compatibilityDate = "2025-12-01";
const entrypoint = "src/index.ts";
// 索引のデータセット。data.queria.io/datasets/<DATASET>/ の refs/heads/main が指すバージョンを読む (src/source.ts)。
const DATASET = bindings.text("queria/places");
// data.queria.io は同じゾーンの Worker route なので、fetch ではなくサービスバインディングで呼ぶ。
// entrypoint の Internal は Queria の API の Worker 用の入口で、トークンなしで公開データを読める
const DATA_GATEWAY = bindings.worker({ worker: "queria-data-gateway", exportName: "Internal" });
// 呼び出しのログ (URL に検索語が入る) は Workers Logs に残さない。console.log は残る
const observability = {
  enabled: true,
  headSamplingRate: 1,
  logs: { invocationLogs: false },
  issues: { enabled: true },
};

export default defineConfig(({ mode }) => {
  switch (mode) {
    // stg のキーの照合は queria-api-keys-stg。
    // データは本番と同じ data.queria.io の公開データセットを読むだけ (stg のバケットに索引は無い)。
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
            DATASET,
            DATA_GATEWAY,
            KEYS: bindings.worker({ worker: "queria-api-keys-stg" }),
          },
        },
      };
    // 索引は data.queria.io を公開の URL から HTTP の Range で読む。開発では写しを作らずに済ませるため。
    // 読むのは試した検索に要る範囲だけで、上限 (IP ごとに 1 分 300 回のファイルの読み) に当たらない。API キーの照合 (KEYS) は置かない
    case "development":
      return {
        worker: {
          name: "places",
          compatibilityDate,
          entrypoint,
          workersDev: true,
          env: { DATASET },
        },
      };
    // 索引は、自分の R2 バケット places-data の datasets/<DATASET>/ を読む。pnpm mirror で data.queria.io から写す。
    // API キーの照合 (KEYS) は置かない
    case "self-host":
      return {
        worker: {
          name: "places",
          compatibilityDate,
          entrypoint,
          // https://places.<アカウントのサブドメイン>.workers.dev で出す
          workersDev: true,
          env: { DATA: bindings.r2({ name: "places-data" }), DATASET },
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
            DATASET,
            DATA_GATEWAY,
            // API キーの照合と回数の上限 (@queria-io/api-kit)。queria.io の queria-api-keys
            KEYS: bindings.worker({ worker: "queria-api-keys" }),
          },
        },
      };
    // 知らない mode (打ち間違い) で本番の Worker を出さない
    default:
      throw new Error(`Unknown mode: ${mode}`);
  }
});
