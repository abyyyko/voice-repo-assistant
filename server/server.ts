import https from "node:https";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const ROOT = process.env.REPOS_DIR ?? "/home/voicebot/repos";
const TOKEN = process.env.TOKEN!;
if (!TOKEN || TOKEN.length < 16) throw new Error("TOKEN は16文字以上");
const PORT = Number(process.env.PORT ?? 8443);
// LAN 側のアドレスだけで待ち受ける（0.0.0.0 で全インターフェースに出さない）
const LAN_IP = process.env.LAN_IP;
if (!LAN_IP) throw new Error("LAN_IP が未設定です（/etc/voicebot.env に LAN_IP=<サーバーのIP> を追記してください）");
if (!net.isIP(LAN_IP) || ["0.0.0.0", "::"].includes(LAN_IP)) throw new Error("LAN_IP は全インターフェースを指さない IP アドレスにしてください");
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS ?? 120_000);
const DAILY_LIMIT = 200;
// 複数端末から同時に質問が来たら、先に処理中のものが終わるまでこの時間だけ順番待ちさせる（0 なら待たず即 409）
const QUEUE_WAIT_MS = Number(process.env.QUEUE_WAIT_MS ?? 15_000);
const EFFORT = process.env.EFFORT ?? "low";
const REPO_HISTORY = "/usr/local/bin/repo-history";  // 履歴調査専用ラッパー（root所有・引数検証あり）
const AGY_MODEL = process.env.AGY_MODEL;  // agy 用。例: gemini-4-neon-low (未指定なら agy の既定)
const CLAUDE_MODEL = process.env.CLAUDE_MODEL;  // claude 用。例: sonnet (未指定なら claude の既定)

// サーバー側の音声認識（whisper.cpp の whisper-cli）。WHISPER_MODEL（ggml モデルのパス）を指定すると有効になる。
// 音声は LAN 内のこのサーバーだけで処理し、外部へ送らない（ブラウザの音声認識はクラウドへ送られ得るため）
const WHISPER_BIN = process.env.WHISPER_BIN ?? "whisper-cli";
const WHISPER_MODEL = process.env.WHISPER_MODEL;
const WHISPER_LANG = process.env.WHISPER_LANG ?? "ja";
const WHISPER_TIMEOUT_MS = Number(process.env.WHISPER_TIMEOUT_MS ?? 60_000);
const AUDIO_MAX = 5_000_000;  // 16kHz 16bit モノラルで約 2.5 分
let transcribing = false;

// 16bit PCM の WAV（RIFF/WAVE ヘッダ）だけを受け付ける。whisper-cli に任意のファイルを渡さないため
const isWav = (b: Buffer) => b.length > 44 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WAVE";

function transcribe(wav: Buffer): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voicebot-stt-"));
  const file = path.join(dir, "in.wav");
  fs.writeFileSync(file, wav, { mode: 0o600 });
  return new Promise((resolve, reject) => {
    // 合言葉は渡さない。-nt: タイムスタンプなし / -np: 進捗などの余計な出力なし
    const { TOKEN: _omit, ...env } = process.env;
    const p = spawn(WHISPER_BIN, ["-m", WHISPER_MODEL!, "-f", file, "-l", WHISPER_LANG, "-nt", "-np"], { env });
    let out = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), WHISPER_TIMEOUT_MS);
    const cleanup = () => { clearTimeout(timer); fs.rmSync(dir, { recursive: true, force: true }); };
    p.stdout.on("data", (c) => (out += c));
    p.stderr.resume();
    p.on("error", (e) => { cleanup(); reject(e); });
    p.on("close", (code) => { cleanup(); code === 0 ? resolve(out.replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim()) : reject(new Error("whisper failed")); });
  });
}

