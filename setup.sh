#!/usr/bin/env bash
# 一括セットアップ。普段のユーザーで実行する（内部で sudo を使う）。
#   ./setup.sh                      # 対話で聞く
#   REPOS="you/a you/b" ./setup.sh  # 非対話（deploy key を登録済みの場合）
#   .env（.env.example を参照）に REPOS 等を書いておけば自動で読み込む
# 公開リポジトリは HTTPS でそのままクローンする（鍵は不要）。非公開リポジトリだけ、リポジトリごとの
# 読み取り専用 deploy key（SSH）で接続する。トークンは使わない。
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

# --- .env の読み込み（既に環境変数で渡されている値を優先する）---
ENV_FILE="${ENV_FILE:-$HERE/.env}"
if [ -f "$ENV_FILE" ]; then
  while IFS='=' read -r k v; do
    case "$k" in REPOS|LAN_IP|LAN_CIDR) [ -n "${!k:-}" ] || export "$k=${v%\"}" ;; esac
  done < <(sed -e 's/\r$//' -e 's/^[[:space:]]*//' -e 's/=\"/=/' "$ENV_FILE" | grep -E '^[A-Z_]+=')
fi

# 旧方式の GH_TOKEN が .env に残っていたら削除を促す（もう使わない）
if [ -f "$ENV_FILE" ] && grep -qE '^[[:space:]]*GH_TOKEN=.' "$ENV_FILE"; then
  echo "注意: $ENV_FILE に GH_TOKEN が残っています。使わないので行を削除してください。"
fi

