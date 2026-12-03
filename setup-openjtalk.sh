#!/usr/bin/env bash
# サーバー側の音声合成 Open JTalk を導入する。普段のユーザーで実行する（内部で sudo を使う）。
# 導入すると画面の ⚙「回答の読み上げ」で「サーバー（Open JTalk）」を選べる。回答の文章は LAN の外へ出ない（#24）。
set -euo pipefail
VOICE=/usr/share/hts-voice/nitech-jp-atr503-m001/nitech_jp_atr503_m001.htsvoice
DIC=/var/lib/mecab/dic/open-jtalk/naist-jdic
sudo apt-get install -y open-jtalk open-jtalk-mecab-naist-jdic hts-voice-nitech-jp-atr503-m001
[ -f "$VOICE" ] && [ -d "$DIC" ] || { echo "音声か辞書が見つかりません: $VOICE / $DIC"; exit 1; }

# サーバーに有効化する（既存の値は置き換える）
sudo sed -i '/^OPENJTALK_VOICE=/d' /etc/voicebot.env
[ -z "$(sudo tail -c1 /etc/voicebot.env)" ] || echo | sudo tee -a /etc/voicebot.env >/dev/null
echo "OPENJTALK_VOICE=$VOICE" | sudo tee -a /etc/voicebot.env >/dev/null
sudo systemctl restart voicebot.service
echo "完了。画面を再読み込みし、⚙ の「回答の読み上げ」で「サーバー（Open JTalk）」を選んでください。"
