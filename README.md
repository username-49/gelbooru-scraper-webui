# Gelbooru Scraper

A self-hosted, minimal Flask web UI for searching, previewing and
batch-downloading media from [gelbooru.com](https://gelbooru.com).

![stack](https://img.shields.io/badge/Flask-3.1-000) ![python](https://img.shields.io/badge/Python-3.14-3776AB)

## Features

- **Search** by tags (`space` = AND, `-tag` excludes, `~tag` OR) with a live
  tag autocomplete dropdown that matches **anywhere in the tag name** — typing
  `vert_` suggests `hayabusa_(vert_320)` as well as prefix matches (substring
  hits are marked *contains*) — plus a rating filter (All / General / Sensitive
  / Questionable / Explicit) and 24/48/96 posts per page in API mode.
- **Two data sources, automatically chosen**
  - **API mode** when a Gelbooru API key + user ID are configured
    (`page=dapi`, complete metadata: file size, dimensions, source, score…).
  - **Anonymous HTML fallback** otherwise: parses the public listing pages
    (42 posts/page) and lazily fetches each post page for full details.
- **Fluid results grid** with lazy-loaded thumbnails, rating / video / score
  badges, **resolution (W×H) on each card**, per-card selection checkbox and
  quick-download button.
- **Fullscreen preview lightbox** with the full image or an inline video player.
  The media-information panel opens first with **tags at the top**, colour-coded
  by category (artist / character / copyright / general / meta) and each tag
  shows its post count in compact form (e.g. `100`, `1.2k`, `100k`, `1M`),
  followed by the
  details (score, dimensions, file size, type, posted date, uploader, MD5,
  source). Tap or click any tag for a small menu to **search posts with that
  tag** or **copy the tag** to the clipboard. Click the image/video (or
  the chevron, Info button, or `I`) to hide the panel and view the media
  fullscreen. On portrait phones the information sheet slides up from below
  and the media area resizes above it, so the panel never covers the media;
  tap the media to hide it again or swipe up to bring it back. Works in
  portrait and landscape. No side arrows and no horizontal swipe navigation —
  browse with `←`/`→` keys or the `n / total` counter. `Esc` closes.
- **Batch downloads**: select posts across pages, queue them as jobs, watch
  live per-item and overall progress in the slide-over Downloads drawer,
  cancel or remove jobs, skip already-saved files, optional `.json` metadata
  sidecars (atomic `.part` → final rename). Choose a **custom download folder**
  from the selection bar (or the Downloads drawer); the path is created if
  missing, validates writability, and is remembered between restarts.
- **Settings modal** to enter/test/save the API key and user ID, or disconnect
  to return to anonymous mode. Credentials are stored only on this device in
  `config.json` (mode 0600) and only ever sent to `gelbooru.com`.
- **Media proxy** (`/api/media`) forwards `Referer: https://gelbooru.com/`
  with range support so previews/videos work despite hotlink protection.

## Run

Requires Python 3.10+.

```sh
pip install -r requirements.txt
./run.sh
```

`run.sh` uses `$PYTHON` if set, otherwise `./.venv/bin/python` when present,
then `python3` / `python` from `PATH`. Extra arguments are passed through to
`app.py`; if the script cannot be executed directly (for example on Termux),
run it as `sh run.sh [flags]` instead.

Then open <http://127.0.0.1:5000> on this device. The server listens on
localhost only by default. To reach it from another phone/PC on the same
Wi-Fi/LAN (e.g. `http://192.168.1.20:5000`), start it in public mode:

```sh
./run.sh --public
```

CLI flags (passed through by `run.sh` to `app.py`):

| Flag | Meaning |
| --- | --- |
| `--private` | Bind to `127.0.0.1` only (default; this device only) |
| `--public` | Bind to `0.0.0.0` (all interfaces, reachable on the LAN) |
| `--port N` | Listen on port `N` (overrides `PORT`) |

`--private` and `--public` are mutually exclusive. If neither is given,
`HOST` (default `127.0.0.1`) is used as before. There is no login, so anyone
who can reach a publicly bound port can open the UI, change settings and use
the saved API credentials — only use `--public` on a network you trust.

Environment overrides: `PYTHON` (interpreter for `run.sh`), `HOST` (default
`127.0.0.1`, this device only; set `0.0.0.0` for all interfaces), `PORT`
(default `5000`),
`DOWNLOAD_DIR` (default `./downloads`), `DOWNLOAD_WORKERS` (default `3`),
`GELBOORU_API_KEY` / `GELBOORU_USER_ID` (override stored credentials),
`FLASK_DEBUG=1`.

`run.sh` writes its PID to `server.pid`, so stop it with
`kill "$(cat server.pid)"`.

## API key

Gelbooru's JSON API rejects anonymous requests (HTTP 401). Get a free API key
from **My Account → Options → API Access** and find your numeric user ID on
the same page, then enter both in **Settings** (top-right gear) and press
**Test connection** → **Save**. Without credentials the app runs in anonymous
HTML mode automatically.

## Files

```
app.py            Flask routes + media proxy
gelbooru.py       API + HTML client, parsers, credential storage
downloads.py      Background worker pool / job progress
templates/index.html
static/style.css  static/app.js
run.sh            launcher
requirements.txt  Python dependencies
.gitignore        keeps local state out of git
```

Local runtime files are created as needed and are git-ignored:

- `config.json` — saved API credentials (chmod 600, never commit)
- `settings.json` — saved custom download folder
- `downloads/` — default folder for saved media (+ optional `.json` sidecars)
- `server.log`, `server.pid`, `.venv/`

## HTTP API (used by the UI)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | status, active mode |
| GET/POST | `/api/config` | read settings / save credentials (`clear: true` disconnects) |
| POST | `/api/config/test` | validate API key + user ID |
| GET | `/api/search?tags=&rating=&page=&limit=` | search posts |
| GET | `/api/post/<id>` | full details for one post |
| GET | `/api/autocomplete?q=` | tag suggestions (prefix + substring matches) |
| GET | `/api/media?url=` | streaming media proxy (gelbooru.com hosts only) |
| GET/POST | `/api/downloads` | list jobs / create batch job |
| POST | `/api/downloads/dir` | set or reset (`path: ""`) the download folder |
| GET | `/api/downloads/<id>` | poll one job |
| POST | `/api/downloads/<id>/cancel` | cancel a job |
| DELETE | `/api/downloads/<id>` | remove a finished job |
| POST | `/api/downloads/clear-finished` | remove all finished jobs |
