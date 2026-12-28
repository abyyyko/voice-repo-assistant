# voicebot

スマホのブラウザから音声で質問すると、サーバー上の AI（`agy` または `claude`。画面上部のボタンで切り替え）が GitHub リポジトリの内容を読んで、音声で答えてくれる LAN 内向けのボットです。外出先からは [Tailscale 経由](#tailscale-経由で使う)でも使えます。

## 構成

```
スマホ(ブラウザ) ──HTTPS:8443──> server/server.ts (Node) ──> agy ──> /home/voicebot/repos/*
スマホ(Tailscale) ──HTTPS:443──> tailscale serve ──┘（同じサーバー内で中継）
```

詳細な図は [docs/architecture.md](docs/architecture.md) を参照。

| パス | 役割 |
| --- | --- |
| `server/server.ts` | HTTPS サーバー。agy を起動し、回答を文単位でストリーミングする |
| `server/index.html` | スマホ用の画面。音声認識・読み上げ・`version:` 表示を含む |
| `server/repo-history` | agy に許可する読み取り専用の git 履歴ラッパー（root 所有で配置） |
| `server/stt.browser.test.ts` | 画面の通しテスト（headless Chrome）。サーバー音声認識（偽マイクで VAD → /transcribe → 質問）と、読み上げ音声の選び方を確認する |
| `server/undo.browser.test.ts` | 画面の「新しい話題」の取り消しと確定の順序を headless Chrome で確認するテスト（Chrome が無ければスキップ） |
| `server/repo-history.test.sh` | `repo-history` の単体テスト |
| `server/server.test.ts` | `server.ts` の結合テスト（ダミーの agy を使う。依存は `openssl` のみ） |
| `server/idle.browser.test.ts` | 画面の「無言で自動終了」を headless Chrome で確認するテスト（`?idle=ミリ秒` で待ち時間を縮める。Chrome が無ければスキップ） |
| `TASKS.md` | 旧タスク管理表の完了履歴（現在のタスクは GitHub Issues） |
| `CONTRIBUTING.md` | 開発への参加方法（ブランチ・コミット・PR） |
| `systemd/` | `voicebot.service`（常駐）と `voice-sync.timer`（10 分ごとのリポジトリ同期）と `voice-update.timer`（agy / claude の毎日の更新） |
| `setup.sh` / `deploy.sh` / `serve-ca.sh` | 初期構築・更新反映・証明書配布 |
| `setup-openjtalk.sh` / `setup-voicevox.sh` | サーバー側の音声合成の導入 |
| `setup-tailscale.sh` | Tailscale の導入と `tailscale serve` による中継（外出先から使うとき） |
| `setup-whisper.sh` | サーバー側の音声認識（whisper.cpp）の導入。音声を LAN の外へ出さないために使う |

## セキュリティ方針

- 専用ユーザー `voicebot` で動かし、`/home/voicebot` は `700`。
- サービスにはホームのうち必要なディレクトリだけを見せ、`agy` / `claude` の本体は読み取り専用にします。更新は `voice-update.timer` が毎日行います。
- `voicebot` で `claude` にログインするときは `sudo -iu voicebot env CLAUDE_CONFIG_DIR=/home/voicebot/.claude claude` を実行します（指定しないと、サービスが読まない場所に保存されます）。旧版から更新する場合は `setup.sh` を再実行してください。
- クローンは push 禁止（`no_push`）、公開リポジトリは HTTPS（鍵なし）、非公開リポジトリはリポジトリごとの読み取り専用 deploy key（SSH）で接続する（トークンは使わない）。
- `.env` や `secrets/` は agy にも `repo-history` にも見せない。
- ファイアウォール（ufw）は LAN の範囲だけに 8443 を開ける。
- アクセスには合言葉（`/etc/voicebot.env` の `TOKEN`）が必要。

### 脅威モデルと制限事項

- **⚠ 既定のブラウザ音声認識は、音声が LAN の外へ出る可能性があります**（[#12](https://github.com/abyyyko/voice-repo-assistant/issues/12)）。ブラウザの Web Speech API を使うと、Chrome などは録音音声をベンダーのクラウド音声認識サーバーへ送信します。発話内容（質問に含めた非公開コードの話など）が外部に送られ得るため、機密性の高い内容は話さないでください。**対策として、サーバー側のローカル音声認識（whisper.cpp）を用意しています**。`./setup-whisper.sh` で導入すると、画面の ⚙「音声の聞き取り」で「このサーバー（LAN内）」を選べ（導入済みなら既定）、音声は LAN 内のサーバーだけで文字起こしされます。方式は画面に常に表示されます。
- **⚠ 読み上げで回答の文章が外へ出る可能性があります**（[#24](https://github.com/abyyyko/voice-repo-assistant/issues/24)）。回答には非公開コードの内容が含まれ得るため、読み上げには端末内の日本語音声（`localService`）を使います。無い場合は読み上げず文字だけ表示します。読み上げの有無は ⚙「回答の読み上げ」でいつでも選べます（端末内の音声が無い端末で「読み上げる」を選ぶと、ネット合成の音声へ文章が送られ得ます）。使っている音声は ⚙ に表示されます。ただし `localService` はブラウザの自己申告で、Android などでは実態と合わなかったり、音声の指定が無視されたりする可能性があり、完全には防げません。**確実に LAN 内で読み上げるには、サーバー側の音声合成を使います**。`./setup-openjtalk.sh`（軽量・機械的な声）や `./setup-voicevox.sh`（自然な声・Docker で約 2GB、CPU とメモリを多く使う）で導入すると、⚙ で選べます。VOICEVOX は[利用規約](https://voicevox.hiroshiba.jp/)に従いクレジット表記（既定は `VOICEVOX:ずんだもん`）が必要です。VOICEVOX のコンテナは外向きの通信を遮断していません。
- **LAN 内専用**。インターネットへ公開しないでください（認証は単一の合言葉のみ。失敗 5 回で IP ごとに 15 分ロック）。外出先から使うときは、tailnet 内だけに開く [Tailscale 経由](#tailscale-経由で使う)にしてください（`tailscale funnel` は使わない）。
- **信頼できるリポジトリだけを指定**してください。リポジトリ内のファイルに悪意ある指示が書かれていると、agy がそれに従う（プロンプトインジェクション）恐れがあります。書き込みは全面拒否し、シェルは `repo-history` のみ許可しています。さらに systemd でリポジトリを読み取り専用・`~/.ssh` を不可視にし、合言葉は agy へ渡さず、agy と claude の認証情報と TLS 秘密鍵の読み取りも拒否していますが、完全な防御ではありません。
- **非公開リポジトリの deploy key は必ず読み取り専用で登録**してください（「Allow write access」を付けない）。鍵はリポジトリごとに別で、`/home/voicebot/.ssh/` に置かれます（パスフレーズなし・権限 600）。侵害されても、その1リポジトリの読み取りしかできません。クローンは `no_push` でも二重に push を禁止しています。
- agy と `repo-history` から隠す機密ファイルは、`.env*`、`secrets/` 配下、`*.pem` `*.key` `*.p12` `*.pfx`、秘密鍵（`id_rsa` `id_dsa` `id_ecdsa` `id_ed25519`）、`.npmrc` `.netrc` `.pgpass` `.htpasswd` `.git-credentials` `credentials.json` です（深さ 32 まで。シンボリックリンクは指す先の種類で扱います）。`repo-history` はリポジトリのルートでしか実行できません。これ以外の名前の機密ファイルは守れないので、リポジトリに置かないでください。
- 待ち受けは `LAN_IP` のアドレスだけです。全レスポンスにセキュリティヘッダを付け、画面には CSP を付けて外部読み込みを遮断します。
- 旧版から更新する場合は、`/etc/voicebot.env` に `LAN_IP=<サーバーのIP>` を追記してから `./deploy.sh --restart` してください（`setup.sh` の再実行でも追記されます）。
- mkcert のルート CA 鍵（`rootCA-key.pem`）は絶対に共有・配布しないでください。漏れると、この CA を信頼した端末で任意のサイトを偽装されます。CA の配布（`:8000`）は平文 HTTP で差し替えられ得るので、LAN 内で一時的に行い、端末に表示される SHA-256 フィンガープリントをスマホの証明書詳細と照合してから信頼してください。
- 同時に処理できるのは 1 件だけで、1 日の質問数は 200 件までです。複数の端末から同時に質問すると、後から来たものは先のものが終わるまで最大 15 秒（`QUEUE_WAIT_MS`）順番待ちし、超えると「他の端末が処理中です」と返します。会話の続きはエージェント×リポジトリごとにサーバーで共有されるため、同じリポジトリを別の端末で話すと同じ会話が続きます（端末の画面履歴は端末ごと）。

脆弱性の報告方法は [SECURITY.md](SECURITY.md) を参照してください。

## セットアップ

前提: Ubuntu 系 Linux、`sudo` 権限、`ufw`、`agy`（実行ユーザーにインストール済み）。`claude` も使う場合は、同じユーザーに Claude Code をインストールしてログインしておく（未導入なら claude を選んだときだけ失敗する）。

```bash
./setup.sh
# 非対話の場合（非公開リポジトリは deploy key を登録済みであること）
REPOS="you/a you/b" ./setup.sh
# または .env に書く（cp .env.example .env して編集。.env は git 管理外。環境変数が優先）
```

`setup.sh` が行うこと: 依存導入（mkcert、Node）、`voicebot` ユーザー作成、非公開リポジトリごとの deploy key 生成、クローン、証明書発行、合言葉の生成、systemd 登録、ufw 設定、agy ログイン、ルート証明書の一時配信。再実行しても既存の合言葉は維持されます。

**公開/非公開の判定**: 認証なしで `https://github.com/<owner>/<repo>.git` を参照できるリポジトリは公開とみなし、鍵を作らず HTTPS でクローンします（10 分ごとの同期も同じ URL）。参照できないものは非公開として次の deploy key を使います。

**deploy key の登録（非公開リポジトリのみ）**: 未登録のリポジトリがあると、`setup.sh` が公開鍵と登録ページの URL（`https://github.com/<owner>/<repo>/settings/keys/new`）を表示して待ちます。GitHub に登録して Enter を押すと続行します。リポジトリを追加するときは `REPOS` に足して再実行してください。旧方式（トークン）から移行した場合は、古いトークンを GitHub で失効させてください。

最後に表示される URL でスマホにルート証明書（`rootCA.crt`）を入れて信頼設定し、`https://<サーバーのIP>:8443` を開いて合言葉を入力します。

### Tailscale 経由で使う

外出先から使うときは、サーバーとスマホを同じ tailnet に入れ、`setup.sh` の後に次を実行します。

```bash
./setup-tailscale.sh
```

Tailscale の導入（公式 apt リポジトリ）、`tailscale up`（未ログインなら表示される URL で承認）、`tailscale serve --bg --https=443 https+insecure://<LAN_IP>:8443` による中継を行います。funnel（インターネット公開）が有効なら中断します。止めるときは `sudo tailscale serve --https=443 off` です。スマホは Tailscale アプリで同じ tailnet に入り、表示される `https://<マシン名>.<tailnet名>.ts.net` を開きます。origin が変わるので、合言葉は最初に一度入力し直します。`LAN_IP` や `PORT` を変えたら再実行してください。

- **事前に管理画面で MagicDNS と HTTPS 証明書を有効にします**（DNS の設定。無効だと `tailscale serve` が有効化を求めて止まります）。
- **証明書とマシン名**: 証明書は Tailscale が Let's Encrypt で `<マシン名>.<tailnet名>.ts.net` に対して発行するので、スマホに mkcert のルート証明書を入れなくても警告は出ません（更新も自動）。ただし発行した名前は Certificate Transparency の公開ログに載り、誰でも検索でき、**後から消せません**。氏名・住所・組織名など人や場所が分かる語がマシン名（既定は OS のホスト名）や tailnet 名に入っていないか、`setup-tailscale.sh` を実行する前に確かめてください（スクリプトも発行前に名前を表示して確認します）。マシン名は管理画面か `sudo tailscale set --hostname=<名前>` で変えられます。IP アドレスや画面の中身は載りません。
- **届く範囲は tailnet 全体**です。tailnet に他人の端末を共有・招待している場合は、ACL でサーバーの 443 へ届く端末を絞ってください。tailnet 内でも合言葉は必要です。
- 中継はサーバー内で `LAN_IP:8443` へつなぐため、サーバーから見た接続元は全員 `LAN_IP` になります。合言葉を 5 回間違えると、Tailscale 経由の全端末がまとめて 15 分ロックされます（LAN の他の端末からの接続は別扱い）。古い合言葉を保存したままの端末があると巻き込まれるので、合言葉を変えたら各端末で入れ直してください。

**自宅でも Tailscale 経由にする場合（LAN 側を外せるか）**: 全端末が Tailscale 経由で使うなら、次の 2 つは外せます。

- LAN へのポート開放: 中継はサーバー内の通信（ループバック `lo` 経由）で、ufw は既定で `lo` を許可しているため、8443 の許可が無くても届きます。`sudo ufw status numbered` で `8443` の行を確認し、`sudo ufw delete <番号>` で消してかまいません（`setup.sh` を再実行すると再び開くので、その後にもう一度消します）。ただし ufw が有効（`Status: active`、受信は既定で拒否）でなければ、消しても LAN から届きます。`server.ts` は `LAN_IP` で待ち受けたままだからです。
- スマホへのルート証明書の配布（`serve-ca.sh` やセットアップ最後の `:8000` 配信）: 不要です。入れてある証明書は端末の設定から削除できます。

今の構成では、サーバー上の mkcert は外せません。`server.ts` は `LAN_IP` で HTTPS（`key.pem` / `cert.pem`）だけを待ち受け、`tailscale serve` はそこへ中継するためです。中継先の証明書は検証しないので、mkcert の代わりに自己署名証明書でも動きます。さらに `127.0.0.1` で待ち受けるようにすれば、LAN への露出もなくせます。ただし LAN から直接使う構成と両立させるには `server.ts` と `setup.sh` を変える必要があるので、今回は手順の案内にとどめます。

主な環境変数（`/etc/voicebot.env` など）:

| 変数 | 既定値 | 内容 |
| --- | --- | --- |
| `TOKEN` | （必須） | 合言葉 |
| `LAN_IP` | （必須） | 待ち受けるサーバーの LAN アドレス（未設定だと起動しない）。`setup.sh` が書き込む |
| `PORT` | `8443` | 待ち受けポート |
| `REPOS_DIR` | `/home/voicebot/repos` | 参照するリポジトリの置き場 |
| `SESSIONS_FILE` | `sessions.json`（実行ディレクトリ） | 会話IDの保存先（systemd では `/var/lib/voicebot/sessions.json`）。再起動後も会話を続けるために使う（会話の本文は保存しない） |
| `QUEUE_WAIT_MS` | `15000` | 他の端末が処理中のとき順番待ちする最大時間（ms）。`0` なら待たず即座に「処理中」を返す |
| `WHISPER_MODEL` | （未設定） | whisper.cpp の ggml モデルのパス。設定するとサーバー側の音声認識（`POST /transcribe`）が有効になる。`setup-whisper.sh` が書き込む |
| `WHISPER_BIN` / `WHISPER_LANG` | `whisper-cli` / `ja` | 実行ファイルと認識言語 |
| `OPENJTALK_VOICE` | （未設定） | Open JTalk の `.htsvoice` のパス。設定するとサーバー側の音声合成（`POST /speak`）が有効になる。`OPENJTALK_DIC` / `OPENJTALK_BIN` で辞書と実行ファイルを変更できる |
| `VOICEVOX_URL` | （未設定） | VOICEVOX エンジンの URL（ループバックのみ） |
| `VOICEVOX_SPEAKER` / `VOICEVOX_CREDIT` | `3` / `VOICEVOX:ずんだもん` | 話者番号と画面に出すクレジット（話者を変えたら両方変える） |
| `EFFORT` | `low` | agy / claude の思考量 |
| `AGY_MODEL` | agy の既定 | agy が使うモデル |
| `CLAUDE_MODEL` | claude の既定 | claude が使うモデル（例: `sonnet`） |

## 開発・更新

```bash
./deploy.sh            # 配信用コピーを更新。server.ts が変わったときだけ再起動
./deploy.sh --restart  # 強制的に再起動
./serve-ca.sh          # 証明書を別のスマホへ配るとき（Tailscale 経由だけで使う端末には不要）
bash server/repo-history.test.sh   # repo-history のテスト
node --test server/server.test.ts  # server.ts の結合テスト
node --test server/idle.browser.test.ts  # 画面の自動終了（headless Chrome）
node --test server/stt.browser.test.ts  # 画面の通しテスト（音声認識・読み上げ。headless Chrome）
node --test server/undo.browser.test.ts  # 「新しい話題」の取り消し（headless Chrome）
```

- 画面のテーマは既定でシステム設定（ライト/ダーク）に従い、⚙ の「テーマ」で固定もできます（端末に保存）。配色は `index.html` の CSS 変数だけで決めています。
- ⚙ では、ブラウザ音声認識の言語（日本語・英語・中国語・韓国語）と読み上げの日本語の声も選べます（端末に保存）。回答は日本語のままです。サーバー側の音声認識の言語はサーバーの設定に従います。
- 利用者に見える挙動や `server/` を変えたら、`server/index.html` の `version:` 表示も更新します。スマホで反映確認に使います。
- 開発ルールは `CLAUDE.md` を参照してください。

## 運用メモ

```bash
sudo systemctl status voicebot
journalctl -u voicebot -f
sudo systemctl list-timers voice-sync.timer voice-update.timer
journalctl -u voice-update -n 20      # agy / claude の更新結果
sudo tailscale serve status            # Tailscale の中継先（使う場合）
sudo grep TOKEN= /etc/voicebot.env     # 合言葉の確認
```

## ライセンス

[MIT](LICENSE)
