# Sync My Playlist

Web app personale e gratuita per trasferire e sincronizzare playlist da Spotify (via export CSV) verso YouTube Music, evitando versioni live, remix o video non ufficiali.

- **Sito live:** https://rikicraftyt.github.io/Sync-My-Playlist/

## Funzionalità principali
- Caricamento diretto del file CSV esportato da Spotify/Exportify dall'interfaccia web.
- Filtro automatico anti-versioni strane (controllo durata, parole chiave live/remix/cover/sped-up e ricerca nella categoria brani ufficiali).
- Memoria permanente degli abbinamenti già verificati.
- Coda di revisione manuale per i brani dubbi con anteprima dei candidati trovati.
- Sincronizzazione delle aggiunte e delle rimozioni su YouTube Music tramite automazione giornaliera o avvio immediato.
- Attivazione/disattivazione delle singole playlist senza rimuoverle.

## Come funziona

Questa repo contiene solo la web app statica (`index.html`, `app.js`, `style.css`), pubblicata con GitHub Pages.
I dati e l'automazione stanno in una **repo privata separata** (predefinita: `RikicraftYT/Sync-My-Playlist-Data`), che la web app legge e scrive tramite l'API di GitHub.

Struttura attesa della repo dati (sul branch predefinito):

| Percorso | Contenuto |
| --- | --- |
| `data/config.json` | Playlist configurate (`id`, `name`, `csv_file`, `ytmusic_id`, `sync_deletions`, `enabled`) |
| `data/csv/<id>.csv` | CSV caricati dalla web app |
| `data/mappings.json` | Abbinamenti brano → video YouTube Music già verificati |
| `data/review_queue.json` | Brani dubbi da confermare a mano |
| `data/status.json` | Esito dell'ultima sincronizzazione |
| `data/yt_playlists.json` | Elenco delle playlist del tuo account YouTube Music |
| `.github/workflows/sync.yml` | Workflow di sincronizzazione |

Il workflow `sync.yml` deve accettare `workflow_dispatch` con questi input:

- `playlist`: ID della playlist da sincronizzare (vuoto = tutte);
- `dry_run`: booleano; la web app invia sempre `false`;
- `refresh_yt_only`: booleano; se `true` aggiorna solo `data/yt_playlists.json`.

## Token di accesso (PAT)

Usa un **fine-grained personal access token** limitato alla sola repo dati, con:

- *Contents*: lettura e scrittura;
- *Actions*: lettura e scrittura;
- *Metadata*: sola lettura (obbligatorio);
- *Secrets*: lettura e scrittura (solo per rinnovare l'accesso a YouTube Music dalla pagina).

Il token resta salvato solo nel `localStorage` del browser che usi. Al login la web app verifica che il token possa scrivere nella repo e vedere il workflow.
Premi **Disconnetti** sui dispositivi condivisi.

## Protezioni

- Cambiare la playlist YouTube Music collegata chiede conferma, e avvisa se la rimozione è attiva o se quella playlist è già usata da un'altra.
- Se il backend blocca una rimozione massiccia (più del 30% dei brani), la scheda della playlist mostra l'avviso e il pulsante **Consenti rimozione**: autorizza la rimozione per 2 ore e avvia la sincronizzazione.
- "Rimuovi" cancella anche il CSV della playlist, se non è usato da altre.

## Note sulla sicurezza

- La pagina ha una Content-Security-Policy restrittiva: carica solo i propri file e contatta solo `api.github.com`.
- Tutti i dati letti dalla repo (titoli dei brani, nomi delle playlist, messaggi di errore) vengono mostrati come testo, mai come HTML. Si aprono solo link `https`.

## Note d'uso

- L'elenco delle playlist YouTube Music (con le copertine) si aggiorna da solo a ogni sincronizzazione e, all'apertura della pagina, se è vuoto o più vecchio di 12 ore (al massimo una volta ogni 10 minuti). Il pulsante ⟳ lo aggiorna subito.
- Ogni playlist configurata ha il menu **Collegata a** per sceglierne la destinazione dall'elenco di YouTube Music, senza scrivere ID a mano.
- Se compare l'errore "Sessione YouTube Music non autenticata", l'accesso salvato nel secret `YTMUSIC_HEADERS_JSON` è scaduto: rinnovalo dalla sezione **Accesso YouTube Music** della dashboard (si apre da sola quando l'accesso è scaduto). Incolli le intestazioni di una richiesta `browse` copiate da una finestra in incognito; la pagina le converte nel formato di ytmusicapi, le cifra con la chiave pubblica della repo (libsodium sealed box) e aggiorna il secret, poi verifica l'accesso. Serve il permesso *Secrets* (lettura e scrittura) sul token. In alternativa resta lo script `scripts/setup_ytmusic.py` della repo dati.
- Se ricarichi un CSV con lo stesso nome di una playlist già configurata, viene aggiornata la stessa playlist YouTube Music e non ne viene creata una nuova.
- Con l'opzione **Rimuovi i brani tolti dal CSV** attiva, collegando una playlist YouTube già esistente vengono rimossi tutti i suoi brani che non sono nel CSV. La web app chiede conferma prima di procedere.

## Test

Test del browser con dati simulati (nessuna chiamata reale a GitHub):

```bash
npm install
npx playwright install chromium
npm test
```

Girano anche su GitHub Actions a ogni push (`.github/workflows/test.yml`).

## Crediti

Font [Manrope](https://github.com/googlefonts/manrope), incluso in `fonts/` con licenza SIL Open Font License 1.1 (`fonts/OFL.txt`).

Cifratura del secret: [TweetNaCl.js](https://github.com/dchest/tweetnacl-js) 1.0.3 (pubblico dominio, `vendor/tweetnacl/`) e [blakejs](https://github.com/dcposch/blakejs) 1.2.1 (MIT, `vendor/blakejs/`), inclusi nella repo perché la Content-Security-Policy permette solo script locali.
