'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const STORAGE_KEYS = {
    pat: 'smp_gh_pat',
    owner: 'smp_gh_owner',
    repo: 'smp_gh_repo',
  };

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

  const statusBadge = document.getElementById('status-badge');
  const statLastRun = document.getElementById('stat-last-run');
  const statPlaylists = document.getElementById('stat-playlists');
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
  const ytRefreshHint = document.getElementById('yt-refresh-hint');
  const manualYtWrapper = document.getElementById('manual-yt-id-wrapper');
  const ytPlaylistIdInput = document.getElementById('yt-playlist-id-input');
  const syncDeletionsCheck = document.getElementById('sync-deletions-check');
  const dryRunCheck = document.getElementById('dry-run-check');
  const uploadError = document.getElementById('upload-error');
  const uploadSubmitBtn = document.getElementById('upload-submit-btn');

  const configuredPlaylistsEl = document.getElementById('configured-playlists');
  const reviewCountBadge = document.getElementById('review-count-badge');
  const reviewListEl = document.getElementById('review-list');

  let state = {
    pat: localStorage.getItem(STORAGE_KEYS.pat) || '',
    owner: localStorage.getItem(STORAGE_KEYS.owner) || 'RikicraftYT',
    repo: localStorage.getItem(STORAGE_KEYS.repo) || 'Sync-My-Playlist-Data',
    selectedCsvText: '',
    selectedCsvName: '',
    configFile: { data: { version: 1, match_threshold: 85, playlists: [] }, sha: null },
    mappingsFile: { data: { version: 1, tracks: {} }, sha: null },
    reviewFile: { data: { version: 1, items: [] }, sha: null },
    ytPlaylists: [],
  };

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
    const clean = base64.replace(/\s+/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  function slugify(text) {
    return (
      text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'playlist'
    );
  }

  function formatDuration(seconds) {
    if (typeof seconds !== 'number' || Number.isNaN(seconds)) return '';
    const mins = Math.floor(seconds / 60);
    const secs = String(seconds % 60).padStart(2, '0');
    return `${mins}:${secs}`;
  }

  function formatDateIso(iso) {
    if (!iso) return 'Mai';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
  }

  function extractYtVideoId(raw) {
    const text = (raw || '').trim();
    if (!text) return '';
    try {
      const url = new URL(text);
      const v = url.searchParams.get('v');
      if (v) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      return parts[parts.length - 1] || '';
    } catch {
      return text;
    }
  }

  function showToast(htmlMessage) {
    toastBanner.innerHTML = htmlMessage;
    toastBanner.hidden = false;
  }

  function hideToast() {
    toastBanner.hidden = true;
    toastBanner.innerHTML = '';
  }

  async function ghRequest(path, options = {}) {
    const url = `https://api.github.com/repos/${encodeURIComponent(state.owner)}/${encodeURIComponent(state.repo)}${path}`;
    const res = await fetch(url, {
      ...options,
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

  async function readJsonFile(repoPath, fallbackData) {
    try {
      const res = await ghRequest(`/contents/${repoPath}?t=${Date.now()}`);
      const text = decodeBase64Utf8(res.content);
      return { data: JSON.parse(text), sha: res.sha };
    } catch (err) {
      if (err.status === 404) {
        return { data: fallbackData, sha: null };
      }
      throw err;
    }
  }

  async function getFileShaIfExists(repoPath) {
    try {
      const res = await ghRequest(`/contents/${repoPath}?t=${Date.now()}`);
      return res.sha || null;
    } catch (err) {
      if (err.status === 404) return null;
      throw err;
    }
  }

  async function writeRepoFile(repoPath, rawText, message, knownSha = undefined) {
    const sha = knownSha === undefined ? await getFileShaIfExists(repoPath) : knownSha;
    const body = {
      message,
      content: encodeBase64Utf8(rawText),
      branch: 'main',
    };
    if (sha) body.sha = sha;
    return ghRequest(`/contents/${repoPath}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async function triggerSyncWorkflow(playlistId = '', dryRun = false, refreshYtOnly = false) {
    await ghRequest('/actions/workflows/sync.yml/dispatches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ref: 'main',
        inputs: {
          playlist: playlistId,
          dry_run: Boolean(dryRun),
          refresh_yt_only: Boolean(refreshYtOnly),
        },
      }),
    });
  }

  async function autoRefreshYtPlaylistsOnLoad() {
    const KEY = 'smp_last_yt_refresh_ts';
    const last = Number(localStorage.getItem(KEY) || 0);
    if (Date.now() - last < 60000) return;
    localStorage.setItem(KEY, String(Date.now()));

    ytRefreshHint.textContent = 'Aggiornamento elenco playlist YouTube Music in corso...';
    try {
      await triggerSyncWorkflow('', false, true);
      const startedAt = Date.now() - 10000;
      for (let i = 0; i < 12; i += 1) {
        await new Promise((r) => setTimeout(r, 5000));
        const runs = await ghRequest('/actions/workflows/sync.yml/runs?per_page=1');
        const run = runs.workflow_runs && runs.workflow_runs[0];
        if (run && new Date(run.created_at).getTime() >= startedAt && run.status === 'completed') {
          const ytFile = await readJsonFile('data/yt_playlists.json', {
            updated_at: null,
            playlists: [],
          });
          state.ytPlaylists = (ytFile.data && ytFile.data.playlists) || [];
          renderYtPlaylistSelect();
          ytRefreshHint.textContent = 'Elenco YouTube Music aggiornato.';
          return;
        }
      }
      ytRefreshHint.textContent = '';
    } catch {
      ytRefreshHint.textContent = '';
    }
  }

  function renderStatus(statusData, latestRun) {
    const s = statusData || {};
    const summary = s.summary || {};

    statLastRun.textContent = formatDateIso(s.last_run);
    statPlaylists.textContent = String(summary.playlists_synced ?? 0);
    statAdded.textContent = String(summary.tracks_added ?? 0);
    statRemoved.textContent = String(summary.tracks_removed ?? 0);
    const liveReviewCount = (state.reviewFile.data && state.reviewFile.data.items ? state.reviewFile.data.items.length : 0);
    statReview.textContent = String(liveReviewCount);

    statusBadge.className = 'status-pill';
    if (latestRun && (latestRun.status === 'queued' || latestRun.status === 'in_progress')) {
      statusBadge.classList.add('status-warn');
      statusBadge.textContent = 'In corso';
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
      actionRunInfo.innerHTML = `Ultimo workflow GitHub: <strong>${latestRun.status}</strong>${
        latestRun.conclusion ? ` (${latestRun.conclusion})` : ''
      } — <a class="link-btn" href="${latestRun.html_url}" target="_blank" rel="noopener">Apri log</a>`;
    } else {
      actionRunInfo.textContent = 'Nessuna esecuzione GitHub Actions registrata.';
    }

    const errors = s.errors || [];
    if (errors.length > 0) {
      statusErrors.innerHTML = '';
      errors.forEach((msg) => {
        const p = document.createElement('p');
        p.style.margin = '0.2rem 0';
        p.textContent = msg;
        statusErrors.appendChild(p);
      });
      statusErrors.hidden = false;
    } else {
      statusErrors.hidden = true;
      statusErrors.innerHTML = '';
    }
  }

  function syncDestinationFields() {
    const val = ytPlaylistSelect.value;
    manualYtWrapper.hidden = val !== '__manual__';

    if (val !== '__new__' && val !== '__manual__') {
      const selected = state.ytPlaylists.find((pl) => pl.id === val);
      if (selected) {
        playlistNameInput.value = selected.title;
      }
      playlistNameInput.readOnly = true;
      playlistNameHint.textContent = 'Nome impostato automaticamente dalla playlist selezionata.';
    } else if (val === '__new__') {
      playlistNameInput.readOnly = false;
      if (state.selectedCsvName) {
        playlistNameInput.value = state.selectedCsvName
          .replace(/\.csv$/i, '')
          .replace(/[_-]+/g, ' ')
          .trim();
      }
      playlistNameHint.textContent =
        'Verrà creata una nuova playlist su YouTube Music con questo nome.';
    } else {
      playlistNameInput.readOnly = false;
      playlistNameHint.textContent =
        "Lascia l'ID vuoto per creare una nuova playlist con questo nome.";
    }
  }

  function renderYtPlaylistSelect() {
    const previous = ytPlaylistSelect.value;
    ytPlaylistSelect.innerHTML = '';

    const newOpt = document.createElement('option');
    newOpt.value = '__new__';
    newOpt.textContent = '+ Crea nuova playlist su YouTube Music';
    ytPlaylistSelect.appendChild(newOpt);

    state.ytPlaylists
      .filter((pl) => pl.id && pl.id !== 'LM')
      .forEach((pl) => {
        const opt = document.createElement('option');
        opt.value = pl.id;
        opt.textContent = pl.title;
        ytPlaylistSelect.appendChild(opt);
      });

    const manualOpt = document.createElement('option');
    manualOpt.value = '__manual__';
    manualOpt.textContent = 'Inserisci ID esistente manualmente...';
    ytPlaylistSelect.appendChild(manualOpt);

    if (
      previous &&
      Array.from(ytPlaylistSelect.options).some((opt) => opt.value === previous)
    ) {
      ytPlaylistSelect.value = previous;
    } else {
      ytPlaylistSelect.value = '__new__';
    }

    syncDestinationFields();
  }

  function renderConfiguredPlaylists() {
    const playlists = state.configFile.data.playlists || [];
    configuredPlaylistsEl.innerHTML = '';

    if (playlists.length === 0) {
      configuredPlaylistsEl.innerHTML = '<p class="empty-state">Nessuna playlist configurata.</p>';
      return;
    }

    playlists.forEach((pl) => {
      const card = document.createElement('div');
      card.className = 'item-card';

      const top = document.createElement('div');
      top.className = 'item-top';

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'item-title';
      title.textContent = pl.name || pl.id;

      const meta = document.createElement('div');
      meta.className = 'item-meta';
      const ytLabel = pl.ytmusic_id ? pl.ytmusic_id : '(nuova, in creazione)';
      meta.textContent = `CSV: ${pl.csv_file} → YT: ${ytLabel} · Rimozioni: ${
        pl.sync_deletions ? 'Sì' : 'No'
      }`;

      info.append(title, meta);

      const actions = document.createElement('div');
      actions.className = 'item-actions';

      const syncBtn = document.createElement('button');
      syncBtn.type = 'button';
      syncBtn.className = 'btn-secondary btn-sm';
      syncBtn.textContent = 'Sincronizza ora';
      syncBtn.addEventListener('click', async () => {
        syncBtn.disabled = true;
        try {
          await triggerSyncWorkflow(pl.id, false);
          showToast(
            `Sincronizzazione avviata per <strong>${pl.name || pl.id}</strong>. ` +
              `<a href="https://github.com/${state.owner}/${state.repo}/actions" target="_blank" rel="noopener">Vedi avanzamento</a>`
          );
          await loadAllData();
        } catch (err) {
          showToast(`Errore avvio sincronizzazione: ${err.message}`);
        } finally {
          syncBtn.disabled = false;
        }
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-danger btn-sm';
      removeBtn.textContent = 'Rimuovi';
      removeBtn.addEventListener('click', async () => {
        removeBtn.disabled = true;
        try {
          const freshConfig = await readJsonFile('data/config.json', {
            version: 1,
            match_threshold: 85,
            playlists: [],
          });
          freshConfig.data.playlists = (freshConfig.data.playlists || []).filter(
            (item) => item.id !== pl.id
          );
          await writeRepoFile(
            'data/config.json',
            JSON.stringify(freshConfig.data, null, 2) + '\n',
            `Rimuove playlist ${pl.id} da config.json`,
            freshConfig.sha
          );
          showToast(`Playlist <strong>${pl.name || pl.id}</strong> rimossa dalla configurazione.`);
          await loadAllData();
        } catch (err) {
          showToast(`Errore rimozione playlist: ${err.message}`);
        } finally {
          removeBtn.disabled = false;
        }
      });

      actions.append(syncBtn, removeBtn);
      top.append(info, actions);
      card.appendChild(top);
      configuredPlaylistsEl.appendChild(card);
    });
  }

  async function saveManualMapping(item, mappingPayload) {
    const freshMappings = await readJsonFile('data/mappings.json', { version: 1, tracks: {} });
    const freshReview = await readJsonFile('data/review_queue.json', { version: 1, items: [] });

    freshMappings.data.tracks = freshMappings.data.tracks || {};
    freshMappings.data.tracks[item.track_key] = {
      ...mappingPayload,
      title: item.title,
      artists: item.artists || [],
      updated_at: new Date().toISOString(),
    };

    freshReview.data.items = (freshReview.data.items || []).filter(
      (q) => q.track_key !== item.track_key
    );

    await writeRepoFile(
      'data/mappings.json',
      JSON.stringify(freshMappings.data, null, 2) + '\n',
      `Conferma manuale brano: ${item.title}`,
      freshMappings.sha
    );
    await writeRepoFile(
      'data/review_queue.json',
      JSON.stringify(freshReview.data, null, 2) + '\n',
      `Rimuove brano confermato dalla coda: ${item.title}`,
      freshReview.sha
    );
  }

  function renderReviewQueue() {
    const items = state.reviewFile.data.items || [];
    reviewCountBadge.textContent = String(items.length);
    reviewListEl.innerHTML = '';

    if (items.length === 0) {
      reviewListEl.innerHTML = '<p class="empty-state">Nessun brano dubbio in attesa.</p>';
      return;
    }

    items.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'item-card';

      const top = document.createElement('div');
      top.className = 'item-top';

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'item-title';
      title.textContent = item.title;

      const meta = document.createElement('div');
      meta.className = 'item-meta';
      const dur = formatDuration(item.duration_seconds);
      meta.textContent = `${(item.artists || []).join(', ')}${dur ? ` · ${dur}` : ''}`;

      info.append(title, meta);

      const ignoreBtn = document.createElement('button');
      ignoreBtn.type = 'button';
      ignoreBtn.className = 'btn-danger btn-sm';
      ignoreBtn.textContent = 'Ignora brano';
      ignoreBtn.addEventListener('click', async () => {
        ignoreBtn.disabled = true;
        try {
          await saveManualMapping(item, { status: 'ignored', source: 'manual' });
          showToast(`Brano <strong>${item.title}</strong> ignorato permanentemente.`);
          await loadAllData();
        } catch (err) {
          showToast(`Errore salvataggio: ${err.message}`);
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
        cTitle.textContent = `${cand.title} (${cand.score}/100)`;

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

        if (cand.url) {
          const link = document.createElement('a');
          link.className = 'link-btn';
          link.href = cand.url;
          link.target = '_blank';
          link.rel = 'noopener';
          link.textContent = 'Ascolta';
          cActions.appendChild(link);
        }

        const chooseBtn = document.createElement('button');
        chooseBtn.type = 'button';
        chooseBtn.className = 'btn-primary btn-sm';
        chooseBtn.textContent = 'Scegli questa';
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
            showToast(
              `Abbinamento salvato per <strong>${item.title}</strong>. Premi "Sincronizza tutto ora" per applicarlo.`
            );
            await loadAllData();
          } catch (err) {
            showToast(`Errore salvataggio: ${err.message}`);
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

      const manualBtn = document.createElement('button');
      manualBtn.type = 'button';
      manualBtn.className = 'btn-secondary btn-sm';
      manualBtn.textContent = 'Usa questo link';
      manualBtn.addEventListener('click', async () => {
        const vid = extractYtVideoId(manualInput.value);
        if (!vid) return;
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
          showToast(`ID YouTube Music salvato per <strong>${item.title}</strong>.`);
          await loadAllData();
        } catch (err) {
          showToast(`Errore salvataggio: ${err.message}`);
          manualBtn.disabled = false;
        }
      });

      manualRow.append(manualInput, manualBtn);
      card.append(candidatesWrap, manualRow);
      reviewListEl.appendChild(card);
    });
  }

  async function loadAllData() {
    const [statusFile, configFile, mappingsFile, reviewFile, ytFile, runsRes] =
      await Promise.all([
        readJsonFile('data/status.json', { last_run: null, state: 'idle', summary: {}, errors: [] }),
        readJsonFile('data/config.json', { version: 1, match_threshold: 85, playlists: [] }),
        readJsonFile('data/mappings.json', { version: 1, tracks: {} }),
        readJsonFile('data/review_queue.json', { version: 1, items: [] }),
        readJsonFile('data/yt_playlists.json', { updated_at: null, playlists: [] }),
        ghRequest('/actions/workflows/sync.yml/runs?per_page=1').catch(() => ({ workflow_runs: [] })),
      ]);

    state.configFile = configFile;
    state.mappingsFile = mappingsFile;
    state.reviewFile = reviewFile;
    state.ytPlaylists = (ytFile.data && ytFile.data.playlists) || [];

    const latestRun = (runsRes && runsRes.workflow_runs && runsRes.workflow_runs[0]) || null;
    renderStatus(statusFile.data, latestRun);
    renderYtPlaylistSelect();
    renderConfiguredPlaylists();
    renderReviewQueue();
  }

  function handleSelectedCsv(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const trackCount = Math.max(0, lines.length - 1);

      state.selectedCsvText = text;
      state.selectedCsvName = file.name;
      dropzoneLabel.textContent = `File caricato: ${file.name}`;
      csvPreviewInfo.textContent = `${trackCount} brani rilevati nel CSV`;

      if (!playlistNameInput.readOnly && !playlistNameInput.value.trim()) {
        playlistNameInput.value = file.name.replace(/\.csv$/i, '').replace(/[_-]+/g, ' ').trim();
      }
      uploadError.hidden = true;
    };
    reader.readAsText(file, 'utf-8');
  }

  async function unlockDashboard() {
    authSection.hidden = true;
    dashboard.hidden = false;
    logoutBtn.hidden = false;
    await loadAllData();
    autoRefreshYtPlaylistsOnLoad();
  }

  function lockDashboard() {
    localStorage.removeItem(STORAGE_KEYS.pat);
    state.pat = '';
    dashboard.hidden = true;
    logoutBtn.hidden = true;
    authSection.hidden = false;
    patInput.value = '';
    hideToast();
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
      await ghRequest('');
      localStorage.setItem(STORAGE_KEYS.pat, pat);
      localStorage.setItem(STORAGE_KEYS.owner, owner);
      localStorage.setItem(STORAGE_KEYS.repo, repo);
      await unlockDashboard();
    } catch (err) {
      state.pat = '';
      authError.textContent = `Accesso non riuscito (${err.message}). Controlla PAT e permessi sulla repo.`;
      authError.hidden = false;
    } finally {
      authSubmitBtn.disabled = false;
    }
  });

  logoutBtn.addEventListener('click', lockDashboard);

  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    try {
      await loadAllData();
      showToast('Stato aggiornato.');
    } catch (err) {
      showToast(`Errore aggiornamento: ${err.message}`);
    } finally {
      refreshBtn.disabled = false;
    }
  });

  syncAllBtn.addEventListener('click', async () => {
    syncAllBtn.disabled = true;
    try {
      await triggerSyncWorkflow('', false);
      showToast(
        `Sincronizzazione completa avviata. ` +
          `<a href="https://github.com/${state.owner}/${state.repo}/actions" target="_blank" rel="noopener">Apri log GitHub Actions</a>`
      );
      await loadAllData();
    } catch (err) {
      showToast(`Errore avvio sincronizzazione: ${err.message}`);
    } finally {
      syncAllBtn.disabled = false;
    }
  });

  ytPlaylistSelect.addEventListener('change', syncDestinationFields);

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

    if (!state.selectedCsvText) {
      uploadError.textContent = 'Seleziona prima un file CSV esportato da Exportify/Spotify.';
      uploadError.hidden = false;
      return;
    }

    const selectedDest = ytPlaylistSelect.value;
    let ytId = '';
    if (selectedDest === '__manual__') {
      ytId = ytPlaylistIdInput.value.trim();
    } else if (selectedDest !== '__new__') {
      ytId = selectedDest;
    }

    const name = playlistNameInput.value.trim();
    if (!name) {
      uploadError.textContent = 'Inserisci un nome per la playlist.';
      uploadError.hidden = false;
      return;
    }

    const slug = slugify(name);
    const csvFilename = `${slug}.csv`;
    const dryRun = dryRunCheck.checked;
    const syncDeletions = syncDeletionsCheck.checked;

    uploadSubmitBtn.disabled = true;
    try {
      await writeRepoFile(
        `data/csv/${csvFilename}`,
        state.selectedCsvText,
        `Carica CSV playlist ${name}`
      );

      const freshConfig = await readJsonFile('data/config.json', {
        version: 1,
        match_threshold: 85,
        playlists: [],
      });
      const playlists = freshConfig.data.playlists || [];
      const newEntry = {
        id: slug,
        name,
        csv_file: csvFilename,
        ytmusic_id: ytId,
        sync_deletions: syncDeletions,
        enabled: true,
      };
      const idx = playlists.findIndex(
        (p) => (ytId && p.ytmusic_id === ytId) || p.id === slug
      );
      const targetId = idx >= 0 ? playlists[idx].id : slug;
      if (idx >= 0) {
        playlists[idx] = { ...newEntry, id: targetId };
      } else {
        playlists.push(newEntry);
      }
      freshConfig.data.playlists = playlists;

      await writeRepoFile(
        'data/config.json',
        JSON.stringify(freshConfig.data, null, 2) + '\n',
        `Aggiorna config.json per playlist ${name}`,
        freshConfig.sha
      );

      await triggerSyncWorkflow(targetId, dryRun);

      showToast(
        `CSV caricato e sincronizzazione ${dryRun ? '(dry-run) ' : ''}avviata per <strong>${name}</strong>. ` +
          `<a href="https://github.com/${state.owner}/${state.repo}/actions" target="_blank" rel="noopener">Segui il log</a>`
      );
      await loadAllData();
    } catch (err) {
      uploadError.textContent = `Errore durante il caricamento: ${err.message}`;
      uploadError.hidden = false;
    } finally {
      uploadSubmitBtn.disabled = false;
    }
  });

  if (state.pat) {
    ownerInput.value = state.owner;
    repoInput.value = state.repo;
    unlockDashboard().catch(() => {
      lockDashboard();
    });
  }
});
