#!/usr/bin/env bash
# 配信用コピーを更新する。server.ts が変わったときだけサーバーを再起動する。
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
D=/home/voicebot/server
changed=0
sudo cmp -s "$HERE/server/server.ts" "$D/server.ts" || changed=1
sudo install -o voicebot -g voicebot -m 600 "$HERE/server/index.html" "$HERE/server/server.ts" "$D/"
# 履歴調査ラッパーは root 所有で配置（voicebot が書き換えられないように）。再起動は不要
sudo install -o root -g root -m 755 "$HERE/server/repo-history" /usr/local/bin/repo-history
if [ "$changed" = 1 ] || [ "${1:-}" = "--restart" ]; then
  sudo systemctl restart voicebot && echo "再起動しました"
else
  echo "index.html のみ更新(再起動なし)"
fi
