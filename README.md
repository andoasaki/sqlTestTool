# sqlcase

Docker 上の SQL Server に対して、**フォルダに置いたテストケース**で SQL を実行・検証する小さなツールです。

- テーブル定義（`db/schema`）と固定マスタデータ（`db/seed`）は全ケース共通
- ケースごとのデータ（`setup.sql`）、テスト対象 SQL（`query.sql`）、引数（`case.yaml` の `params`）をフォルダ単位で管理
- 引数は node-mssql の `request.input()` にそのまま渡すイメージ（型も指定可能）
- 期待値は「行データのスナップショット」と「アサーション」の両方に対応
- ケースはトランザクションで分離され、実行後に DB が元の状態に戻る

```
cases/order/list_items_by_order/
├─ case.yaml          # 引数・比較設定・期待値
├─ setup.sql          # このケースだけのデータ
├─ query.sql          # テスト対象 SQL
└─ expected/rows.json # 期待する結果
```

## 必要環境

- Node.js 22 以上
- Docker（Docker Desktop など）
- Apple Silicon の場合: Docker Desktop の **Settings → General → "Use Rosetta for x86_64/amd64 emulation"** を有効化（公式 SQL Server イメージは amd64 のみのため）

SQL Server は `mcr.microsoft.com/mssql/server:2022-latest` を `linux/amd64` で起動します。初回起動には 1〜2 分かかります。

## クイックスタート

```bash
npm install
cp .env.example .env          # SA パスワードを必要なら変更

# コンテナ起動（初回は時間がかかります）
npm run sqlcase -- up

# 全ケース実行
npm run sqlcase -- run

# 一部だけ実行（パスの部分一致 / タグ）
npm run sqlcase -- run order
npm run sqlcase -- run --filter select
```

`sqlcase` コマンドとして直接使いたい場合:

```bash
npm link
sqlcase run
```

## ディレクトリ構成

```
sqlTestTool/
├─ compose.yaml              SQL Server コンテナ
├─ sqlcase.config.yaml       接続・パス・既定の比較設定
├─ .env.example              SA パスワードなど
├─ db/
│  ├─ schema/*.sql           テーブル・制約・索引（ファイル名順に適用）
│  └─ seed/*.sql             全ケース共通のマスタデータ
├─ cases/
│  └─ <suite>/<case>/
│     ├─ case.yaml
│     ├─ setup.sql           任意
│     ├─ query.sql           テスト対象
│     └─ expected/rows.json  任意（アサーションのみのケースでは不要）
├─ src/                      ツール本体
└─ tests/                    ユニットテスト（node --test）
```

## 設定（`sqlcase.config.yaml`）

```yaml
docker:
  composeFile: ./compose.yaml
  service: sqlserver
  image: ${SQLCASE_IMAGE:-mcr.microsoft.com/mssql/server:2022-latest}
  platform: ${SQLCASE_PLATFORM:-linux/amd64}
  autoStart: true
  waitTimeoutMs: 180000

connection:
  server: localhost
  port: 14333
  user: sa
  password: ${SQLCASE_SA_PASSWORD}
  database: sqlcase_work
  createDatabase: true
  options:
    encrypt: true
    trustServerCertificate: true

paths:
  schema: ./db/schema
  seed: ./db/seed
  cases: ./cases

files:
  # SQL ファイルの文字コード。既定は utf-8。
  # Shift_JIS (cp932) の SQL を扱う場合だけ shift_jis を指定します。
  sqlEncoding: utf-8

defaults:
  isolation: transaction   # transaction | database
  timeoutMs: 30000
  ordered: false
  strictColumns: true
  tolerance: 0
```

- 値の中の `${VAR}` / `${VAR:-default}` は環境変数（`.env` を含む）で展開されます
- パスは**設定ファイルの場所**を基準に解決されます
- `paths.schema` / `paths.seed` を `null` にすると、そのディレクトリは使いません
- `files.sqlEncoding` は SQL ファイルの文字コードです（下記「文字コード」を参照）

## テストケースの書き方

### `case.yaml` のキー

| キー | 説明 |
|---|---|
| `name` | レポートに出す名前（省略時はパス） |
| `tags` | `--filter` で使うタグ |
| `params` | SQL に渡す引数（下記） |
| `session` | クエリ前に実行する `SET` など（文字列 or 配列） |
| `isolation` | `transaction`（既定） / `database` |
| `timeoutMs` | クエリのタイムアウト（既定 30000） |
| `query` | テスト対象ファイル（既定 `./query.sql`） |
| `setup` | ケース固有データのファイル（既定 `./setup.sql` があれば使用、`null` で無効） |
| `compare` | 比較オプション（下記） |
| `expect` | 期待値（下記） |
| `skip` | `true` でスキップ |

