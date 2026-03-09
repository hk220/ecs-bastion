# bastionctl — Claude Code ガイド

## ドキュメント更新ルール

**コードを変更したら必ず以下の2ファイルも更新すること。**

| ファイル | 対象読者 | 更新すべき内容 |
|---|---|---|
| `CLAUDE.md` | Claude Code / 開発者 | ファイル構成、技術的決定、実装の注意点、コマンドの内部動作 |
| `README.md` | 利用者 | 使い方、オプション一覧、インストール手順 |

更新が必要な主なタイミング:
- コマンドの追加・削除・オプション変更
- ファイル構成の変更
- 技術的な設計判断（「なぜこうしたか」）が生まれたとき
- よくあるハマりポイントが見つかったとき

## プロジェクト概要

AWS VPC内部リソースへのデバッグアクセス用の一時的なECS Fargateコンテナを起動し、
ECS Exec (SSM Session Manager経由) でインタラクティブターミナルを提供するCLIツール。

## ビルド・実行

```bash
npm install          # 依存パッケージインストール
npm run build        # TypeScript → dist/ にコンパイル (tsc)
npm link             # bastionctl コマンドをグローバル登録

# 開発中はビルドなしで直接実行
npx tsx bin/bastionctl.ts bootstrap --help
npx tsx bin/bastionctl.ts connect --help
```

## ファイル構成

```
ecs-bastion/
├── bin/bastionctl.ts           # CLIエントリーポイント (commander)
├── src/
│   ├── types.ts                # 全型定義 (BastionConfig, ConnectOptions など)
│   ├── lib/
│   │   ├── config.ts           # ~/.bastionctl/config.yaml の読み書き
│   │   ├── aws-client.ts       # AWS SDKクライアントファクトリ (profile/region対応)
│   │   └── exec-session.ts     # ECS Exec → session-manager-plugin 起動の共通ロジック
│   └── commands/
│       ├── bootstrap.ts        # CloudFormationスタック作成・更新、config自動保存
│       ├── connect.ts          # ECSタスク起動 → exec-session 経由で接続・終了後停止
│       ├── reconnect.ts        # 既存タスクへの再接続（タスクは停止しない）
│       ├── list.ts             # bastionctlタグ付きの実行中タスク一覧
│       └── cleanup.ts          # bastionctlタグ付きの実行中タスクを一括停止
├── templates/
│   └── stack.yaml              # CloudFormationテンプレート
└── dist/                       # ビルド出力 (gitignore対象)
```

## 主要な技術的決定

| 項目 | 内容 |
|---|---|
| 言語 | TypeScript (CommonJS, `"module": "commonjs"`) |
| AWSアクセス | `@aws-sdk/credential-providers` の `fromIni({ profile })` でプロファイル参照 |
| AWS SDK | v3 (`@aws-sdk/client-*`) |
| ターミナル接続 | ECS Exec + SSM Session Manager。`session-manager-plugin` バイナリを `child_process.spawn` で起動 |
| S3ログ | ECS Clusterの `executeCommandConfiguration` でセッションログをS3に自動転送（クライアント側での傍受は不要） |
| 設定ファイル | `~/.bastionctl/config.yaml` (js-yaml)。`bootstrap` 後に自動書き込み |
| タスク識別 | `connect` 起動時に `bastionctl=true` / `bastionctl:profile=<profile>` タグを付与。`list`/`cleanup`/`reconnect` はこのタグでフィルタリング |
| 共通ロジック | `ExecuteCommand → session-manager-plugin` の起動処理を `src/lib/exec-session.ts` に集約。`connect`/`reconnect` から `openExecSession()` を呼ぶ |

## コマンドリファレンス

### `bastionctl bootstrap`

CloudFormation スタック (`bastionctl`) を作成・更新する。作成されるリソース:
- S3バケット (セッションログ、90日で自動削除)
- ECS Cluster (executeCommandConfiguration でS3ログ有効)
- ECS Task Definition (Fargate, ubuntu:22.04, `sleep infinity`, `initProcessEnabled: true`)
- IAM TaskExecutionRole / TaskRole (ECS Exec に必要な `ssmmessages:*` 権限含む)
- CloudWatch Log Group
- SecurityGroup (`--vpc-id` 指定時のみ作成)

実行後、Outputsを取得して `~/.bastionctl/config.yaml` を自動更新する。

### `bastionctl connect`

1. Fargate タスクを起動 (`enableExecuteCommand: true`, `platformVersion: LATEST`)
2. タスクに `bastionctl=true` / `bastionctl:profile=<profile>` タグを付与
3. `waitUntilTasksRunning` でタスク起動待ち
4. `openExecSession()` でセッションを開く
5. 終了後: `StopTask`、カスタムイメージ使用時は一時タスク定義を `DeregisterTaskDefinition`
6. S3ログのパスを表示

`--image` でデフォルト (`ubuntu:22.04`) と異なるイメージを指定すると、`RegisterTaskDefinition` で一時的なタスク定義リビジョンを作成して使用する。

### `bastionctl reconnect <task-id>`

