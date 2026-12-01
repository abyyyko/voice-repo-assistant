# 外部取り込みskill

外部リポジトリから取り込んだskillの出典。更新時は取得元の該当コミットとの差分を確認すること。

| skill | 取得元 | コミット | ライセンス | ローカル改変 |
|---|---|---|---|---|
| `dev-workflow` | [jahonn/dev-workflow-skill](https://github.com/jahonn/dev-workflow-skill)（Garry Tan の gstack を元にした6フェーズ） `SKILL.md`, `references/prompts.md` | `ad7c752f` | MIT（`package.json` 記載。上流にLICENSEファイルなし） | 冒頭にリポジトリ向け補足を追記、Ship を remote 無し運用へ書き換え、`LEARNINGS.md` を追加 |
| `ux-interaction-review` | [nickcrew/claude-cortex](https://github.com/nickcrew/claude-cortex) `skills/ux-interaction-review/`（`SKILL.md`, `references/state-and-interaction-patterns.md`）。状態の網羅・フィードバック・エスケープ手段などの操作設計レビュー | `dd2b0d79` | MIT（GitHub のリポジトリ情報より） | なし（導入前に全文を確認済み） |