### 引数（`params`）

```yaml
params:
  userId: { type: Int, value: 1 }
  status:
    type: NVarChar(10)
    value: ACTIVE
  minAmount:
    type: Decimal(10,2)
    value: "1000.00"
  from:
    type: DateTime2(0)
    value: "2026-01-01T00:00:00"
```

SQL 側では `@userId`、`@status` のように参照します。`type` を省略した場合は mssql の型推論に任せますが、**日付・decimal は必ず型を指定**してください（省略すると文字列として渡されます）。

指定できる型（`sql.` 接頭辞は任意）:

```
Int, BigInt, SmallInt, TinyInt, Bit(Bool), Float, Real,
Decimal(p,s), Numeric(p,s), Money, SmallMoney,
Char(n), VarChar(n|max), NChar(n), NVarChar(n|max), Text, NText,
Binary(n), VarBinary(n|max), Image, Xml,
Date, Time(s), DateTime, DateTime2(s), SmallDateTime, DateTimeOffset(s),
UniqueIdentifier(Guid)
```

- `type: Decimal` + `precision` / `scale` のような分割指定も可能
- フロー形式（`{ ... }`）で `Decimal(10,2)` のようにカンマを含める場合は `type: "Decimal(10,2)"` と引用してください（ブロック形式なら不要）
- 日付・時刻は**タイムゾーンなしの壁時計**として扱います（`"2026-01-01 09:00:00"` も可）
- `binary` は `"0x0a0b"` 形式で指定

### 比較（`compare`）

| キー | 既定 | 説明 |
|---|---|---|
| `ordered` | `false` | `true` で行の順序も比較 |
| `key` | `[]` | 差分表示に使うキー列。指定するとセル単位の差分を出す |
| `exclude` | `[]` | 比較から除外する列（`updated_at` など） |
| `tolerance` | `0` | 数値の許容誤差 |
| `strictColumns` | `true` | 期待値にない列をエラーにする |

`ORDER BY` を検証したいときだけ `ordered: true` にします。SQL Server は `ORDER BY` が無い場合の行順を保証しないため、既定は順序無視です。

### 期待値（`expect`）

行データで比較する場合:

```yaml
expect:
  rows: expected/rows.json   # 配列を直接書いてもよい
  rowCount: 2
```

`expected/rows.json`:

```json
[
  { "id": 1, "name": "山田 太郎", "amount": 1200.00 },
  { "id": 2, "name": "佐藤 花子", "amount": null }
]
```

アサーションだけでも書けます:

```yaml
expect:
  rowCount: { min: 1, max: 10 }
  columns: [customer_id, customer_name]
  contains:
    - { customer_id: 1 }
  notContains:
    - { customer_id: 99 }
```

- `rows: []` は「0 行であること」を意味します
- `contains` は「その列の値が一致する行が 1 行以上ある」、`notContains` はその逆
- 期待値は実際の列の型に合わせて変換されます（`"1000.00"` と `1000` は同じ decimal として比較）

## 文字コード

- `query.sql` / `setup.sql` / `db/schema/*.sql` / `db/seed/*.sql` は既定で **UTF-8** として読み込みます
- Shift_JIS（cp932 / Windows-31J）の SQL を扱う場合は設定で切り替えます

```yaml
files:
  sqlEncoding: shift_jis
```

- `case.yaml` / `expected/rows.json` / `sqlcase.config.yaml` は常に UTF-8 です
- UTF-8 BOM / UTF-16 BOM がある場合は、設定より BOM の文字コードを優先します
- `shift_jis` は Windows-31J（cp932）として解釈されます。波ダッシュ（`〜` / `～`）など、一部の文字は環境によってコードポイントが異なる点に注意してください
- `--update` が書き出す期待値ファイルは UTF-8 です

## 実行の仕組み

1. `docker compose up -d --wait` で SQL Server を起動（起動済みなら何もしない）
2. 作業 DB を作り直し、`db/schema/*.sql` → `db/seed/*.sql` をファイル名順に適用
3. ケースごとに:
   - `BEGIN TRAN`（`isolation: transaction`）
   - `session` の `SET` → `setup.sql` → `query.sql`（引数付き）
   - 結果セットを正規化して期待値と比較
   - `ROLLBACK`（DB は元の状態に戻る）
4. レポートを出力し、失敗があれば終了コード 1

`isolation: database` を指定したケースは、ケース専用の DB を作成 → schema/seed を適用 → 実行 → DB を削除します。`COMMIT` する SQL や DDL をテストする場合に使います（`connection.createDatabase: false` では使えません）。

`GO` はクライアント側の区切りなので、**schema / seed / setup** に含まれる `GO` はツールが分割して順に実行します（`GO 3` の繰り返し指定は未対応）。

