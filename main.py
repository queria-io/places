"""場所検索の索引を作る。

元は Queria の公開データセット（address_br・nlftp・e_stat・overturemaps・poi・gsi・codh・mhlw）で、取得はしない。dbt を回すだけ。
"""

from dbt.cli.main import dbtRunner


def main():
    dbt = dbtRunner()
    for args in (["deps"], ["run"], ["docs", "generate"]):
        if not dbt.invoke(args).success:
            raise SystemExit(f"dbt {args[0]} failed")


if __name__ == "__main__":
    main()
