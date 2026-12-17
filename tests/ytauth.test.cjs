// Test della sezione "Accesso YouTube Music": lettura intestazioni, cifratura del secret
// (verificata decifrando con la chiave privata di prova), salvataggio e verifica.
const { chromium } = require('playwright');
const path = require('path');
const BASE = process.env.BASE_URL || 'http://localhost:8765/';
global.self = global;
const nacl = require(path.join(__dirname, '..', 'vendor', 'tweetnacl', 'nacl-fast.min.js'));
require(path.join(__dirname, '..', 'vendor', 'blakejs', 'blake2b.js'));

const B64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const AUTH_ERR = 'Sessione YouTube Music non autenticata: YouTube risponde come utente non loggato.';

function unseal(sealed, kp) {
  const epk = sealed.subarray(0, 32);
  const nonceIn = new Uint8Array(64);
  nonceIn.set(epk, 0);
  nonceIn.set(kp.publicKey, 32);
  const nonce = self.blakejs.blake2b(nonceIn, null, 24);
  const plain = nacl.box.open(sealed.subarray(32), nonce, epk, kp.secretKey);
  return plain ? Buffer.from(plain).toString('utf8') : null;
}

const RAW_HEADERS = [
  'POST /youtubei/v1/browse?prettyPrint=false HTTP/2',
  ':authority: music.youtube.com',
  'accept: */*',
  'accept-encoding: gzip, deflate, br, zstd',
  'authorization: SAPISIDHASH 123_abc',
  'content-length: 2400',
  'cookie: YSC=x; __Secure-3PAPISID=abc/def; SAPISID=abc/def; SID=zzz',
  'sec-ch-ua: "Chromium";v="131"',
  'user-agent: Mozilla/5.0 Chrome/131',
  'x-goog-authuser: 0',
  'x-origin: https://music.youtube.com',
].join('\n');

const CHROME_ALT = ['accept', '*/*', 'cookie', 'SAPISID=q; __Secure-3PAPISID=q', 'x-goog-authuser', '1'].join('\n');

async function setup(b, opts = {}) {
  const kp = nacl.box.keyPair();
  const files = {
    'data/config.json': { playlists: [{ id: 'mix', name: 'mix', csv_file: 'mix.csv', ytmusic_id: 'PLXEvcLpwEwl0', sync_deletions: true, enabled: true }] },
    'data/review_queue.json': { items: [] },
    'data/status.json': { last_run: '2026-12-17T09:14:00Z', state: 'error', summary: {}, errors: [AUTH_ERR] },
    'data/yt_playlists.json': { updated_at: '2026-12-16T17:20:06Z', playlists: [{ id: 'PLXEvcLpwEwl0', title: 'mix' }], error: AUTH_ERR },
  };
  const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
  p.log = [];
  p.on('pageerror', (e) => p.log.push(e.message));
  p.secretPuts = [];
  p.runs = [];
  await p.route(/googleusercontent|ytimg|gstatic/, (r) => r.fulfill({ status: 404, body: '' }));
  await p.route('https://api.github.com/**', (r) => {
    const req = r.request();
    const url = new URL(req.url());
    const pth = url.pathname.replace('/repos/RikicraftYT/Sync-My-Playlist-Data', '');
    if (pth === '') return r.fulfill({ json: { default_branch: 'main', permissions: { push: true } } });
    if (pth === '/actions/secrets/public-key') {
      if (opts.noSecretsPermission) return r.fulfill({ status: 403, json: { message: 'Resource not accessible by personal access token' } });
      return r.fulfill({ json: { key_id: 'kid-1', key: Buffer.from(kp.publicKey).toString('base64') } });
    }
    if (pth === '/actions/secrets/YTMUSIC_HEADERS_JSON' && req.method() === 'PUT') {
      p.secretPuts.push(JSON.parse(req.postData()));
      return r.fulfill({ status: 204, body: '' });
    }
    if (pth.endsWith('/dispatches')) {
      p.runs.unshift({ id: 900 + p.runs.length, status: 'queued', display_title: 'Aggiorna elenco YouTube Music', polls: 0 });
      return r.fulfill({ status: 204, body: '' });
    }
    if (pth.includes('/workflows/sync.yml/runs')) return r.fulfill({ json: { workflow_runs: p.runs } });
    const run = pth.match(/^\/actions\/runs\/(\d+)$/);
    if (run) {
      const rr = p.runs.find((x) => String(x.id) === run[1]);
      rr.polls += 1;
      if (rr.polls >= 1) {
        rr.status = 'completed';
        rr.conclusion = opts.verifyFails ? 'failure' : 'success';
        files['data/yt_playlists.json'] = opts.verifyFails
          ? { ...files['data/yt_playlists.json'], error: AUTH_ERR }
          : { updated_at: new Date().toISOString(), error: null, playlists: [{ id: 'PLXEvcLpwEwl0', title: 'mix' }, { id: 'PLother0123456789', title: 'altra' }] };
      }
      return r.fulfill({ json: rr });
    }
    const m = pth.match(/^\/contents\/(.+)$/);
    if (m) {
      const f = files[decodeURIComponent(m[1])];
      return f ? r.fulfill({ json: { sha: 's', content: B64(f) } }) : r.fulfill({ status: 404, json: {} });
    }
    return r.fulfill({ json: {} });
  });
  await p.goto(BASE);
  await p.evaluate(() => localStorage.setItem('smp_gh_pat', 'x'));
  await p.reload();
  await p.waitForTimeout(1200);
  return { p, kp };
}

