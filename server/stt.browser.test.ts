// サーバー側の音声認識（Whisper）を使う画面の通しテスト。実行: node --test server/stt.browser.test.ts
// headless Chrome に偽のマイク音声（WAV）を流し、VAD → /transcribe（ダミーの whisper-cli）→ 質問 までを確認する。
// あわせて、読み上げが端末内の音声だけを使うことも確認する（speechSynthesis と /ask は差し替える）。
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
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "voicebot-stt-"));
const procs: ChildProcess[] = [];
after(() => { for (const p of procs) p.kill("SIGKILL"); fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

// 偽マイク用の WAV: 1.5 秒の 440Hz の音 + 3 秒の無音（16kHz モノラル 16bit）
function fakeMic(file: string) {
  const rate = 16000, n = rate * 4.5, buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < rate * 1.5; i++) buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 9000), 44 + i * 2);
  fs.writeFileSync(file, buf);
}

// サーバーと headless Chrome を起動し、initScript を仕込んで画面を開く。ページ内の式を評価する関数を返す
async function openPage(name: string, initScript = "") {
  const T = path.join(ROOT, name);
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
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("tok", ${JSON.stringify(TOKEN)});${initScript}` });
  await cdp("Page.navigate", { url: `https://127.0.0.1:${port}/` });
  for (let i = 0; i < 100 && !(await evalJs(`document.getElementById("repo")?.value`)); i++) await new Promise((r) => setTimeout(r, 100));
  return { evalJs, close: () => ws.close() };
}

// 式が条件を満たすまで待って、最後の値を返す
async function waitFor(evalJs: (e: string) => Promise<any>, expr: string, re: RegExp) {
  let v = "";
  for (let i = 0; i < 100 && !re.test(v); i++) {
    await new Promise((r) => setTimeout(r, 100));
    v = String((await evalJs(expr)) ?? "");
  }
  return v;
}

const skip = !CHROME && "Chrome が無いためスキップ";
const LOG = `document.getElementById("log").textContent`;

test("サーバー認識: 話すと /transcribe で文字起こしされ、質問として送られる", { skip }, async () => {
  const { evalJs, close } = await openPage("stt", `
    const realFetch = window.fetch;
    window.fetch = (url, o) => { if (url === "/transcribe") window.resetDisabled = document.getElementById("reset").disabled; return realFetch(url, o); };
  `);
  for (let i = 0; i < 50 && !/だけで文字起こし/.test(await evalJs(`document.getElementById("privacy").textContent`) ?? ""); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(await evalJs(`document.getElementById("privacy").textContent`), /このサーバー（LAN 内）だけで文字起こし/, "サーバー認識が既定になり、外へ出ない旨が出る");

  await evalJs(`document.getElementById("btn").click()`);
  assert.match(await waitFor(evalJs, LOG, /これはテストです/), /これはテストです/, "文字起こし結果が質問として表示される");
  assert.equal(await evalJs(`window.resetDisabled`), true, "文字起こし中は「新しい話題」を押せない");
  close();
});

// ネット合成の音声だけがある端末を再現する。window.voices を書き換えると端末内の音声を足せる
const FAKE_TTS = `
  window.spoken = [];
  window.voices = [{ name: "net-ja", lang: "ja-JP", localService: false, default: true }];
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  Object.defineProperty(window, "speechSynthesis", { value: {
    getVoices: () => window.voices, cancel() {}, addEventListener() {},
    speak(u) { window.spoken.push(u.voice?.name); setTimeout(() => u.onend(), 10); },
  } });
  const realFetch = window.fetch;
  window.fetch = (url, o) => url === "/ask"
    ? Promise.resolve(new Response('{"delta":"回答です。"}\\n{"done":true}\\n', { headers: { "content-type": "application/x-ndjson" } }))
    : realFetch(url, o);
`;

test("読み上げ: 端末内の音声が無ければ読み上げず、承知して選ぶか端末内の音声があれば読み上げる", { skip }, async () => {
  const { evalJs, close } = await openPage("tts", FAKE_TTS);
  const note = `document.getElementById("tts-privacy").textContent`;
  const answers = `String(document.querySelectorAll(".msg.ai").length)`;
  const askOnce = async (n: number) => {
    await evalJs(`window.spoken.length = 0; ask("質問")`);
    assert.equal(await waitFor(evalJs, answers, new RegExp(`^${n}$`)), String(n), "回答は文字で表示される");
    await new Promise((r) => setTimeout(r, 200));
    return await evalJs(`window.spoken`);
  };
  await evalJs(`talking = true`);

  assert.match(await evalJs(note), /読み上げません/);
  assert.deepEqual(await askOnce(1), [], "ネット音声では読み上げない");
  assert.match(await evalJs(LOG), /読み上げず、文字だけ表示します/);
  await evalJs(`setSettings(false); document.querySelector(".msg.sys button").click()`);
  assert.equal(await evalJs(`document.getElementById("settings").hidden`), false, "お知らせのボタンで設定が開く");

  await evalJs(`document.querySelector("input[name=tts][value=on]").click()`);
  assert.match(await evalJs(note), /net-ja.*外部へ送られる/);
  assert.deepEqual(await askOnce(2), ["net-ja"]);

  await evalJs(`window.voices.push({ name: "local-ja", lang: "ja_JP", localService: true }); paintTts()`);
  assert.match(await evalJs(note), /端末内の音声で読み上げます（local-ja）/);
  assert.deepEqual(await askOnce(3), ["local-ja"], "既定がネット音声でも端末内の音声を選ぶ");
  await evalJs(`document.querySelector("input[name=tts][value=text]").click()`);
  assert.deepEqual(await askOnce(4), [], "端末内の音声があっても「読み上げない」を選べる");
  await evalJs(`document.querySelector("input[name=tts][value=on]").click(); window.voices.pop(); paintTts()`);
  assert.deepEqual(await askOnce(5), [], "端末内の音声で選んだ「読み上げる」は、ネット音声への同意にならない");
  // サーバー合成を選ぶと /speak を呼び、端末の読み上げは使わない
  await evalJs(`window.sent = []; serverTts = ["openjtalk"]; const f = window.fetch;
    window.fetch = (url, o) => url === "/speak" ? (window.sent.push(JSON.parse(o.body)), Promise.resolve(new Response("", { status: 500 }))) : f(url, o);
    paintTts(); document.querySelector("input[name=tts][value=openjtalk]").click()`);
  assert.match(await evalJs(note), /Open JTalk で読み上げます/);
  assert.equal(await evalJs(`document.querySelector("input[name=tts][value=voicevox]").disabled`), true, "未導入のエンジンは選べない");
  assert.deepEqual(await askOnce(6), []);
  assert.deepEqual(await evalJs(`window.sent`), [{ text: "回答です。", engine: "openjtalk" }]);
  assert.match(await evalJs(LOG), /サーバーの音声合成に失敗しました/);
  await evalJs(`talking = false`);
  close();
});
