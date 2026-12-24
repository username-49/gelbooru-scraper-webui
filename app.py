"""Gelbooru Scraper — Flask backend.

Endpoints
---------
GET  /                          Web UI
GET  /api/config                Effective mode + non-secret settings
POST /api/config                Save API key / user id (or disconnect)
POST /api/config/test           Test API credentials without necessarily saving
GET  /api/search                Search posts (API if key configured, else HTML)
GET  /api/post/<id>             Full media details for one post
GET  /api/autocomplete?q=       Tag suggestions
GET  /api/media?url=            Streaming media proxy (whitelisted hosts)
GET  /api/downloads             List download jobs
POST /api/downloads             Create a batch download job
GET  /api/downloads/<id>        Poll one job
POST /api/downloads/<id>/cancel Cancel a job
DELETE /api/downloads/<id>      Remove a finished job
POST /api/downloads/clear-finished  Remove all finished jobs
GET  /api/health                Health check
"""
from __future__ import annotations

import argparse
import mimetypes
import os
import sys
import urllib.parse

from flask import Flask, Response, jsonify, render_template, request, stream_with_context

import gelbooru
import downloads
from gelbooru import GelbooruError

APP_DIR = os.path.dirname(os.path.abspath(__file__))


def _read_env_int(name: str, default: int) -> int:
    """Read an optional integer environment variable with a clear error."""
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        print(f"Error: {name} must be an integer, got {raw!r}.", file=sys.stderr)
        raise SystemExit(2) from None


DOWNLOAD_DIR = os.environ.get("DOWNLOAD_DIR", os.path.join(APP_DIR, "downloads"))
DOWNLOAD_WORKERS = _read_env_int("DOWNLOAD_WORKERS", 3)
VERSION = "1.2.5"

app = Flask(__name__)
app.json.sort_keys = False
app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 * 1024  # JSON bodies only

manager = downloads.DownloadManager(
    DOWNLOAD_DIR,
    max_workers=DOWNLOAD_WORKERS,
    settings_path=os.path.join(APP_DIR, "settings.json"),
)


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _error(message: str, status: int = 400):
    return jsonify({"error": message}), status


def _public_config() -> dict:
    creds = gelbooru.get_credentials()
    key = creds["api_key"]
    return {
        "mode": gelbooru.mode(),
        "api_key_set": bool(key and creds["user_id"]),
        "api_key_last4": key[-4:] if key else "",
        "user_id": creds["user_id"] if key else "",
        **manager.dir_info(),
        "download_workers": manager.max_workers,
        "html_per_page": gelbooru.HTML_PER_PAGE,
        "api_max_limit": gelbooru.API_MAX_LIMIT,
        "version": VERSION,
    }


@app.errorhandler(GelbooruError)
def _handle_gelbooru_error(exc: GelbooruError):
    status = exc.status if exc.status in (400, 404, 429) else 502
    return jsonify({"error": str(exc)}), status


@app.after_request
def _security_headers(resp: Response):
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "no-referrer")
    return resp


# --------------------------------------------------------------------------- #
# Pages
# --------------------------------------------------------------------------- #
@app.get("/")
def index():
    return render_template("index.html", config=_public_config())


# --------------------------------------------------------------------------- #
# Config / credentials
# --------------------------------------------------------------------------- #
@app.get("/api/config")
def api_config():
    return jsonify(_public_config())


@app.post("/api/config")
def api_config_save():
    body = request.get_json(silent=True) or {}
    if body.get("clear"):
        gelbooru.clear_cache()
        gelbooru.set_credentials("", "")
        return jsonify({"ok": True, "config": _public_config()})

    api_key = str(body.get("api_key") or "").strip()
    user_id = str(body.get("user_id") or "").strip()
    current = gelbooru.get_credentials()
    if not api_key and current["api_key"] and gelbooru.credentials_configured():
        api_key = current["api_key"]  # blank key keeps the saved one
    if not api_key or not user_id:
        return _error("Both an API key and a user ID are required.", 400)
    if len(api_key) > 200 or len(user_id) > 64:
        return _error("API key or user ID is too long.", 400)
    gelbooru.clear_cache()
    gelbooru.set_credentials(api_key, user_id)
    return jsonify({"ok": True, "config": _public_config()})


