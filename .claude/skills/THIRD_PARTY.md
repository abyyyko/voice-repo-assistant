# 外部取り込みskill

外部リポジトリから取り込んだskillの出典。更新時は取得元の該当コミットとの差分を確認すること。

| skill | 取得元 | コミット | ライセンス | ローカル改変 |
|---|---|---|---|---|
| `dev-workflow` | [jahonn/dev-workflow-skill](https://github.com/jahonn/dev-workflow-skill)（Garry Tan の gstack を元にした6フェーズ） `SKILL.md`, `references/prompts.md` | `ad7c752f` | MIT（`package.json` 記載。上流にLICENSEファイルなし） | 冒頭にリポジトリ向け補足を追記、Ship を remote 無し運用へ書き換え、`LEARNINGS.md` を追加 |
| `ux-interaction-review` | [nickcrew/claude-cortex](https://github.com/nickcrew/claude-cortex) `skills/ux-interaction-review/`（`SKILL.md`, `references/state-and-interaction-patterns.md`）。状態の網羅・フィードバック・エスケープ手段などの操作設計レビュー | `dd2b0d79` | MIT（GitHub のリポジトリ情報より） | なし（導入前に全文を確認済み） |
| `design-critiquer` | [nickcrew/claude-cortex](https://github.com/nickcrew/claude-cortex) `skills/design-critiquer/SKILL.md`。画面の構造化レビュー（階層・アクセシビリティ・一貫性・重大度付け） | `dd2b0d79` | MIT（SKILL.md の記載とリポジトリ情報より） | なし（導入前に全文を確認済み） |
| `frontend-design` | [anthropics/skills](https://github.com/anthropics/skills) `skills/frontend-design/`（`SKILL.md`, `LICENSE.txt`）。見た目の方針を決めてから UI を作る | `e4bb5d96` | Apache-2.0（`LICENSE.txt` 同梱） | なし（導入前に全文を確認済み） |