// サーバー側の音声合成。回答の文章を LAN の外へ出さずに読み上げる（ブラウザの読み上げはネット合成になり得るため）。
// OPENJTALK_VOICE（.htsvoice のパス）で Open JTalk、VOICEVOX_URL で VOICEVOX エンジンが有効になる
const OPENJTALK_BIN = process.env.OPENJTALK_BIN ?? "open_jtalk";
const OPENJTALK_VOICE = process.env.OPENJTALK_VOICE;
const OPENJTALK_DIC = process.env.OPENJTALK_DIC ?? "/var/lib/mecab/dic/open-jtalk/naist-jdic";
const VOICEVOX_URL = process.env.VOICEVOX_URL?.replace(/\/+$/, "");
// 文章を外へ出さないため、VOICEVOX はこのサーバー内（ループバック）だけを許可する
if (VOICEVOX_URL && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(VOICEVOX_URL).hostname)) throw new Error("VOICEVOX_URL は 127.0.0.1 などのループバックにしてください");
const VOICEVOX_SPEAKER = Number(process.env.VOICEVOX_SPEAKER ?? 3);  // 3 = ずんだもん（ノーマル）
const VOICEVOX_CREDIT = process.env.VOICEVOX_CREDIT ?? "VOICEVOX:ずんだもん";  // 話者を変えたら合わせて変える
const TTS_TIMEOUT_MS = Number(process.env.TTS_TIMEOUT_MS ?? 60_000);
const TTS_MAX = 300;     // 1回の文字数。open_jtalk は1行約1KBまでしか読めない
const TTS_QUEUE = 4;     // 実行中を含めて受け付ける数

const ENGINES: Record<string, { enabled: () => boolean; synth: (text: string) => Promise<Buffer> }> = {
  openjtalk: {
    enabled: () => !!OPENJTALK_VOICE,
    synth(text) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voicebot-tts-"));
      const file = path.join(dir, "out.wav");
      return new Promise<Buffer>((resolve, reject) => {
        const { TOKEN: _omit, ...env } = process.env;
        // 文章は引数ではなく標準入力で渡す（プロセス一覧に出さない）
        const p = spawn(OPENJTALK_BIN, ["-x", OPENJTALK_DIC, "-m", OPENJTALK_VOICE!, "-ow", file], { env, stdio: ["pipe", "ignore", "ignore"] });
        const timer = setTimeout(() => p.kill("SIGKILL"), TTS_TIMEOUT_MS);
        const cleanup = () => { clearTimeout(timer); fs.rmSync(dir, { recursive: true, force: true }); };
        p.on("error", (e) => { cleanup(); reject(e); });
        p.on("close", (code) => {
          try { if (code !== 0) throw new Error("open_jtalk failed"); resolve(fs.readFileSync(file)); }
          catch (e) { reject(e); }
          finally { cleanup(); }
        });
        p.stdin.on("error", () => {});
        p.stdin.end(text + "\n");
      });
    },
  },
  voicevox: {
    enabled: () => !!VOICEVOX_URL,
    async synth(text) {
      const signal = AbortSignal.timeout(TTS_TIMEOUT_MS);
      const q = await fetch(`${VOICEVOX_URL}/audio_query?speaker=${VOICEVOX_SPEAKER}&text=${encodeURIComponent(text)}`, { method: "POST", signal });
      if (!q.ok) throw new Error("voicevox query failed");
      const r = await fetch(`${VOICEVOX_URL}/synthesis?speaker=${VOICEVOX_SPEAKER}`, { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: await q.text() });
      if (!r.ok) throw new Error("voicevox synthesis failed");
      return Buffer.from(await r.arrayBuffer());
    },
  },
};
const ttsEngines = () => Object.keys(ENGINES).filter((n) => ENGINES[n].enabled());
// 合成は1件ずつ順に実行する（CPU を使い切らないように）
let ttsTail: Promise<unknown> = Promise.resolve(), ttsWaiting = 0;