`query.sql` は 1 クエリとして実行するため、`GO` は書かないでください。複数の文を書く場合は `;` で区切ってください。

## CLI

```
sqlcase run [path...] [options]   ケースを実行
sqlcase up                        SQL Server コンテナを起動
sqlcase down                      コンテナを停止
sqlcase db reset                  DB を作り直して schema / seed を適用
sqlcase db shell                  コンテナ内の sqlcmd を開く
```

`run` のオプション:

| オプション | 説明 |
|---|---|
| `-c, --config <path>` | 設定ファイル（既定 `./sqlcase.config.yaml`） |
| `-f, --filter <tag>` | タグで絞り込み（複数指定・カンマ区切り可） |
| `--bail` | 最初の失敗で停止 |
| `--update` | 実結果を期待値として保存 |
| `--reporter <name>` | `pretty`（既定） / `json` |
| `--no-docker` | Docker の起動確認をしない（既存サーバーへ接続） |
| `--no-reset` | DB の再作成と schema / seed の適用をしない |

### 期待値の自動生成（`--update`）

```bash
npm run sqlcase -- run order/list_items_by_order --update
```

`expect.rows` のファイル（無ければ `expected/rows.json`）に実結果を書き出します。比較は行わないので、新しいケースの雛形作りに便利です。`rows` を `case.yaml` に直接書いている場合は更新できないため、ファイルパスを指定してください。

`--update` は全ケースに対して実行されるため、範囲を絞るときはパスか `--filter` を併用してください。

## 値の正規化

SQL Server の値を JS 側で比較しやすい形に揃えます。

| SQL 型 | 比較時の表現 |
|---|---|
| `date` | `"2026-01-31"` |
| `datetime` / `datetime2` / `smalldatetime` | `"2026-01-31T09:00:00.000"` |
| `datetimeoffset` | UTC の ISO8601（`Z` 付き） |
| `time` | `"09:00:00.000"` |
| `decimal` / `numeric` / `money` | number（`tolerance` で誤差許容） |
| `bigint` | 文字列（精度保持） |
| `bit` | `true` / `false` |
| `uniqueidentifier` | 小文字の文字列 |
| `binary` / `varbinary` / `image` | `"0x..."` |
| `null` | `null`（空文字とは区別） |

`SELECT a.id, b.id` のように**同名の列**が結果に含まれるとエラーになります。`AS` で別名を付けてください。

## 既存の SQL Server / Azure SQL を使う

Docker を使わずに既存のサーバーへ接続できます。

```bash
# 設定の connection を既存サーバーに向けたうえで
npm run sqlcase -- run --no-docker --no-reset
```

- `--no-docker`: コンテナの起動確認をしない
- `--no-reset`: DB の再作成と schema / seed の適用をしない
- `connection.createDatabase: false` にすると、作業 DB の drop/create も行いません

`--no-reset` を付けない場合、schema ファイルが実行され**既存のテーブルを削除**する可能性があるため注意してください。

## v1 の制限

- 対象は 1 クエリ = 1 結果セットの SELECT 系のみ
  - DML の副作用検証（`verify.sql`）やエラー期待は未対応（v2 で追加予定）
  - 複数結果セットを返すクエリはエラー
- `setup` は SQL のみ（CSV の一括投入は未対応）
- ケースは順次実行（並列実行は未対応）
- `GO 3` の繰り返し指定は未対応

## 開発

```bash
npm test        # node --test（ユニットテスト）
```

`src/` は ESM JavaScript で、型は `src/types.js` の JSDoc で定義しています。`jsconfig.json` の `checkJs` を有効にしているため、VS Code などで補完・型チェックが効きます。

## トラブルシューティング

**コンテナが起動しない / 接続できない**

- Docker Desktop が起動しているか
- Apple Silicon で Rosetta が有効か（`docker compose logs sqlserver` で確認）
- ポート 14333 が空いているか（`.env` の `SQLCASE_PORT` で変更）
- 初回起動は SQL Server の初期化で 1〜2 分かかる（`waitTimeoutMs` まで待つ）

**`SQL Server にログインできませんでした`**

`.env` の `SQLCASE_SA_PASSWORD` と、既に起動しているコンテナの `MSSQL_SA_PASSWORD` が一致しているか確認してください。パスワードを変えた場合は一度ボリュームを消す必要があります。

```bash
docker compose down -v
```

**`結果セットが返りませんでした`**

v1 は SELECT 系のみ対応です。`UPDATE` などの実行結果（`rowsAffected`）は比較できません。

**`結果に同名の列が含まれています`**

`SELECT` の列に `AS` で別名を付けてください。

**期待値と微妙に一致しない**

`--reporter json` で詳細を確認するか、`compare.tolerance` を設定してください。日付はタイムゾーンなしの壁時計として比較されます。
