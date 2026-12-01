# アーキテクチャ

スマホで話した質問が、agy によるリポジトリ読み取りを経て、文単位の音声回答として戻るまでの経路。

```mermaid
flowchart LR
  subgraph phone["スマホのブラウザ (server/index.html)"]
    SR["音声認識<br/>ブラウザ(クラウド送信の恐れ) または<br/>録音→サーバー(Whisper・LAN内)"]
    TTS["読み上げ<br/>speechSynthesis (端末内の音声) または<br/>POST /speak の WAV を再生(サーバー合成)"]
  end

  subgraph srv["server.ts (Node / HTTPS :8443 / systemd 常駐)"]
    EP["GET / ・ GET /repos<br/>POST /reset ・ POST /ask<br/>POST /transcribe (WAV → whisper-cli)<br/>POST /speak (Open JTalk / VOICEVOX → WAV)"]
    GUARD["/ask のガード<br/>合言葉(5回失敗で15分ロック)<br/>同時実行1件(他は最大15秒順番待ち) ・ 1日200回<br/>120秒タイムアウト ・ 切断で agy 停止"]
    SES[("sessions: agent×repo → 会話ID<br/>sessions.json に保存(再起動後も継続)")]
    EP --> GUARD
    GUARD --- SES
  end

  AGY["agy (子プロセス)<br/>cwd = 対象リポジトリ<br/>write_file 全面 deny<br/>.env / secrets を deny"]
  RH["repo-history (root 所有)<br/>log / show / diff / blame<br/>branches / tags のみ<br/>機密パス除外 ・ 20秒 ・ 20KB"]
  REPOS[("/home/voicebot/repos/*<br/>push 禁止・読み取り専用 deploy key")]
  TIMER["voice-sync.timer<br/>10分ごと fetch + reset --hard"]

  TS["tailscale serve (同じサーバー)<br/>https://マシン名.tailnet名.ts.net :443<br/>tailnet 内のみ ・ Let's Encrypt 証明書"]

  SR -- "POST /ask + x-token<br/>(LAN から直接 :8443)" --> EP
  SR -. "外出先 (tailnet)" .-> TS
  TS -- "https+insecure://LAN_IP:8443" --> EP
  GUARD -- "spawn" --> AGY
  AGY -- "stream-json" --> GUARD
  GUARD -- "NDJSON: progress / delta / done / error" --> TTS
  AGY -- "read_file" --> REPOS
  AGY -- "shell (これだけ許可)" --> RH
  RH -- "git 読み取り" --> REPOS
  TIMER --> REPOS
```

- 起動するエージェントは UI で `agy` / `claude` から選ぶ（`/ask` の `agent`）。どちらも読み取りと `repo-history` だけを許可し、会話はエージェント×リポジトリごとに保持する。
- agy はファイルを直接読めるが、git 履歴は読み取り専用ラッパー `repo-history` 経由でしか調べられない。
- 全体は専用ユーザー `voicebot` で動き、LAN 内の ufw 許可範囲と、`tailscale serve` の中継（tailnet 内のみ。サーバー内で `LAN_IP:8443` へつなぐ）からのみ到達できる。
