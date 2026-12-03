#!/usr/bin/env bash
# サーバー側の音声合成 VOICEVOX を Docker で導入する（イメージは約 2GB）。普段のユーザーで実行する（内部で sudo を使う）。
# 利用には VOICEVOX と音声ライブラリ（キャラクター）の利用規約への同意とクレジット表記が必要: https://voicevox.hiroshiba.jp/
# このサーバー内（127.0.0.1）からだけ接続できる。PC の負荷を抑えるためメモリと CPU に上限を付ける（#24）。
#   ./setup-voicevox.sh
#   MEMORY=4g CPUS=3 ./setup-voicevox.sh
# 停止して削除: sudo docker rm -f voicevox
set -euo pipefail
# cpu-amd64-latest（2026-11-15 公開）をダイジェストで固定する
IMAGE="voicevox/voicevox_engine@sha256:8748041371ab869297683ac57d4d7bdff2e9b4eb64675a2f1d45283183e5cc17"
MEMORY="${MEMORY:-3g}"; CPUS="${CPUS:-2}"
command -v docker >/dev/null || { echo "Docker が必要です"; exit 1; }
sudo docker pull "$IMAGE"
sudo docker rm -f voicevox >/dev/null 2>&1 || true
# --log-driver none: 読み上げる文章がアクセスログに残らないようにする
sudo docker run -d --name voicevox --restart unless-stopped -p 127.0.0.1:50021:50021 \
  --memory "$MEMORY" --memory-swap "$MEMORY" --cpus "$CPUS" --log-driver none "$IMAGE" >/dev/null

sudo sed -i '/^VOICEVOX_URL=/d' /etc/voicebot.env
[ -z "$(sudo tail -c1 /etc/voicebot.env)" ] || echo | sudo tee -a /etc/voicebot.env >/dev/null
echo "VOICEVOX_URL=http://127.0.0.1:50021" | sudo tee -a /etc/voicebot.env >/dev/null
sudo systemctl restart voicebot.service
echo "完了。エンジンの起動に少し時間がかかります。画面を再読み込みし、⚙ で「サーバー（VOICEVOX）」を選んでください。"
