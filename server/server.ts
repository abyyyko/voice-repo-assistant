import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const ROOT = process.env.REPOS_DIR ?? "/home/voicebot/repos";
const TOKEN = process.env.TOKEN!;
if (!TOKEN || TOKEN.length < 16) throw new Error("TOKEN は16文字以上");
const PORT = Number(process.env.PORT ?? 8443);
const TIMEOUT_MS = 120_000;
const DAILY_LIMIT = 200;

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

// agy の deny ルールはワイルドカード不可（絶対パス完全一致のみ）なので、機密ファイルを列挙して渡す
function findSecrets(dir: string, inSecrets = false, depth = 0): string[] {
  if (depth > 8) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git" || e.name === "node_modules") continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...findSecrets(full, inSecrets || e.name === "secrets", depth + 1));
    else if (inSecrets || e.name === ".env" || e.name.startsWith(".env.")) out.push(full);
  }
  return out;
}

function askAgent(repo: string, prompt: string, onDelta: (t: string) => void): Promise<void> {
  const s = sessions.get(repo);
  const cwd = path.join(ROOT, repo);
  const args = [
    "-p", prompt + "\n\n（音声で読み上げます。日本語で3文以内、コードや記号なしで答えて）",
    "--output-format", "stream-json",
    "--mode", "plan",  // 読み取り専用（書き込み・コマンド実行は拒否される）
    "--settings", JSON.stringify({ permissions: { deny: findSecrets(cwd).map((f) => `read_file(${f})`) } }),
    ...(s ? ["--conversation", s.id] : []),
  ];
  return new Promise((resolve, reject) => {
    const p = spawn("agy", args, { cwd, env: { ...process.env } });
    const timer = setTimeout(() => p.kill("SIGKILL"), TIMEOUT_MS);
    let buf = "", err = "", ok = false;
    const handle = (line: string) => {
      let e: any;
      try { e = JSON.parse(line); } catch { return; }
      const d = e.step_update;
      if (e.event === "step_update" && d?.step_type === "agent_response" && d.text_delta) onDelta(d.text_delta);
      if (e.event === "result" && e.result?.status === "SUCCESS") {
        ok = true;
        sessions.set(repo, { id: e.result.conversation_id });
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
      if (code === 0 && ok) resolve(); else reject(new Error(err || "failed or timeout"));
    });
  });
}

const htmlUrl = new URL("./index.html", import.meta.url);  // リクエストごとに読み直す(再起動不要)
const json = (res: any, code: number, obj: unknown) => {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
};

https.createServer(
  { key: fs.readFileSync("key.pem"), cert: fs.readFileSync("cert.pem") },
  async (req, res) => {
    try {
      const ip = req.socket.remoteAddress ?? "";
      if (req.method === "GET" && req.url === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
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
        res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" });
        try {
          await askAgent(repo, String(text), (t) => res.write(JSON.stringify({ delta: t }) + "\n"));
          res.end(JSON.stringify({ done: true }) + "\n");
        } catch { res.end(JSON.stringify({ error: "失敗しました" }) + "\n"); }
        finally { busy = false; }
        return;
      }
      json(res, 404, {});
    } catch {
      if (!res.headersSent) json(res, 500, { error: "内部エラー" });
    }
  }
).listen(PORT, "0.0.0.0", () => console.log(`listening on ${PORT}`));
