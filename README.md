# bastionctl

AWS VPC内のリソースにデバッグ目的でアクセスするための、一時的なECS Fargateコンテナを起動してターミナルを開くCLIツールです。

## 仕組み

1. `bastionctl bootstrap` — CloudFormation で必要なAWSリソースを一括作成
2. `bastionctl connect` — Fargate タスクを起動し、ECS Exec (SSM Session Manager) でターミナルに接続
3. セッション終了後 — ECSタスクを自動停止、セッションログをS3に保存

```
bastionctl connect
        │
        ▼
ECS Fargate タスク起動 (ubuntu:22.04)
        │
        ▼
ECS Exec (SSM Session Manager)
        │
        ▼
インタラクティブターミナル
        │
        ▼ (Ctrl+D / exit)
タスク停止 → S3 にセッションログ保存
```

## 前提条件

- AWS CLI プロファイル設定済み (`aws configure --profile <name>`)
- 以下のいずれかの実行方法を選ぶ

## インストール方法

### A. Node.js で直接実行

Node.js 20+ と [session-manager-plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) が必要。

```bash
# macOS
brew install session-manager-plugin

# インストール
git clone <repository>
cd ecs-bastion
npm install && npm run build && npm link
```

### B. Docker で実行（Node.js / session-manager-plugin のインストール不要）

Docker のみで動作します。amd64 / arm64 (Apple Silicon) を自動判別します。

```bash
# イメージをビルド
docker build -t bastionctl .

# エイリアスを登録しておくと便利
alias bastionctl='docker run -it --rm \
  -v ~/.aws:/root/.aws:ro \
  -v ~/.bastionctl:/root/.bastionctl \
  bastionctl'
```

以降は通常の `bastionctl` コマンドと同じように使えます。

## 使い方

### 1. 環境構築（初回のみ）

```bash
bastionctl bootstrap \
  --profile myprofile \
  --region ap-northeast-1 \
  --vpc-id vpc-xxxxxxxxx      # SGを自動作成する場合は指定
```

作成されるAWSリソース:
- **ECS Cluster** (`bastionctl-cluster`)
- **ECS Task Definition** (`bastionctl-task`, ubuntu:22.04)
- **S3 Bucket** (セッションログ保存、90日で自動削除)
- **IAM Roles** (TaskExecutionRole / TaskRole)
- **CloudWatch Log Group**
- **Security Group** (`--vpc-id` 指定時のみ)

設定は `~/.bastionctl/config.yaml` に自動保存されます。

### 2. VPCに接続

```bash
# 設定ファイルを使う場合
bastionctl connect

# オプションで上書き
bastionctl connect \
  --subnet-id subnet-xxxxxxxxx \
  --sg-id sg-xxxxxxxxx \
  --profile myprofile

# カスタムイメージを使う場合
bastionctl connect --image amazonlinux:2023

# 別コマンドを起動する場合
bastionctl connect --command /bin/sh
```

### 3. セッション終了後

ターミナルで `exit` を実行すると:
- ECS タスクが自動停止
- セッションログの S3 パスが表示される

```
Session ended (exit code: 0).
Stopping ECS task...
Task abc123 stopped.

Session logs: s3://bastionctl-logs-123456789-ap-northeast-1/sessions/<session-id>.log
```

### 4. 実行中タスクへの再接続

セッションが切れても、タスクが残っていれば再接続できます。

```bash
# 実行中タスクを確認
bastionctl list

# タスクIDを指定して再接続
bastionctl reconnect <task-id>
```

`reconnect` はセッション終了後もタスクを停止しません。不要になったタスクは `bastionctl cleanup` で停止してください。

### 5. 環境の削除

bootstrap で作成したAWSリソースをまとめて削除します。

```bash
bastionctl destroy

# 確認をスキップ
bastionctl destroy --yes
```

**削除されるもの**: ECS Cluster、Task Definition、IAM Roles、CloudWatch Logs、Security Group
**削除されないもの**: S3バケット（セッションログを証跡として保存するため残します）

S3バケットを手動で削除する場合:
```bash
aws s3 rb s3://<bucket-name> --force
```