@app.post("/api/config/test")
def api_config_test():
    body = request.get_json(silent=True) or {}
    saved = gelbooru.get_credentials()
    api_key = str(body.get("api_key") or "").strip() or saved["api_key"]
    user_id = str(body.get("user_id") or "").strip() or saved["user_id"]
    if not api_key or not user_id:
        return jsonify({"ok": False, "error": "Enter both an API key and a user ID first."})
    try:
        gelbooru.test_credentials(api_key, user_id)
    except GelbooruError as exc:
        return jsonify({"ok": False, "error": str(exc)})
    return jsonify({"ok": True, "message": "Credentials accepted by the Gelbooru API."})


# --------------------------------------------------------------------------- #
# Search / posts / tags
# --------------------------------------------------------------------------- #
@app.get("/api/search")
def api_search():
    tags = request.args.get("tags", "")[:500]
    rating = request.args.get("rating", "general").strip().lower()
    if rating not in ("all", *gelbooru.FILTER_RATINGS):
        rating = "general"
    try:
        page = int(request.args.get("page", "1"))
    except ValueError:
        page = 1
    try:
        limit = int(request.args.get("limit", "24"))
    except ValueError:
        limit = 24
    page = max(1, min(page, 5000))
    limit = max(1, min(limit, gelbooru.API_MAX_LIMIT))
    result = gelbooru.search(tags=tags, page=page, limit=limit, rating="" if rating == "all" else rating)
    result["rating_filter"] = rating
    return jsonify(result)


@app.get("/api/post/<int:pid>")
def api_post(pid: int):
    return jsonify(gelbooru.resolve_post(pid, with_tag_types=True))


@app.get("/api/autocomplete")
def api_autocomplete():
    return jsonify({"suggestions": gelbooru.autocomplete(request.args.get("q", ""))})


# --------------------------------------------------------------------------- #
# Media streaming proxy (preview thumbnails, samples, videos)
# --------------------------------------------------------------------------- #
@app.get("/api/media")
def api_media():
    url = request.args.get("url", "")
    if not gelbooru.is_gelbooru_media_url(url):
        return _error("Only Gelbooru media URLs (images, samples, thumbnails, videos) can be proxied.", 400)

    headers = {"Referer": gelbooru.MEDIA_REFERER, "Accept": "*/*"}
    range_header = request.headers.get("Range")
    if range_header:
        headers["Range"] = range_header
    try:
        upstream = gelbooru.open_url(
            url,
            headers=headers,
            timeout=30,
            redirect_validator=gelbooru.is_gelbooru_media_url,
        )
    except GelbooruError as exc:
        status = exc.status if exc.status in (404, 416, 429) else 502
        return _error(str(exc), status)

    up_headers = upstream.headers
    content_type = up_headers.get("Content-Type", "")
    if not content_type or content_type.startswith("text/") or "html" in content_type.lower():
        guessed = mimetypes.guess_type(urllib.parse.urlsplit(url).path)[0]
        content_type = guessed or "application/octet-stream"

    def generate():
        try:
            while True:
                chunk = upstream.read(64 * 1024)
                if not chunk:
                    break
                yield chunk
        except Exception:
            pass
        finally:
            try:
                upstream.close()
            except Exception:
                pass

    resp = Response(stream_with_context(generate()), status=upstream.status)
    resp.headers["Content-Type"] = content_type
    for name in ("Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"):
        value = up_headers.get(name)
        if value:
            resp.headers[name] = value
    resp.headers["Content-Disposition"] = "inline"
    resp.headers["Cache-Control"] = "no-store" if range_header else "public, max-age=86400, immutable"
    return resp


