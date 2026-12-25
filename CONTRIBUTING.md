# コントリビューションガイド

参加ありがとうございます。このプロジェクトは **LAN 内の個人利用** を前提にしています（[README](README.md#脅威モデルと制限事項) 参照）。

## 脆弱性の報告

公開の Issue ではなく、[SECURITY.md](SECURITY.md) の手順で private に報告してください。

## 流れ

1. Issue を確認（なければ作成）し、取り組むことをコメントで伝える。
2. リポジトリを fork して、ブランチを作る。メンテナは fork せず直接ブランチを切る。
3. 変更をコミットし、テストを通して PR を出す。
4. レビュー後、**squash merge** で main に取り込む。main への直接 push はできない。

## ブランチ名

`<type>/<要約>`。Issue があれば `<type>/NN-要約`（例: `feat/3-history`）。

## コミットメッセージ

日本語で `<type>: [#NN] 内容`（`#NN` は Issue 番号）。type は `feat` `fix` `docs` `test` `chore` など。
squash merge するので、PR タイトルを同じ形式にしてください（履歴にはそれが残ります）。
過去の履歴には Issue 移行前の `[task-NN]` 形式が残っています。

## テスト

```bash
bash server/repo-history.test.sh   # repo-history のテスト
node --test server/server.test.ts  # server.ts の結合テスト（依存は openssl のみ）
node --test server/idle.browser.test.ts  # 無言での自動終了を headless Chrome で確認（Chrome が無ければスキップ）
node --test server/stt.browser.test.ts  # 画面の通しテスト（音声認識・読み上げ。headless Chrome が無ければスキップ）
node --test server/undo.browser.test.ts  # 「新しい話題」の取り消し（headless Chrome が無ければスキップ）
```

PR と main への push では GitHub Actions（`.github/workflows/ci.yml`）が同じ 2 つのテストを自動実行します。

## 変更時の注意

- コードのコメントは日本語で書く。
- 利用者に見える挙動や `server/` を変えたら、`server/index.html` の `version:` 表示（日付.連番と機能メモ）も更新する。
- 秘密情報（`.env`、鍵、トークン）は絶対にコミットしない。
- 同じ内容をドキュメントに重複して書かず、既存の節へ追記する。
