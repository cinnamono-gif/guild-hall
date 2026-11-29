// MetaMask does not work on file:// pages, so serve the frontend on http://127.0.0.1:5500
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "frontend");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
http
  .createServer((req, res) => {
    const name = path.basename(new URL(req.url, "http://x").pathname) || "index.html";
    fs.readFile(path.join(root, name), (error, body) => {
      if (error) return res.writeHead(404).end("Not found");
      res.writeHead(200, { "Content-Type": (types[path.extname(name)] || "application/octet-stream") + "; charset=utf-8", "Cache-Control": "no-store" });
      res.end(body);
    });
  })
  .listen(5500, "127.0.0.1", () => console.log("Guild Hall on http://127.0.0.1:5500"));