1. `DescribeTasks`（`include: ['TAGS']` 必須）でタスクを取得・検証
2. RUNNING 状態かつ `bastionctl=true` タグがあることを確認
3. `openExecSession()` でセッションを開く
4. セッション終了後もタスクはそのまま残す（停止しない）

`connect` との違い: タスクを新規起動しない、セッション終了後にタスクを停止しない。

### `bastionctl destroy`

bootstrap で作成したリソースを削除する。S3バケットは証跡保存のため **削除しない**。

1. 現在のテンプレートでスタックを更新し `DeletionPolicy: Retain` を S3 に適用（旧スタックの保護）
2. CloudFormation スタックを削除（ECS Cluster / Task Definition / IAM Roles / CloudWatch Logs / SG）
3. S3バケットは残る
4. `~/.bastionctl/config.yaml` からスタック関連フィールドを削除

### `bastionctl list`

クラスター内の実行中タスクを `bastionctl=true` タグでフィルタリングして一覧表示する。
`DescribeTasks` に `include: ['TAGS']` を渡すことでタグ情報を取得する。

### `bastionctl cleanup`

`bastionctl=true` タグ付きの実行中タスクをすべて停止する。
デフォルトで `[y/N]` の確認プロンプトを表示。`--yes` で省略可能。

## `exec-session.ts` の設計

`connect` と `reconnect` で共通する「ECS Exec セッションを開いて plugin を起動する」処理を集約している。

```typescript
openExecSession(ecs, {
  profile, region, clusterName, taskArn,
  containerName, command, s3Bucket,
  onClose?,  // セッション終了後に呼ばれるコールバック
})
```

- `connect` → `onClose` にタスク停止処理を渡す
- `reconnect` → `onClose` なし（タスクをそのまま残す）

## 設定ファイル `~/.bastionctl/config.yaml`

```yaml
profile: default              # AWSプロファイル名
region: ap-northeast-1        # AWSリージョン
stack_name: bastionctl        # CloudFormationスタック名
cluster_name: bastionctl-cluster
task_definition: bastionctl-task
s3_bucket: bastionctl-logs-<accountId>-<region>
container_name: bastion
subnet_id: subnet-xxxxxxxxx   # connectのデフォルト値
security_group_id: sg-xxxxxxxxx
```

`connect` コマンドの CLI 引数はこのファイルの値より優先される。

## 依存パッケージ

```
@aws-sdk/client-cloudformation  CloudFormation操作
@aws-sdk/client-ecs             ECSタスク起動・ECS Exec・list/cleanup/reconnect
@aws-sdk/client-s3              (インポート済み、将来拡張用)
@aws-sdk/client-ssm             (インポート済み、将来拡張用)
@aws-sdk/credential-providers   fromIni でプロファイル認証
commander                       CLIフレームワーク
js-yaml                         YAMLパース
```

## Docker ビルド

> **Alpine を使わない理由**: `session-manager-plugin` が glibc にリンクされており、Alpine (musl libc) での動作が不安定になるため、メンテナンス性を優先して `node:20-slim` (Debian slim) を採用している。

```bash
docker build -t bastionctl .
```

マルチステージビルド構成:
- **builder**: `node:20-slim` で `npm run build` を実行
- **runtime**: `node:20-slim` + `session-manager-plugin` をインストール。本番依存のみ (`npm ci --omit=dev`)

アーキテクチャ判別は `dpkg --print-architecture` で行う（`TARGETARCH` ビルド引数は通常の `docker build` では空になるため不採用）。

`templates/` は `dist/templates/` としてコピーする（`bootstrap.js` の `__dirname` が `dist/src/commands/` になるため）。

実行時は `~/.aws` と `~/.bastionctl` をマウントする:
```bash
docker run -it --rm \
  -v ~/.aws:/root/.aws:ro \
  -v ~/.bastionctl:/root/.bastionctl \
  bastionctl connect --subnet-id subnet-xxx --sg-id sg-xxx
```

`-it` フラグ必須（ECS Exec のターミナルセッションに PTY が必要）。

## 前提条件（ユーザー側で必要）

- Node.js 20+
- AWS CLI プロファイル設定済み (`~/.aws/credentials`)
- [`session-manager-plugin`](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) インストール済み

## よくある注意点

- `import.meta.url` は CommonJS では使えない → `__dirname` を使う
- ECS の `ContainerOverride` に `image` フィールドは存在しない → イメージ変更は `RegisterTaskDefinition` で別リビジョンを作成する
- `session-manager-plugin` が PATH に存在しない場合は `ENOENT` エラーで検知してインストール案内を表示する
- ECS Exec のセッションログは **クラスター側** の設定で S3 に自動転送される（クライアント側でのログ傍受は不要）
- ECS Exec には `initProcessEnabled: true`（タスク定義）と `platformVersion: LATEST`（RunTask）が必要
- `DescribeTasks` でタグを取得するには `include: ['TAGS']` が必須（省略するとタグが空になる）
- S3バケットは `DeletionPolicy: Retain` のためスタック削除後も残る。destroy では削除前にスタック更新して Retain を確実に適用する
- `saveConfig` に `undefined` を渡すとYAMLに `null` が書き出されるため、書き込み前に `undefined` キーを除去している
- `docker buildx` は Colima 環境では使えない場合がある → `docker build` で問題なし
