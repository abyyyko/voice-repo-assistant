#!/usr/bin/env bash
# ルート証明書(公開側のみ)を .crt で一時配信する。鍵(rootCA-key.pem)は配らない。
set -euo pipefail
LAN_IP="${LAN_IP:-$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')}"
LAN_CIDR="${LAN_CIDR:-$(echo "$LAN_IP" | awk -F. '{print $1"."$2".0.0/16"}')}"
S="$(mktemp -d)"; cp "$(mkcert -CAROOT)/rootCA.pem" "$S/rootCA.crt"
sudo ufw allow from "$LAN_CIDR" to any port 8000 proto tcp >/dev/null
trap 'sudo ufw delete allow from "$LAN_CIDR" to any port 8000 proto tcp >/dev/null; rm -rf "$S"' EXIT
echo "スマホで開く: http://$LAN_IP:8000/rootCA.crt   (終わったら Ctrl+C)"
echo "証明書の SHA-256 フィンガープリント（スマホの証明書詳細と一致するか必ず確認）:"
openssl x509 -noout -fingerprint -sha256 -in "$S/rootCA.crt"
command -v qrencode >/dev/null && qrencode -t ANSIUTF8 "http://$LAN_IP:8000/rootCA.crt" || true
cd "$S" && python3 -m http.server 8000 --bind "$LAN_IP"