// 会話ID（エージェント×リポジトリ → ID）。再起動しても会話を続けられるよう、ファイルに保存する（本文は保存しない）
const SESSIONS_FILE = process.env.SESSIONS_FILE ?? "sessions.json";
const sessions = new Map<string, { id: string }>();
try {
  const saved = JSON.parse(fs.readFileSync(SESSIONS_FILE, "utf8"));
  for (const [k, v] of Object.entries(saved ?? {})) {
    if (typeof (v as any)?.id === "string") sessions.set(k, { id: (v as any).id });
  }
} catch { /* 初回や壊れたファイルは空から始める */ }
function saveSessions() {
  try {
    const tmp = `${SESSIONS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(sessions)), { mode: 0o600 });
    fs.renameSync(tmp, SESSIONS_FILE);
  } catch (e) { console.warn("会話IDを保存できませんでした", e); }
}
let busy = false, today = "", count = 0;
const waiters: Array<() => void> = [];   // 順番待ちの質問（先着順）
// 処理枠を取る。空いていれば即 true、埋まっていれば最大 QUEUE_WAIT_MS まで待つ（待っている間に切断されたら false）
function acquire(signal: AbortSignal): Promise<boolean> {
  if (!busy) { busy = true; return Promise.resolve(true); }
  return new Promise((resolve) => {
    const take = () => { clearTimeout(t); signal.removeEventListener("abort", giveUp); resolve(true); };   // 枠は release から引き継ぐ（busy は true のまま）
    const giveUp = () => {
      clearTimeout(t); signal.removeEventListener("abort", giveUp);
      const i = waiters.indexOf(take); if (i >= 0) waiters.splice(i, 1);
      resolve(false);
    };
    const t = setTimeout(giveUp, QUEUE_WAIT_MS);
    signal.addEventListener("abort", giveUp, { once: true });
    waiters.push(take);
  });
}
function release() { const next = waiters.shift(); if (next) next(); else busy = false; }
const fails = new Map<string, { n: number; until: number }>();

const listRepos = () =>
  fs.readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);

function checkToken(ip: string, t: unknown): boolean {
  const f = fails.get(ip);
  if (f && f.until > Date.now()) return false;
  const a = Buffer.from(String(t ?? "")), b = Buffer.from(TOKEN);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (ok) { fails.delete(ip); return true; }
  const n = (f?.n ?? 0) + 1;
  fails.set(ip, { n, until: n >= 5 ? Date.now() + 15 * 60_000 : 0 });
  return false;
}

// 機密ファイルのファイル名（小文字化して判定）。repo-history の is_secret_path / EXCL と同じ定義にそろえること
const SECRET_FILE = /^\.env|\.(pem|key|p12|pfx)$|^id_(rsa|dsa|ecdsa|ed25519)$|^(\.npmrc|\.netrc|\.pgpass|\.htpasswd|\.git-credentials|credentials\.json)$/;
const SECRET_MAX_DEPTH = 32;

// agy の deny ルールはワイルドカード不可（絶対パス完全一致のみ）なので、機密ファイルを列挙して渡す
function findSecrets(dir: string, inSecrets = false, depth = 0): string[] {
  if (depth > SECRET_MAX_DEPTH) { console.warn(`機密ファイルの探索が深さ上限に達しました: ${dir}`); return []; }
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git" || e.name === "node_modules") continue;
    const full = path.join(dir, e.name);
    const lower = e.name.toLowerCase();
    // シンボリックリンクは指す先の種類で扱う（リンク先が壊れていればファイル扱いにして deny に入れる）
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) { try { isDir = fs.statSync(full).isDirectory(); } catch { isDir = false; } }
    if (isDir) out.push(...findSecrets(full, inSecrets || lower === "secrets", depth + 1));
    else if (inSecrets || lower === "secrets" || SECRET_FILE.test(lower)) out.push(full);
  }
  return out;
}

// エージェントに読ませたくない、リポジトリ外の秘密（deploy key・agy と claude の認証情報・TLS 秘密鍵）。
// agy / claude のどちらにも同じ一覧を渡す。agy の deny は完全一致なので、ディレクトリは中のファイルを列挙する
function hostSecrets(): string[] {
  const home = os.homedir(), out = [
    path.join(home, ".git-credentials"),  // 旧方式の GH_TOKEN
    path.join(home, ".gemini", "oauth_creds.json"),
    path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
    path.join(home, ".claude", ".credentials.json"),
    path.join(home, ".claude.json"),
    path.join(home, ".claude", ".claude.json"),  // CLAUDE_CONFIG_DIR を指定した場合の置き場所
    path.resolve("key.pem"), path.resolve("cert.pem"),
  ];
  // 中身のファイル名が固定でないディレクトリは、その時点のファイルをすべて対象にする
  for (const d of [[".ssh"], [".config", "antigravity"], [".claude", "backups"]]) {
    const dir = path.join(home, ...d);
    try { for (const f of fs.readdirSync(dir)) out.push(path.join(dir, f)); } catch { /* 無ければ何もしない */ }
  }
  return out;
}

// エージェントごとの差分（起動引数と出力イベントの読み取り）。共通の起動・タイムアウト・終了処理は askAgent にある
type Cb = {
  delta: (t: string) => void;       // 回答の断片
  toolErr: () => void;              // ツールが拒否・失敗した
  progress: (toolName: string) => void;  // ツール実行の開始
  done: (sessionId: string) => void;     // 正常終了(会話IDを保存する)
};
type Agent = { bin: string; args: (prompt: string, cwd: string, sessionId?: string) => string[]; parse: (line: string, cb: Cb) => void };

const VOICE_HINT = `\n\n（音声で読み上げます。日本語で3文以内、コードや記号なしで答えて。変更履歴・作者・いつ入ったか・ブランチやタグは ${REPO_HISTORY} だけをシェルで実行して調べて（log / show / diff / blame / branches / tags。例: ${REPO_HISTORY} log --max-count=10）。それ以外のシェルコマンドは使わず、ファイル読み取りツールで調べて）`;

const AGENTS: Record<string, Agent> = {
  agy: {
    bin: "agy",
    args: (prompt, cwd, sid) => [
      "-p", prompt + VOICE_HINT,
      "--output-format", "stream-json",
      "--effort", EFFORT,  // 思考を短くして待ち時間を減らす
      ...(AGY_MODEL ? ["--model", AGY_MODEL] : []),
      // plan モードは許可ルールがあってもコマンドを実行しないため accept-edits を使う。
      // 読み取り専用は「write_file 全面 deny」と「許可コマンドは repo-history のみ」で保つ
      // （非対話では許可外のコマンドは承認できず自動拒否される）
      "--mode", "accept-edits",
      "--settings", JSON.stringify({
        permissions: {
          allow: [`command(${REPO_HISTORY})`],
          deny: [
            "write_file(*)",
            ...hostSecrets().map((f) => `read_file(${f})`),
            ...findSecrets(cwd).map((f) => `read_file(${f})`),
          ],
        },
      }),
      ...(sid ? ["--conversation", sid] : []),
    ],
    parse(line, cb) {
      let e: any;
      try { e = JSON.parse(line); } catch { return; }
      const d = e.step_update;
      if (e.event === "step_update" && d?.step_type === "agent_response" && d.text_delta) cb.delta(d.text_delta);
      if (e.event === "step_update" && d?.step_type === "tool" && d.state === "ERROR") cb.toolErr();
      // agy は思考とツール実行を終えてから回答をまとめて出すので、待っている間の状況をクライアントに伝える
      if (e.event === "step_update" && d?.step_type === "tool" && d.state === "ACTIVE") cb.progress(String(d.tool_name ?? ""));
      if (e.event === "result" && e.result?.status === "SUCCESS") cb.done(e.result.conversation_id);
    },
  },
  claude: {
    bin: "claude",
    args: (prompt, cwd, sid) => [
      "-p", prompt,
      "--append-system-prompt", VOICE_HINT.trim(),
      "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      "--effort", EFFORT,
      ...(CLAUDE_MODEL ? ["--model", CLAUDE_MODEL] : []),
      // 使える道具を読み取り系と Bash に絞り、Bash は repo-history だけ許可する。
      // dontAsk は許可外の操作を確認せず自動拒否する（非対話で止まらないように）
      "--tools", "Read,Grep,Glob,Bash",
      "--permission-mode", "dontAsk",
      "--allowedTools", "Read", "Grep", "Glob", `Bash(${REPO_HISTORY} *)`,
      // Read(//絶対パス) の deny は Grep / Glob の結果にも効く
      "--disallowedTools", ...[...hostSecrets(), ...findSecrets(cwd)].map((f) => `Read(/${f})`),
      // リポジトリ内の .claude/ 設定や MCP を読み込まない（信頼できない内容に従わないため）
      "--setting-sources", "user", "--strict-mcp-config", "--disable-slash-commands",
      ...(sid ? ["--resume", sid] : []),
    ],
    parse(line, cb) {
      let e: any;
      try { e = JSON.parse(line); } catch { return; }
      const ev = e.event;
      if (e.type === "stream_event" && ev?.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) cb.delta(ev.delta.text);
      if (e.type === "stream_event" && ev?.type === "content_block_start" && ev.content_block?.type === "tool_use") cb.progress(String(ev.content_block.name ?? ""));
      if (e.type === "user" && Array.isArray(e.message?.content) && e.message.content.some((c: any) => c.type === "tool_result" && c.is_error)) cb.toolErr();
      if (e.type === "result" && e.subtype === "success" && !e.is_error) cb.done(e.session_id);
    },
  },
};

function askAgent(agent: string, repo: string, prompt: string, onEvent: (o: object) => void, signal: AbortSignal): Promise<void> {
  const ag = AGENTS[agent];
  const key = `${agent}:${repo}`;  // 会話はエージェントごとに別（セッションIDの形式が違う）
  const s = sessions.get(key);
  const cwd = path.join(ROOT, repo);
  const args = ag.args(prompt, cwd, s?.id);
  return new Promise((resolve, reject) => {
    // 合言葉（TOKEN）はエージェントに渡さない（/proc/*/environ などから読まれないように）
    const { TOKEN: _omit, ...agentEnv } = process.env;
    const p = spawn(ag.bin, args, { cwd, env: agentEnv, signal });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; p.kill("SIGKILL"); }, TIMEOUT_MS);
    let buf = "", err = "", ok = false, got = false, convId = "", seq = 0, lastText = -1, lastToolErr = -1, lastProg = "";
    const onDelta = (t: string) => onEvent({ delta: t });
    const cb: Cb = {
      delta: (t) => { got = true; lastText = ++seq; onDelta(t); },
      toolErr: () => { lastToolErr = ++seq; },
      progress: (n) => {
        const msg = /read|view/i.test(n) ? "ファイルを読んでいます" : /grep|glob|find|list|search/i.test(n) ? "探しています" : "調べています";
        if (msg !== lastProg) { lastProg = msg; onEvent({ progress: msg }); }
      },
      done: (id) => { ok = true; convId = id; },
    };
    const handle = (line: string) => ag.parse(line, cb);
    p.stdout.on("data", (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    p.stderr.on("data", (c) => (err += c));
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (buf.trim()) handle(buf);
      if (code === 0 && ok && got) {
        // 「調べます」と前置きしただけで、ツールが拒否されて答えに至らなかった場合は、その旨を伝える
        if (lastToolErr > lastText) onDelta("ただし、許可されていない操作があり、調べきれませんでした。");
        sessions.set(key, { id: convId }); saveSessions(); return resolve();
      }
      // 成功扱いでも回答が空のことがある(権限が必要な操作が自動拒否された等)。理由を利用者向けに返す
      if (code === 0 && ok) return reject(new Error(/permission/.test(err) ? "その操作は許可されていないので、答えられません" : "回答が得られませんでした"));
      reject(new Error(timedOut ? "時間がかかりすぎたので中断しました" : "失敗しました"));
    });
  });
}

const htmlUrl = new URL("./index.html", import.meta.url);  // リクエストごとに読み直す(再起動不要)
// 全レスポンスに付けるセキュリティヘッダ（HSTS は mkcert の IP 証明書では効かないので付けない）
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",  // API 用。HTML は下の CSP で上書き
};
// index.html はインライン script/style を使うので unsafe-inline が必要。外部読み込みはすべて遮断する
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const json = (res: any, code: number, obj: unknown) => {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
};

https.createServer(
  { key: fs.readFileSync("key.pem"), cert: fs.readFileSync("cert.pem") },
  async (req, res) => {
    try {
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);  // writeHead の指定で上書きされる（HTML の no-cache 等）
      const ip = req.socket.remoteAddress ?? "";
      if (req.method === "GET" && req.url?.split("?")[0] === "/") {   // ?idle= などのクエリ付きでも画面を返す
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "Content-Security-Policy": CSP });
        return res.end(fs.readFileSync(htmlUrl));
      }
      if (!checkToken(ip, req.headers["x-token"])) return json(res, 401, { error: "unauthorized" });

      if (req.method === "GET" && req.url === "/repos") return json(res, 200, listRepos());
      if (req.method === "GET" && req.url === "/agents") return json(res, 200, Object.keys(AGENTS));

      if (req.method === "GET" && req.url === "/config") return json(res, 200, { whisper: !!WHISPER_MODEL, tts: ttsEngines(), voicevoxCredit: VOICEVOX_CREDIT });
      if (req.method === "POST" && req.url === "/transcribe") {
        if (!WHISPER_MODEL) return json(res, 501, { error: "サーバー側の音声認識は設定されていません" });
        const chunks: Buffer[] = []; let size = 0;
        for await (const c of req) { size += c.length; if (size > AUDIO_MAX) return json(res, 413, { error: "音声が長すぎます" }); chunks.push(c); }
        const wav = Buffer.concat(chunks);
        if (!isWav(wav)) return json(res, 400, { error: "WAV 形式の音声を送ってください" });
        if (transcribing) return json(res, 409, { error: "文字起こし中です" });
        transcribing = true;
        try { return json(res, 200, { text: await transcribe(wav) }); }
        catch { return json(res, 500, { error: "文字起こしに失敗しました" }); }
        finally { transcribing = false; }
      }

      let body = "";
      for await (const c of req) { body += c; if (body.length > 10_000) return json(res, 413, {}); }
      let parsed: any;
      try { parsed = JSON.parse(body || "{}"); } catch { return json(res, 400, { error: "bad json" }); }
      const { repo, text } = parsed;
      if (req.method === "POST" && req.url === "/speak") {
        const engine = parsed.engine;
        if (typeof engine !== "string" || !ttsEngines().includes(engine)) return json(res, 501, { error: "この音声合成は設定されていません" });
        const t = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
        if (!t || t.length > TTS_MAX) return json(res, 400, { error: "文章が空か長すぎます" });
        if (ttsWaiting >= TTS_QUEUE) return json(res, 409, { error: "音声合成が混み合っています" });
        ttsWaiting++;
        // 待っている間に切断された依頼は合成しない
        const job = ttsTail.then(() => (res.destroyed ? null : ENGINES[engine].synth(t)));
        ttsTail = job.catch(() => {});
        try {
          const wav = await job;
          if (!wav) return;
          res.writeHead(200, { "Content-Type": "audio/wav" });
          return res.end(wav);
        } catch { return json(res, 500, { error: "音声の合成に失敗しました" }); }
        finally { ttsWaiting--; }
      }
      const agent = parsed.agent ?? "agy";  // 未指定は agy（旧クライアント互換）
      if (!listRepos().includes(repo)) return json(res, 400, { error: "bad repo" });
      if (typeof agent !== "string" || !Object.hasOwn(AGENTS, agent)) return json(res, 400, { error: "bad agent" });

      if (req.method === "POST" && req.url === "/reset") {
        for (const a of Object.keys(AGENTS)) sessions.delete(`${a}:${repo}`);  // 新しい話題は全エージェント分を消す
        saveSessions();
        return json(res, 200, { ok: true });
      }
      if (req.method === "POST" && req.url === "/ask") {
        const d = new Date().toDateString();
        if (d !== today) { today = d; count = 0; }
        if (count >= DAILY_LIMIT) return json(res, 429, { error: "今日の上限です" });
        if (busy && QUEUE_WAIT_MS <= 0) return json(res, 409, { error: "処理中です" });
        res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
        // クライアントが切断したらエージェントも止める(次の質問が「処理中」で詰まらないように)
        const ac = new AbortController();
        res.on("close", () => { if (!res.writableEnded) ac.abort(); });
        if (busy) res.write(JSON.stringify({ progress: "他の端末の処理が終わるのを待っています" }) + "\n");
        if (!(await acquire(ac.signal))) {
          if (!ac.signal.aborted) res.end(JSON.stringify({ error: "他の端末が処理中です。少し待ってからもう一度話してください" }) + "\n");
          return;
        }
        count++;  // 実際に処理を始めるものだけ数える（待ち切れず諦めた分は数えない）
        try {
          await askAgent(agent, repo, String(text), (o) => res.write(JSON.stringify(o) + "\n"), ac.signal);
          res.end(JSON.stringify({ done: true }) + "\n");
        } catch (e: any) {
          const known = ["その操作は許可されていないので、答えられません", "回答が得られませんでした", "時間がかかりすぎたので中断しました"];
          const msg = ac.signal.aborted ? "中断しました" : known.includes(e?.message) ? e.message : "失敗しました";
          res.end(JSON.stringify({ error: msg }) + "\n");
        }
        finally { release(); }
        return;
      }
      json(res, 404, {});
    } catch {
      if (!res.headersSent) json(res, 500, { error: "内部エラー" });
    }
  }
).listen(PORT, LAN_IP, () => console.log(`listening on ${LAN_IP}:${PORT}`));