(async () => {
  const b = await chromium.launch();
  const out = [];
  const ok = (n, c) => out.push(`${c ? 'PASS' : 'FAIL'} ${n}`);

  let { p, kp } = await setup(b);
  ok('expired access opens section with badge', (await p.getAttribute('#ytauth-details', 'open')) !== null && (await p.textContent('#ytauth-badge')) === 'Scaduto');

  await p.fill('#ytauth-input', 'accept: */*\nuser-agent: x');
  await p.click('#ytauth-save-btn');
  await p.waitForTimeout(200);
  ok('missing cookie rejected', (await p.textContent('#ytauth-error')).includes('mancano cookie') && p.secretPuts.length === 0);

  await p.fill('#ytauth-input', RAW_HEADERS);
  await p.click('#ytauth-save-btn');
  await p.waitForFunction(() => document.querySelector('#ytauth-info').textContent.includes('verificato'), null, { timeout: 60000 });
  const put = p.secretPuts[0];
  const plain = put && unseal(new Uint8Array(Buffer.from(put.encrypted_value, 'base64')), kp);
  const saved = plain ? JSON.parse(plain) : {};
  ok('secret encrypted with repo key and decryptable', put && put.key_id === 'kid-1' && saved.cookie && saved['x-goog-authuser'] === '0');
  ok('headers normalized like ytmusicapi', !('sec-ch-ua' in saved) && !('content-length' in saved) && !(':authority' in saved)
    && saved['user-agent'].includes('Firefox/88') && saved.origin === 'https://music.youtube.com' && saved['x-origin'] === 'https://music.youtube.com');
  ok('textarea cleared after save', (await p.inputValue('#ytauth-input')) === '');
  ok('verification ok -> badge Attivo', (await p.textContent('#ytauth-badge')) === 'Attivo');
  ok('old auth error hidden in status card', !(await p.textContent('#status-errors')).includes('non autenticata'));
  ok('playlists refreshed', (await p.locator('#yt-playlist-select option[value="PLother0123456789"]').count()) === 1);

  // formato Chrome a righe alternate
  await p.fill('#ytauth-input', CHROME_ALT);
  await p.click('#ytauth-save-btn');
  await p.waitForFunction(() => document.querySelector('#ytauth-info').textContent.includes('verificato') && !document.querySelector('#ytauth-save-btn').disabled, null, { timeout: 60000 });
  const alt = JSON.parse(unseal(new Uint8Array(Buffer.from(p.secretPuts[1].encrypted_value, 'base64')), kp));
  ok('chrome alternate-line format parsed', alt['x-goog-authuser'] === '1' && alt.cookie.includes('SAPISID=q'));
  ok('no page errors ' + p.log.join('|'), p.log.length === 0);
  await p.close();

  ({ p } = await setup(b, { noSecretsPermission: true }));
  await p.fill('#ytauth-input', RAW_HEADERS);
  await p.click('#ytauth-save-btn');
  await p.waitForTimeout(500);
  ok('missing Secrets permission explained', (await p.textContent('#ytauth-error')).includes('permesso "Secrets"'));
  await p.close();

  ({ p } = await setup(b, { verifyFails: true }));
  await p.fill('#ytauth-input', RAW_HEADERS);
  await p.click('#ytauth-save-btn');
  await p.waitForFunction(() => !document.querySelector('#ytauth-save-btn').disabled, null, { timeout: 60000 });
  ok('failed verification reported', (await p.textContent('#ytauth-error')).includes('non accetta') && (await p.textContent('#ytauth-badge')) === 'Scaduto');

  console.log(out.join('\n'));
  await b.close();
  if (out.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
