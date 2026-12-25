#!/usr/bin/env bash
# PreToolUse(Bash) hook: このリポジトリ（worktree を含む）が対象。
#  1. main への直接 commit を止める
#  2. commit / push / PR / Issue に公開できない語が含まれていたら止める
# 語の一覧はリポジトリに置かず、各自の ~/.claude/hooks/voicebot-denylist.txt に書く
# （1行1語、大文字小文字は無視）。ファイルが無ければ 2 は行わない。
input=$(cat)
cmd=$(jq -r '.tool_input.command // ""' <<<"$input")
dir=$(jq -r '.cwd // "."' <<<"$input")

grep -Eq '(git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+(commit|push))|(gh[[:space:]]+(pr|issue|release|api))' <<<"$cmd" || exit 0

# `cd X` や `git -C X` があれば対象ディレクトリを切り替える
t=$(grep -oE '(^|[;&|][[:space:]]*)cd[[:space:]]+[^;&|[:space:]]+|git[[:space:]]+-C[[:space:]]+[^[:space:]]+' <<<"$cmd" | tail -1 | awk '{print $NF}' | tr -d "\"'")
if [ -n "$t" ]; then
  t=${t/#\~/$HOME}
  case $t in /*) dir=$t ;; *) dir=$dir/$t ;; esac
fi
# 別のリポジトリを操作するコマンドは対象外
common() { git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null; }
[ "$(common "$dir")" = "$(common "$CLAUDE_PROJECT_DIR")" ] || exit 0

block() { echo "ブロック: $1" >&2; exit 2; }
text=$cmd

if grep -Eq 'git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+commit' <<<"$cmd"; then
  # 同じコマンド内で作業ブランチを作る場合は通す
  if [ "$(git -C "$dir" branch --show-current)" = main ] && ! grep -Eq 'git[[:space:]].*(switch[[:space:]]+-c|checkout[[:space:]]+-b)' <<<"$cmd"; then
    block "main へ直接コミットしません。作業ブランチ（worktree）で行ってください。"
  fi
  # add と commit が1コマンドの場合に備え、未ステージの変更と未追跡ファイルも調べる
  text+=$'\n'$(git -C "$dir" diff HEAD -U0 | grep '^+')
  text+=$'\n'$(cd "$dir" && git ls-files --others --exclude-standard -z | xargs -0r cat -- 2>/dev/null | tr -d '\0')
fi
if grep -Eq 'git.*[[:space:]]push|gh[[:space:]]+pr[[:space:]]+create' <<<"$cmd"; then
  text+=$'\n'$(git -C "$dir" log -p -U0 origin/main..HEAD 2>/dev/null | grep -v '^-' | grep -v '^Author:')
  text+=$'\n'$(git -C "$dir" branch --show-current)
fi
# --body-file などで渡す本文
for f in $(grep -oE '(--body-file|--notes-file|--file|-F)[= ]+[^[:space:];&|]+' <<<"$cmd" | awk -F'[= ]+' '{print $NF}' | tr -d "\"'"); do
  case $f in /*) ;; *) f=$dir/$f ;; esac
  [ -f "$f" ] && text+=$'\n'$(cat "$f")
done

list=$HOME/.claude/hooks/voicebot-denylist.txt
[ -s "$list" ] || exit 0
# コマンド中のローカルパスは公開されないので除く
hit=$(sed "s#$HOME/[^[:space:]\"']*##g" <<<"$text" | grep -oiwF -f <(grep -vE '^[[:space:]]*(#|$)' "$list") | sort -u | paste -sd, -)
[ -z "$hit" ] || block "公開 repo に出せない語が含まれています: $hit"
exit 0
