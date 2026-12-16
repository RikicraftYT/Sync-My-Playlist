const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://localhost:8765/';
const B64 = o => Buffer.from(JSON.stringify(o)).toString('base64');
const cover = c => `<svg xmlns="http://www.w3.org/2000/svg" width="226" height="226"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c[0]}"/><stop offset="1" stop-color="${c[1]}"/></linearGradient></defs><rect width="226" height="226" fill="url(#g)"/><circle cx="113" cy="113" r="50" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="10"/></svg>`;
function files(ytError) { return {
  'data/config.json': { playlists: [
    { id: 'mix', name: 'mix', csv_file: 'mix.csv', ytmusic_id: 'PLXEvcLpwEwl0', sync_deletions: true, enabled: true },
    { id: 'tech-house-2026', name: 'TECH HOUSE 2026 🟣', csv_file: 'tech-house-2026.csv', ytmusic_id: 'PLtechhouse0123456789abcdefghijk', sync_deletions: true, enabled: true },
    { id: 'artie-5ive', name: 'Artie 5ive', csv_file: 'artie-5ive.csv', ytmusic_id: 'PLartie0123456789abcdefghijklmno', sync_deletions: true, enabled: false } ] },
  'data/review_queue.json': { items: [] },
  'data/status.json': { last_run: '2026-12-16T16:05:10Z', state: 'error', summary: { playlists_synced: 1, tracks_added: 9, tracks_removed: 0 }, errors: ['[tech-house-2026] Rimozione bloccata: si dovrebbero togliere 12 brani su 20 (60%, limite 30%). Controlla che il CSV sia quello giusto.'] },
  'data/yt_playlists.json': ytError ? { updated_at: '2026-12-16T17:04:41Z', playlists: [], error: 'Sessione YouTube Music non autenticata: YouTube risponde come utente non loggato. Gli header salvati nel secret YTMUSIC_HEADERS_JSON sono scaduti o non validi: rigenerali con scripts/setup_ytmusic.py e aggiorna il secret.' } :
    { updated_at: new Date().toISOString(), error: null, playlists: [
      { id: 'PLmixreal0123456789abcdefghijklm', title: 'mix', thumbnail: 'https://lh3.googleusercontent.com/c1', count: '42' },
      { id: 'PLtechhouse0123456789abcdefghijk', title: 'TECH HOUSE 2026 🟣', thumbnail: 'https://lh3.googleusercontent.com/c2', count: '87' },
      { id: 'PLartie0123456789abcdefghijklmno', title: 'Artie 5ive', thumbnail: 'https://i.ytimg.com/vi/x/c3', count: '31' } ] } }; }
