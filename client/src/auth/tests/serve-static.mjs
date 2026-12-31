import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const root = process.env.CONTINUARY_AUTH_TEST_BUILD || "/home/ubuntu/continuary-auth-verification/frontend-static-build";
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://127.0.0.1:4318").pathname;
  if (pathname.startsWith("/api/") || pathname.startsWith("/__manus__")) {
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "blocked", message: "Test APIs must be mocked. No backend is connected." }));
    return;
  }
  const target = path.resolve(root, `.${pathname}`);
  if (!target.startsWith(`${path.resolve(root)}/`) && target !== path.resolve(root)) { res.writeHead(403); res.end(); return; }
  const file = fs.existsSync(target) && fs.statSync(target).isFile() ? target : path.join(root, "index.html");
  res.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
  fs.createReadStream(file).pipe(res);
});
server.listen(4318, "127.0.0.1", () => console.log("Auth tests: static compiled app only; APIs mocked; no database/server integrations."));
