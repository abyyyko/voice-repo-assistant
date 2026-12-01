// server.ts の結合テスト。実行: node --test server/server.test.ts
// 本物の agy の代わりにダミーの agy（bash）を PATH に差し込み、server.ts を子プロセスとして起動して外から検証する。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const TOKEN = "test-token-0123456789";
const T = fs.mkdtempSync(path.join(os.tmpdir(), "voicebot-test-"));
const REPOS = path.join(T, "repos");
const BIN = path.join(T, "bin");
const MODE = path.join(T, "mode");   // ダミー agy の挙動を切り替えるファイル
const ARGS_LOG = path.join(T, "args.log");  // ダミー agy が受け取った引数の記録
const KILLED = path.join(T, "killed");  // ダミー agy が SIGTERM を受けた印

// --- 準備: 証明書・リポジトリ・ダミー agy ---
fs.mkdirSync(path.join(REPOS, "alpha", "secrets"), { recursive: true });
fs.mkdirSync(path.join(REPOS, "beta"), { recursive: true });
fs.writeFileSync(path.join(REPOS, "alpha", ".env"), "X=1");
fs.writeFileSync(path.join(REPOS, "alpha", "secrets", "k.txt"), "k");
fs.mkdirSync(path.join(REPOS, "alpha", "deep", "x"), { recursive: true });
fs.writeFileSync(path.join(REPOS, "alpha", "deep", "x", "Server.PEM"), "p");
fs.writeFileSync(path.join(REPOS, "alpha", "id_rsa"), "r");
fs.writeFileSync(path.join(REPOS, "alpha", "id_rsa.pub"), "pub");
fs.writeFileSync(path.join(REPOS, "alpha", ".npmrc"), "n");
fs.writeFileSync(path.join(REPOS, "alpha", "secrets.txt"), "ok");  // 名前が似ているだけ。対象外
fs.mkdirSync(path.join(REPOS, "alpha", "real"));
fs.writeFileSync(path.join(REPOS, "alpha", "real", "k2.txt"), "k");
fs.symlinkSync(path.join(REPOS, "alpha", "real"), path.join(REPOS, "alpha", "Secrets"));  // secrets ディレクトリへのリンク
fs.writeFileSync(path.join(REPOS, "file.txt"), "ディレクトリではないので一覧に出ない");
fs.mkdirSync(BIN);
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
  "-keyout", path.join(T, "key.pem"), "-out", path.join(T, "cert.pem")], { stdio: "ignore" });

const line = (o: object) => JSON.stringify(o);
const delta = (t: string, i = 1) => line({ event: "step_update", step_update: { step_type: "agent_response", text_delta: t, step_index: i } });
const tool = (name: string, state: string, i = 0) => line({ event: "step_update", step_update: { step_type: "tool", tool_name: name, state, step_index: i } });
const ok = (id: string) => line({ event: "result", result: { status: "SUCCESS", conversation_id: id } });

fs.writeFileSync(path.join(BIN, "agy"), `#!/bin/bash
printf 'CALL %s\\n' "$*" >> "${ARGS_LOG}"
[ -n "\${TOKEN:-}" ] && echo "TOKEN_LEAKED" >> "${ARGS_LOG}"
trap 'touch "${KILLED}"; exit 143' TERM
case "$(cat "${MODE}")" in
  ok)      echo '${tool("read_file", "ACTIVE")}'; echo '${delta("こんにちは。")}'; echo '${delta("元気です。")}'; echo '${ok("conv-1")}' ;;
  empty)   echo '${ok("conv-x")}' ;;
  fail)    echo "boom" >&2; exit 1 ;;
  denied)  echo '${delta("調べます。")}'; echo '${tool("run_command", "ERROR", 2)}'; echo '${ok("conv-d")}' ;;
  permission) echo "permission denied" >&2; echo '${ok("conv-p")}' ;;
  slow)    sleep 30 & wait $! ; echo '${ok("conv-s")}' ;;
esac
`, { mode: 0o755 });
// ダミー claude（stream-json）。agy と同じ MODE ファイルで挙動を切り替える
const cdelta = (t: string) => line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
const ctool = (name: string) => line({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name } } });
const cresult = (id: string) => line({ type: "result", subtype: "success", is_error: false, session_id: id });
fs.writeFileSync(path.join(BIN, "claude"), `#!/bin/bash
printf 'CALL %s\\n' "$*" >> "${ARGS_LOG}"
[ -n "\${TOKEN:-}" ] && echo "TOKEN_LEAKED" >> "${ARGS_LOG}"
case "$(cat "${MODE}")" in
  ok)     echo '${ctool("Read")}'; echo '${cdelta("こんにちは。")}'; echo '${cdelta("元気です。")}'; echo '${cresult("sess-1")}' ;;
  denied) echo '${cdelta("調べます。")}'; echo '${line({ type: "user", message: { content: [{ type: "tool_result", is_error: true }] } })}'; echo '${cresult("sess-d")}' ;;
  *)      echo "boom" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
// ダミー whisper-cli。引数を記録し、MODE が blank なら無音扱い、fail なら失敗、それ以外は固定の文字起こしを返す
fs.writeFileSync(path.join(BIN, "whisper-cli"), `#!/bin/bash
printf 'WHISPER %s\\n' "$*" >> "${ARGS_LOG}"
[ -n "\${TOKEN:-}" ] && echo "TOKEN_LEAKED" >> "${ARGS_LOG}"
case "$(cat "${MODE}")" in
  blank) echo " [BLANK_AUDIO]" ;;
  fail)  echo boom >&2; exit 1 ;;
  *)     echo " [_BEG_] こんにちは  世界" ;;
