// 「無言が続いたら自動で会話を終了する」の実ブラウザ確認。実行: node --test server/idle.browser.test.ts
// Chrome（google-chrome / chromium）を headless で起動し、DevTools プロトコルで index.html を操作する。
// 音声認識は偽物に差し替え、?idle=ミリ秒 で待ち時間を縮めて検証する。Chrome が無い環境ではスキップする。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync, spawnSync, type ChildProcess } from "node:child_process";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const CHROME = ["google-chrome", "chromium", "chromium-browser"].find((b) => spawnSync("which", [b]).status === 0);
const TOKEN = "idle-test-token-0123456789";
const T = fs.mkdtempSync(path.join(os.tmpdir(), "voicebot-idle-"));
const procs: ChildProcess[] = [];
after(() => { for (const p of procs) p.kill("SIGKILL"); fs.rmSync(T, { recursive: true, force: true }); });

// 偽の音声認識。start/abort/stop を受けるだけで、何も認識しない（無言の状態を再現する）
const FAKE_SR = `
class FakeSR { start() { window.__recStarts = (window.__recStarts || 0) + 1; } abort() {} stop() {} }
window.SpeechRecognition = window.webkitSpeechRecognition = FakeSR;
localStorage.setItem("tok", ${JSON.stringify(TOKEN)});
`;

test("無言が続くと自動で会話を終了し、ボタンが元に戻る", { skip: !CHROME && "Chrome が無いためスキップ" }, async () => {
  // サーバー（ダミーのリポジトリ1つ）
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

  // Chrome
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
  const evalJs = async (expr: string) => { const r = (await cdp("Runtime.evaluate", { expression: expr, returnByValue: true })).result; return r.result.value; };

  await cdp("Page.enable");
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: FAKE_SR });
  await cdp("Page.navigate", { url: `https://127.0.0.1:${port}/?idle=1500` });
  // ページの読み込みと、リポジトリ一覧の表示（自動接続）を待つ
  for (let i = 0; i < 100 && !(await evalJs(`document.getElementById("repo")?.value`)); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await evalJs(`document.getElementById("repo").value`), "alpha");

  await evalJs(`document.getElementById("btn").click()`);
  assert.match(await evalJs(`document.getElementById("btn").textContent`), /聞いてます/, "会話が始まる");
  assert.equal(await evalJs(`document.getElementById("btn").dataset.st`), "listen");

  await new Promise((r) => setTimeout(r, 2500));   // idle(1.5秒)を超えて無言のまま待つ
  assert.match(await evalJs(`document.getElementById("btn").textContent`), /会話を始める/, "自動で終了してボタンが戻る");
  assert.match(await evalJs(`document.getElementById("log").textContent`), /無言が10分続いたので終了しました/);
  ws.close();
});
