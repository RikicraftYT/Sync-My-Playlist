const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://localhost:8765/';
const B64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64');
const XSS = '<img src=x onerror="window.__pwned=1">';
function makeRepo() {
  return {
    files: {
      'data/config.json': { version: 1, match_threshold: 85, playlists: [
        { id: 'mix', name: 'mix', csv_file: 'mix.csv', ytmusic_id: 'PLexisting12345', sync_deletions: true, enabled: true } ] },
      'data/review_queue.json': { version: 1, items: [ { track_key: 'k1', title: XSS, artists: ['A'], duration_seconds: 185.6,
        candidates: [ { title: 'Cand', score: 80, videoId: 'abcdefghijk', url: 'javascript:window.__pwned=2', artists: ['A'] } ] } ] },
      'data/status.json': { last_run: '2026-12-01T10:00:00Z', state: 'ok', summary: { tracks_added: 3 }, errors: ['<b>err</b>'] },
      'data/yt_playlists.json': { updated_at: new Date().toISOString(), playlists: [ { id: 'PLexisting12345', title: 'Mix YT' } ] },
      'data/mappings.json': '__BIG__',
    },
    shas: {}, puts: [], dispatches: [], conflictOnce: true, runs: [], failAll: false,
  };
}
async function setup(page, repo) {
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request(); const url = new URL(req.url()); const m = req.method();
    const p = url.pathname.replace('/repos/RikicraftYT/Sync-My-Playlist-Data', '');
    const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: body == null ? '' : JSON.stringify(body) });
    if (repo.failAll) return route.abort();
    if (p === '' ) return json(200, { default_branch: 'main', permissions: { push: true } });
    if (p === '/actions/workflows/sync.yml') return json(200, { id: 1 });
    if (p.endsWith('/dispatches')) { const b = JSON.parse(req.postData()); repo.dispatches.push(b);
      repo.runs.unshift({ id: 100 + repo.runs.length, status: 'queued', created_at: new Date().toISOString(), html_url: 'https://github.com/x/y/actions/runs/1', polls: 0 }); return json(204, null); }
    if (p.startsWith('/actions/workflows/sync.yml/runs')) return json(200, { workflow_runs: repo.runs });
    let mm = p.match(/^\/actions\/runs\/(\d+)$/);
    if (mm) { const r = repo.runs.find(x => x.id == mm[1]); r.polls++; if (r.polls >= 2) { r.status = 'completed'; r.conclusion = 'success';
        repo.files['data/yt_playlists.json'].playlists.push({ id: 'PLnewone987654', title: 'Nuova YT' }); } return json(200, r); }
    mm = p.match(/^\/git\/blobs\/(.+)$/);
    if (mm) { repo.blobHits = (repo.blobHits || 0) + 1; return json(200, { content: B64({ version: 1, tracks: {} }) }); }
    mm = p.match(/^\/contents\/(.+)$/);
    if (mm) { const path = decodeURIComponent(mm[1]);
      if (m === 'GET') { const f = repo.files[path]; if (f === undefined) return json(404, { message: 'Not Found' });
        const sha = repo.shas[path] || 'sha0';
        if (f === '__BIG__') return json(200, { sha, content: '', encoding: 'none', size: 2e6 });
        return json(200, { sha, content: B64(f), encoding: 'base64' }); }
      if (m === 'PUT') { const b = JSON.parse(req.postData());
        if (path === 'data/config.json' && repo.conflictOnce) { repo.conflictOnce = false; repo.shas[path] = 'sha1'; return json(409, { message: 'sha does not match' }); }
        if (repo.files[path] !== undefined && b.sha !== (repo.shas[path] || 'sha0')) return json(409, { message: 'mismatch' });
        const text = Buffer.from(b.content, 'base64').toString(); repo.files[path] = path.endsWith('.json') && repo.files[path] !== '__BIG__' ? JSON.parse(text) : text;
        if (path === 'data/mappings.json') repo.files[path] = JSON.parse(text);
        repo.shas[path] = 'sha' + Math.random(); repo.puts.push({ path, branch: b.branch, message: b.message }); return json(200, {}); }
      if (m === 'DELETE') { repo.deleted = (repo.deleted || []).concat(path); delete repo.files[path]; return json(200, {}); } }
    return json(404, { message: 'unmocked ' + p });
  });
}
(async () => {
  const browser = await chromium.launch(); const results = [];
  const ok = (name, cond) => results.push(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  const page = await browser.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', d => { page.__dialogs = (page.__dialogs || 0) + 1; d.accept(); });
  const repo = makeRepo(); await setup(page, repo);
  await page.goto(BASE);
  ok('dry-run checkbox gone', await page.locator('#dry-run-check').count() === 0);
  await page.fill('#pat-input', 'github_pat_test'); await page.click('#auth-submit-btn');
  await page.waitForSelector('#dashboard:not([hidden])'); await page.waitForTimeout(500);
  ok('blob fallback for >1MB not needed on load (mappings not loaded)', !repo.blobHits);
  ok('review title shown as text', (await page.textContent('#review-list')).includes('<img'));
  ok('javascript: candidate link not rendered', await page.locator('#review-list a').count() === 0);
  ok('status error as text', (await page.textContent('#status-errors')).includes('<b>err</b>'));
  ok('duration rounded', (await page.textContent('#review-list')).includes('3:06'));
  // ignore track -> toast with title (XSS) + mappings via blob
  await page.click('text=Ignora brano'); await page.waitForTimeout(500);
  ok('no XSS executed', !(await page.evaluate(() => window.__pwned)));
  ok('mappings saved via blob read', repo.blobHits === 1 && repo.files['data/mappings.json'].tracks.k1.status === 'ignored');
  ok('review queue emptied', repo.files['data/review_queue.json'].items.length === 0);
  // name typed manually preserved through reload
  await page.setInputFiles('#csv-file-input', { name: 'mix.csv', mimeType: 'text/csv', buffer: Buffer.from('"Track URI","Track Name"\n"u1","Song, with ""comma""\nand newline"\n"u2","B"\n') });
  await page.waitForTimeout(200);
  ok('CSV count handles quoted newline', (await page.textContent('#csv-preview-info')).startsWith('2 brani'));
  ok('name autofilled from file', await page.inputValue('#playlist-name-input') === 'mix');
  ok('hint warns existing playlist reused', (await page.textContent('#playlist-name-hint')).includes('già la playlist configurata'));
  await page.click('#refresh-btn'); await page.waitForTimeout(400);
  await page.fill('#playlist-name-input', 'mio nome'); await page.click('#refresh-btn'); await page.waitForTimeout(400);
  ok('typed name kept after refresh', await page.inputValue('#playlist-name-input') === 'mio nome');
  // re-upload as "mix" with __new__: keep ytmusic_id, retry on 409
  await page.fill('#playlist-name-input', 'mix'); await page.click('#upload-submit-btn'); await page.waitForTimeout(1500);
  const cfg = repo.files['data/config.json'];
  ok('no duplicate: ytmusic_id preserved', cfg.playlists.length === 1 && cfg.playlists[0].ytmusic_id === 'PLexisting12345');
  ok('409 retried', repo.conflictOnce === false && repo.puts.some(p => p.path === 'data/config.json'));
  const d = repo.dispatches.at(-1); ok('dispatch dry_run false, playlist mix', d.inputs.dry_run === false && d.inputs.playlist === 'mix' && d.ref === 'main');
  ok('upload toast has link, no html injection', await page.locator('#toast-message a[href*="github.com"]').count() === 1);
  // slug collision with different yt destination -> mix-2
  await page.setInputFiles('#csv-file-input', { name: 'mix.csv', mimeType: 'text/csv', buffer: Buffer.from('Track Name\nA\n') });
  await page.selectOption('#yt-playlist-select', '__manual__'); await page.fill('#yt-playlist-id-input', 'https://music.youtube.com/playlist?list=PLother0123456789abcdefghijklmnop');
  await page.fill('#playlist-name-input', 'Mix!');
  page.__dialogs = 0; await page.click('#upload-submit-btn'); await page.waitForTimeout(1200);
  ok('deletions confirm shown for existing YT playlist', page.__dialogs === 1);
  const ids = repo.files['data/config.json'].playlists.map(p => p.id + ':' + p.ytmusic_id);
  ok('slug collision -> new id mix-2 ' + ids, ids.includes('mix-2:PLother0123456789abcdefghijklmnop') && ids.includes('mix:PLexisting12345'));
  // invalid manual video id
  repo.files['data/review_queue.json'].items = [{ track_key: 'k2', title: 'T2', candidates: [] }];
  await page.click('#refresh-btn'); await page.waitForTimeout(400);
  await page.fill('.manual-map-row input', 'https://music.youtube.com/playlist?list=PLx'); await page.click('text=Usa questo link'); await page.waitForTimeout(200);
  ok('invalid video id rejected', await page.locator('.field-error:not([hidden])').count() === 1);
  await page.fill('.manual-map-row input', 'https://youtu.be/dQw4w9WgXcQ?si=1'); await page.click('text=Usa questo link'); await page.waitForTimeout(600);
  ok('youtu.be id parsed', repo.files['data/mappings.json'].tracks.k2.ytmusic_video_id === 'dQw4w9WgXcQ');
  // toggle enabled + remove with confirm
  await page.click('button[aria-label="Disattiva mix-2"], button[aria-label="Disattiva Mix!"]'); await page.waitForTimeout(600);
  ok('toggle disabled', repo.files['data/config.json'].playlists.find(p => p.id === 'mix-2').enabled === false);
  page.__dialogs = 0; await page.click('button[aria-label^="Rimuovi Mix!"]'); await page.waitForTimeout(600);
  ok('remove asks confirm and removes', page.__dialogs === 1 && !repo.files['data/config.json'].playlists.some(p => p.id === 'mix-2'));
  ok('orphan CSV deleted, shared one kept', (repo.deleted || []).includes('data/csv/mix-2.csv') && repo.files['data/csv/mix.csv'] !== undefined);
  // YT refresh manual
  const before = repo.dispatches.length;
  await page.click('#yt-refresh-btn'); await page.waitForFunction(() => document.querySelector('#yt-refresh-hint').textContent.includes('aggiornato'), null, { timeout: 40000 });
  ok('yt refresh dispatched once & list updated', repo.dispatches.length === before + 1 && repo.dispatches.at(-1).inputs.refresh_yt_only === true && (await page.locator('#yt-playlist-select option[value="PLnewone987654"]').count()) === 1);
  // Reload page: no auto dispatch; network failure keeps PAT
  const n = repo.dispatches.length; await page.reload(); await page.waitForTimeout(1500);
  ok('no auto dispatch on load', repo.dispatches.length === n);
  repo.failAll = true; await page.reload(); await page.waitForTimeout(1500);
  ok('network error keeps PAT and shows error toast', await page.evaluate(() => !!localStorage.getItem('smp_gh_pat')) && await page.locator('.toast-error:not([hidden])').count() === 1);
  repo.failAll = false;
  await page.click('#logout-btn');
  ok('logout clears lists', (await page.textContent('#review-list')).includes('Nessun brano') && !(await page.evaluate(() => localStorage.getItem('smp_gh_pat'))));
  ok('no CSP/console errors: ' + errors.filter(e => !/Failed to load resource|ERR_FAILED/.test(e)).join(' | '), errors.filter(e => !/Failed to load resource|ERR_FAILED|Impossibile/.test(e)).length === 0);
  console.log(results.join('\n')); await browser.close();
  if (results.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
})().catch(e => { console.error(e); process.exit(1); });
