'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const STORAGE_KEYS = {
    pat: 'smp_gh_pat',
    owner: 'smp_gh_owner',
    repo: 'smp_gh_repo',
    branch: 'smp_gh_branch',
    lastYtAutoRefresh: 'smp_yt_auto_refresh_ts',
  };
  // Chiave usata dalla vecchia versione per l'aggiornamento automatico: non serve più.
  localStorage.removeItem('smp_last_yt_refresh_ts');

  const WORKFLOW_FILE = 'sync.yml';
  const MAX_WRITE_ATTEMPTS = 3;
  const POLL_INTERVAL_MS = 5000;
  const RUN_APPEAR_TIMEOUT_MS = 90 * 1000;
  const RUN_COMPLETE_TIMEOUT_MS = 6 * 60 * 1000;
  const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const YT_PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{12,}$/;
  const COVER_HOST_SUFFIXES = ['.googleusercontent.com', '.ytimg.com', '.ggpht.com'];
  // Ogni sincronizzazione (anche quella giornaliera) aggiorna l'elenco: l'aggiornamento
  // automatico dalla pagina serve solo se l'elenco manca o è più vecchio di un giorno e mezzo.
  const YT_LIST_MAX_AGE_MS = 36 * 60 * 60 * 1000;
  const YT_REFRESH_RUN_TITLE = 'Aggiorna elenco YouTube Music';
  const MASS_REMOVAL_WINDOW_MS = 2 * 60 * 60 * 1000;
  const YTMUSIC_SECRET_NAME = 'YTMUSIC_HEADERS_JSON';
  // Valori che ytmusicapi aggiunge sempre (stessi di ytmusicapi.setup / scripts/setup_ytmusic.py).
  const YTMUSIC_INIT_HEADERS = {
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:88.0) Gecko/20100101 Firefox/88.0',
    accept: '*/*',
    'accept-encoding': 'gzip, deflate',
    'content-type': 'application/json',
    'content-encoding': 'gzip',
    origin: 'https://music.youtube.com',
  };
  const YT_AUTO_REFRESH_THROTTLE_MS = 10 * 60 * 1000;

  const defaultConfig = () => ({ version: 1, match_threshold: 85, playlists: [] });
  const defaultMappings = () => ({ version: 1, tracks: {} });
  const defaultReview = () => ({ version: 1, items: [] });
  const defaultStatus = () => ({ last_run: null, state: 'idle', summary: {}, errors: [] });
  const defaultYtPlaylists = () => ({ updated_at: null, playlists: [] });

  const authSection = document.getElementById('auth-section');
  const authForm = document.getElementById('auth-form');
  const patInput = document.getElementById('pat-input');
  const ownerInput = document.getElementById('owner-input');
  const repoInput = document.getElementById('repo-input');
  const authError = document.getElementById('auth-error');
  const authSubmitBtn = document.getElementById('auth-submit-btn');
  const logoutBtn = document.getElementById('logout-btn');

  const dashboard = document.getElementById('dashboard');
  const toastBanner = document.getElementById('toast-banner');
  const toastMessage = document.getElementById('toast-message');
  const toastCloseBtn = document.getElementById('toast-close-btn');

  const statusBadge = document.getElementById('status-badge');
  const statLastRun = document.getElementById('stat-last-run');
  const statPlaylists = document.getElementById('stat-playlists');
  const statPlaylistsSub = document.getElementById('stat-playlists-sub');
  const statAdded = document.getElementById('stat-added');
  const statRemoved = document.getElementById('stat-removed');
  const statReview = document.getElementById('stat-review');
  const actionRunInfo = document.getElementById('action-run-info');
  const statusErrors = document.getElementById('status-errors');
  const refreshBtn = document.getElementById('refresh-btn');
  const syncAllBtn = document.getElementById('sync-all-btn');

  const uploadForm = document.getElementById('upload-form');
  const dropzone = document.getElementById('dropzone');
  const csvFileInput = document.getElementById('csv-file-input');
  const dropzoneLabel = document.getElementById('dropzone-label');
  const csvPreviewInfo = document.getElementById('csv-preview-info');
  const playlistNameInput = document.getElementById('playlist-name-input');
  const playlistNameHint = document.getElementById('playlist-name-hint');
  const ytPlaylistSelect = document.getElementById('yt-playlist-select');
  const ytRefreshBtn = document.getElementById('yt-refresh-btn');
  const ytRefreshHint = document.getElementById('yt-refresh-hint');
  const manualYtWrapper = document.getElementById('manual-yt-id-wrapper');
  const ytPlaylistIdInput = document.getElementById('yt-playlist-id-input');
  const syncDeletionsCheck = document.getElementById('sync-deletions-check');
  const uploadError = document.getElementById('upload-error');
  const uploadSubmitBtn = document.getElementById('upload-submit-btn');

  const ytAuthDetails = document.getElementById('ytauth-details');
  const ytAuthBadge = document.getElementById('ytauth-badge');
  const ytAuthInput = document.getElementById('ytauth-input');
  const ytAuthError = document.getElementById('ytauth-error');
  const ytAuthInfo = document.getElementById('ytauth-info');
  const ytAuthSaveBtn = document.getElementById('ytauth-save-btn');

  const configuredPlaylistsEl = document.getElementById('configured-playlists');
  const reviewCountBadge = document.getElementById('review-count-badge');
  const reviewListEl = document.getElementById('review-list');

  const DROPZONE_DEFAULT_LABEL = dropzoneLabel.textContent.trim();

  const state = {
    pat: localStorage.getItem(STORAGE_KEYS.pat) || '',
    owner: localStorage.getItem(STORAGE_KEYS.owner) || 'RikicraftYT',
    repo: localStorage.getItem(STORAGE_KEYS.repo) || 'Sync-My-Playlist-Data',
    branch: localStorage.getItem(STORAGE_KEYS.branch) || 'main',
    selectedCsvText: '',
    selectedCsvName: '',
    configFile: { data: defaultConfig(), sha: null },
    reviewFile: { data: defaultReview(), sha: null },
    ytPlaylists: [],
    ytListMeta: { updated_at: null, error: null },
    statusErrors: [],
    statusLastRun: null,
  };

  // Cambia a ogni logout: le operazioni asincrone ancora in corso lo confrontano
  // per non mostrare dati dopo la disconnessione.
  let sessionToken = 0;
  // true quando il nome playlist è stato compilato automaticamente (o è vuoto),
  // false quando l'ha scritto l'utente: in quel caso non va mai sovrascritto.
  let nameAutoFilled = true;
  let toastTimer = null;
  let ytRefreshRunning = false;

  // ---------------------------------------------------------------------------
  // Utilità
  // ---------------------------------------------------------------------------

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function encodeBase64Utf8(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function decodeBase64Utf8(base64) {
    const clean = (base64 || '').replace(/\s+/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  function slugify(text) {
    return (
      String(text || '')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'playlist'
    );
  }

  function formatDuration(seconds) {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
    const total = Math.round(seconds);
    const mins = Math.floor(total / 60);
    const secs = String(total % 60).padStart(2, '0');
    return `${mins}:${secs}`;
  }

  function formatDateIso(iso) {
    if (!iso) return 'Mai';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
  }

  /** Restituisce l'URL solo se è https (e, se indicato, su uno degli host ammessi). */
  function safeHttpsUrl(raw, allowedHosts = null) {
    try {
      const url = new URL(String(raw || ''));
      if (url.protocol !== 'https:') return '';
      if (allowedHosts && !allowedHosts.includes(url.hostname)) return '';
      return url.href;
    } catch {
      return '';
    }
  }

  /** URL della copertina solo se https e su un dominio immagini di Google/YouTube. */
  function safeCoverUrl(raw) {
    const href = safeHttpsUrl(raw);
    if (!href) return '';
    const host = new URL(href).hostname;
    return COVER_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ? href : '';
  }

  function findYtPlaylist(id) {
    return id ? state.ytPlaylists.find((p) => p && p.id === id) || null : null;
  }

  /** Copertina della playlist da YouTube Music, oppure l'iniziale su sfondo neutro. */
  function makeCover(label, ytPlaylist) {
    const wrap = document.createElement('span');
    wrap.className = 'pl-avatar';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.textContent = (String(label).trim()[0] || '?').toUpperCase();
    const src = ytPlaylist ? safeCoverUrl(ytPlaylist.thumbnail) : '';
    if (src) {
      const img = document.createElement('img');
      img.className = 'pl-cover';
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.src = src;
      img.addEventListener('error', () => img.remove());
      wrap.appendChild(img);
    }
    return wrap;
  }

  function makeChip(label, value) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const k = document.createElement('span');
    k.className = 'chip-key';
    k.textContent = label;
    const v = document.createElement('span');
    v.className = 'chip-value';
    v.textContent = value;
    chip.append(k, v);
    return chip;
  }

  function actionsUrl() {
    return `https://github.com/${encodeURIComponent(state.owner)}/${encodeURIComponent(state.repo)}/actions`;
  }

  /** Estrae l'ID video (11 caratteri) da un ID o da un link YouTube / YouTube Music. */
  function extractYtVideoId(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    if (YT_VIDEO_ID_RE.test(text)) return text;
    let url;
    try {
      url = new URL(text);
    } catch {
      return '';
    }
    const host = url.hostname.replace(/^(www|m|music)\./, '');
    let candidate = '';
    if (host === 'youtu.be') {
      candidate = url.pathname.split('/').filter(Boolean)[0] || '';
    } else if (host === 'youtube.com') {
      candidate = url.searchParams.get('v') || '';
      if (!candidate) {
        const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/);
        candidate = match ? match[1] : '';
      }
    }
    return YT_VIDEO_ID_RE.test(candidate) ? candidate : '';
  }

  /** Estrae l'ID playlist da un ID o da un link con parametro "list". */
  function extractYtPlaylistId(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    let candidate = text;
    try {
      const url = new URL(text);
      candidate = url.searchParams.get('list') || '';
    } catch {
      // Non è un URL: è già un ID.
    }
    if (candidate.startsWith('VL') && candidate.length > 12) candidate = candidate.slice(2);
    return YT_PLAYLIST_ID_RE.test(candidate) ? candidate : null;
  }

  /** Parser CSV (RFC 4180): gestisce virgolette, virgole e a capo dentro i campi. */
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    const src = text.replace(/^﻿/, '');
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') {
            field += '"';
            i += 1;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && src[i + 1] === '\n') i += 1;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    if (field !== '' || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
  }

  function csvBaseName() {
    return state.selectedCsvName
      ? state.selectedCsvName.replace(/\.csv$/i, '').replace(/[_-]+/g, ' ').trim()
      : '';
  }

  // ---------------------------------------------------------------------------
  // Messaggi (costruiti sempre con il DOM, mai con innerHTML)
  // ---------------------------------------------------------------------------

  /** parts: stringa oppure array di stringhe e oggetti { strong: '...' }. */
  function buildRichText(parts) {
    const list = Array.isArray(parts) ? parts : [parts];
    return list.map((part) => {
      if (part && typeof part === 'object' && 'strong' in part) {
        const strong = document.createElement('strong');
        strong.textContent = String(part.strong);
        return strong;
      }
      return document.createTextNode(String(part ?? ''));
    });
  }

  function makeLink(href, label, className = '') {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = label;
    if (className) a.className = className;
    return a;
  }

  function showToast(parts, { type = 'ok', link = null } = {}) {
    clearTimeout(toastTimer);
    toastMessage.replaceChildren(...buildRichText(parts));
    if (link) {
      const href = safeHttpsUrl(link.href);
      if (href) toastMessage.append(' ', makeLink(href, link.label));
    }
    toastBanner.classList.toggle('toast-error', type === 'error');
    toastBanner.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toastBanner.hidden = false;
    // I messaggi di successo senza link spariscono da soli; errori e link restano.
    if (type !== 'error' && !link) {
      toastTimer = setTimeout(hideToast, 8000);
    }
  }

  function showError(prefix, err) {
    showToast(`${prefix}: ${err && err.message ? err.message : err}`, { type: 'error' });
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toastBanner.hidden = true;
    toastMessage.replaceChildren();
  }

  // ---------------------------------------------------------------------------
  // API GitHub
  // ---------------------------------------------------------------------------

  function encodeRepoPath(repoPath) {
    return repoPath.split('/').map(encodeURIComponent).join('/');
  }

  async function ghRequest(path, options = {}) {
    const url = `https://api.github.com/repos/${encodeURIComponent(state.owner)}/${encodeURIComponent(state.repo)}${path}`;
    const res = await fetch(url, {
      ...options,
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${state.pat}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(options.headers || {}),
      },
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        if (errJson.message) detail = `${detail}: ${errJson.message}`;
      } catch {
        // Ignora parse error
      }
      const err = new Error(detail);
      err.status = res.status;
      throw err;
    }
    if (res.status === 204) return null;
    return res.json();
  }

  async function getFileMeta(repoPath) {
    try {
      return await ghRequest(
        `/contents/${encodeRepoPath(repoPath)}?ref=${encodeURIComponent(state.branch)}&t=${Date.now()}`
      );
    } catch (err) {
      if (err.status === 404) return null;
      throw err;
    }
  }

  async function readJsonFile(repoPath, fallbackData) {
    const meta = await getFileMeta(repoPath);
    if (!meta) return { data: fallbackData, sha: null };

    let base64 = meta.content;
    // Oltre 1 MB la Contents API non include il contenuto: si legge il blob.
    if (!base64 || meta.encoding === 'none') {
      const blob = await ghRequest(`/git/blobs/${encodeURIComponent(meta.sha)}`);
      base64 = blob.content;
    }
    const text = decodeBase64Utf8(base64);
    if (!text.trim()) return { data: fallbackData, sha: meta.sha };
    try {
      return { data: JSON.parse(text), sha: meta.sha };
    } catch (err) {
      throw new Error(`${repoPath} non è un JSON valido (${err.message})`);
    }
  }

  async function writeRepoFile(repoPath, rawText, message, sha) {
    const body = {
      message,
      content: encodeBase64Utf8(rawText),
      branch: state.branch,
    };
    if (sha) body.sha = sha;
    return ghRequest(`/contents/${encodeRepoPath(repoPath)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  /** Elimina un file dalla repo dati (nessun errore se non esiste già più). */
  async function deleteRepoFile(repoPath, message) {
    const meta = await getFileMeta(repoPath);
    if (!meta) return;
    await ghRequest(`/contents/${encodeRepoPath(repoPath)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, sha: meta.sha, branch: state.branch }),
    });
  }

  function isWriteConflict(err) {
    return err && (err.status === 409 || err.status === 422);
  }

  /** Crea o sovrascrive un file, riprovando se nel frattempo è cambiato. */
  async function putFileWithRetry(repoPath, rawText, message) {
    for (let attempt = 1; ; attempt += 1) {
      const meta = await getFileMeta(repoPath);
      try {
        return await writeRepoFile(repoPath, rawText, message, meta ? meta.sha : null);
      } catch (err) {
        if (isWriteConflict(err) && attempt < MAX_WRITE_ATTEMPTS) {
          await sleep(600 * attempt);
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * Legge un JSON aggiornato, applica `mutate` e lo riscrive.
   * Se il file cambia nel frattempo (es. il workflow ha fatto un commit)
   * ripete lettura e modifica invece di fallire o sovrascrivere.
   * `mutate` può restituire false per non scrivere nulla.
   */
  async function updateJsonFile(repoPath, fallbackFactory, mutate, message) {
    for (let attempt = 1; ; attempt += 1) {
      const file = await readJsonFile(repoPath, fallbackFactory());
      if (mutate(file.data) === false) return file.data;
      try {
        await writeRepoFile(repoPath, JSON.stringify(file.data, null, 2) + '\n', message, file.sha);
        return file.data;
      } catch (err) {
        if (isWriteConflict(err) && attempt < MAX_WRITE_ATTEMPTS) {
          await sleep(600 * attempt);
          continue;
        }
        throw err;
      }
    }
  }

  async function triggerSyncWorkflow(playlistId = '', refreshYtOnly = false) {
    await ghRequest(`/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ref: state.branch,
        inputs: {
          playlist: playlistId,
          // Il workflow accetta ancora questo input: la web app esegue sempre in modalità reale.
          dry_run: false,
          refresh_yt_only: Boolean(refreshYtOnly),
        },
      }),
    });
  }

  async function listDispatchRuns() {
    const res = await ghRequest(
      `/actions/workflows/${WORKFLOW_FILE}/runs?event=workflow_dispatch&per_page=20`
    );
    return (res && res.workflow_runs) || [];
  }

  /** Verifica token e permessi; imposta il branch predefinito della repo dati. */
  async function verifyAccess() {
    const info = await ghRequest('');
    if (info.permissions && info.permissions.push === false) {
      const err = new Error('il token può leggere la repo ma non scriverci');
      err.status = 403;
      throw err;
    }
    state.branch = info.default_branch || 'main';
    localStorage.setItem(STORAGE_KEYS.branch, state.branch);
    try {
      await ghRequest(`/actions/workflows/${WORKFLOW_FILE}`);
    } catch (err) {
      if (err.status === 404) {
        err.message = `workflow ${WORKFLOW_FILE} non trovato nella repo, oppure il token non ha il permesso Actions`;
      } else if (err.status === 403) {
        err.message = 'il token non ha il permesso Actions sulla repo';
      }
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Aggiornamento elenco playlist YouTube Music (solo su richiesta)
  // ---------------------------------------------------------------------------

  async function refreshYtPlaylists() {
    if (ytRefreshRunning) return;
    ytRefreshRunning = true;
    ytRefreshBtn.disabled = true;
    const token = sessionToken;
    const alive = () => token === sessionToken;

    try {
      ytRefreshHint.classList.remove('hint-error');
      ytRefreshHint.textContent = 'Aggiornamento elenco playlist da YouTube Music...';
      const knownIds = new Set((await listDispatchRuns()).map((r) => r.id));
      await triggerSyncWorkflow('', true);

      // 1. Trova il run appena avviato (il primo ID che prima non esisteva).
      let run = null;
      const appearDeadline = Date.now() + RUN_APPEAR_TIMEOUT_MS;
      while (!run && Date.now() < appearDeadline) {
        await sleep(POLL_INTERVAL_MS);
        if (!alive()) return;
        const fresh = (await listDispatchRuns()).filter(
          (r) =>
            !knownIds.has(r.id) &&
            (!r.display_title || r.display_title === YT_REFRESH_RUN_TITLE || r.display_title === 'Sync My Playlist')
        );
        if (fresh.length > 0) {
          run = fresh.reduce((a, b) => (new Date(a.created_at) <= new Date(b.created_at) ? a : b));
        }
      }
      if (!run) {
        ytRefreshHint.textContent =
          'Workflow avviato ma non ancora visibile su GitHub. Riprova "Aggiorna stato" tra poco.';
        return;
      }

      // 2. Aspetta che finisca.
      ytRefreshHint.textContent = 'Lettura delle playlist da YouTube Music in corso...';
      const completeDeadline = Date.now() + RUN_COMPLETE_TIMEOUT_MS;
      while (run.status !== 'completed' && Date.now() < completeDeadline) {
        await sleep(POLL_INTERVAL_MS);
        if (!alive()) return;
        run = await ghRequest(`/actions/runs/${encodeURIComponent(run.id)}`);
      }
      if (!alive()) return;
      if (run.status !== 'completed') {
        ytRefreshHint.textContent =
          'L’aggiornamento sta impiegando più del previsto: controlla il log su GitHub Actions.';
        return;
      }
      if (run.conclusion !== 'success') {
        // Il workflow scrive comunque il motivo in yt_playlists.json: lo mostriamo.
        const failedFile = await readJsonFile('data/yt_playlists.json', defaultYtPlaylists());
        if (!alive()) return;
        applyYtFile(failedFile);
        if (!state.ytListMeta.error) {
          ytRefreshHint.textContent = `Aggiornamento non riuscito (${run.conclusion}). Controlla il log su GitHub Actions.`;
        }
        return;
      }

      const ytFile = await readJsonFile('data/yt_playlists.json', defaultYtPlaylists());
      if (!alive()) return;
      applyYtFile(ytFile);
      renderYtPlaylistSelect();
      renderConfiguredPlaylists();
      if (!state.ytListMeta.error) {
        ytRefreshHint.textContent = `Elenco YouTube Music aggiornato: ${state.ytPlaylists.length} playlist.`;
      }
    } catch (err) {
      if (alive()) ytRefreshHint.textContent = `Errore aggiornamento elenco: ${err.message}`;
    } finally {
      ytRefreshRunning = false;
      ytRefreshBtn.disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Accesso YouTube Music (secret YTMUSIC_HEADERS_JSON)
  // ---------------------------------------------------------------------------

  /**
   * Converte le intestazioni copiate dal browser nel formato di ytmusicapi (browser.json).
   * Accetta il formato "Non elaborate" (nome: valore su una riga) e quello di Chrome
   * con nome e valore su righe separate. Stessa logica di ytmusicapi.setup_browser.
   */
  function parseBrowserHeaders(raw) {
    const lines = String(raw || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const headers = {};
    const inlineCount = lines.filter((l) => /^[^:\s][^:]*:\s/.test(l)).length;

    if (inlineCount >= Math.max(2, lines.length / 2)) {
      // "nome: valore" su una riga (Chrome/Edge "Non elaborate", Firefox "Raw").
      for (const line of lines) {
        if (line.startsWith(':')) continue; // pseudo-intestazioni HTTP/2 (:authority, :path...)
        const idx = line.indexOf(': ');
        if (idx <= 0) continue; // riga di richiesta (es. "POST /youtubei/v1/browse HTTP/2")
        headers[line.slice(0, idx).toLowerCase()] = line.slice(idx + 2);
      }
    } else {
      // Chrome: nome e valore su righe alternate (il nome può finire con ":").
      for (let i = 0; i + 1 < lines.length; i += 2) {
        const name = lines[i].replace(/:$/, '');
        if (name.startsWith(':')) continue;
        headers[name.toLowerCase()] = lines[i + 1];
      }
    }

    const missing = ['cookie', 'x-goog-authuser'].filter((k) => !headers[k]);
    if (missing.length) {
      throw new Error(
        `mancano ${missing.join(' e ')}. Copia le intestazioni della richiesta "browse" (non della risposta) ` +
          'e controlla di aver fatto l’accesso a YouTube Music.'
      );
    }
    if (!/(?:^|;\s*)(?:__Secure-3PAPISID|SAPISID)=/.test(headers.cookie)) {
      throw new Error('il cookie non contiene l’accesso a Google (SAPISID). Copia le intestazioni da music.youtube.com con l’accesso fatto.');
    }

    for (const key of Object.keys(headers)) {
      if (key.startsWith('sec') || ['host', 'content-length', 'accept-encoding'].includes(key)) {
        delete headers[key];
      }
    }
    Object.assign(headers, YTMUSIC_INIT_HEADERS);
    const sorted = {};
    Object.keys(headers)
      .sort()
      .forEach((k) => {
        sorted[k] = headers[k];
      });
    return sorted;
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  /** crypto_box_seal di libsodium (il formato richiesto da GitHub per i secret). */
  function sealedBox(message, publicKey) {
    const nacl = window.nacl;
    const blake = window.blakejs;
    if (!nacl || !nacl.box || !blake) throw new Error('librerie di cifratura non caricate');
    const eph = nacl.box.keyPair();
    const nonceInput = new Uint8Array(64);
    nonceInput.set(eph.publicKey, 0);
    nonceInput.set(publicKey, 32);
    const nonce = blake.blake2b(nonceInput, null, 24);
    const boxed = nacl.box(message, nonce, publicKey, eph.secretKey);
    const out = new Uint8Array(32 + boxed.length);
    out.set(eph.publicKey, 0);
    out.set(boxed, 32);
    eph.secretKey.fill(0);
    return out;
  }

  async function saveYtMusicSecret(headersJson) {
    let keyInfo;
    try {
      keyInfo = await ghRequest('/actions/secrets/public-key');
    } catch (err) {
      if (err.status === 403 || err.status === 404) {
        err.message = 'il token non ha il permesso "Secrets" (lettura e scrittura) sulla repo dati';
      }
      throw err;
    }
    const encrypted = sealedBox(new TextEncoder().encode(headersJson), base64ToBytes(keyInfo.key));
    try {
      await ghRequest(`/actions/secrets/${YTMUSIC_SECRET_NAME}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ encrypted_value: bytesToBase64(encrypted), key_id: keyInfo.key_id }),
      });
    } catch (err) {
      if (err.status === 403) err.message = 'il token non ha il permesso "Secrets" in scrittura sulla repo dati';
      throw err;
    }
  }

  const AUTH_ERROR_RE = /non autenticata|sessione youtube music/i;

  function ytAuthExpired() {
    if (state.ytListMeta.error) return AUTH_ERROR_RE.test(String(state.ytListMeta.error));
    if (!state.statusErrors.some((m) => AUTH_ERROR_RE.test(m))) return false;
    // L'errore viene dall'ultima sincronizzazione: se dopo di essa l'elenco playlist è stato
    // letto con successo, l'accesso è già stato rinnovato.
    const listOk = Date.parse(state.ytListMeta.updated_at || '');
    const lastSync = Date.parse(state.statusLastRun || '');
    return !(Number.isFinite(listOk) && Number.isFinite(lastSync) && listOk > lastSync);
  }

  function renderYtAuthStatus() {
    ytAuthBadge.className = 'status-pill';
    if (ytAuthExpired()) {
      ytAuthBadge.classList.add('status-error');
      ytAuthBadge.textContent = 'Scaduto';
      ytAuthDetails.open = true;
    } else if (state.ytListMeta.updated_at && state.ytPlaylists.length > 0) {
      ytAuthBadge.classList.add('status-ok');
      ytAuthBadge.textContent = 'Attivo';
    } else {
      ytAuthBadge.classList.add('status-idle');
      ytAuthBadge.textContent = 'Da verificare';
    }
  }

  async function handleYtAuthSave() {
    ytAuthError.hidden = true;
    let headers;
    try {
      headers = parseBrowserHeaders(ytAuthInput.value);
    } catch (err) {
      ytAuthError.textContent = `Intestazioni non valide: ${err.message}`;
      ytAuthError.hidden = false;
      return;
    }
    ytAuthSaveBtn.disabled = true;
    ytAuthInfo.textContent = 'Cifratura e salvataggio del secret...';
    try {
      await saveYtMusicSecret(JSON.stringify(headers, null, 4));
      ytAuthInput.value = '';
      headers = null;
      ytAuthInfo.textContent = 'Accesso salvato. Verifica con YouTube Music in corso (circa 30 secondi)...';
      // Forza la verifica anche se l'ultimo tentativo era fallito per autenticazione.
      state.ytListMeta.error = null;
      await refreshYtPlaylists();
      try {
        await loadAllData(); // ridisegna anche lo stato (toglie l'errore di accesso ormai risolto)
      } catch {
        // I dati verranno ricaricati al prossimo "Aggiorna stato".
      }
      if (ytAuthExpired()) {
        ytAuthInfo.textContent = '';
        ytAuthError.textContent =
          'YouTube Music non accetta ancora queste intestazioni. Rifai i passi da una finestra in incognito appena aperta.';
        ytAuthError.hidden = false;
      } else if (state.ytPlaylists.length > 0) {
        ytAuthInfo.textContent = `Accesso verificato: trovate ${state.ytPlaylists.length} playlist. Ora puoi sincronizzare.`;
        showToast('Accesso a YouTube Music aggiornato e verificato.');
      } else {
        ytAuthInfo.textContent = 'Accesso salvato. Il risultato della verifica comparirà qui sotto al prossimo aggiornamento.';
      }
      renderYtAuthStatus();
    } catch (err) {
      ytAuthInfo.textContent = '';
      ytAuthError.textContent = `Salvataggio non riuscito: ${err.message}`;
      ytAuthError.hidden = false;
    } finally {
      ytAuthSaveBtn.disabled = false;
    }
  }

  function applyYtFile(ytFile) {
    const data = (ytFile && ytFile.data) || {};
    state.ytPlaylists = Array.isArray(data.playlists) ? data.playlists : [];
    state.ytListMeta = { updated_at: data.updated_at || null, error: data.error || null };
    renderYtListProblem();
    renderYtAuthStatus();
  }

  /** Mostra sotto il menu il motivo per cui l'elenco YouTube Music non è disponibile. */
  function renderYtListProblem() {
    ytRefreshHint.classList.toggle('hint-error', Boolean(state.ytListMeta.error));
    if (state.ytListMeta.error) {
      ytRefreshHint.textContent = String(state.ytListMeta.error);
    } else if (!ytRefreshRunning && state.ytPlaylists.length === 0 && state.ytListMeta.updated_at) {
      ytRefreshHint.textContent = 'Nessuna playlist trovata nella libreria YouTube Music.';
    } else if (!ytRefreshRunning) {
      ytRefreshHint.textContent = '';
    }
  }

  /**
   * Aggiorna da solo l'elenco YouTube Music quando è vuoto o vecchio (più di 12 ore),
   * al massimo una volta ogni 10 minuti. Se l'ultimo tentativo ha restituito un errore
   * (es. sessione YouTube scaduta) non riprova: servirebbe solo a consumare minuti.
   */
  function maybeAutoRefreshYtPlaylists() {
    if (ytRefreshRunning || state.ytListMeta.error) return;
    const updated = Date.parse(state.ytListMeta.updated_at || '');
    const stale = !Number.isFinite(updated) || Date.now() - updated > YT_LIST_MAX_AGE_MS;
    if (!stale && state.ytPlaylists.length > 0) return;
    const last = Number(localStorage.getItem(STORAGE_KEYS.lastYtAutoRefresh) || 0);
    if (Date.now() - last < YT_AUTO_REFRESH_THROTTLE_MS) return;
    localStorage.setItem(STORAGE_KEYS.lastYtAutoRefresh, String(Date.now()));
    refreshYtPlaylists();
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  function renderStatus(statusData, latestRun) {
    const s = statusData || {};
    const summary = s.summary || {};

    statLastRun.textContent = formatDateIso(s.last_run);
    const configured = configuredPlaylists();
    statPlaylists.textContent = String(configured.length);
    const activeCount = configured.filter((p) => p.enabled !== false).length;
    statPlaylistsSub.textContent =
      configured.length === 0 ? '' : activeCount === configured.length ? 'tutte attive' : `${activeCount} attive`;
    statAdded.textContent = String(summary.tracks_added ?? 0);
    statRemoved.textContent = String(summary.tracks_removed ?? 0);
    const items = state.reviewFile.data && state.reviewFile.data.items;
    statReview.textContent = String(Array.isArray(items) ? items.length : 0);

    statusBadge.className = 'status-pill';
    if (latestRun && latestRun.status !== 'completed') {
      statusBadge.classList.add('status-warn');
      statusBadge.textContent = 'In corso';
      statusBadge.classList.add('is-running');
    } else if (s.state === 'ok') {
      statusBadge.classList.add('status-ok');
      statusBadge.textContent = 'OK';
    } else if (s.state === 'error') {
      statusBadge.classList.add('status-error');
      statusBadge.textContent = 'Errore';
    } else {
      statusBadge.classList.add('status-idle');
      statusBadge.textContent = 'Inattivo';
    }

    if (latestRun) {
      const RUN_STATUS = { queued: 'in coda', in_progress: 'in corso', completed: 'completato', waiting: 'in attesa', requested: 'richiesto', pending: 'in attesa' };
      const RUN_CONCLUSION = { success: 'riuscito', failure: 'fallito', cancelled: 'annullato', skipped: 'saltato', timed_out: 'scaduto', action_required: 'azione richiesta', neutral: 'neutro', startup_failure: 'avvio fallito' };
      const parts = buildRichText([
        'Ultima sincronizzazione su GitHub: ',
        { strong: RUN_STATUS[latestRun.status] || latestRun.status },
        latestRun.conclusion ? ` (${RUN_CONCLUSION[latestRun.conclusion] || latestRun.conclusion})` : '',
      ]);
      actionRunInfo.replaceChildren(...parts);
      const runUrl = safeHttpsUrl(latestRun.html_url, ['github.com']);
      if (runUrl) actionRunInfo.append(' — ', makeLink(runUrl, 'Apri log', 'link-btn'));
    } else {
      actionRunInfo.textContent = 'Nessuna esecuzione GitHub Actions registrata.';
    }

    // Un errore di accesso già risolto (accesso rinnovato dopo l'ultima sincronizzazione) non si mostra più.
    const errors = (Array.isArray(s.errors) ? s.errors : []).filter(
      (e) => !(AUTH_ERROR_RE.test(String(e)) && !ytAuthExpired())
    );
    statusErrors.replaceChildren(
      ...errors.map((msg) => {
        const p = document.createElement('p');
        p.className = 'error-line';
        p.textContent = String(msg);
        return p;
      })
    );
    statusErrors.hidden = errors.length === 0;
  }

  function configuredPlaylists() {
    return (state.configFile.data && state.configFile.data.playlists) || [];
  }

  /**
   * Decide quale voce di config.json aggiornare (o con quale ID crearne una nuova).
   * - Stesso ID YouTube già configurato → si aggiorna quella voce.
   * - Stesso nome (slug) senza conflitti di ID YouTube → si aggiorna quella voce e si
   *   mantiene il suo ytmusic_id (così non si crea un doppione su YouTube Music).
   * - Altrimenti si crea una voce nuova con uno slug libero (es. "mix-2").
   */
  function planPlaylistUpsert(playlists, name, ytId) {
    const slug = slugify(name);
    if (ytId) {
      const byYt = playlists.find((p) => p.ytmusic_id === ytId);
      if (byYt) return { id: byYt.id, existing: byYt };
    }
    const bySlug = playlists.find((p) => p.id === slug);
    if (bySlug && (!ytId || !bySlug.ytmusic_id || bySlug.ytmusic_id === ytId)) {
      return { id: slug, existing: bySlug };
    }
    const usedIds = new Set(playlists.map((p) => p.id));
    let id = slug;
    for (let n = 2; usedIds.has(id); n += 1) id = `${slug}-${n}`;
    return { id, existing: null };
  }

  function currentDestinationYtId() {
    const val = ytPlaylistSelect.value;
    if (val === '__new__') return '';
    if (val === '__manual__') return extractYtPlaylistId(ytPlaylistIdInput.value) || '';
    return val;
  }

  function updateNameHint() {
    const val = ytPlaylistSelect.value;
    if (val !== '__new__' && val !== '__manual__') {
      playlistNameHint.textContent = 'Nome impostato automaticamente dalla playlist selezionata.';
      return;
    }
    const name = playlistNameInput.value.trim();
    const ytId = currentDestinationYtId();
    const plan = name ? planPlaylistUpsert(configuredPlaylists(), name, ytId) : null;
    if (plan && plan.existing && plan.existing.ytmusic_id && !ytId) {
      playlistNameHint.textContent =
        `Esiste già la playlist configurata "${plan.existing.name || plan.existing.id}": ` +
        'verrà aggiornata quella su YouTube Music, senza crearne una nuova.';
    } else if (val === '__new__') {
      playlistNameHint.textContent = 'Verrà creata una nuova playlist su YouTube Music con questo nome.';
    } else {
      playlistNameHint.textContent = "Lascia l'ID vuoto per creare una nuova playlist con questo nome.";
    }
  }

  function syncDestinationFields() {
    const val = ytPlaylistSelect.value;
    manualYtWrapper.hidden = val !== '__manual__';

    if (val !== '__new__' && val !== '__manual__') {
      const selected = state.ytPlaylists.find((pl) => pl.id === val);
      if (selected) playlistNameInput.value = selected.title;
      playlistNameInput.readOnly = true;
      nameAutoFilled = true;
    } else {
      const wasShowingYtTitle = playlistNameInput.readOnly;
      playlistNameInput.readOnly = false;
      // Il nome viene riscritto solo se era compilato in automatico:
      // un nome scritto a mano non viene mai toccato.
      if (wasShowingYtTitle || nameAutoFilled) {
        playlistNameInput.value = csvBaseName();
        nameAutoFilled = true;
      }
    }
    updateNameHint();
  }

  function renderYtPlaylistSelect() {
    const previous = ytPlaylistSelect.value;
    const options = [];

    const newOpt = document.createElement('option');
    newOpt.value = '__new__';
    newOpt.textContent = '+ Nuova playlist';
    options.push(newOpt);

    state.ytPlaylists
      .filter((pl) => pl && pl.id && pl.id !== 'LM')
      .forEach((pl) => {
        const opt = document.createElement('option');
        opt.value = pl.id;
        opt.textContent = pl.title || pl.id;
        options.push(opt);
      });

    const manualOpt = document.createElement('option');
    manualOpt.value = '__manual__';
    manualOpt.textContent = 'Altro: incolla ID o link…';
    options.push(manualOpt);

    ytPlaylistSelect.replaceChildren(...options);
    ytPlaylistSelect.value = options.some((opt) => opt.value === previous) ? previous : '__new__';

    syncDestinationFields();
  }

  function renderConfiguredPlaylists() {
    const playlists = configuredPlaylists();
    configuredPlaylistsEl.replaceChildren();

    if (playlists.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'Nessuna playlist configurata.';
      configuredPlaylistsEl.appendChild(empty);
      return;
    }

    playlists.forEach((pl) => {
      const label = pl.name || pl.id;
      const enabled = pl.enabled !== false;

      const card = document.createElement('div');
      card.className = enabled ? 'item-card' : 'item-card item-disabled';

      const top = document.createElement('div');
      top.className = 'item-top';

      const ytMatch = findYtPlaylist(pl.ytmusic_id);
      const avatar = makeCover(label, ytMatch);

      const info = document.createElement('div');
      info.className = 'item-info';
      const title = document.createElement('div');
      title.className = 'item-title';
      title.textContent = label;
      if (!enabled) {
        const badge = document.createElement('span');
        badge.className = 'badge badge-muted';
        badge.textContent = 'Disattivata';
        title.append(' ', badge);
      }

      const meta = document.createElement('div');
      meta.className = 'chips';
      const listLoaded = state.ytPlaylists.length > 0;
      let ytChip;
      if (!pl.ytmusic_id) {
        ytChip = makeChip('YT Music', 'nuova, in creazione');
      } else if (ytMatch) {
        ytChip = makeChip('YT Music', ytMatch.title || pl.ytmusic_id);
        if (ytMatch.count) meta.append(makeChip('Brani', String(ytMatch.count)));
      } else if (listLoaded) {
        ytChip = makeChip('YT Music', 'non trovata nella libreria');
        ytChip.classList.add('chip-warn');
      } else {
        ytChip = makeChip('YT Music', pl.ytmusic_id);
      }
      meta.prepend(ytChip);
      meta.append(makeChip('Rimozioni', pl.sync_deletions ? 'sì' : 'no'));

      info.append(title, meta);

      // Collegamento alla playlist YouTube Music scelta dall'elenco (niente ID a mano).
      let linkRow = null;
      if (listLoaded) {
        linkRow = document.createElement('label');
        linkRow.className = 'link-row';
        const linkLabel = document.createElement('span');
        linkLabel.textContent = 'Collegata a';
        const linkSelect = document.createElement('select');
        linkSelect.setAttribute('aria-label', `Playlist YouTube Music collegata a ${label}`);
        if (!ytMatch) {
          const placeholder = document.createElement('option');
          placeholder.value = '';
          placeholder.textContent = pl.ytmusic_id ? '— scegli la playlist giusta —' : '— nuova (creata alla sincronizzazione) —';
          linkSelect.appendChild(placeholder);
        }
        state.ytPlaylists
          .filter((y) => y && y.id && y.id !== 'LM')
          .forEach((y) => {
            const opt = document.createElement('option');
            opt.value = y.id;
            opt.textContent = y.title || y.id;
            linkSelect.appendChild(opt);
          });
        linkSelect.value = ytMatch ? ytMatch.id : '';
        linkSelect.addEventListener('change', async () => {
          const newId = linkSelect.value;
          if (!newId) return;
          const chosenTitle = (findYtPlaylist(newId) || {}).title || newId;
          const usedBy = configuredPlaylists().find((p) => p.id !== pl.id && p.ytmusic_id === newId);
          let question = `Collegare "${label}" alla playlist YouTube Music "${chosenTitle}"?`;
          if (usedBy) {
            question += `\n\nAttenzione: "${chosenTitle}" è già collegata a "${usedBy.name || usedBy.id}". Le due sincronizzazioni si sovrascriveranno a vicenda.`;
          }
          if (pl.sync_deletions) {
            question +=
              '\n\nLa rimozione è attiva: alla prossima sincronizzazione tutti i brani di quella playlist che non sono nel CSV verranno RIMOSSI da YouTube Music.';
          }
          if (!window.confirm(question)) {
            linkSelect.value = ytMatch ? ytMatch.id : '';
            return;
          }
          linkSelect.disabled = true;
          try {
            await updateJsonFile(
              'data/config.json',
              defaultConfig,
              (data) => {
                const target = (data.playlists || []).find((item) => item.id === pl.id);
                if (!target || target.ytmusic_id === newId) return false;
                target.ytmusic_id = newId;
                return true;
              },
              `Collega playlist ${pl.id} a YouTube Music ${newId}`
            );
            const chosen = findYtPlaylist(newId);
            showToast([
              { strong: label },
              ' ora è collegata a ',
              { strong: chosen ? chosen.title : newId },
              '.',
            ]);
            await loadAllData();
          } catch (err) {
            showError('Errore collegamento playlist', err);
            linkSelect.disabled = false;
          }
        });
        linkRow.append(linkLabel, linkSelect);
      }

      const actions = document.createElement('div');
      actions.className = 'item-actions';

      const syncBtn = document.createElement('button');
      syncBtn.type = 'button';
      syncBtn.className = 'btn-secondary btn-sm';
      syncBtn.textContent = 'Sincronizza ora';
      syncBtn.setAttribute('aria-label', `Sincronizza ora ${label}`);
      syncBtn.disabled = !enabled;
      syncBtn.addEventListener('click', async () => {
        syncBtn.disabled = true;
        try {
          await triggerSyncWorkflow(pl.id);
          showToast(['Sincronizzazione avviata per ', { strong: label }, '.'], {
            link: { href: actionsUrl(), label: 'Vedi avanzamento' },
          });
          await loadAllData();
        } catch (err) {
          showError('Errore avvio sincronizzazione', err);
        } finally {
          syncBtn.disabled = !enabled;
        }
      });

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn-secondary btn-sm';
      toggleBtn.textContent = enabled ? 'Disattiva' : 'Attiva';
      toggleBtn.setAttribute('aria-label', `${enabled ? 'Disattiva' : 'Attiva'} ${label}`);
      toggleBtn.addEventListener('click', async () => {
        toggleBtn.disabled = true;
        try {
          await updateJsonFile(
            'data/config.json',
            defaultConfig,
            (data) => {
              const target = (data.playlists || []).find((item) => item.id === pl.id);
              if (!target) return false;
              target.enabled = !enabled;
              return true;
            },
            `${enabled ? 'Disattiva' : 'Attiva'} playlist ${pl.id}`
          );
          showToast(['Playlist ', { strong: label }, enabled ? ' disattivata.' : ' attivata.']);
          await loadAllData();
        } catch (err) {
          showError('Errore aggiornamento playlist', err);
          toggleBtn.disabled = false;
        }
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-danger btn-sm';
      removeBtn.textContent = 'Rimuovi';
      removeBtn.setAttribute('aria-label', `Rimuovi ${label} dalla configurazione`);
      removeBtn.addEventListener('click', async () => {
        const ok = window.confirm(
          `Rimuovere "${label}" dalla configurazione?\n\n` +
            'La playlist su YouTube Music non viene cancellata, ma non sarà più sincronizzata.'
        );
        if (!ok) return;
        removeBtn.disabled = true;
        try {
          let csvStillUsed = false;
          await updateJsonFile(
            'data/config.json',
            defaultConfig,
            (data) => {
              data.playlists = (data.playlists || []).filter((item) => item.id !== pl.id);
              csvStillUsed = data.playlists.some((item) => item.csv_file === pl.csv_file);
            },
            `Rimuove playlist ${pl.id} da config.json`
          );
          // Cancella anche il CSV, se nessun'altra playlist lo usa.
          if (pl.csv_file && !csvStillUsed && /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.csv$/.test(pl.csv_file)) {
            try {
              await deleteRepoFile(`data/csv/${pl.csv_file}`, `Elimina CSV della playlist rimossa ${pl.id}`);
            } catch (err) {
              console.warn('CSV non eliminato:', err);
            }
          }
          showToast(['Playlist ', { strong: label }, ' rimossa dalla configurazione.']);
          await loadAllData();
        } catch (err) {
          showError('Errore rimozione playlist', err);
          removeBtn.disabled = false;
        }
      });

      // Rimozione bloccata dal backend: pulsante per autorizzarla esplicitamente.
      const blockedMsg = state.statusErrors.find((e) => e.startsWith(`[${pl.id}] Rimozione bloccata`));
      let allowBtn = null;
      if (blockedMsg && enabled) {
        allowBtn = document.createElement('button');
        allowBtn.type = 'button';
        allowBtn.className = 'btn-danger btn-sm';
        allowBtn.textContent = 'Consenti rimozione';
        allowBtn.setAttribute('aria-label', `Consenti la rimozione bloccata per ${label}`);
        allowBtn.addEventListener('click', async () => {
          const ok = window.confirm(
            `${blockedMsg.replace(/^\[[^\]]*\]\s*/, '')}\n\n` +
              `Confermi di voler rimuovere davvero questi brani da "${label}" su YouTube Music? ` +
              "L'operazione non si può annullare. L'autorizzazione vale 2 ore e parte subito una sincronizzazione."
          );
          if (!ok) return;
          allowBtn.disabled = true;
          try {
            const until = new Date(Date.now() + MASS_REMOVAL_WINDOW_MS).toISOString();
            await updateJsonFile(
              'data/config.json',
              defaultConfig,
              (data) => {
                const target = (data.playlists || []).find((item) => item.id === pl.id);
                if (!target) return false;
                target.allow_mass_removal_until = until;
                return true;
              },
              `Autorizza rimozione massiccia per ${pl.id}`
            );
            await triggerSyncWorkflow(pl.id);
            showToast(['Rimozione autorizzata e sincronizzazione avviata per ', { strong: label }, '.'], {
              link: { href: actionsUrl(), label: 'Vedi avanzamento' },
            });
            await loadAllData();
          } catch (err) {
            showError('Errore autorizzazione rimozione', err);
            allowBtn.disabled = false;
          }
        });
        const warn = document.createElement('p');
        warn.className = 'item-warning';
        warn.textContent = blockedMsg.replace(/^\[[^\]]*\]\s*/, '');
        info.appendChild(warn);
      }

      actions.append(syncBtn, toggleBtn, removeBtn);
      if (allowBtn) actions.prepend(allowBtn);
      const head = document.createElement('div');
      head.className = 'item-head';
      head.append(avatar, info);
      top.append(head);
      card.appendChild(top);
      if (linkRow) card.appendChild(linkRow);
      card.appendChild(actions);
      configuredPlaylistsEl.appendChild(card);
    });
  }

  async function saveManualMapping(item, mappingPayload) {
    await updateJsonFile(
      'data/mappings.json',
      defaultMappings,
      (data) => {
        data.tracks = data.tracks || {};
        data.tracks[item.track_key] = {
          ...mappingPayload,
          title: item.title,
          artists: item.artists || [],
          updated_at: new Date().toISOString(),
        };
      },
      `Conferma manuale brano: ${item.title}`
    );

    try {
      await updateJsonFile(
        'data/review_queue.json',
        defaultReview,
        (data) => {
          const before = (data.items || []).length;
          data.items = (data.items || []).filter((q) => q.track_key !== item.track_key);
          return data.items.length !== before;
        },
        `Rimuove brano confermato dalla coda: ${item.title}`
      );
    } catch (err) {
      throw new Error(
        `abbinamento salvato, ma il brano non è stato tolto dalla coda (${err.message}). ` +
          'Verrà ignorato alla prossima sincronizzazione.'
      );
    }
  }

  function renderReviewQueue() {
    const items = (state.reviewFile.data && state.reviewFile.data.items) || [];
    reviewCountBadge.textContent = String(items.length);
    reviewCountBadge.classList.toggle('is-zero', items.length === 0);
    reviewListEl.replaceChildren();

    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'Nessun brano dubbio in attesa.';
      reviewListEl.appendChild(empty);
      return;
    }

    items.forEach((item) => {
      const trackLabel = item.title || item.track_key || 'brano';

      const card = document.createElement('div');
      card.className = 'item-card';

      const top = document.createElement('div');
      top.className = 'item-top';

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'item-title';
      title.textContent = trackLabel;

      const meta = document.createElement('div');
      meta.className = 'item-meta';
      const dur = formatDuration(item.duration_seconds);
      meta.textContent = `${(item.artists || []).join(', ')}${dur ? ` · ${dur}` : ''}`;

      info.append(title, meta);

      const ignoreBtn = document.createElement('button');
      ignoreBtn.type = 'button';
      ignoreBtn.className = 'btn-danger btn-sm';
      ignoreBtn.textContent = 'Ignora brano';
      ignoreBtn.setAttribute('aria-label', `Ignora ${trackLabel}`);
      ignoreBtn.addEventListener('click', async () => {
        ignoreBtn.disabled = true;
        try {
          await saveManualMapping(item, { status: 'ignored', source: 'manual' });
          showToast(['Brano ', { strong: trackLabel }, ' ignorato permanentemente.']);
          await loadAllData();
        } catch (err) {
          showError('Errore salvataggio', err);
          ignoreBtn.disabled = false;
        }
      });

      top.append(info, ignoreBtn);
      card.appendChild(top);

      const candidatesWrap = document.createElement('div');
      candidatesWrap.className = 'candidates-list';

      (item.candidates || []).forEach((cand) => {
        const row = document.createElement('div');
        row.className = 'candidate-row';

        const cInfo = document.createElement('div');
        cInfo.className = 'candidate-info';

        const cTitle = document.createElement('div');
        cTitle.className = 'candidate-title';
        const scoreNum = Number(cand.score);
        const score = document.createElement('span');
        score.className = `score ${
          scoreNum >= 80 ? 'score-high' : scoreNum >= 60 ? 'score-mid' : 'score-low'
        }`;
        score.textContent = Number.isFinite(scoreNum) ? String(Math.round(scoreNum)) : '?';
        score.title = 'Punteggio di somiglianza (su 100)';
        score.setAttribute('aria-label', `punteggio ${score.textContent} su 100`);
        cTitle.append(score, document.createTextNode(String(cand.title ?? '')));

        const cMeta = document.createElement('div');
        cMeta.className = 'candidate-meta';
        const cDur = formatDuration(cand.duration_seconds);
        const reasons = (cand.reasons || []).join(', ');
        cMeta.textContent = `${(cand.artists || []).join(', ')}${cDur ? ` · ${cDur}` : ''}${
          reasons ? ` · ${reasons}` : ''
        }`;

        cInfo.append(cTitle, cMeta);

        const cActions = document.createElement('div');
        cActions.className = 'item-actions';

        const candUrl = safeHttpsUrl(cand.url);
        if (candUrl) {
          const link = makeLink(candUrl, 'Ascolta', 'link-btn');
          link.setAttribute('aria-label', `Ascolta ${cand.title}`);
          cActions.appendChild(link);
        }

        const chooseBtn = document.createElement('button');
        chooseBtn.type = 'button';
        chooseBtn.className = 'btn-primary btn-sm';
        chooseBtn.textContent = 'Scegli questa';
        chooseBtn.setAttribute('aria-label', `Scegli "${cand.title}" per ${trackLabel}`);
        chooseBtn.addEventListener('click', async () => {
          chooseBtn.disabled = true;
          try {
            await saveManualMapping(item, {
              status: 'matched',
              source: 'manual',
              score: cand.score,
              ytmusic_video_id: cand.videoId,
              ytmusic_title: cand.title,
              ytmusic_artists: cand.artists || [],
            });
            showToast([
              'Abbinamento salvato per ',
              { strong: trackLabel },
              '. Premi "Sincronizza tutto ora" per applicarlo.',
            ]);
            await loadAllData();
          } catch (err) {
            showError('Errore salvataggio', err);
            chooseBtn.disabled = false;
          }
        });

        cActions.appendChild(chooseBtn);
        row.append(cInfo, cActions);
        candidatesWrap.appendChild(row);
      });

      const manualRow = document.createElement('div');
      manualRow.className = 'manual-map-row';

      const manualInput = document.createElement('input');
      manualInput.type = 'text';
      manualInput.placeholder = 'Oppure incolla link o ID YouTube Music (es. dQw4w9WgXcQ)';
      manualInput.setAttribute('aria-label', `Link o ID YouTube Music per ${trackLabel}`);

      const manualBtn = document.createElement('button');
      manualBtn.type = 'button';
      manualBtn.className = 'btn-secondary btn-sm';
      manualBtn.textContent = 'Usa questo link';
      manualBtn.setAttribute('aria-label', `Usa il link inserito per ${trackLabel}`);

      const manualError = document.createElement('p');
      manualError.className = 'error-message field-error';
      manualError.setAttribute('role', 'alert');
      manualError.hidden = true;

      manualInput.addEventListener('input', () => {
        manualError.hidden = true;
      });

      manualBtn.addEventListener('click', async () => {
        if (!manualInput.value.trim()) return;
        const vid = extractYtVideoId(manualInput.value);
        if (!vid) {
          manualError.textContent =
            'Link o ID non valido: serve il link di un brano (watch?v=…, youtu.be/…) o un ID di 11 caratteri.';
          manualError.hidden = false;
          return;
        }
        manualBtn.disabled = true;
        try {
          await saveManualMapping(item, {
            status: 'matched',
            source: 'manual',
            score: 100,
            ytmusic_video_id: vid,
            ytmusic_title: item.title,
            ytmusic_artists: item.artists || [],
          });
          showToast(['ID YouTube Music salvato per ', { strong: trackLabel }, '.']);
          await loadAllData();
        } catch (err) {
          showError('Errore salvataggio', err);
          manualBtn.disabled = false;
        }
      });

      manualRow.append(manualInput, manualBtn);
      card.append(candidatesWrap, manualRow, manualError);
      reviewListEl.appendChild(card);
    });
  }

  async function loadAllData() {
    const token = sessionToken;
    const [statusFile, configFile, reviewFile, ytFile, runsRes] = await Promise.all([
      readJsonFile('data/status.json', defaultStatus()),
      readJsonFile('data/config.json', defaultConfig()),
      readJsonFile('data/review_queue.json', defaultReview()),
      readJsonFile('data/yt_playlists.json', defaultYtPlaylists()),
      ghRequest(`/actions/workflows/${WORKFLOW_FILE}/runs?per_page=10`).catch(() => ({
        workflow_runs: [],
      })),
    ]);
    if (token !== sessionToken) return;

    state.configFile = configFile;
    state.reviewFile = reviewFile;
    applyYtFile(ytFile);

    // Gli aggiornamenti dell'elenco playlist non sono sincronizzazioni: non li mostriamo come tali.
    const runs = (runsRes && runsRes.workflow_runs) || [];
    const latestRun = runs.find((r) => r.display_title !== YT_REFRESH_RUN_TITLE) || null;
    state.statusLastRun = (statusFile.data && statusFile.data.last_run) || null;
    state.statusErrors = Array.isArray(statusFile.data && statusFile.data.errors)
      ? statusFile.data.errors.map(String)
      : [];
    renderStatus(statusFile.data, latestRun);
    renderYtAuthStatus();
    renderYtPlaylistSelect();
    renderConfiguredPlaylists();
    renderReviewQueue();
  }

  // ---------------------------------------------------------------------------
  // CSV
  // ---------------------------------------------------------------------------

  function resetCsvSelection() {
    state.selectedCsvText = '';
    state.selectedCsvName = '';
    csvFileInput.value = '';
    dropzoneLabel.textContent = DROPZONE_DEFAULT_LABEL;
    csvPreviewInfo.textContent = 'Nessun file selezionato';
    csvPreviewInfo.classList.remove('meta-warning');
    dropzone.classList.remove('has-file');
  }

  function handleSelectedCsv(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => {
      uploadError.textContent = `Impossibile leggere il file: ${reader.error ? reader.error.message : 'errore sconosciuto'}`;
      uploadError.hidden = false;
    };
    reader.onload = () => {
      const text = String(reader.result || '').replace(/^﻿/, '');
      const rows = parseCsv(text);
      const header = rows[0] || [];
      const trackCount = Math.max(0, rows.length - 1);
      const looksLikeExportify = header.some((h) => /track\s*(name|uri)/i.test(h.trim()));

      state.selectedCsvText = text;
      state.selectedCsvName = file.name;
      dropzoneLabel.textContent = `File caricato: ${file.name}`;
      csvPreviewInfo.textContent = looksLikeExportify
        ? `${trackCount} brani rilevati nel CSV`
        : `${trackCount} righe rilevate · Attenzione: intestazioni diverse da quelle di Exportify (manca "Track Name"/"Track URI")`;
      csvPreviewInfo.classList.toggle('meta-warning', !looksLikeExportify);
      dropzone.classList.add('has-file');

      if (!playlistNameInput.readOnly && nameAutoFilled) {
        playlistNameInput.value = csvBaseName();
        nameAutoFilled = true;
      }
      updateNameHint();
      uploadError.hidden = true;
    };
    reader.readAsText(file, 'utf-8');
  }

  // ---------------------------------------------------------------------------
  // Sessione
  // ---------------------------------------------------------------------------

  function showDashboard() {
    authSection.hidden = true;
    dashboard.hidden = false;
    logoutBtn.hidden = false;
  }

  function resetDashboardData() {
    state.configFile = { data: defaultConfig(), sha: null };
    state.reviewFile = { data: defaultReview(), sha: null };
    state.ytPlaylists = [];
    state.ytListMeta = { updated_at: null, error: null };
    resetCsvSelection();
    playlistNameInput.value = '';
    playlistNameInput.readOnly = false;
    nameAutoFilled = true;
    ytPlaylistIdInput.value = '';
    ytRefreshHint.textContent = '';
    ytAuthInput.value = '';
    ytAuthInfo.textContent = '';
    ytAuthError.hidden = true;
    ytAuthDetails.open = false;
    uploadError.hidden = true;
    renderStatus(defaultStatus(), null);
    renderYtPlaylistSelect();
    renderConfiguredPlaylists();
    renderReviewQueue();
  }

  function lockDashboard(message = '') {
    sessionToken += 1;
    localStorage.removeItem(STORAGE_KEYS.pat);
    state.pat = '';
    dashboard.hidden = true;
    logoutBtn.hidden = true;
    authSection.hidden = false;
    patInput.value = '';
    hideToast();
    resetDashboardData();
    if (message) {
      authError.textContent = message;
      authError.hidden = false;
    } else {
      authError.hidden = true;
    }
  }

  /** Carica i dati; disconnette solo se il token non è più valido (401). */
  async function loadDashboardData() {
    try {
      await loadAllData();
      maybeAutoRefreshYtPlaylists();
    } catch (err) {
      if (err.status === 401) {
        lockDashboard('Il token non è più valido o è scaduto: inseriscine uno nuovo.');
      } else {
        showError('Impossibile caricare i dati (premi "Aggiorna stato" per riprovare)', err);
      }
    }
  }

  async function resumeSession() {
    showDashboard();
    try {
      await verifyAccess();
    } catch (err) {
      if (err.status === 401) {
        lockDashboard('Il token non è più valido o è scaduto: inseriscine uno nuovo.');
        return;
      }
      showError('Verifica accesso non riuscita', err);
    }
    await loadDashboardData();
  }

  authForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    authError.hidden = true;
    authSubmitBtn.disabled = true;

    const pat = patInput.value.trim();
    const owner = ownerInput.value.trim();
    const repo = repoInput.value.trim();

    state.pat = pat;
    state.owner = owner;
    state.repo = repo;

    try {
      await verifyAccess();
    } catch (err) {
      state.pat = '';
      authError.textContent = `Accesso non riuscito: ${err.message}. Controlla PAT, owner, repo e permessi.`;
      authError.hidden = false;
      authSubmitBtn.disabled = false;
      return;
    }

    localStorage.setItem(STORAGE_KEYS.pat, pat);
    localStorage.setItem(STORAGE_KEYS.owner, owner);
    localStorage.setItem(STORAGE_KEYS.repo, repo);
    patInput.value = '';
    authSubmitBtn.disabled = false;
    showDashboard();
    await loadDashboardData();
  });

  logoutBtn.addEventListener('click', () => lockDashboard());
  toastCloseBtn.addEventListener('click', hideToast);

  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    try {
      await loadAllData();
      showToast('Stato aggiornato.');
    } catch (err) {
      if (err.status === 401) {
        lockDashboard('Il token non è più valido o è scaduto: inseriscine uno nuovo.');
      } else {
        showError('Errore aggiornamento', err);
      }
    } finally {
      refreshBtn.disabled = false;
    }
  });

  syncAllBtn.addEventListener('click', async () => {
    syncAllBtn.disabled = true;
    try {
      await triggerSyncWorkflow('');
      showToast('Sincronizzazione completa avviata.', {
        link: { href: actionsUrl(), label: 'Apri log GitHub Actions' },
      });
      await loadAllData();
    } catch (err) {
      showError('Errore avvio sincronizzazione', err);
    } finally {
      syncAllBtn.disabled = false;
    }
  });

  ytRefreshBtn.addEventListener('click', refreshYtPlaylists);
  ytAuthSaveBtn.addEventListener('click', handleYtAuthSave);
  ytPlaylistSelect.addEventListener('change', syncDestinationFields);
  ytPlaylistIdInput.addEventListener('input', updateNameHint);
  playlistNameInput.addEventListener('input', () => {
    nameAutoFilled = playlistNameInput.value.trim() === '';
    updateNameHint();
  });

  dropzone.addEventListener('click', () => csvFileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      csvFileInput.click();
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });

  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    handleSelectedCsv(file);
  });

  csvFileInput.addEventListener('change', () => {
    const file = csvFileInput.files && csvFileInput.files[0];
    handleSelectedCsv(file);
  });

  uploadForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    uploadError.hidden = true;

    const fail = (msg) => {
      uploadError.textContent = msg;
      uploadError.hidden = false;
    };

    if (!state.selectedCsvText) {
      fail('Seleziona prima un file CSV esportato da Exportify/Spotify.');
      return;
    }

    const selectedDest = ytPlaylistSelect.value;
    let ytId = '';
    if (selectedDest === '__manual__') {
      const parsed = extractYtPlaylistId(ytPlaylistIdInput.value);
      if (parsed === null) {
        fail('ID playlist YouTube Music non valido: incolla l’ID (es. PL…) o il link con "list=".');
        return;
      }
      ytId = parsed;
    } else if (selectedDest !== '__new__') {
      ytId = selectedDest;
    }

    const name = playlistNameInput.value.trim();
    if (!name) {
      fail('Inserisci un nome per la playlist.');
      return;
    }

    const syncDeletions = syncDeletionsCheck.checked;
    const alreadyLinked = ytId && configuredPlaylists().some((p) => p.ytmusic_id === ytId);
    if (syncDeletions && ytId && !alreadyLinked) {
      const ok = window.confirm(
        'Stai collegando una playlist YouTube Music già esistente con la rimozione attiva.\n\n' +
          'Tutti i brani di quella playlist che non sono nel CSV verranno RIMOSSI da YouTube Music.\n\n' +
          'Continuare?'
      );
      if (!ok) return;
    }

    const csvText = state.selectedCsvText;
    uploadSubmitBtn.disabled = true;
    try {
      const currentConfig = await readJsonFile('data/config.json', defaultConfig());
      const plan = planPlaylistUpsert(currentConfig.data.playlists || [], name, ytId);
      const targetId = plan.id;
      const csvFilename = `${slugify(targetId)}.csv`;

      await putFileWithRetry(`data/csv/${csvFilename}`, csvText, `Carica CSV playlist ${name}`);

      await updateJsonFile(
        'data/config.json',
        defaultConfig,
        (data) => {
          data.playlists = data.playlists || [];
          const idx = data.playlists.findIndex((p) => p.id === targetId);
          const prev = idx >= 0 ? data.playlists[idx] : null;
          const entry = {
            ...(prev || {}),
            id: targetId,
            name,
            csv_file: csvFilename,
            // Se non è indicata una destinazione si mantiene quella già collegata:
            // così ricaricare lo stesso CSV non crea un doppione su YouTube Music.
            ytmusic_id: ytId || (prev && prev.ytmusic_id) || '',
            sync_deletions: syncDeletions,
            enabled: true,
          };
          if (idx >= 0) data.playlists[idx] = entry;
          else data.playlists.push(entry);
        },
        `Aggiorna config.json per playlist ${name}`
      );

      await triggerSyncWorkflow(targetId);

      showToast(['CSV caricato e sincronizzazione avviata per ', { strong: name }, '.'], {
        link: { href: actionsUrl(), label: 'Segui il log' },
      });
      resetCsvSelection();
      playlistNameInput.value = '';
      nameAutoFilled = true;
      ytPlaylistIdInput.value = '';
      await loadAllData();
    } catch (err) {
      fail(`Errore durante il caricamento: ${err.message}`);
    } finally {
      uploadSubmitBtn.disabled = false;
    }
  });

  ownerInput.value = state.owner;
  repoInput.value = state.repo;
  if (state.pat) {
    resumeSession();
  }
});
