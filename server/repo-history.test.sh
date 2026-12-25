#!/bin/bash
# repo-history の単体テスト。実行: bash server/repo-history.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export HOME="$T/home"; mkdir -p "$HOME"

# 対象ディレクトリをテスト用に差し替えたコピーを使う
mkdir -p "$T/repos/r" "$T/outside"
sed "s#^ROOT=\"/home/voicebot/repos\"#ROOT=\"$T/repos\"#" "$HERE/repo-history" > "$T/rh"; chmod +x "$T/rh"

g() { git -C "$T/repos/r" -c user.name=t -c user.email=t@t "$@"; }
g init -q -b main
echo one > "$T/repos/r/a.txt"; mkdir -p "$T/repos/r/secrets"
echo "TOPSECRET=1" > "$T/repos/r/.env"; echo "KEYSECRET" > "$T/repos/r/secrets/k.txt"
mkdir -p "$T/repos/r/deep"; echo "PEMSECRET" > "$T/repos/r/deep/Server.PEM"; echo "RSASECRET" > "$T/repos/r/id_rsa"; echo "NPMSECRET" > "$T/repos/r/.npmrc"
echo "PUBOK" > "$T/repos/r/id_rsa.pub"
( cd "$T/repos/r" && git add -A && git -c user.name=t -c user.email=t@t commit -qm "初回コミット（.envを誤って含む）" )
g rm -q --cached .env secrets/k.txt deep/Server.PEM id_rsa .npmrc && rm "$T/repos/r/.env" "$T/repos/r/secrets/k.txt" "$T/repos/r/deep/Server.PEM" "$T/repos/r/id_rsa" "$T/repos/r/.npmrc"
echo two >> "$T/repos/r/a.txt"
( cd "$T/repos/r" && git add -A && git -c user.name=t -c user.email=t@t commit -qm "機密を削除して a.txt を更新" )
ln -s .env "$T/repos/r/link"; echo "PRIVATE" > "$T/outside/x"
FIRST="$(g rev-parse HEAD~1)"; BLOB="$(g rev-parse "$FIRST:.env")"

pass=0; fail=0
run() { ( cd "$1" && shift && "$T/rh" "$@" 2>&1 ); }
ok()   { local n="$1"; shift; if out="$(run "$T/repos/r" "$@")"; then pass=$((pass+1)); else fail=$((fail+1)); echo "NG(許可されるべき): $n: $out"; fi; }
deny() { local n="$1"; shift; if out="$(run "$T/repos/r" "$@")"; then fail=$((fail+1)); echo "NG(拒否されるべき): $n: $out"; else pass=$((pass+1)); fi; }
nocontain() { local n="$1" s="$2"; shift 2; out="$(run "$T/repos/r" "$@" || true)"; if grep -q "$s" <<<"$out"; then fail=$((fail+1)); echo "NG(漏えい): $n"; else pass=$((pass+1)); fi; }
contain() { local n="$1" s="$2"; shift 2; out="$(run "$T/repos/r" "$@" || true)"; if grep -q "$s" <<<"$out"; then pass=$((pass+1)); else fail=$((fail+1)); echo "NG(含まれるべき): $n: $out"; fi; }

# --- 許可される ---
ok "log" log
ok "log 絞り込み" log --since=2000-01-01 --author=t --grep=機密 --stat --max-count=5
ok "log -S" log -Sone -p
ok "log パス指定" log -- a.txt
ok "show" show
ok "show rev" show "$FIRST" --stat
ok "diff 2点" diff "$FIRST" HEAD
ok "diff 範囲" diff "$FIRST..HEAD" --stat
ok "blame" blame -- a.txt
ok "blame 範囲" blame -L1,1 HEAD -- a.txt
contain "履歴に件名が出る" "機密を削除" log
contain "diff に変更が出る" "+two" diff "$FIRST" HEAD

# --- ブランチとタグの一覧 ---
contain "ブランチ無し" "全 0 件" branches
contain "タグ無し" "全 0 件" tags
g update-ref refs/remotes/origin/main HEAD
g update-ref refs/remotes/origin/develop HEAD~1
g symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
g tag v1 HEAD~1
g tag -a v2 -m "注釈タグ" HEAD
contain "ブランチ一覧" "^origin/develop " branches
contain "origin/HEAD は数えない" "全 2 件$" branches
contain "タグ一覧" "^v1 " tags
contain "注釈タグ" "^v2 .*注釈タグ" tags
contain "件数の指定" "全 2 件（新しい順に 1 件を表示）" branches --max-count=1
ok "一覧の名前を rev に使える" log origin/develop..origin/main
deny "branches に rev" branches HEAD
deny "branches に -D" branches -D
deny "tags に -d" tags -d v1
deny "tags に --" tags -- a.txt

