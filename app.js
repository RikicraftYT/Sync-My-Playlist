'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('sync-form');
  const sourceSelect = document.getElementById('source-platform');
  const targetSelect = document.getElementById('target-platform');
  const swapBtn = document.getElementById('swap-btn');
  const playlistInput = document.getElementById('playlist-input');
  const errorEl = document.getElementById('form-error');
  const previewSection = document.getElementById('preview-section');

  const DEMO_TRACKS = [
    { title: 'Midnight City', artist: 'M83', matched: true },
    { title: 'Time', artist: 'Hans Zimmer', matched: true },
    { title: 'Instant Crush (Live Session)', artist: 'Daft Punk feat. Julian Casablancas', matched: false },
    { title: 'Intro', artist: 'The xx', matched: true }
  ];

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  function clearError() {
    errorEl.textContent = '';
    errorEl.hidden = true;
  }

  function renderPreview(source, target, playlistName) {
    previewSection.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'preview-header';

    const title = document.createElement('h2');
    title.textContent = `Anteprima: ${playlistName}`;

    const meta = document.createElement('span');
    meta.className = 'preview-meta';
    meta.textContent = `${source} → ${target}`;

    header.append(title, meta);

    const notice = document.createElement('p');
    notice.className = 'sim-notice';
    notice.textContent =
      'Simulazione locale con dati dimostrativi: nessuna connessione API o modifica reale alle playlist è ancora attiva.';

    const list = document.createElement('ul');
    list.className = 'track-list';

    DEMO_TRACKS.forEach((track) => {
      const item = document.createElement('li');
      item.className = 'track-item';

      const info = document.createElement('div');
      info.className = 'track-info';

      const trackTitle = document.createElement('span');
      trackTitle.className = 'track-title';
      trackTitle.textContent = track.title;

      const trackArtist = document.createElement('span');
      trackArtist.className = 'track-artist';
      trackArtist.textContent = track.artist;

      info.append(trackTitle, trackArtist);

      const pill = document.createElement('span');
      pill.className = `status-pill ${track.matched ? 'status-ok' : 'status-check'}`;
      pill.textContent = track.matched ? 'Trovato' : 'Da verificare';

      item.append(info, pill);
      list.appendChild(item);
    });

    previewSection.append(header, notice, list);
  }

  swapBtn.addEventListener('click', () => {
    const prevSource = sourceSelect.value;
    sourceSelect.value = targetSelect.value;
    targetSelect.value = prevSource;
    clearError();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearError();

    const source = sourceSelect.value;
    const target = targetSelect.value;
    const playlistRaw = playlistInput.value.trim();

    if (source === target) {
      showError('Scegli due piattaforme diverse per la sorgente e la destinazione.');
      return;
    }

    const playlistLabel = playlistRaw || 'Playlist dimostrativa';
    renderPreview(source, target, playlistLabel);
  });
});
