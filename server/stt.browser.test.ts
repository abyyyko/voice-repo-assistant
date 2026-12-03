// サーバー側の音声認識（Whisper）を使う画面の通しテスト。実行: node --test server/stt.browser.test.ts
// headless Chrome に偽のマイク音声（WAV）を流し、VAD → /transcribe（ダミーの whisper-cli）→ 質問 までを確認する。
// Chrome が無い環境ではスキップする。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync, spawnSync, type ChildProcess } from "node:child_process";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const CHROME = ["google-chrome", "chromium", "chromium-browser"].find((b) => spawnSync("which", [b]).status === 0);
const TOKEN = "stt-test-token-0123456789";
const T = fs.mkdtempSync(path.join(os.tmpdir(), "voicebot-stt-"));
const procs: ChildProcess[] = [];
after(() => { for (const p of procs) p.kill("SIGKILL"); fs.rmSync(T, { recursive: true, force: true }); });

// 偽マイク用の WAV: 1.5 秒の 440Hz の音 + 3 秒の無音（16kHz モノラル 16bit）
function fakeMic(file: string) {
  const rate = 16000, n = rate * 4.5, buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < rate * 1.5; i++) buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 9000), 44 + i * 2);
  fs.writeFileSync(file, buf);
}

test("サーバー認識: 話すと /transcribe で文字起こしされ、質問として送られる", { skip: !CHROME && "Chrome が無いためスキップ" }, async () => {
  fs.mkdirSync(path.join(T, "repos", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(T, "bin"));
  fs.writeFileSync(path.join(T, "bin", "whisper-cli"), "#!/bin/bash\necho ' これはテストです'\n", { mode: 0o755 });
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-keyout", path.join(T, "key.pem"), "-out", path.join(T, "cert.pem")], { stdio: "ignore" });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [path.join(HERE, "server.ts")], {
    cwd: T, stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, PORT: String(port), LAN_IP: "127.0.0.1", TOKEN, REPOS_DIR: path.join(T, "repos"), SESSIONS_FILE: path.join(T, "s.json"),
      WHISPER_MODEL: "/tmp/dummy.bin", PATH: `${path.join(T, "bin")}:${process.env.PATH}` },
  });
  procs.push(srv);
  await new Promise<void>((ok) => srv.stdout!.on("data", (c) => String(c).includes("listening") && ok()));

  const mic = path.join(T, "mic.wav"); fakeMic(mic);
  const profile = path.join(T, "profile");
  const chrome = spawn(CHROME!, ["--headless=new", "--no-sandbox", "--disable-gpu", "--ignore-certificate-errors", "--allow-insecure-localhost", "--test-type",
    "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${mic}%noloop`, "--autoplay-policy=no-user-gesture-required",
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
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("tok", ${JSON.stringify(TOKEN)});` });
  await cdp("Page.navigate", { url: `https://127.0.0.1:${port}/` });
  for (let i = 0; i < 100 && !(await evalJs(`document.getElementById("repo")?.value`)); i++) await new Promise((r) => setTimeout(r, 100));
  for (let i = 0; i < 50 && !/LAN 内/.test(await evalJs(`document.getElementById("privacy").textContent`) ?? ""); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(await evalJs(`document.getElementById("privacy").textContent`), /このサーバー（LAN 内）だけで文字起こし/, "サーバー認識が既定になり、外へ出ない旨が出る");

  await evalJs(`document.getElementById("btn").click()`);
  let logText = "";
  for (let i = 0; i < 100 && !/これはテストです/.test(logText); i++) {
    await new Promise((r) => setTimeout(r, 100));
    logText = (await evalJs(`document.getElementById("log").textContent`)) ?? "";
  }
  assert.match(logText, /これはテストです/, "文字起こし結果が質問として表示される");
  ws.close();
});