# --- 拒否される（オプション経由の悪用）---
deny "不明サブコマンド" status
deny "サブコマンド無し"
deny "cat-file" cat-file -p HEAD
deny "--output" log --output=/tmp/x
deny "--no-index" diff --no-index /etc/passwd /etc/hostname
deny "-c" log -c core.pager=sh
deny "--ext-diff" diff --ext-diff HEAD HEAD
deny "--textconv" show --textconv
deny "--exec" log --exec=id
deny "log に -s" log -s
deny "show に --since" show --since=2000-01-01
deny "blame に -p" blame -p -- a.txt
deny "-L 分離形式" blame -L 1,2 -- a.txt
deny "--max-count 非数値" log --max-count=abc
deny "制御文字" log "--grep=$(printf 'a\nb')"

# --- 拒否される（rev・パスの迂回）---
deny "rev:path" show "$FIRST:.env"
deny "rev:path(HEAD)" show "HEAD:a.txt"
deny "blob 直指定" show "$BLOB"
deny "tree 指定" show "HEAD^{tree}"
deny "存在しない rev" show deadbeef
deny "先頭ハイフンの rev" show -- -x
deny ":/ 検索" show ":/機密"
deny "パスに .." log -- ../x
deny "絶対パス" log -- /etc/passwd
deny "先頭 : のパス（magic）" log -- ':(top)a.txt'
deny "blame 機密" blame -- .env
deny "blame 機密(大文字)" blame -- .ENV
deny "blame secrets" blame -- secrets/k.txt
deny "blame リンク" blame -- link
deny "blame パス無し" blame
deny "blame 複数パス" blame -- a.txt a.txt
deny "diff rev 無し" diff
deny "diff rev 3個" diff HEAD HEAD HEAD

# --- 機密が出力に出ない（過去に消した .env の履歴含む）---
nocontain "log -p に .env" "TOPSECRET" log -p --all
nocontain "log -p に secrets" "KEYSECRET" log -p --all
nocontain "show に .env" "TOPSECRET" show "$FIRST"
nocontain "diff に .env" "TOPSECRET" diff "$FIRST" HEAD
nocontain "-S で .env" "TOPSECRET" log -STOPSECRET -p
nocontain "stat に .env" "\.env *|" show "$FIRST" --stat
nocontain "name-only に secrets" "^secrets/" log --name-only --all
nocontain "パス指定で .env" "TOPSECRET" log -p -- .env
nocontain "log -p に pem" "PEMSECRET" log -p --all
nocontain "log -p に id_rsa" "RSASECRET" log -p --all
nocontain "log -p に .npmrc" "NPMSECRET" log -p --all
contain "id_rsa.pub は対象外" "PUBOK" log -p --all
deny "blame pem" blame -- deep/Server.PEM
deny "blame id_rsa" blame -- id_rsa
mkdir -p "$T/repos/r/sub"
if out="$(cd "$T/repos/r/sub" && "$T/rh" log 2>&1)"; then fail=$((fail+1)); echo "NG(サブディレクトリ実行は拒否されるべき)"; else pass=$((pass+1)); fi

# --- 実行場所の制限 ---
if ( cd "$T/outside" && "$T/rh" log ) >/dev/null 2>&1; then fail=$((fail+1)); echo "NG: 対象外ディレクトリで動いた"; else pass=$((pass+1)); fi
( cd "$T/outside" && git init -q . ); if ( cd "$T/outside" && "$T/rh" log ) >/dev/null 2>&1; then fail=$((fail+1)); echo "NG: 対象外リポジトリで動いた"; else pass=$((pass+1)); fi

# --- 出力上限 ---
for i in $(seq 1 400); do echo "line $i $(head -c 200 /dev/zero | tr '\0' x)" >> "$T/repos/r/big.txt"; done
( cd "$T/repos/r" && git add -A && git -c user.name=t -c user.email=t@t commit -qm big )
out="$(run "$T/repos/r" show --stat -s; run "$T/repos/r" log -p --max-count=1)"
if grep -q "打ち切りました" <<<"$out"; then pass=$((pass+1)); else fail=$((fail+1)); echo "NG: 出力が打ち切られない"; fi
sz="$(run "$T/repos/r" log -p --max-count=1 | wc -c)"
if (( sz < 21000 )); then pass=$((pass+1)); else fail=$((fail+1)); echo "NG: 出力が大きすぎる $sz"; fi

# --- 書き込みが起きない ---
before="$(find "$T/repos/r" -newer "$T/rh" -type f ! -path '*/.git/*' | wc -l)"
run "$T/repos/r" log -p >/dev/null; run "$T/repos/r" blame -- a.txt >/dev/null
after="$(find "$T/repos/r" -newer "$T/rh" -type f ! -path '*/.git/*' | wc -l)"
[ "$before" = "$after" ] && pass=$((pass+1)) || { fail=$((fail+1)); echo "NG: 作業ツリーが変化した"; }

echo "合格 $pass / 不合格 $fail"
[ "$fail" -eq 0 ]
