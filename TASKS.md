# タスク管理

ファイルベースの簡易タスク表。1タスク1行で、状態の変化に合わせて行を移動する。
書式: `- [ ] task-NN 内容（補足）`。ID は連番で採番し、再利用しない。
完了したら `[x]` にして「完了」へ移し、日付とコミットを付ける。

## 進行中

- [ ] task-16 ブランチ戦略（PR・squash merge）と CONTRIBUTING・Issue/PR テンプレートの整備、タスク管理を Issues へ移す方針の明記

## 未着手

公開に向けたセキュリティ対策を優先（上から順に着手）。

- [ ] task-14 GitHub 側の設定（Secret scanning・Push protection・main の branch protection。private で作成→設定→public 化の順）
- [ ] task-17 未着手タスクを GitHub Issues へ移行し、`TASKS.md` を完了履歴のみにする（task-14 の後、public 化の前。CLAUDE.md の作業進行ルールも更新）
- [ ] task-05 10分無音での自動終了（`index.html`）のブラウザ確認テスト
- [ ] task-06 会話履歴の保存・再開
- [ ] task-07 音声認識の言語・話者の設定 UI
- [ ] task-08 複数端末から同時接続したときの扱い

## 完了

- [x] task-15 再点検のセキュリティ対策漏れ修正（agy からリポジトリ外の秘密と TOKEN を隠す、repos を読み取り専用化、systemd ハードニング、CA フィンガープリント表示）（2026-11-29, `2278b22`）
- [x] task-11 公開前スキャン（gitleaks）と履歴の作者情報の整理。全履歴の作者・コミッターと LICENSE・ドキュメント内の本名を匿名の別名義＋noreply に書き換え（2026-11-29）
- [x] task-13 GitHub トークンをやめ、リポジトリごとの読み取り専用 deploy key（SSH）でクローン・同期する（task-12 を統合）（2026-11-29, `c9fd348`）
- [x] task-12 `.env` の削除は REPOS 等も失い不便なため取り下げ。task-13（deploy key 化）に統合（2026-11-29）
- [x] task-01 README を追加（2026-11-28, `b249a81`）
- [x] task-02 `server.ts` の結合テストを追加（2026-11-28, `6489be2`）
- [x] task-03 ファイルベースのタスク管理（TASKS.md）を導入（2026-11-28, `5408a97`）
- [x] task-04 利用者向けエラー表示の点検・修正（2026-11-28, `d213787`。デプロイ済み）
- [x] task-10 公開前の `server.ts` 強化（LAN_IP バインド、機密パターン拡張、セキュリティヘッダ）（2026-11-29, `0d8360a`）
- [x] task-09 公開準備のドキュメント（LICENSE・SECURITY.md・README の脅威モデル追記）（2026-11-29, `2d729dd`）
