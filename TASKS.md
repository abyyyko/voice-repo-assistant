# タスク管理

タスクは GitHub Issues で管理する: https://github.com/abyyyko/voice-repo-assistant/issues
このファイルは、Issues へ移行する前（task-NN 時代）の完了履歴のみを残す。新しい作業は Issue を作り、番号を ID とする（コミットは `[#NN]`）。

## 移行した未着手タスク

- task-14 → #1（公開後に設定する GitHub のセキュリティ機能。private では使えないため public 化と同時に実施）
- task-05 → #2
- task-06 → #3
- task-07 → #4
- task-08 → #5

## 完了

- [x] task-17 未着手タスクを GitHub Issues（#1〜#5）へ移行し、このファイルを完了履歴のみにした（2026-11-29）
- [x] task-16 ブランチ戦略（PR・squash merge）と CONTRIBUTING・Issue/PR テンプレートの整備、タスク管理を Issues へ移す方針の明記（2026-11-29, `85a5457`）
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
