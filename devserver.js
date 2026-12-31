'use strict';
// Local development server: serves the app and the /api/* endpoints.
// Run with:  node devserver.js      (then open http://localhost:8080/splash.html)
// Keys are read from the git-ignored .env file (TOMTOM_KEY, GEMINI_KEY, ALLOW_ANON=1).

const http = require('http');
const fs = require('fs');
const path = require('path');
const { handle } = require('./server/api');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 8080;

function loadEnv() {
  const env = Object.assign({}, process.env);
  try {
    fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/).forEach((line) => {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && !(m[1] in env)) env[m[1]] = m[2];
    });
  } catch (e) { /* no .env is fine */ }
  return env;
}
const env = loadEnv();

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.bin': 'application/octet-stream', '.ico': 'image/x-icon', '.webp': 'image/webp'
};

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 20000) req.destroy(); });
    req.on('end', () => resolve(data));
    req.on('error', () => resolve(''));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname.startsWith('/api/')) {
    const name = url.pathname.split('/').filter(Boolean)[1];
    let body = null;
    if (req.method === 'POST') {
      try { body = JSON.parse(await readBody(req) || '{}'); } catch (e) { body = {}; }
    }
    const out = await handle({
      name, method: req.method, query: Object.fromEntries(url.searchParams), body,
      headers: req.headers, ip: req.socket.remoteAddress
    }, env);
    res.writeHead(out.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(out.body));
    return;
  }

  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/splash.html';
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT) || /(^|[\\/])\.(env|git)/.test(path.relative(ROOT, file))) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
});

server.listen(PORT, () => console.log('Safe Raahi dev server on http://localhost:' + PORT + '  (AI: ' + (env.GEMINI_KEY ? 'on' : 'off') + ', traffic routing: ' + (env.TOMTOM_KEY ? 'on' : 'off') + ')'));
