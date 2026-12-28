// Tiny static server for the local test page (127.0.0.1 only). Unknown paths fall back to the
// mock page so SPA-style URLs like /c/<id> survive a reload, as on chatgpt.com.
const http = require('http');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
http.createServer((req, res) => {
  // Dev only: lets a chatgpt.com tab load the extension's own files for live debugging.
  const cors = { 'Access-Control-Allow-Origin': 'https://chatgpt.com', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': '*' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/tests/mock-chatgpt.html';
  let file = path.join(root, path.normalize(p));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(root, 'tests', 'mock-chatgpt.html');
  }
  res.writeHead(200, { ...cors, 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(8765, '127.0.0.1', () => console.log('serving on http://127.0.0.1:8765'));