# --- 入力 ---
if [ -z "${REPOS:-}" ]; then read -rp "リポジトリ(スペース区切り 例: you/a you/b): " REPOS; fi
: "${REPOS:?}"
for r in $REPOS; do
  [[ "$r" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "リポジトリの書式が不正です: $r（owner/repo の形で指定）"; exit 1; }
done
# 旧方式（トークン）の名残があれば、最後に失効を案内する
OLD_PAT=0; sudo test -f /home/voicebot/.git-credentials && OLD_PAT=1
# リポジトリ owner/repo から、SSH の別名と鍵ファイル名に使う識別子を作る
slug() { printf '%s' "$1" | tr -c 'A-Za-z0-9' '-'; }

# 認証なしで HTTPS 参照できるリポジトリは公開とみなし、deploy key を作らない（PUBLIC_REPOS / SSH_REPOS に振り分ける）
# 実行ユーザーの認証情報（credential helper・.netrc・askpass）を使うと非公開も参照できてしまうので、切り離して調べる
anon_ls_remote() {
  env HOME=/nonexistent XDG_CONFIG_HOME=/nonexistent GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=true git -C / ls-remote "$1" HEAD >/dev/null 2>&1
}
PUBLIC_REPOS=""; SSH_REPOS=""
for r in $REPOS; do
  if anon_ls_remote "https://github.com/$r.git"; then PUBLIC_REPOS="$PUBLIC_REPOS $r"; else SSH_REPOS="$SSH_REPOS $r"; fi
done
[ -z "$PUBLIC_REPOS" ] || echo "公開リポジトリ（HTTPS・鍵なし）:$PUBLIC_REPOS"
[ -z "$SSH_REPOS" ] || echo "非公開リポジトリ（deploy key）:$SSH_REPOS"

# --- LAN情報を自動検出 ---
LAN_IP="${LAN_IP:-$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')}"
LAN_CIDR="${LAN_CIDR:-$(echo "$LAN_IP" | awk -F. '{print $1"."$2".0.0/16"}')}"
echo "LAN IP: $LAN_IP / 許可範囲: $LAN_CIDR"

# --- 依存の導入 ---
command -v mkcert >/dev/null || sudo apt-get install -y mkcert libnss3-tools
true

# --- 専用ユーザーとファイル配置 ---
id voicebot >/dev/null 2>&1 || sudo useradd -m -s /bin/bash voicebot
sudo chmod 700 /home/voicebot
sudo install -d -o voicebot -g voicebot -m 700 /home/voicebot/server /home/voicebot/repos
sudo install -o voicebot -g voicebot -m 600 "$HERE/server/server.ts" "$HERE/server/index.html" /home/voicebot/server/
# systemd がサービスに見せるディレクトリ（無いと起動に失敗する）。親も voicebot 所有にするため順に並べる
for d in .ssh .claude .gemini .config .config/antigravity .cache .local .local/bin .local/state; do
  sudo test -d "/home/voicebot/$d" || sudo install -d -o voicebot -g voicebot -m 700 "/home/voicebot/$d"
done
# 旧版からの移行: claude の設定ファイルを CLAUDE_CONFIG_DIR へコピーする
if sudo test -f /home/voicebot/.claude.json && ! sudo test -f /home/voicebot/.claude/.claude.json; then
  sudo cp -p /home/voicebot/.claude.json /home/voicebot/.claude/.claude.json
fi
# 履歴調査ラッパーは root 所有（voicebot が書き換えられないように）
sudo install -o root -g root -m 755 "$HERE/server/repo-history" /usr/local/bin/repo-history

# --- deploy key（リポジトリごとの読み取り専用 SSH 鍵）---
# GitHub は同じ鍵を複数リポジトリに登録させないので、リポジトリごとに鍵を作る
sudo -iu voicebot env SSH_REPOS="$SSH_REPOS" bash <<'EOF'
set -euo pipefail
umask 077
install -d -m 700 ~/.ssh
# known_hosts は GitHub が公開している鍵一覧（HTTPS）から作る（ssh-keyscan の初回信頼はしない）
if python3 -I - > ~/.ssh/known_hosts.new <<'PY'
import json, urllib.request
for k in json.load(urllib.request.urlopen("https://api.github.com/meta", timeout=20))["ssh_keys"]:
    print("github.com", k)
PY
then [ -s ~/.ssh/known_hosts.new ] && mv ~/.ssh/known_hosts.new ~/.ssh/known_hosts
else rm -f ~/.ssh/known_hosts.new; [ -s ~/.ssh/known_hosts ] || { echo "GitHub のホスト鍵を取得できませんでした"; exit 1; }
fi
: > ~/.ssh/config.new
for r in $SSH_REPOS; do
  s="$(printf '%s' "$r" | tr -c 'A-Za-z0-9' '-')"
  [ -f ~/.ssh/deploy_"$s" ] || ssh-keygen -q -t ed25519 -N "" -C "voicebot-deploy:$r" -f ~/.ssh/deploy_"$s"
  cat >> ~/.ssh/config.new <<CFG
Host github-$s
  HostName github.com
  User git
  IdentityFile ~/.ssh/deploy_$s
  IdentitiesOnly yes
  StrictHostKeyChecking yes
  BatchMode yes
CFG
done
mv ~/.ssh/config.new ~/.ssh/config
# 旧方式（トークン）の認証情報は削除する
rm -f ~/.git-credentials
git config --global --unset-all credential.helper || true
EOF

# 非公開リポジトリへ接続できるか確認し、未登録なら公開鍵と登録先を表示して待つ
while :; do
  NG=()
  for r in $SSH_REPOS; do
    sudo -iu voicebot git ls-remote "git@github-$(slug "$r"):$r.git" HEAD >/dev/null 2>&1 || NG+=("$r")
  done
  [ "${#NG[@]}" -eq 0 ] && break
  echo; echo "次のリポジトリに deploy key を登録してください（Allow write access は付けない）:"
  for r in "${NG[@]}"; do
    echo; echo "■ $r  https://github.com/$r/settings/keys/new"
    sudo cat "/home/voicebot/.ssh/deploy_$(slug "$r").pub"
  done
  [ -t 0 ] || { echo "非対話実行のため中断します。登録後に再実行してください"; exit 1; }
  echo; read -rp "登録したら Enter（Ctrl+C で中断）: " _
done

# --- クローン（git履歴あり、push禁止）---
sudo -iu voicebot env REPOS="$REPOS" PUBLIC_REPOS="$PUBLIC_REPOS" bash <<'EOF'
set -euo pipefail
umask 077
cd ~/repos
for r in $REPOS; do
  n="$(basename "$r")"
  case " $PUBLIC_REPOS " in
    *" $r "*) u="https://github.com/$r.git" ;;  # 公開リポジトリは HTTPS（鍵なし）
    *) u="git@github-$(printf '%s' "$r" | tr -c 'A-Za-z0-9' '-'):$r.git" ;;
  esac
  [ -d "$n" ] || git clone "$u"
  git -C "$n" remote set-url origin "$u"  # 公開/非公開に合わせて URL を切り替える（旧方式のクローンも移行）
  # 既存の浅いクローンは履歴を取得して完全にする
  # 通信が止まったら中断して再試行する（無言で固まらないように）
  if [ "$(git -C "$n" rev-parse --is-shallow-repository)" = true ]; then
    for i in 1 2 3; do
      git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 -C "$n" fetch --unshallow && break
      echo "unshallow 失敗($i/3)、再試行します"; sleep 3
    done
  fi
  git -C "$n" remote set-url --push origin no_push
  # 過去に機密ファイルをコミットしていないか確認（repo-history は除外するが、念のため警告する）
  if [ -n "$(git -C "$n" log --all --oneline -1 -- '*.env*' '*/secrets/*' 'secrets' '*.pem' '*.key' '*.p12' '*.pfx' '*id_rsa' '*id_dsa' '*id_ecdsa' '*id_ed25519' '*.npmrc' '*.netrc' '*.pgpass' '*.htpasswd' '*.git-credentials' '*credentials.json' 2>/dev/null)" ]; then
    echo "警告: $n の履歴に .env / secrets / 鍵・認証情報系ファイルのコミットがあります（repo-history は出力から除外します）"
  fi
done
EOF
# --- voicebot 用に agy を導入（実行ユーザーの agy をコピー。.env 禁止はサーバー側が実行時に付与する）---
if ! sudo -iu voicebot bash -c 'command -v agy >/dev/null || [ -x ~/.local/bin/agy ]'; then
  AGY_SRC="$(command -v agy || true)"
  [ -n "$AGY_SRC" ] || { echo "agy が見つかりません。先に agy をインストールしてください"; exit 1; }
  sudo install -d -o voicebot -g voicebot -m 755 /home/voicebot/.local/bin
  sudo install -o voicebot -g voicebot -m 755 "$(readlink -f "$AGY_SRC")" /home/voicebot/.local/bin/agy
