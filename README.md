# voicebot

スマホのブラウザから音声で質問すると、サーバー上の AI（`agy`）が GitHub リポジトリの内容を読んで、音声で答えてくれる LAN 内向けのボットです。

## 構成

```
スマホ(ブラウザ) ──HTTPS:8443──> server/server.ts (Node) ──> agy ──> /home/voicebot/repos/*
```

詳細な図は [docs/architecture.md](docs/architecture.md) を参照。

| パス | 役割 |
| --- | --- |
| `server/server.ts` | HTTPS サーバー。agy を起動し、回答を文単位でストリーミングする |
| `server/index.html` | スマホ用の画面。音声認識・読み上げ・`version:` 表示を含む |
| `server/repo-history` | agy に許可する読み取り専用の git 履歴ラッパー（root 所有で配置） |
| `server/repo-history.test.sh` | `repo-history` の単体テスト |
| `server/server.test.ts` | `server.ts` の結合テスト（ダミーの agy を使う。依存は `openssl` のみ） |
| `TASKS.md` | タスク管理表（進行中・未着手・完了） |
| `systemd/` | `voicebot.service`（常駐）と `voice-sync.timer`（10 分ごとのリポジトリ同期） |
| `setup.sh` / `deploy.sh` / `serve-ca.sh` | 初期構築・更新反映・証明書配布 |

## セキュリティ方針

- 専用ユーザー `voicebot` で動かし、`/home/voicebot` は `700`。
- クローンは push 禁止（`no_push`）、GitHub トークンは読み取り専用のものを使う。
- `.env` や `secrets/` は agy にも `repo-history` にも見せない。
- ファイアウォール（ufw）は LAN の範囲だけに 8443 を開ける。
- アクセスには合言葉（`/etc/voicebot.env` の `TOKEN`）が必要。

## セットアップ

前提: Ubuntu 系 Linux、`sudo` 権限、`ufw`、`agy`（実行ユーザーにインストール済み）。

```bash
./setup.sh
# 非対話の場合
GH_TOKEN=... REPOS="you/a you/b" ./setup.sh
# または .env に書く（cp .env.example .env して編集。.env は git 管理外。環境変数が優先）
```

`setup.sh` が行うこと: 依存導入（mkcert、Node）、`voicebot` ユーザー作成、リポジトリのクローン、証明書発行、合言葉の生成、systemd 登録、ufw 設定、agy ログイン、ルート証明書の一時配信。再実行しても既存の合言葉は維持されます。

最後に表示される URL でスマホにルート証明書（`rootCA.crt`）を入れて信頼設定し、`https://<サーバーのIP>:8443` を開いて合言葉を入力します。

主な環境変数（`/etc/voicebot.env` など）:

| 変数 | 既定値 | 内容 |
| --- | --- | --- |
| `TOKEN` | （必須） | 合言葉 |
| `PORT` | `8443` | 待ち受けポート |
| `REPOS_DIR` | `/home/voicebot/repos` | 参照するリポジトリの置き場 |
| `EFFORT` | `low` | agy の思考量 |
| `MODEL` | agy の既定 | 使うモデル |

## 開発・更新

```bash
./deploy.sh            # 配信用コピーを更新。server.ts が変わったときだけ再起動
./deploy.sh --restart  # 強制的に再起動
./serve-ca.sh          # 証明書を別のスマホへ配るとき
bash server/repo-history.test.sh   # repo-history のテスト
node --test server/server.test.ts  # server.ts の結合テスト
```

- 利用者に見える挙動や `server/` を変えたら、`server/index.html` の `version:` 表示も更新します。スマホで反映確認に使います。
- 開発ルールは `CLAUDE.md` を参照してください。

## 運用メモ

```bash
sudo systemctl status voicebot
journalctl -u voicebot -f
sudo systemctl list-timers voice-sync.timer
sudo grep TOKEN= /etc/voicebot.env     # 合言葉の確認
```