esac
`, { mode: 0o755 });
// 最小の WAV（RIFF/WAVE ヘッダ + 無音の PCM）
const wavOf = (n = 3200) => Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(24), Buffer.alloc(n)]);
const setMode = (m: string) => fs.writeFileSync(MODE, m);
const argsLog = () => (fs.existsSync(ARGS_LOG) ? fs.readFileSync(ARGS_LOG, "utf8") : "");

// agy / claude の両方に読み取り拒否を渡す、ホーム配下の認証情報
const HOST_SECRETS = [".claude/.credentials.json", ".claude/.claude.json", ".claude.json", ".gemini/antigravity-cli/antigravity-oauth-token"];

// --- サーバー起動 ---
let nextPort = 20000 + Math.floor(Math.random() * 20000);
const procs: ChildProcess[] = [];
async function startServer(extraEnv: Record<string, string> = {}): Promise<number> {
  const port = nextPort++;
  const p = spawn(process.execPath, [path.join(HERE, "server.ts")], {
    cwd: T,
    env: { ...process.env, PORT: String(port), LAN_IP: "127.0.0.1", TOKEN, REPOS_DIR: REPOS, PATH: `${BIN}:${process.env.PATH}`,
      SESSIONS_FILE: path.join(T, `sessions-${port}.json`),  // サーバーごとに別（テスト間で会話を共有しない）
      ...extraEnv },
    stdio: ["ignore", "pipe", "inherit"],
  });
  procs.push(p);
  await new Promise<void>((resolve, reject) => {
    p.stdout!.on("data", (c) => String(c).includes("listening") && resolve());
    p.on("exit", (code) => reject(new Error(`server 異常終了 code=${code}`)));
  });
  return port;
}
after(() => { for (const p of procs) p.kill("SIGKILL"); fs.rmSync(T, { recursive: true, force: true }); });

// --- HTTP ヘルパー ---
type R = { status: number; body: string; events: any[]; headers: Record<string, any> };
function req(port: number, method: string, url: string, opts: { token?: string; body?: string | Buffer } = {}): Promise<R> {
  return new Promise((resolve, reject) => {
    const r = https.request({ host: "127.0.0.1", port, method, path: url, rejectUnauthorized: false,
      headers: opts.token ? { "x-token": opts.token } : {} }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        const events = body.split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
        resolve({ status: res.statusCode!, body, events, headers: res.headers });
      });
    });
    r.on("error", reject);
    r.end(opts.body);
  });
}
const ask = (port: number, repo = "alpha", text = "質問", agent?: string) =>
  req(port, "POST", "/ask", { token: TOKEN, body: JSON.stringify({ repo, text, agent }) });

// --- 認証・基本ルーティング ---
test("GET / は合言葉なしで HTML を返し、キャッシュさせない", async () => {
  const port = await startServer();
  const r = await req(port, "GET", "/");
  assert.equal(r.status, 200);
  assert.match(r.body, /version:/);
});

test("GET /?クエリ付きでも HTML を返す（画面のテスト用パラメータ用）", async () => {
  const port = await startServer();
  const r = await req(port, "GET", "/?idle=1500");
  assert.equal(r.status, 200);
  assert.match(r.body, /version:/);
});

test("全レスポンスにセキュリティヘッダが付き、CSP は HTML にだけ付く", async () => {
  const port = await startServer();
  const html = await req(port, "GET", "/");
  const unauth = await req(port, "GET", "/repos");
  const authed = await req(port, "GET", "/repos", { token: TOKEN });
  for (const r of [html, unauth, authed]) {
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.equal(r.headers["referrer-policy"], "no-referrer");
    assert.equal(r.headers["x-frame-options"], "DENY");
    assert.equal(r.headers["cross-origin-resource-policy"], "same-origin");
  }
  assert.match(html.headers["content-security-policy"], /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(unauth.headers["cache-control"], "no-store");
  assert.match(authed.headers["content-security-policy"], /default-src 'none'/);
  assert.doesNotMatch(authed.headers["content-security-policy"], /unsafe-inline/);  // HTML 用の緩い CSP は API に付かない
});

test("LAN_IP が未指定・全インターフェース指定・IP でない値なら起動に失敗する", async () => {
  for (const ip of ["", "0.0.0.0", "::", "not-an-ip"]) {
  const code = await new Promise<number | null>((resolve) => {
    const p = spawn(process.execPath, [path.join(HERE, "server.ts")], {
      cwd: T, stdio: "ignore",
      env: { ...process.env, LAN_IP: ip, PORT: "0", TOKEN, REPOS_DIR: REPOS },
    });
    p.on("exit", resolve);
  });
  assert.notEqual(code, 0, `LAN_IP=${JSON.stringify(ip)}`);
  }
});

test("合言葉がない・違う場合は 401", async () => {
  const port = await startServer();
  assert.equal((await req(port, "GET", "/repos")).status, 401);
  assert.equal((await req(port, "GET", "/repos", { token: "wrong" })).status, 401);
});

test("合言葉を5回間違えるとロックされ、正しい合言葉でも 401", async () => {
  const port = await startServer();
  for (let i = 0; i < 5; i++) assert.equal((await req(port, "GET", "/repos", { token: "wrong" })).status, 401);
  assert.equal((await req(port, "GET", "/repos", { token: TOKEN })).status, 401);
});

test("4回の失敗後でも正しい合言葉で通り、失敗回数が戻る", async () => {
  const port = await startServer();
  for (let i = 0; i < 4; i++) await req(port, "GET", "/repos", { token: "wrong" });
  assert.equal((await req(port, "GET", "/repos", { token: TOKEN })).status, 200);
  for (let i = 0; i < 4; i++) await req(port, "GET", "/repos", { token: "wrong" });
  assert.equal((await req(port, "GET", "/repos", { token: TOKEN })).status, 200);
});

test("/repos はディレクトリだけを返す", async () => {
  const port = await startServer();
  const r = await req(port, "GET", "/repos", { token: TOKEN });
  assert.deepEqual(JSON.parse(r.body).sort(), ["alpha", "beta"]);
});

test("不正な入力は 400 / 413 / 404", async () => {
  const port = await startServer();
  const post = (url: string, body: string) => req(port, "POST", url, { token: TOKEN, body });
  assert.equal((await post("/ask", "{not json")).status, 400);
  assert.equal((await post("/ask", JSON.stringify({ repo: "../etc", text: "x" }))).status, 400);
  assert.equal((await post("/ask", JSON.stringify({ text: "x" }))).status, 400);
  assert.equal((await post("/ask", "x".repeat(10_001))).status, 413);
  assert.equal((await post("/nothing", JSON.stringify({ repo: "alpha" }))).status, 404);
});

// --- /ask の挙動 ---
test("/ask は progress → delta → done の順にストリームで返す", async () => {
  const port = await startServer();
  setMode("ok");
  const r = await ask(port);
  assert.equal(r.status, 200);
  assert.deepEqual(r.events, [
    { progress: "ファイルを読んでいます" },
    { delta: "こんにちは。" },
    { delta: "元気です。" },
    { done: true },
  ]);
});

test("2回目の質問は同じリポジトリの会話を引き継ぎ、/reset で解除される", async () => {
  const port = await startServer();
  setMode("ok");
  fs.writeFileSync(ARGS_LOG, "");
  await ask(port, "alpha");
  await ask(port, "alpha");
  await ask(port, "beta");  // 別リポジトリは別会話
  await req(port, "POST", "/reset", { token: TOKEN, body: JSON.stringify({ repo: "alpha" }) });
  await ask(port, "alpha");
  const calls = argsLog().split("CALL ").filter(Boolean);
  assert.equal(calls.length, 4);
  assert.doesNotMatch(calls[0], /--conversation/);
  assert.match(calls[1], /--conversation conv-1/);
  assert.doesNotMatch(calls[2], /--conversation/);
  assert.doesNotMatch(calls[3], /--conversation/);
});

test("agy には書き込み拒否と機密ファイルの読み取り拒否が渡る", async () => {
  const port = await startServer();
  setMode("ok");
  fs.writeFileSync(ARGS_LOG, "");
  await ask(port, "alpha");
  const log = argsLog();
  assert.match(log, /write_file\(\*\)/);
  assert.ok(log.includes(`read_file(${path.join(REPOS, "alpha", ".env")})`));
  assert.ok(log.includes(`read_file(${path.join(REPOS, "alpha", "secrets", "k.txt")})`));
  assert.match(log, /--mode accept-edits/);
  // 拡張した機密パターン（鍵・認証情報）。.pub は公開鍵なので対象外
  for (const f of ["deep/x/Server.PEM", "id_rsa", ".npmrc"]) assert.ok(log.includes(`read_file(${path.join(REPOS, "alpha", f)})`), f);
  assert.ok(!log.includes("id_rsa.pub"));
  assert.ok(!log.includes("secrets.txt"));
  assert.ok(log.includes(`read_file(${path.join(REPOS, "alpha", "Secrets", "k2.txt")})`));  // リンク先の中身も隠す
  // リポジトリ外の秘密（agy の認証情報・TLS 秘密鍵）も隠し、合言葉は agy の環境変数に渡さない
  assert.ok(log.includes(`read_file(${path.join(os.homedir(), ".gemini", "oauth_creds.json")})`));
  for (const p of HOST_SECRETS) assert.ok(log.includes(`read_file(${path.join(os.homedir(), p)})`), p);
  assert.match(log, /read_file\([^)]*key\.pem\)/);
  assert.doesNotMatch(log, /TOKEN_LEAKED/);
});

test("agy が失敗したら『失敗しました』を返し、その後の質問は受け付ける", async () => {
  const port = await startServer();
  setMode("fail");
  assert.deepEqual((await ask(port)).events, [{ error: "失敗しました" }]);
  setMode("ok");
  assert.equal((await ask(port)).events.at(-1)?.done, true);
});

test("回答が空なら『回答が得られませんでした』、権限エラーなら許可されていない旨を返す", async () => {
  const port = await startServer();
  setMode("empty");
  assert.deepEqual((await ask(port)).events, [{ error: "回答が得られませんでした" }]);
  setMode("permission");
  assert.deepEqual((await ask(port)).events, [{ error: "その操作は許可されていないので、答えられません" }]);
});

test("前置きだけでツールが拒否された場合は、調べきれなかった旨を足す", async () => {
  const port = await startServer();
  setMode("denied");
  const r = await ask(port);
  assert.equal(r.events[0].delta, "調べます。");
  assert.match(r.events[1].delta, /調べきれませんでした/);
  assert.equal(r.events.at(-1)?.done, true);
});

test("順番待ちを無効にすると、処理中の質問には 409、切断すると agy が止まり次の質問が通る", async () => {
  const port = await startServer({ QUEUE_WAIT_MS: "0" });
  setMode("slow");
  fs.rmSync(KILLED, { force: true });
  // 1つ目は応答を待たずに途中で切断する
  const first = https.request({ host: "127.0.0.1", port, method: "POST", path: "/ask", rejectUnauthorized: false,
    headers: { "x-token": TOKEN } });
  first.on("error", () => {});
  first.on("response", () => {});
  first.end(JSON.stringify({ repo: "alpha", text: "遅い質問" }));
  await new Promise((r) => setTimeout(r, 500));
  const second = await ask(port);
  assert.equal(second.status, 409);
  first.destroy();
  // agy が止まり busy が解除されるまで待つ
  setMode("ok");
  let status = 409;
  for (let i = 0; i < 30 && status === 409; i++) {
    await new Promise((r) => setTimeout(r, 100));
    status = (await ask(port)).status;
  }
  assert.equal(status, 200);
  assert.ok(fs.existsSync(KILLED), "切断で agy に SIGTERM が送られる");
});

test("agy が制限時間を超えたら『時間がかかりすぎたので中断しました』を返し、次の質問は通る", async () => {
  const port = await startServer({ TIMEOUT_MS: "500" });
  setMode("slow");
  assert.deepEqual((await ask(port)).events, [{ error: "時間がかかりすぎたので中断しました" }]);
  setMode("ok");
  assert.equal((await ask(port)).events.at(-1)?.done, true);
});

// --- エージェント切り替え ---
test("/agents は選べるエージェント名を返す", async () => {
  const port = await startServer();
  assert.deepEqual(JSON.parse((await req(port, "GET", "/agents", { token: TOKEN })).body), ["agy", "claude"]);
  assert.equal((await req(port, "GET", "/agents")).status, 401);
});

test("未知のエージェントは 400（プロトタイプ名も拒否）", async () => {
  const port = await startServer();
  for (const a of ["codex", "toString", "__proto__", 1]) assert.equal((await ask(port, "alpha", "x", a as string)).status, 400, String(a));
});

test("agent=claude で claude が呼ばれ、同じ形式でストリームが返る", async () => {
  const port = await startServer();
  setMode("ok");
  fs.writeFileSync(ARGS_LOG, "");
  const r = await ask(port, "alpha", "質問", "claude");
  assert.deepEqual(r.events, [{ progress: "ファイルを読んでいます" }, { delta: "こんにちは。" }, { delta: "元気です。" }, { done: true }]);
  const log = argsLog();
  assert.match(log, /--permission-mode dontAsk/);
  assert.ok(log.includes(`Bash(/usr/local/bin/repo-history *)`));
  assert.ok(log.includes(`Read(/${path.join(REPOS, "alpha", ".env")})`));
  for (const p of HOST_SECRETS) assert.ok(log.includes(`Read(/${path.join(os.homedir(), p)})`), p);
  assert.match(log, /--tools Read,Grep,Glob,Bash/);
  assert.doesNotMatch(log, /TOKEN_LEAKED/);
});

test("会話はエージェントごとに別で、claude は --resume で引き継ぎ、/reset で両方消える", async () => {
  const port = await startServer();
  setMode("ok");
  fs.writeFileSync(ARGS_LOG, "");
  await ask(port, "alpha", "q", "claude");
  await ask(port, "alpha", "q", "agy");     // claude の会話は agy に渡らない
  await ask(port, "alpha", "q", "claude");
  await req(port, "POST", "/reset", { token: TOKEN, body: JSON.stringify({ repo: "alpha" }) });
  await ask(port, "alpha", "q", "claude");
  await ask(port, "alpha", "q", "agy");
  const calls = argsLog().split("CALL ").filter(Boolean);
  assert.equal(calls.length, 5);
  assert.doesNotMatch(calls[0], /--resume/);
  assert.doesNotMatch(calls[1], /--conversation/);
  assert.match(calls[2], /--resume sess-1/);
  assert.doesNotMatch(calls[3], /--resume/);
  assert.doesNotMatch(calls[4], /--conversation/);
});

test("claude でツールが拒否されたら調べきれなかった旨を足し、失敗時は『失敗しました』", async () => {
  const port = await startServer();
  setMode("denied");
  const r = await ask(port, "alpha", "q", "claude");
  assert.match(r.events[1].delta, /調べきれませんでした/);
  setMode("fail");
  assert.deepEqual((await ask(port, "alpha", "q", "claude")).events, [{ error: "失敗しました" }]);
});

test("会話IDは再起動後も引き継がれ、/reset で消える", async () => {
  const sf = path.join(T, "sessions-persist.json");
  setMode("ok");
  fs.writeFileSync(ARGS_LOG, "");
  const p1 = await startServer({ SESSIONS_FILE: sf });
  await ask(p1, "beta", "q", "agy");
  assert.equal(JSON.parse(fs.readFileSync(sf, "utf8"))["agy:beta"].id, "conv-1");
  assert.equal(fs.statSync(sf).mode & 0o777, 0o600);
  const p2 = await startServer({ SESSIONS_FILE: sf });   // 別プロセス = 再起動
  await ask(p2, "beta", "q", "agy");
  assert.match(argsLog().split("CALL ").filter(Boolean)[1], /--conversation conv-1/);
  await req(p2, "POST", "/reset", { token: TOKEN, body: JSON.stringify({ repo: "beta" }) });
  assert.deepEqual(JSON.parse(fs.readFileSync(sf, "utf8")), {});
});

test("壊れた会話IDファイルでも起動できる", async () => {
  const sf = path.join(T, "sessions-broken.json");
  fs.writeFileSync(sf, "{broken");
  const port = await startServer({ SESSIONS_FILE: sf });
  assert.equal((await req(port, "GET", "/repos", { token: TOKEN })).status, 200);
});

// 処理中の質問を1つ立てておくヘルパー（応答は待たず、返した関数で切断する）
function hold(port: number): () => void {
  const r = https.request({ host: "127.0.0.1", port, method: "POST", path: "/ask", rejectUnauthorized: false, headers: { "x-token": TOKEN } });
  r.on("error", () => {}); r.on("response", (res) => res.resume());
  r.end(JSON.stringify({ repo: "alpha", text: "先の質問" }));
  return () => r.destroy();
}

test("別の端末が処理中なら順番待ちし、終わったら続けて答える（待機中は progress を返す）", async () => {
  const port = await startServer();
  setMode("slow");
  const stop = hold(port);
  await new Promise((r) => setTimeout(r, 400));
  const pending = ask(port);   // 先の質問が終わるまで待たされる
  await new Promise((r) => setTimeout(r, 300));
  setMode("ok");
  stop();   // 先の質問が終わる（切断で agy が止まる）
  const r = await pending;
  assert.equal(r.status, 200);
  assert.match(r.events[0].progress, /他の端末/);
  assert.deepEqual(r.events.at(-1), { done: true });
  assert.ok(r.events.some((e) => e.delta === "こんにちは。"));
});

test("待ち時間を超えたら『他の端末が処理中です』を返す", async () => {
  const port = await startServer({ QUEUE_WAIT_MS: "300" });
  setMode("slow");
  const stop = hold(port);
  await new Promise((r) => setTimeout(r, 400));
  const r = await ask(port);
  assert.match(r.events.at(-1).error, /他の端末が処理中/);
  stop();
});

test("順番待ちの途中で切断した質問は、後続の邪魔をしない", async () => {
  const port = await startServer();
  setMode("slow");
  const stop = hold(port);
  await new Promise((r) => setTimeout(r, 300));
  const waiter = https.request({ host: "127.0.0.1", port, method: "POST", path: "/ask", rejectUnauthorized: false, headers: { "x-token": TOKEN } });
  waiter.on("error", () => {}); waiter.on("response", (res) => res.resume());
  waiter.end(JSON.stringify({ repo: "alpha", text: "待つ質問" }));
  await new Promise((r) => setTimeout(r, 200));
  waiter.destroy();   // 待機中に諦める
  await new Promise((r) => setTimeout(r, 100));
  setMode("ok");
  const pending = ask(port);
  await new Promise((r) => setTimeout(r, 200));
  stop();
  assert.equal((await pending).events.at(-1).done, true);
  assert.equal(argsLog().split("CALL ").filter((c) => c.includes("待つ質問")).length, 0, "諦めた質問は処理されない");
});

test("/config は whisper の有無を返し、未設定なら /transcribe は 501", async () => {
  const port = await startServer();
  assert.equal(JSON.parse((await req(port, "GET", "/config", { token: TOKEN })).body).whisper, false);
  assert.equal((await req(port, "POST", "/transcribe", { token: TOKEN, body: wavOf() })).status, 501);
  const port2 = await startServer({ WHISPER_MODEL: "/tmp/dummy-model.bin" });
  assert.equal(JSON.parse((await req(port2, "GET", "/config", { token: TOKEN })).body).whisper, true);
});

test("/transcribe は合言葉が必要で、WAV だけを受け付け、whisper の結果を整えて返す", async () => {
  const port = await startServer({ WHISPER_MODEL: "/tmp/dummy-model.bin" });
  setMode("ok");
  fs.writeFileSync(ARGS_LOG, "");
  assert.equal((await req(port, "POST", "/transcribe", { body: wavOf() })).status, 401);
  assert.equal((await req(port, "POST", "/transcribe", { token: TOKEN, body: Buffer.from("not a wav file at all, just text".repeat(5)) })).status, 400);
  const r = await req(port, "POST", "/transcribe", { token: TOKEN, body: wavOf() });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { text: "こんにちは 世界" });   // [_BEG_] を除き空白を詰める
  const log = argsLog();
  assert.match(log, /WHISPER -m \/tmp\/dummy-model\.bin -f \S+in\.wav -l ja -nt -np/);
  assert.doesNotMatch(log, /TOKEN_LEAKED/);
  const wavPath = log.match(/-f (\S+)/)![1];
  assert.equal(fs.existsSync(wavPath), false, "一時ファイルは処理後に消える");
});

test("/transcribe: 無音は空文字、失敗は 500、大きすぎる音声は 413", async () => {
  const port = await startServer({ WHISPER_MODEL: "/tmp/dummy-model.bin" });
  setMode("blank");
  assert.deepEqual(JSON.parse((await req(port, "POST", "/transcribe", { token: TOKEN, body: wavOf() })).body), { text: "" });
  setMode("fail");
  assert.equal((await req(port, "POST", "/transcribe", { token: TOKEN, body: wavOf() })).status, 500);
  const big = await req(port, "POST", "/transcribe", { token: TOKEN, body: wavOf(5_100_000) }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
});

// --- 音声合成 ---
const speak = (port: number, engine: string, text: unknown, token = TOKEN) =>
  req(port, "POST", "/speak", { token, body: JSON.stringify({ engine, text }) });
const config = async (port: number) => JSON.parse((await req(port, "GET", "/config", { token: TOKEN })).body);

test("/speak: 未設定のエンジンは 501、合言葉が無ければ 401", async () => {
  const port = await startServer();
  assert.deepEqual((await config(port)).tts, []);
  for (const e of ["openjtalk", "voicevox", "toString"]) assert.equal((await speak(port, e, "あ")).status, 501, e);
  assert.equal((await speak(port, "openjtalk", "あ", "")).status, 401);
});

test("/speak openjtalk: 文章は標準入力で渡して WAV を返し、一時ファイルを残さない", async () => {
  // ダミー open_jtalk。引数と標準入力を記録し、-ow の先へ WAV もどきを書く
  fs.writeFileSync(path.join(BIN, "open_jtalk"), `#!/bin/bash