# --------------------------------------------------------------------------- #
# Downloads
# --------------------------------------------------------------------------- #
def _downloads_payload() -> dict:
    return {
        "jobs": manager.list_jobs(),
        **manager.dir_info(),
        "workers": manager.max_workers,
    }


@app.get("/api/downloads")
def api_downloads():
    return jsonify(_downloads_payload())


@app.post("/api/downloads/dir")
def api_downloads_dir():
    body = request.get_json(silent=True) or {}
    path = str(body.get("path") or "")[:500]
    try:
        info = manager.set_download_dir(path)
    except ValueError as exc:
        return _error(str(exc), 400)
    return jsonify({"ok": True, **info})


@app.post("/api/downloads")
def api_downloads_create():
    body = request.get_json(silent=True) or {}
    items = body.get("items")
    options = body.get("options") if isinstance(body.get("options"), dict) else {}
    job_options = {"save_metadata": bool(options.get("save_metadata", True))}
    if options.get("download_dir"):
        job_options["download_dir"] = str(options.get("download_dir"))[:500]
    try:
        job = manager.create_job(items, job_options)
    except ValueError as exc:
        return _error(str(exc), 400)
    return jsonify({"ok": True, "job": job, "jobs": manager.list_jobs()}), 201


@app.get("/api/downloads/<job_id>")
def api_downloads_get(job_id: str):
    job = manager.get_job(job_id)
    if not job:
        return _error("Download job not found.", 404)
    return jsonify(job)


@app.post("/api/downloads/<job_id>/cancel")
def api_downloads_cancel(job_id: str):
    job = manager.cancel(job_id)
    if not job:
        return _error("Download job not found.", 404)
    return jsonify({"ok": True, "job": job, "jobs": manager.list_jobs()})


@app.delete("/api/downloads/<job_id>")
def api_downloads_delete(job_id: str):
    ok, message = manager.remove(job_id)
    if not ok:
        status = 404 if message == "Job not found." else 409
        return _error(message, status)
    return jsonify({"ok": True, "jobs": manager.list_jobs()})


@app.post("/api/downloads/clear-finished")
def api_downloads_clear():
    removed = manager.clear_finished()
    return jsonify({"ok": True, "removed": removed, "jobs": manager.list_jobs()})


@app.get("/api/health")
def api_health():
    return jsonify({"status": "ok", "mode": gelbooru.mode(), "version": VERSION})


def _parse_launch_args(argv=None) -> tuple[str, int]:
    """Resolve bind host/port from CLI flags and HOST/PORT env vars.

    --private (default): listen on 127.0.0.1 only, this device only.
    --public:            listen on 0.0.0.0, reachable from the local network.
    """
    parser = argparse.ArgumentParser(
        prog="app.py",
        description="Gelbooru Scraper web server. Listens on localhost by default.",
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument(
        "--private",
        action="store_true",
        help="Bind to 127.0.0.1 only (this device only; default).",
    )
    group.add_argument(
        "--public",
        action="store_true",
        help="Bind to 0.0.0.0 (all interfaces; reachable on the local network, no login).",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help="TCP port (default: $PORT or 5000).",
    )
    args = parser.parse_args(argv)
    if args.private:
        host = "127.0.0.1"
    elif args.public:
        host = "0.0.0.0"
    else:
        host = os.environ.get("HOST", "127.0.0.1")
    port = args.port if args.port is not None else _read_env_int("PORT", 5000)
    if not 1 <= port <= 65535:
        parser.error("Port must be between 1 and 65535.")
    return host, port


def main(argv=None) -> None:
    host, port = _parse_launch_args(argv)
    debug = os.environ.get("FLASK_DEBUG", "0") == "1"
    print(f"Gelbooru Scraper listening on http://{host}:{port} ({'public/LAN' if host == '0.0.0.0' else host})", flush=True)
    app.run(host=host, port=port, debug=debug, threaded=True)


if __name__ == "__main__":
    main()