fi

# --- voicebot からも使える Node を /usr/local に導入（公式tarball・チェックサム検証）---
if [ ! -x /usr/local/bin/node ]; then
  NV="v24.22.1"; case "$(uname -m)" in x86_64) A=x64;; aarch64) A=arm64;; *) echo "未対応のCPU"; exit 1;; esac
  T="node-$NV-linux-$A.tar.xz"; N="$(mktemp -d)"
  curl -fsSL "https://nodejs.org/dist/$NV/$T" -o "$N/$T"
  curl -fsSL "https://nodejs.org/dist/$NV/SHASUMS256.txt" -o "$N/SUMS"
  (cd "$N" && grep " $T\$" SUMS | sha256sum -c -)
  sudo tar -xJf "$N/$T" -C /usr/local --strip-components=1 --no-same-owner
  rm -rf "$N"
fi

# --- 証明書（ルート鍵は普段のユーザーのまま）---
mkcert -install
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
mkcert -key-file "$W/key.pem" -cert-file "$W/cert.pem" "$LAN_IP"
sudo install -o voicebot -g voicebot -m 600 "$W/key.pem" "$W/cert.pem" /home/voicebot/server/

# --- 合言葉を自動生成（再実行時は既存を維持）---
if ! sudo test -f /etc/voicebot.env; then
  echo "TOKEN=$(openssl rand -base64 24 | tr -d '/+=' | head -c 24)" | sudo tee /etc/voicebot.env >/dev/null
  sudo chmod 600 /etc/voicebot.env
fi
# 待ち受けアドレス。値が入っていれば維持し、無い・空なら書き直す（旧版の env からの移行も兼ねる）
[ -n "$LAN_IP" ] || { echo "LAN_IP を取得できませんでした。LAN_IP=<サーバーのIP> を指定してください"; exit 1; }
if ! sudo grep -q '^LAN_IP=.' /etc/voicebot.env; then
  sudo sed -i '/^LAN_IP=/d' /etc/voicebot.env
  [ -z "$(sudo tail -c1 /etc/voicebot.env)" ] || echo | sudo tee -a /etc/voicebot.env >/dev/null  # 末尾に改行が無ければ足す
  echo "LAN_IP=$LAN_IP" | sudo tee -a /etc/voicebot.env >/dev/null
fi

# --- systemd: 同期タイマー + サーバー常駐 ---
sudo install -m 644 "$HERE"/systemd/voice-sync.service "$HERE"/systemd/voice-sync.timer "$HERE"/systemd/voicebot.service "$HERE"/systemd/voice-update.service "$HERE"/systemd/voice-update.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now voice-sync.timer voice-update.timer voicebot.service
sudo systemctl restart voicebot.service  # 再実行時も、新しい LAN_IP・証明書・コードを反映する

# --- ファイアウォール ---
sudo ufw allow from "$LAN_CIDR" to any port 8443 proto tcp

# --- agy ログイン（唯一の手動操作）---
if ! sudo test -f /home/voicebot/.gemini/oauth_creds.json; then
  echo; echo "=== voicebot で agy にログインしてください（ログイン後 /exit）==="
  sudo -iu voicebot agy || true
  sudo systemctl restart voicebot.service
fi

# --- ルート証明書をスマホへ（.crt で配信。rootCA.pem だけを一時配信。鍵は配らない）---
CA="$(mkcert -CAROOT)/rootCA.pem"
S="$(mktemp -d)"; cp "$CA" "$S/rootCA.crt"
echo; echo "スマホのブラウザで次を開いて証明書を入れ、信頼設定してください:"
echo "  http://$LAN_IP:8000/rootCA.crt"
echo "証明書の SHA-256 フィンガープリント（スマホの証明書詳細と一致するか必ず確認）:"
openssl x509 -noout -fingerprint -sha256 -in "$S/rootCA.crt"
command -v qrencode >/dev/null && qrencode -t ANSIUTF8 "http://$LAN_IP:8000/rootCA.crt" || true
echo "(入れ終わったら Ctrl+C)"
sudo ufw allow from "$LAN_CIDR" to any port 8000 proto tcp >/dev/null
trap 'sudo ufw delete allow from "$LAN_CIDR" to any port 8000 proto tcp >/dev/null; rm -rf "$S" "$W"' EXIT
(cd "$S" && python3 -m http.server 8000 --bind "$LAN_IP") || true

echo
echo "完了。スマホで https://$LAN_IP:8443 を開いてください。"
echo "合言葉:  $(sudo grep TOKEN= /etc/voicebot.env | cut -d= -f2)"
if [ "$OLD_PAT" = 1 ]; then
  echo
  echo "注意: 旧方式の GitHub トークンを削除しました。GitHub の Settings > Developer settings で、そのトークンを失効させてください。"
fi
