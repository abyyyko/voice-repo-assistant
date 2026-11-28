# 指摘をリポジトリのルールへ最小変更で反映

引数: `$ARGUMENTS`（収集の開始日 `YYYY-MM-DD`。終了日は今日）

- 開始日の省略時は前回反映日（`git log -1 --grep='指摘を反映' --format=%cs`）。それも無ければ全期間

## 概要

Claude との会話で受けた指摘のうち、まだドキュメントに無いものを既存セクションへ1行ずつ追記する。
このリポジトリには git remote が無く PR レビューは無いため、収集元はローカル会話のみ。
追記案はユーザー確認後にコミットする。

---

## Step 1: 指摘の収集

- ローカル会話（`~/.claude/projects/-home-USER-repository-voicebot/*.jsonl`。無ければスキップ）
  ```bash
  find ~/.claude/projects/-home-USER-repository-voicebot -maxdepth 1 -name '*.jsonl' -newermt <開始日> \
    -exec jq -r 'select(.type=="user" and (.message.content|type)=="string") | .message.content' {} +
  ```
  - `<command-` や `<local-command-` で始まるメッセージ（コマンド呼び出しとその出力）は除く

---

## Step 2: 指摘の抽出

- 作業の進め方・規約・設計に対する修正指示（「〜しないで」「〜にして」「違う」「前も言った」など）だけを残す
- その場限りの作業指示や、内容への質問は除く
- 同じ趣旨の指摘は1件にまとめる

---

## Step 3: 重複確認と追記先の決定

- `CLAUDE.md`・`.claude/commands/*.md`・`.claude/skills/dev-workflow/SKILL.md` を確認し、同じ趣旨がすでに書かれていれば反映しない
- 追記先
  - 特定のコマンドに関する指摘 → そのコマンドファイルの該当 Step か「注意事項」
  - それ以外 → `CLAUDE.md` の該当する既存セクション
- 1指摘1行で書き、新しいセクションは作らない。既存の行を言い換えて済むなら、その行を修正する
- 会話の原文・固有の作業内容・個人情報は書かず、一般化したルールとして書く

---

## Step 4: 確認・コミット

- 追記案を「出典（会話日）/ 追記先 / 追記内容」の表で提示し、確認を取る
- 反映が0件ならコミットせずに終了する
- 1件以上ある場合は、作業ブランチでコミットする（main へ直接コミットしない）
  - コミットメッセージ: `Reflect feedback into docs (<開始日>〜)`（本文に指摘の要点を1行ずつ）
