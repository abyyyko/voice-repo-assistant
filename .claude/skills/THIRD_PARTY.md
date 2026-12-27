# 外部取り込みskill

外部リポジトリから取り込んだskillの出典。更新時は取得元の該当コミットとの差分を確認すること。

| skill | 取得元 | コミット | ライセンス | ローカル改変 |
|---|---|---|---|---|
| `dev-workflow` | [jahonn/dev-workflow-skill](https://github.com/jahonn/dev-workflow-skill)（Garry Tan の gstack を元にした6フェーズ） `SKILL.md`, `references/prompts.md` | `ad7c752f` | MIT（`package.json` 記載。上流にLICENSEファイルなし） | 冒頭にリポジトリ向け補足を追記、フェーズをメインセッションで進める形に変更（委任は Review のみ）、コミット・テスト・ブラウザ確認の指示をこの repo の運用に合わせて修正、`LEARNINGS.md` を追加 |
| `ux-interaction-review` | [nickcrew/claude-cortex](https://github.com/nickcrew/claude-cortex) `skills/ux-interaction-review/`（`SKILL.md`, `references/state-and-interaction-patterns.md`）。状態の網羅・フィードバック・エスケープ手段などの操作設計レビュー | `dd2b0d79` | MIT（GitHub のリポジトリ情報より） | 存在しないスキルへの参照と参照ファイルのパスを修正 |
| `design-critiquer` | [nickcrew/claude-cortex](https://github.com/nickcrew/claude-cortex) `skills/design-critiquer/SKILL.md`。画面の構造化レビュー（階層・アクセシビリティ・一貫性・重大度付け） | `dd2b0d79` | MIT（SKILL.md の記載とリポジトリ情報より） | 存在しないスキルへのリンクを削除 |
| `frontend-design` | [anthropics/skills](https://github.com/anthropics/skills) `skills/frontend-design/`（`SKILL.md`, `LICENSE.txt`）。見た目の方針を決めてから UI を作る | `e4bb5d96` | Apache-2.0（`LICENSE.txt` 同梱） | なし（導入前に全文を確認済み） |
