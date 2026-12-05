import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, sampleReport } from "./src/exitcheck.js";

// Minimal .env loader (values are never printed).
if (existsSync(new URL("./.env", import.meta.url))) {
  for (const line of readFileSync(new URL("./.env", import.meta.url), "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
}

const root = fileURLToPath(new URL("./public/", import.meta.url));
const client = createClient();
const cache = new Map();
const CACHE_MS = 60_000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function sendJson(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) throw new Error("Request too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

export async function handler(req, res) {
    try {
      const url = new URL(req.url, "http://localhost");

      if (url.pathname === "/api/health") {
        return sendJson(res, 200, { ok: true, mode: client.mode });
      }
      if (url.pathname === "/api/sample") {
        return sendJson(res, 200, sampleReport());
      }
      if (url.pathname === "/api/check" && req.method === "POST") {
        const { wallet } = await readJsonBody(req);
        const key = String(wallet ?? "").trim();
        const cached = cache.get(key);
        if (cached && Date.now() - cached.at < CACHE_MS) return sendJson(res, 200, cached.report);
        const report = await client.checkWallet(key);
        cache.set(key, { at: Date.now(), report });
        return sendJson(res, 200, report);
      }
      const tokenMatch = url.pathname.match(/^\/api\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})\/info$/);
      if (tokenMatch) {
        return sendJson(res, 200, await client.tokenInfo(tokenMatch[1]));
      }
      if (url.pathname.startsWith("/api/")) return sendJson(res, 404, { error: "Not found." });

      const requested = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const filePath = normalize(join(root, requested));
      if (!filePath.startsWith(root)) return sendJson(res, 403, { error: "Forbidden." });
      const body = await readFile(filePath);
      res.writeHead(200, {
        "content-type": MIME[extname(filePath)] ?? "application/octet-stream",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      res.end(body);
    } catch (error) {
      const status = error?.code === "ENOENT" ? 404 : 400;
      sendJson(res, status, { error: error?.message ?? "Something went wrong." });
    }
}

export function createAppServer() {
  return createServer(handler);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 4173);
  createAppServer().listen(port, () => {
    console.log(`ExitCheck running at http://localhost:${port} (${client.mode})`);
  });
}
