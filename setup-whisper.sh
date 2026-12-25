#!/usr/bin/env bash
# サーバー側の音声認識（whisper.cpp）を導入する。普段のユーザーで実行する（内部で sudo を使う）。
#   ./setup-whisper.sh            # 既定のモデル（base）
#   MODEL=small ./setup-whisper.sh  # 精度重視（遅く、メモリも使う）
# 導入すると /etc/voicebot.env に WHISPER_MODEL が書かれ、画面の「音声認識の方式」で「このサーバー」を選べる。
# 音声は LAN 内のこのサーバーだけで文字起こしされ、ブラウザ提供元のクラウドへは送られない（#12）。
set -euo pipefail
MODEL="${MODEL:-base}"
[[ "$MODEL" =~ ^(tiny|base|small|medium)(\.en)?$ ]] || { echo "MODEL が不正です: $MODEL（tiny / base / small / medium）"; exit 1; }
TAG="v1.9.6"; COMMIT="96ec4d9823e9d0211944172da35f9f29134af990"   # タグが指すコミット。差し替えを検知する

command -v cmake >/dev/null && command -v g++ >/dev/null || sudo apt-get install -y cmake g++ git
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
git clone --quiet --depth 1 --branch "$TAG" https://github.com/ggml-org/whisper.cpp.git "$W/src"
[ "$(git -C "$W/src" rev-parse HEAD)" = "$COMMIT" ] || { echo "whisper.cpp $TAG のコミットが想定と違います。中断します"; exit 1; }

cmake -S "$W/src" -B "$W/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON >/dev/null
cmake --build "$W/build" -j "$(nproc)" --target whisper-cli
sudo install -o root -g root -m 755 "$W/build/bin/whisper-cli" /usr/local/bin/whisper-cli

# モデル（ggml 形式）を取得し、root 所有で置く（voicebot が書き換えられないように）
bash "$W/src/models/download-ggml-model.sh" "$MODEL" "$W" >/dev/null
sudo install -d -o root -g root -m 755 /usr/local/share/whisper
sudo install -o root -g root -m 644 "$W/ggml-$MODEL.bin" "/usr/local/share/whisper/ggml-$MODEL.bin"
echo "モデルの SHA-256（配布元の値と照合してください）:"; sha256sum "/usr/local/share/whisper/ggml-$MODEL.bin"

# サーバーに有効化する（既存の値は置き換える）
sudo sed -i '/^WHISPER_MODEL=/d' /etc/voicebot.env
[ -z "$(sudo tail -c1 /etc/voicebot.env)" ] || echo | sudo tee -a /etc/voicebot.env >/dev/null
echo "WHISPER_MODEL=/usr/local/share/whisper/ggml-$MODEL.bin" | sudo tee -a /etc/voicebot.env >/dev/null
sudo systemctl restart voicebot.service
echo "完了。画面の ⚙ で「音声認識の方式」を「このサーバー（LAN内）」にしてください（対応していれば既定）。"
