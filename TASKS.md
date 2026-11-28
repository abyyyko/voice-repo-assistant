# タスク管理

ファイルベースの簡易タスク表。1タスク1行で、状態の変化に合わせて行を移動する。
書式: `- [ ] task-NN 内容（補足）`。ID は連番で採番し、再利用しない。
完了したら `[x]` にして「完了」へ移し、日付とコミットを付ける。

## 進行中

（なし）

## 未着手

公開に向けたセキュリティ対策を優先（上から順に着手）。

- [ ] task-10 公開前の `server.ts` 強化（LAN_IP バインド、機密パターン拡張、セキュリティヘッダ）
- [ ] task-12 `setup.sh` が `.env` 読み込み後にそれを削除（または削除を促す）。トークンは `.git-credentials` に移るため
- [ ] task-13 GitHub トークンをやめて、リポジトリごとの読み取り専用 deploy key（SSH）でクローン・同期する
- [ ] task-11 公開前スキャン（gitleaks 等）と履歴の作者情報の整理
- [ ] task-14 GitHub 側の設定（Secret scanning・Push protection・main の branch protection。private で作成→設定→public 化の順）
- [ ] task-05 10分無音での自動終了（`index.html`）のブラウザ確認テスト
- [ ] task-06 会話履歴の保存・再開
- [ ] task-07 音声認識の言語・話者の設定 UI
- [ ] task-08 複数端末から同時接続したときの扱い

## 完了

- [x] task-01 README を追加（2026-11-28, `d79cca2`）
- [x] task-02 `server.ts` の結合テストを追加（2026-11-28, `b041f08`）
- [x] task-03 ファイルベースのタスク管理（TASKS.md）を導入（2026-11-28, `4dcd60e`）
- [x] task-04 利用者向けエラー表示の点検・修正（2026-11-28, `3e6de89`。デプロイ済み）
- [x] task-09 公開準備のドキュメント（LICENSE・SECURITY.md・README の脅威モデル追記）（2026-11-29, `dac3f96`）