### 6. タスクの管理

何らかの理由でタスクが残ってしまった場合に使います。

```bash
# 実行中の bastionctl タスクを一覧表示
bastionctl list

# 実行中の bastionctl タスクをすべて停止（確認あり）
bastionctl cleanup

# 確認をスキップして強制停止
bastionctl cleanup --yes
```

`list` / `cleanup` / `reconnect` は `connect` で付与した `bastionctl=true` タグで自分のタスクのみを識別します。同じクラスター上の他のタスクには影響しません。

## 設定ファイル

`~/.bastionctl/config.yaml` に接続先のデフォルト値を設定できます。

```yaml
profile: myprofile
region: ap-northeast-1
cluster_name: bastionctl-cluster
task_definition: bastionctl-task
s3_bucket: bastionctl-logs-123456789-ap-northeast-1
container_name: bastion
subnet_id: subnet-xxxxxxxxx       # connectのデフォルト値
security_group_id: sg-xxxxxxxxx   # connectのデフォルト値
```

CLI引数はこのファイルの値より優先されます。

## オプション一覧

### `bastionctl bootstrap`

| オプション | 説明 | デフォルト |
|---|---|---|
| `--profile <name>` | AWSプロファイル名 | `default` |
| `--region <region>` | AWSリージョン | `ap-northeast-1` |
| `--stack-name <name>` | CloudFormationスタック名 | `bastionctl` |
| `--vpc-id <id>` | VPC ID（SGを自動作成する場合） | なし |

### `bastionctl connect`

| オプション | 説明 | デフォルト |
|---|---|---|
| `--profile <name>` | AWSプロファイル名 | configの値 |
| `--region <region>` | AWSリージョン | configの値 |
| `--subnet-id <id>` | FargateタスクのサブネットID | configの値 |
| `--sg-id <id>` | FargateタスクのSecurity Group ID | configの値 |
| `--cluster <name>` | ECSクラスター名 | configの値 |
| `--task-def <name>` | タスク定義ファミリー名またはARN | configの値 |
| `--image <uri>` | コンテナイメージ | `ubuntu:22.04` |
| `--command <cmd>` | コンテナ内で実行するコマンド | `/bin/bash` |

### `bastionctl reconnect <task-id>`

| オプション | 説明 | デフォルト |
|---|---|---|
| `--profile <name>` | AWSプロファイル名 | configの値 |
| `--region <region>` | AWSリージョン | configの値 |
| `--cluster <name>` | ECSクラスター名 | configの値 |
| `--command <cmd>` | コンテナ内で実行するコマンド | `/bin/bash` |

### `bastionctl list`

| オプション | 説明 | デフォルト |
|---|---|---|
| `--profile <name>` | AWSプロファイル名 | configの値 |
| `--region <region>` | AWSリージョン | configの値 |
| `--cluster <name>` | ECSクラスター名 | configの値 |

### `bastionctl cleanup`

| オプション | 説明 | デフォルト |
|---|---|---|
| `--profile <name>` | AWSプロファイル名 | configの値 |
| `--region <region>` | AWSリージョン | configの値 |
| `--cluster <name>` | ECSクラスター名 | configの値 |
| `-y, --yes` | 確認プロンプトをスキップ | false |

### `bastionctl destroy`

| オプション | 説明 | デフォルト |
|---|---|---|
| `--profile <name>` | AWSプロファイル名 | configの値 |
| `--region <region>` | AWSリージョン | configの値 |
| `--stack-name <name>` | CloudFormationスタック名 | `bastionctl` |
| `-y, --yes` | 確認プロンプトをスキップ | false |

## 必要なIAM権限（実行ユーザー）

`bootstrap` を実行するAWSユーザー/ロールに以下の権限が必要です:

- `cloudformation:*`
- `ecs:*`
- `iam:CreateRole`, `iam:AttachRolePolicy`, `iam:PassRole`
- `s3:CreateBucket`, `s3:PutBucketPolicy`
- `logs:CreateLogGroup`
- `ec2:CreateSecurityGroup` (`--vpc-id` 指定時)
