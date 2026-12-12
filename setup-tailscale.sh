#!/usr/bin/env bash
# Tailscale 経由での接続を用意する。setup.sh の後に、普段のユーザーで実行する（内部で sudo を使う）。
#   ./setup-tailscale.sh
# tailscale serve が tailnet 内だけに https://<マシン名>.<tailnet名>.ts.net を開き、このサーバー（LAN_IP:PORT）へ中継する。
# 証明書は Tailscale が Let's Encrypt で発行するので、スマホに mkcert のルート証明書を入れなくてよい。
# インターネットへは公開しない（tailscale funnel は使わない）。注意点は README の「Tailscale 経由で使う」を参照。
set -euo pipefail

# --- /etc/voicebot.env から待ち受け先を読む（systemd と同じく前後の空白・クォート・CR を外す）---
sudo test -f /etc/voicebot.env || { echo "/etc/voicebot.env がありません。先に ./setup.sh を実行してください"; exit 1; }
env_get() { sudo sed -n "s/^$1=//p" /etc/voicebot.env | tail -n1 | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"; }
LAN_IP="$(env_get LAN_IP)"
PORT="$(env_get PORT)"; PORT="${PORT:-8443}"
python3 -Ic 'import ipaddress,sys; a=ipaddress.ip_address(sys.argv[1]); sys.exit(a.is_unspecified)' "$LAN_IP" 2>/dev/null \
  || { echo "/etc/voicebot.env の LAN_IP が不正です: '$LAN_IP'（./setup.sh を再実行してください）"; exit 1; }
[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || { echo "PORT が不正です: $PORT"; exit 1; }
HOST="$LAN_IP"; [[ "$LAN_IP" == *:* ]] && HOST="[$LAN_IP]"  # IPv6 は URL 用に [] で囲む

# --- Tailscale の導入（公式の apt リポジトリ。署名鍵で検証される）---
if ! command -v tailscale >/dev/null; then
  . /etc/os-release
  # Ubuntu 派生（Mint など）は Ubuntu のコード名で取る
  if [ -n "${UBUNTU_CODENAME:-}" ]; then DIST="ubuntu/$UBUNTU_CODENAME"
  elif [ "${ID:-}" = debian ] && [ -n "${VERSION_CODENAME:-}" ]; then DIST="debian/$VERSION_CODENAME"
  else echo "未対応の OS です。https://tailscale.com/download/linux の手順で導入してから再実行してください"; exit 1
  fi
  T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
  # 一度ファイルに落としてから置く（取得に失敗したとき空の設定を残さない）
  curl -fsSL "https://pkgs.tailscale.com/stable/$DIST.noarmor.gpg" -o "$T/key.gpg"
  curl -fsSL "https://pkgs.tailscale.com/stable/$DIST.tailscale-keyring.list" -o "$T/tailscale.list"
  sudo install -o root -g root -m 644 "$T/key.gpg" /usr/share/keyrings/tailscale-archive-keyring.gpg
  sudo install -o root -g root -m 644 "$T/tailscale.list" /etc/apt/sources.list.d/tailscale.list
  sudo apt-get update
  sudo apt-get install -y tailscale
fi

# --- tailnet へ参加（未ログインなら表示される URL を開いて承認する）---
sudo tailscale status >/dev/null 2>&1 || sudo tailscale up

# MagicDNS 名（例: voicebot.example-tailnet.ts.net）。証明書にはこの名前が入る
NAME="$(sudo tailscale status --json | python3 -Ic '
import json, sys
d = json.load(sys.stdin)
if not (d.get("CurrentTailnet") or {}).get("MagicDNSEnabled"): sys.exit("MagicDNS が無効です。管理画面の DNS で MagicDNS と HTTPS 証明書を有効にしてください")
print(((d.get("Self") or {}).get("DNSName") or "").rstrip("."))')"
[[ "$NAME" == *.ts.net ]] || { echo "MagicDNS 名を取得できませんでした: '$NAME'"; exit 1; }

# 既に funnel（インターネット公開）が有効なら止める。serve の設定を上書きしても funnel の許可は残るため
if sudo tailscale serve status --json | python3 -Ic 'import json,sys; t=sys.stdin.read().strip(); sys.exit(0 if t and json.loads(t).get("AllowFunnel") else 1)'; then
  echo "tailscale funnel（インターネット公開）が有効です。sudo tailscale funnel status で確認し、止めてから再実行してください"; exit 1
fi

# 証明書を発行すると名前は公開ログに残り、後から消せない。発行前に確認する
echo "証明書を「$NAME」で発行します。この名前は Certificate Transparency の公開ログに載り、後から消せません。"
echo "人や場所が分かる語を含むなら Ctrl+C で中断し、sudo tailscale set --hostname=<名前> で変えてから再実行してください。"
if [ -t 0 ]; then read -rp "この名前で続けるなら Enter: " _; fi

# --- tailnet 内の 443 を、このサーバーへ中継する（--bg で再起動後も残る）---
# 中継先は mkcert の IP 証明書なので検証しない（https+insecure）。同じマシン内の通信だけに使う
sudo tailscale serve --bg --https=443 "https+insecure://$HOST:$PORT"
sudo tailscale serve status

echo
echo "完了。tailnet に入った端末で https://$NAME を開き、合言葉を入力してください。"
echo "止めるとき: sudo tailscale serve --https=443 off"
