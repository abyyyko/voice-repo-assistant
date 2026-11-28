#!/usr/bin/env bash
# 一括セットアップ。普段のユーザーで実行する（内部で sudo を使う）。
#   ./setup.sh                      # 対話で聞く
#   GH_TOKEN=... REPOS="you/a you/b" ./setup.sh   # 非対話
#   .env（.env.example を参照）に GH_TOKEN / REPOS を書いておけば自動で読み込む
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

# --- .env の読み込み（既に環境変数で渡されている値を優先する）---
ENV_FILE="${ENV_FILE:-$HERE/.env}"
if [ -f "$ENV_FILE" ]; then
  while IFS='=' read -r k v; do
    case "$k" in GH_TOKEN|REPOS|LAN_IP|LAN_CIDR) [ -n "${!k:-}" ] || export "$k=${v%\"}" ;; esac
  done < <(sed -e 's/\r$//' -e 's/^[[:space:]]*//' -e 's/=\"/=/' "$ENV_FILE" | grep -E '^[A-Z_]+=')
fi

# --- 入力 ---
if [ -z "${GH_TOKEN:-}" ]; then read -rsp "GitHub 読み取り専用トークン: " GH_TOKEN; echo; fi
if [ -z "${REPOS:-}" ]; then read -rp "リポジトリ(スペース区切り 例: you/a you/b): " REPOS; fi
: "${GH_TOKEN:?}" "${REPOS:?}"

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
# 履歴調査ラッパーは root 所有（voicebot が書き換えられないように）
sudo install -o root -g root -m 755 "$HERE/server/repo-history" /usr/local/bin/repo-history

# --- クローン（git履歴あり、push禁止）---
sudo -iu voicebot env GH_TOKEN="$GH_TOKEN" REPOS="$REPOS" bash <<'EOF'
set -euo pipefail
git config --global credential.helper store
umask 077
echo "https://x-access-token:${GH_TOKEN}@github.com" > ~/.git-credentials
cd ~/repos
for r in $REPOS; do
  n="$(basename "$r")"
  [ -d "$n" ] || git clone "https://github.com/$r.git"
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
sudo install -m 644 "$HERE"/systemd/voice-sync.service "$HERE"/systemd/voice-sync.timer "$HERE"/systemd/voicebot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now voice-sync.timer voicebot.service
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
command -v qrencode >/dev/null && qrencode -t ANSIUTF8 "http://$LAN_IP:8000/rootCA.crt" || true
echo "(入れ終わったら Ctrl+C)"
sudo ufw allow from "$LAN_CIDR" to any port 8000 proto tcp >/dev/null
trap 'sudo ufw delete allow from "$LAN_CIDR" to any port 8000 proto tcp >/dev/null; rm -rf "$S" "$W"' EXIT
(cd "$S" && python3 -m http.server 8000 --bind "$LAN_IP") || true

echo
echo "完了。スマホで https://$LAN_IP:8443 を開いてください。"
echo "合言葉:  $(sudo grep TOKEN= /etc/voicebot.env | cut -d= -f2)"