async function mk(b, ytError, log) {
  const f = files(ytError);
  const p = await b.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  p.dialogs = []; p.answer = true;
  p.on('dialog', (d) => { p.dialogs.push(d.message()); p.answer ? d.accept() : d.dismiss(); });
  p.on('pageerror', e => log.push('pageerror ' + e.message)); p.on('console', m => m.type() === 'error' && log.push(m.text()));
  await p.route(/googleusercontent\.com|ytimg\.com/, r => { const u = r.request().url(); const c = u.endsWith('c1') ? ['#ff8a00', '#e52e71'] : u.endsWith('c2') ? ['#7b2ff7', '#2193b0'] : ['#11998e', '#38ef7d'];
    r.fulfill({ contentType: 'image/svg+xml', body: cover(c) }); });
  p.puts = []; p.dispatches = [];
  await p.route('https://api.github.com/**', r => { const req = r.request(); const path = new URL(req.url()).pathname.replace('/repos/RikicraftYT/Sync-My-Playlist-Data', '');
    if (path === '') return r.fulfill({ json: { default_branch: 'main', permissions: { push: true } } });
    const m = path.match(/contents\/(.+)/);
    if (m && req.method() === 'PUT') { const body = JSON.parse(req.postData()); f[decodeURIComponent(m[1])] = JSON.parse(Buffer.from(body.content, 'base64').toString()); p.puts.push(decodeURIComponent(m[1])); return r.fulfill({ json: {} }); }
    if (m) { const d = f[decodeURIComponent(m[1])]; return d ? r.fulfill({ json: { sha: 's', content: B64(d) } }) : r.fulfill({ status: 404, json: {} }); }
    if (path.endsWith('/dispatches')) { p.dispatches.push(1); return r.fulfill({ status: 204, body: '' }); }
    if (path.includes('/runs')) return r.fulfill({ json: { workflow_runs: [
      { id: 2, status: 'in_progress', display_title: 'Aggiorna elenco YouTube Music', html_url: 'https://github.com/a/b/actions/runs/2' },
      { id: 1, status: 'completed', conclusion: 'success', display_title: 'Sincronizza tutto', html_url: 'https://github.com/a/b/actions/runs/1' }] } });
    return r.fulfill({ json: {} }); });
  p.f = f; return p;
}
(async () => {
  const b = await chromium.launch(); const log = []; const out = [];
  const ok = (n, c) => out.push((c ? 'PASS ' : 'FAIL ') + n);
  let p = await mk(b, false, log);
  await p.goto(BASE); await p.evaluate(() => { localStorage.setItem('smp_gh_pat', 'x'); localStorage.removeItem('smp_yt_auto_refresh_ts'); }); await p.reload(); await p.waitForTimeout(1200);
  ok('counter = 3 configured', await p.textContent('#stat-playlists') === '3');
  ok('sub = 2 attive', await p.textContent('#stat-playlists-sub') === '2 attive');
  ok('no CSV chip', !(await p.$$eval('#configured-playlists .chip-key', (ks) => ks.map((k) => k.textContent))).includes('CSV'));
  ok('covers loaded (2 matched)', await p.locator('.pl-cover').count() === 2);
  ok('mix flagged not found', (await p.locator('.chip-warn').count()) === 1);
  ok('fresh list -> no auto dispatch', p.dispatches.length === 0);
  ok('dropdown has 3 playlists', await p.locator('#yt-playlist-select option').count() === 5);
  ok('refresh run not shown as last sync', (await p.textContent('#action-run-info')).includes('completato') && (await p.textContent('#status-badge')) !== 'In corso');
  ok('blocked removal warning + button', await p.locator('button[aria-label^="Consenti la rimozione bloccata per TECH HOUSE"]').count() === 1 && (await p.textContent('#configured-playlists')).includes('Rimozione bloccata'));
  // collegamento: annullando non cambia nulla
  p.answer = false;
  await p.locator('select[aria-label="Playlist YouTube Music collegata a mix"]').selectOption('PLmixreal0123456789abcdefghijklm'); await p.waitForTimeout(400);
  ok('link asks confirm, cancel keeps config', p.dialogs.length === 1 && p.dialogs[0].includes('RIMOSSI') && p.f['data/config.json'].playlists[0].ytmusic_id === 'PLXEvcLpwEwl0');
  p.answer = true;
  await p.locator('select[aria-label="Playlist YouTube Music collegata a mix"]').selectOption('PLmixreal0123456789abcdefghijklm'); await p.waitForTimeout(800);
  await p.click('button[aria-label^="Consenti la rimozione bloccata per TECH HOUSE"]'); await p.waitForTimeout(800);
  const until = Date.parse(p.f['data/config.json'].playlists[1].allow_mass_removal_until || '');
  ok('allow removal sets 2h window and dispatches', until > Date.now() + 100 * 60 * 1000 && until < Date.now() + 130 * 60 * 1000 && p.dispatches.length === 1);
  ok('link select updates config', p.f['data/config.json'].playlists[0].ytmusic_id === 'PLmixreal0123456789abcdefghijklm' && await p.locator('.pl-cover').count() === 3);
  p = await mk(b, true, log);
  await p.goto(BASE); await p.evaluate(() => { localStorage.setItem('smp_gh_pat', 'x'); localStorage.removeItem('smp_yt_auto_refresh_ts'); }); await p.reload(); await p.waitForTimeout(1200);
  ok('auth error shown under select', (await p.textContent('#yt-refresh-hint')).includes('non autenticata') && await p.locator('.hint-error').count() === 1);
  ok('error -> no auto dispatch', p.dispatches.length === 0);
  ok('no covers, neutral initials', await p.locator('.pl-cover').count() === 0 && await p.locator('.pl-avatar').count() === 3);
  // empty list, no error -> auto refresh dispatched once
  const p3 = await mk(b, false, log); p3.f['data/yt_playlists.json'] = { updated_at: null, playlists: [] };
  await p3.goto(BASE); await p3.evaluate(() => { localStorage.setItem('smp_gh_pat', 'x'); localStorage.removeItem('smp_yt_auto_refresh_ts'); }); await p3.reload(); await p3.waitForTimeout(1500);
  ok('empty list -> auto refresh dispatched', p3.dispatches.length === 1);
  await p3.reload(); await p3.waitForTimeout(1200);
  ok('throttled on reload', p3.dispatches.length === 1);
  ok('no console errors ' + log.join('|'), log.filter(l => !/Failed to load resource/.test(l)).length === 0);
  console.log(out.join('\n')); await b.close();
  if (out.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
})();
