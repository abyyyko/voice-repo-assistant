// 「新しい話題にする」の取り消しと確定の順序を確認する実ブラウザテスト。実行: node --test server/undo.browser.test.ts
// /reset と /ask は差し替えて、応答を遅らせたり失敗させたりする。音声認識は偽物を使う。Chrome が無い環境ではスキップする。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync, spawnSync, type ChildProcess } from "node:child_process";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const CHROME = ["google-chrome", "chromium", "chromium-browser"].find((b) => spawnSync("which", [b]).status === 0);
const TOKEN = "undo-test-token-0123456789";
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "voicebot-undo-"));
const procs: ChildProcess[] = [];
after(() => { for (const p of procs) p.kill("SIGKILL"); fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

// /reset は window.release(成否) を呼ぶまで応答しない。/ask は呼ばれたことだけ記録する
const FAKES = `
  window.calls = [];
  class FakeSR { start() { window.sr = this; } abort() {} stop() {} }
  window.SpeechRecognition = window.webkitSpeechRecognition = FakeSR;
  const realFetch = window.fetch;
  window.fetch = (url, o) => {
    if (url === "/ask") { window.calls.push("ask"); return new Promise(() => {}); }
    if (url !== "/reset") return realFetch(url, o);
    window.calls.push("reset");
    return new Promise((ok) => { window.release = (success) => ok(new Response(JSON.stringify({ ok: success }))); });
  };
`;

// サーバーと headless Chrome を起動し、initScript を仕込んで画面を開く。ページ内の式を評価する関数を返す
async function openPage(name: string, initScript = "") {
  const T = path.join(ROOT, name);
  fs.mkdirSync(path.join(T, "repos", "alpha"), { recursive: true });
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-keyout", path.join(T, "key.pem"), "-out", path.join(T, "cert.pem")], { stdio: "ignore" });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [path.join(HERE, "server.ts")], {
    cwd: T, stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, PORT: String(port), LAN_IP: "127.0.0.1", TOKEN, REPOS_DIR: path.join(T, "repos"), SESSIONS_FILE: path.join(T, "s.json") },
  });
  procs.push(srv);
  await new Promise<void>((ok) => srv.stdout!.on("data", (c) => String(c).includes("listening") && ok()));

  const profile = path.join(T, "profile");
  const chrome = spawn(CHROME!, ["--headless=new", "--no-sandbox", "--disable-gpu", "--ignore-certificate-errors", "--allow-insecure-localhost", "--test-type",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  procs.push(chrome);
  let dbPort = "";
  for (let i = 0; i < 100 && !dbPort; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { dbPort = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch {}
  }
  assert.ok(dbPort, "Chrome の DevTools ポートが分からない");
  const tab: any = await (await fetch(`http://127.0.0.1:${dbPort}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((ok, ng) => { ws.onopen = ok; ws.onerror = ng; });
  let id = 0;
  const pend = new Map<number, (v: any) => void>();
  ws.onmessage = (m) => { const j = JSON.parse(String(m.data)); pend.get(j.id)?.(j); };
  const cdp = (method: string, params: object = {}) => new Promise<any>((ok) => { const i = ++id; pend.set(i, ok); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expr: string) => (await cdp("Runtime.evaluate", { expression: expr, returnByValue: true })).result.result?.value;

  await cdp("Page.enable");
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("tok", ${JSON.stringify(TOKEN)});${initScript}` });
  await cdp("Page.navigate", { url: `https://127.0.0.1:${port}/` });
  for (let i = 0; i < 100 && !(await evalJs(`document.getElementById("repo")?.value`)); i++) await new Promise((r) => setTimeout(r, 100));
  return { evalJs, cdp, close: () => ws.close() };
}

test("新しい話題: 取り消し・確定の順序・失敗時の扱い", { skip: !CHROME && "Chrome が無いためスキップ" }, async () => {
  const { evalJs, cdp, close } = await openPage("undo", FAKES);
  const wait = () => new Promise((r) => setTimeout(r, 200));
  const click = async (id: string) => { await evalJs(`document.getElementById("${id}").click()`); await wait(); };
  const say = async () => { await evalJs(`window.sr.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "質問" } }] })`); await wait(); };
  const release = async (success: boolean) => { await evalJs(`window.release(${success})`); await wait(); };
  const calls = () => evalJs(`window.calls.join()`);
  const seps = () => evalJs(`document.querySelectorAll("#log .sep").length`);
  const saved = () => evalJs(`JSON.parse(localStorage.getItem("hist") || "[]").filter((e) => e.sep).length`);
  const clear = () => evalJs(`window.calls = []; entries = []; save(); render()`);

  await click("reset"); await click("reset");
  assert.equal(await calls(), "reset", "2回目は前のリセットを確定する");
  assert.equal(await seps(), 1, "前のリセットが終わるまで次の区切り線を出さない");
  await release(true);
  assert.equal(await seps(), 2);
  await click("undo-btn");
  await clear();

  // 連打しても、確定待ちの間は区切り線が増えない
  await click("reset"); await click("reset"); await click("reset");
  assert.equal(await calls(), "reset");
  assert.equal(await seps(), 1);
  await release(true);
  await click("undo-btn");
  await clear();

  await click("reset"); await click("undo-btn");
  assert.equal(await seps(), 0, "取り消すと区切り線が消える");
  assert.equal(await calls(), "", "取り消すと /reset を送らない");

  // 通信中の質問は、/reset の完了後に送る
  await click("btn"); await click("reset");
  assert.equal(await saved(), 0, "確定前の区切り線は保存しない");
  await say();
  assert.equal(await calls(), "reset", "/reset の完了前は /ask を送らない");
  await release(true);
  assert.equal(await calls(), "reset,ask");
  assert.equal(await saved(), 1, "成功したら保存する");
  await click("btn"); await clear();

  // 待っている間に会話を終了したら送らない
  await click("btn"); await click("reset"); await say(); await click("btn"); await release(true);
  assert.equal(await calls(), "reset");
  await clear();

  // 失敗したら質問を送らず、区切り線を消して知らせる
  await click("btn"); await click("reset"); await say(); await release(false);
  assert.equal(await calls(), "reset");
  assert.equal(await seps(), 0);
  assert.match(await evalJs(`document.getElementById("log").textContent`), /質問は送りませんでした/);
  assert.match(await evalJs(`document.getElementById("btn").textContent`), /聞いてます/, "聞き直しに戻る");
  await click("btn"); await clear();

  // 猶予中に再読み込みしても、区切り線は残らない
  await click("reset");
  await cdp("Page.reload"); await wait(); await wait(); await wait();
  assert.equal(await saved(), 0);
  close();
});
