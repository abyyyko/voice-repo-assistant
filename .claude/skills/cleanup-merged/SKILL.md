---
name: cleanup-merged
description: PR のマージ後の片付けを行う（main を最新化し、マージ済みの worktree とブランチを削除して状態を報告する）。「片付けて」「マージしたので片付け」や、PR のマージを確認したときに使う。
---

# cleanup-merged — マージ後の片付け

PR のマージを確認したら（ユーザーの報告、または `gh pr view` が MERGED）、指示がなくても実行する。
対象はマージを確認した PR の worktree とブランチだけ。「片付けて」と対象なしで頼まれたら、マージ済みのもの全部。

## 手順

1. 対象を確認する: `gh pr view <番号> --json state,headRefName,headRefOid`（MERGED でなければ中止）。
2. ローカルとリモートのブランチ先端が `headRefOid` と同じか確認する。違えばマージ後のコミットがあるので、消さずにユーザーへ確認する。
3. メインのチェックアウトで `git switch main` → `git pull --ff-only`。
4. worktree があれば `git -C <path> status --short --ignored` が空か確認してから `git worktree remove <path>`。何か出たら消さずにユーザーへ確認する（`git worktree remove` は無視対象のファイルも消す）。
5. ローカルブランチを削除する: `git branch -D <branch>`（squash merge なので `-d` は使えない）。
6. リモートブランチが残っていれば `git push origin --delete <branch>`。
7. `git fetch --prune` と `git worktree prune` を実行し、`git worktree list` と `git branch -a` で状態を報告する。
8. 作業ディレクトリを戻し、`pwd` で確認する。戻り先は利用者の指示（`~/.claude/CLAUDE.md` や `CLAUDE.local.md` など）に従い、指示がなければセッションを起動したディレクトリにする。

## 注意

- 未マージ（OPEN・CLOSED）の PR のブランチと worktree には触らない。
