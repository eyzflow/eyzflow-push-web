// Serves example/ at http://localhost:8080 with the built files from dist/ at the root, the way a site would serve
// eyzflow-push-sw.js. localhost counts as a secure context, so push works without https.
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";

const port = Number(process.env.PORT ?? 8080);
const types = { ".html": "text/html", ".js": "text/javascript", ".map": "application/json", ".css": "text/css" };
const roots = [resolve("example"), resolve("dist")];

createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)).replace(/^([/\\])+/, "");
  for (const root of roots) {
    const file = join(root, path || "index.html");
    if (file.startsWith(root) && existsSync(file) && statSync(file).isFile()) {
      res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
      res.end(readFileSync(file));
      return;
    }
  }
  res.writeHead(404).end("Not found");
}).listen(port, () => console.log(`Example on http://localhost:${port}/`));