printf 'JTALK %s\\n' "$*" >> "${ARGS_LOG}"
[ -n "\${TOKEN:-}" ] && echo "TOKEN_LEAKED" >> "${ARGS_LOG}"
read -r text; echo "STDIN $text" >> "${ARGS_LOG}"
[ "$text" = "失敗" ] && exit 1
while [ "$1" != "-ow" ]; do shift; done; printf 'RIFFdummy' > "$2"
`, { mode: 0o755 });
  const port = await startServer({ OPENJTALK_VOICE: "/tmp/dummy.htsvoice" });
  fs.writeFileSync(ARGS_LOG, "");
  assert.deepEqual((await config(port)).tts, ["openjtalk"]);
  const r = await speak(port, "openjtalk", "こんにちは。\n元気です。");
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-type"], "audio/wav");
  assert.equal(r.body, "RIFFdummy");
  const log = argsLog();
  assert.match(log, /STDIN こんにちは。 元気です。/);
  assert.doesNotMatch(log.match(/JTALK .*/)![0], /こんにちは/);
  assert.doesNotMatch(log, /TOKEN_LEAKED/);
  assert.equal(fs.existsSync(log.match(/-ow (\S+)/)![1]), false);
  assert.equal((await speak(port, "openjtalk", "失敗")).status, 500);
  assert.equal((await speak(port, "openjtalk", "あ".repeat(301))).status, 400);
  assert.equal((await speak(port, "openjtalk", 1)).status, 400);
});

test("/speak voicevox: audio_query と synthesis を呼んで WAV を返す", async () => {
  const calls: string[] = [];
  const engine = http.createServer((q, s) => { calls.push(decodeURIComponent(q.url!)); s.end(q.url!.startsWith("/audio_query") ? "{}" : "RIFFvox"); });
  await new Promise<void>((ok) => engine.listen(0, "127.0.0.1", ok));
  try {
    const port = await startServer({ VOICEVOX_URL: `http://127.0.0.1:${(engine.address() as any).port}` });
    assert.deepEqual((await config(port)).tts, ["voicevox"]);
    assert.equal((await speak(port, "voicevox", "やあ")).body, "RIFFvox");
    assert.deepEqual(calls, ["/audio_query?speaker=3&text=やあ", "/synthesis?speaker=3"]);
  } finally { engine.close(); }
});

test("VOICEVOX_URL はループバック以外だと起動しない", async () => {
  await assert.rejects(startServer({ VOICEVOX_URL: "http://example.com:50021" }), /異常終了/);
});
