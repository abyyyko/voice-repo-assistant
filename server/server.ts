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
const EFFORT = process.env.EFFORT ?? "low";
const REPO_HISTORY = "/usr/local/bin/repo-history";  // 履歴調査専用ラッパー（root所有・引数検証あり）
const MODEL = process.env.MODEL;  // 例: gemini-4-neon-low (未指定なら agy の既定)

const sessions = new Map<string, { id: string }>();
let busy = false, today = "", count = 0;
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

// agy に読ませたくない、リポジトリ外の秘密（deploy key・agy の OAuth 認証情報・TLS 秘密鍵）
function hostSecrets(): string[] {
  const home = os.homedir(), out = [
    path.join(home, ".git-credentials"),  // 旧方式の GH_TOKEN
    path.join(home, ".gemini", "oauth_creds.json"),
    path.resolve("key.pem"), path.resolve("cert.pem"),
  ];
  try { for (const f of fs.readdirSync(path.join(home, ".ssh"))) out.push(path.join(home, ".ssh", f)); } catch { /* .ssh が無ければ何もしない */ }
  return out;
}

function askAgent(repo: string, prompt: string, onEvent: (o: object) => void, signal: AbortSignal): Promise<void> {
  const s = sessions.get(repo);
  const cwd = path.join(ROOT, repo);
  const args = [
    "-p", prompt + `\n\n（音声で読み上げます。日本語で3文以内、コードや記号なしで答えて。変更履歴・作者・いつ入ったかは ${REPO_HISTORY} だけをシェルで実行して調べて（log / show / diff / blame。例: ${REPO_HISTORY} log --max-count=10）。それ以外のシェルコマンドは使わず、ファイル読み取りツールで調べて）`,
    "--output-format", "stream-json",
    "--effort", EFFORT,  // 思考を短くして待ち時間を減らす
    ...(MODEL ? ["--model", MODEL] : []),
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
    ...(s ? ["--conversation", s.id] : []),
  ];
  return new Promise((resolve, reject) => {
    // 合言葉（TOKEN）は agy に渡さない（/proc/*/environ などから読まれないように）
    const { TOKEN: _omit, ...agyEnv } = process.env;
    const p = spawn("agy", args, { cwd, env: agyEnv, signal });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; p.kill("SIGKILL"); }, TIMEOUT_MS);
    let buf = "", err = "", ok = false, got = false, convId = "", lastText = -1, lastToolErr = -1, lastProg = "";
    const onDelta = (t: string) => onEvent({ delta: t });
    const handle = (line: string) => {
      let e: any;
      try { e = JSON.parse(line); } catch { return; }
      const d = e.step_update;
      if (e.event === "step_update" && d?.step_type === "agent_response" && d.text_delta) { got = true; lastText = d.step_index; onDelta(d.text_delta); }
      if (e.event === "step_update" && d?.step_type === "tool" && d.state === "ERROR") lastToolErr = d.step_index;
      // agy は思考とツール実行を終えてから回答をまとめて出すので、待っている間の状況をクライアントに伝える
      if (e.event === "step_update" && d?.step_type === "tool" && d.state === "ACTIVE") {
        const n = String(d.tool_name ?? "");
        const msg = /read|view/.test(n) ? "ファイルを読んでいます" : /grep|find|list|search/.test(n) ? "探しています" : "調べています";
        if (msg !== lastProg) { lastProg = msg; onEvent({ progress: msg }); }
      }
      if (e.event === "result" && e.result?.status === "SUCCESS") {
        ok = true; convId = e.result.conversation_id;
      }
    };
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
        sessions.set(repo, { id: convId }); return resolve();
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
      if (req.method === "GET" && req.url === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "Content-Security-Policy": CSP });
        return res.end(fs.readFileSync(htmlUrl));
      }
      if (!checkToken(ip, req.headers["x-token"])) return json(res, 401, { error: "unauthorized" });

      if (req.method === "GET" && req.url === "/repos") return json(res, 200, listRepos());

      let body = "";
      for await (const c of req) { body += c; if (body.length > 10_000) return json(res, 413, {}); }
      let parsed: any;
      try { parsed = JSON.parse(body || "{}"); } catch { return json(res, 400, { error: "bad json" }); }
      const { repo, text } = parsed;
      if (!listRepos().includes(repo)) return json(res, 400, { error: "bad repo" });

      if (req.method === "POST" && req.url === "/reset") {
        sessions.delete(repo);
        return json(res, 200, { ok: true });
      }
      if (req.method === "POST" && req.url === "/ask") {
        const d = new Date().toDateString();
        if (d !== today) { today = d; count = 0; }
        if (++count > DAILY_LIMIT) return json(res, 429, { error: "今日の上限です" });
        if (busy) return json(res, 409, { error: "処理中です" });
        busy = true;
        res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
        // クライアントが切断したら agy も止める(次の質問が「処理中」で詰まらないように)
        const ac = new AbortController();
        res.on("close", () => { if (!res.writableEnded) ac.abort(); });
        try {
          await askAgent(repo, String(text), (o) => res.write(JSON.stringify(o) + "\n"), ac.signal);
          res.end(JSON.stringify({ done: true }) + "\n");
        } catch (e: any) {
          const known = ["その操作は許可されていないので、答えられません", "回答が得られませんでした", "時間がかかりすぎたので中断しました"];
          const msg = ac.signal.aborted ? "中断しました" : known.includes(e?.message) ? e.message : "失敗しました";
          res.end(JSON.stringify({ error: msg }) + "\n");
        }
        finally { busy = false; }
        return;
      }
      json(res, 404, {});
    } catch {
      if (!res.headersSent) json(res, 500, { error: "内部エラー" });
    }
  }
).listen(PORT, LAN_IP, () => console.log(`listening on ${LAN_IP}:${PORT}`));
