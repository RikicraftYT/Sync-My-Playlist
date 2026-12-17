// Avvia un piccolo server statico sulla cartella della web app ed esegue i test del browser.
// Uso: npm test   (richiede Playwright con Chromium)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

function runTest(name, base) {
  return new Promise((resolve) => {
    console.log(`\n== ${name}`);
    const child = spawn(process.execPath, [path.join(__dirname, name)], {
      env: { ...process.env, BASE_URL: base },
      stdio: 'inherit',
    });
    const timer = setTimeout(() => child.kill(), 5 * 60 * 1000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

server.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${server.address().port}/`;
  let failed = false;
  for (const name of ['core.test.cjs', 'youtube.test.cjs', 'ytauth.test.cjs']) {
    if (!(await runTest(name, base))) failed = true;
  }
  server.close();
  process.exit(failed ? 1 : 0);
});
