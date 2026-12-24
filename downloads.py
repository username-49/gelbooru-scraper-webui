"""Background batch download manager for the Gelbooru scraper.

* Jobs are queued and processed by a small pool of daemon worker threads.
* Every item reports live progress (bytes / total bytes) for the UI.
* Completed files are written to ``download_dir`` via a ``.part`` temp file;
  existing identical files are skipped. Optional ``<file>.json`` sidecars
  store the post metadata.
"""
from __future__ import annotations

import json
import os
import queue
import re
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

import gelbooru

CHUNK = 64 * 1024
TERMINAL = {"done", "skipped", "error", "cancelled"}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _safe_name(text: str, limit: int = 40) -> str:
    keep = [c if (c.isalnum() or c in "-_") else "_" for c in text]
    out = "".join(keep).strip("_")
    while "__" in out:
        out = out.replace("__", "_")
    return out[:limit] or "post"


class DownloadManager:
    def __init__(
        self,
        download_dir: str,
        max_workers: int = 3,
        history_limit: int = 25,
        settings_path: str | None = None,
    ):
        self.default_dir = os.path.abspath(os.path.expanduser(download_dir))
        os.makedirs(self.default_dir, exist_ok=True)
        self.settings_path = settings_path
        self.max_workers = max(1, min(8, int(max_workers)))
        self.history_limit = history_limit
        self._lock = threading.RLock()
        self._jobs: dict[str, dict] = {}
        self._order: list[str] = []  # newest first
        self.download_dir = self.default_dir
        saved = self._load_saved_dir()
        if saved:
            try:
                self.download_dir = self._prepare_dir(saved)
            except ValueError:
                self.download_dir = self.default_dir
        self._queue: "queue.Queue[tuple[str, int]]" = queue.Queue()
        for i in range(self.max_workers):
            t = threading.Thread(target=self._worker, name=f"dl-worker-{i + 1}", daemon=True)
            t.start()

    # ------------------------------------------------------------------ #
    # Download folder settings
    # ------------------------------------------------------------------ #
    @staticmethod
    def _prepare_dir(path: str) -> str:
        """Validate/create a download folder and confirm it is writable."""
        raw = str(path or "").strip()
        if not raw:
            raise ValueError("Enter a folder path.")
        if "\x00" in raw:
            raise ValueError("The folder path contains invalid characters.")
        if len(raw) > 500:
            raise ValueError("The folder path is too long (500 characters max).")
        expanded = os.path.expanduser(raw)
        if not os.path.isabs(expanded):
            raise ValueError("The folder path must be absolute (start with /).")
        target = os.path.abspath(os.path.normpath(expanded))
        if target == "/" or target in ("/proc", "/sys", "/dev") or target.startswith(("/proc/", "/sys/", "/dev/")):
            raise ValueError("That location cannot be used for downloads.")
        if os.path.exists(target) and not os.path.isdir(target):
            raise ValueError("That path exists but is not a folder.")
        try:
            os.makedirs(target, exist_ok=True)
        except OSError as exc:
            raise ValueError(f"Cannot create folder: {exc.strerror or exc}") from exc
        probe = os.path.join(target, f".gs_write_test_{os.getpid()}_{uuid.uuid4().hex[:6]}")
        try:
            with open(probe, "wb") as fh:
                fh.write(b"ok")
        except OSError as exc:
            raise ValueError(f"Folder is not writable: {exc.strerror or exc}") from exc
        finally:
            try:
                os.remove(probe)
            except OSError:
                pass
        return target

    def _load_saved_dir(self) -> str:
        if not self.settings_path or not os.path.isfile(self.settings_path):
            return ""
        try:
            with open(self.settings_path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
        except (OSError, ValueError):
            return ""
        if not isinstance(data, dict):
            return ""
        return str(data.get("download_dir") or "").strip()

    def _save_saved_dir(self, custom_dir: str) -> None:
        if not self.settings_path:
            return
        try:
            tmp = self.settings_path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump({"download_dir": custom_dir}, fh, indent=2)
            try:
                os.chmod(tmp, 0o600)
            except OSError:
                pass
            os.replace(tmp, self.settings_path)
        except OSError:
            pass

    def dir_info(self) -> dict:
        with self._lock:
            current = self.download_dir
        return {
            "download_dir": current,
            "default_download_dir": self.default_dir,
            "custom_download_dir": current != self.default_dir,
        }

    def set_download_dir(self, path: str) -> dict:
        """Change the folder used for future downloads (empty resets to default)."""
        raw = str(path or "").strip()
        if not raw:
            try:
                os.makedirs(self.default_dir, exist_ok=True)
            except OSError as exc:
                raise ValueError(f"Cannot create default folder: {exc.strerror or exc}") from exc
            target = self.default_dir
        else:
            target = self._prepare_dir(raw)
        with self._lock:
            self.download_dir = target
        self._save_saved_dir("" if target == self.default_dir else target)
        return self.dir_info()

    # ------------------------------------------------------------------ #
    # Public API
    # ------------------------------------------------------------------ #
    def create_job(self, items: list, options: dict | None = None) -> dict:
        options = options or {}
        if not isinstance(items, list) or not items:
            raise ValueError("No items were provided for download.")
        override = str(options.get("download_dir") or "").strip()
        if override:
            dest_dir = self._prepare_dir(override)
        else:
            with self._lock:
                dest_dir = self.download_dir
        clean: list[dict] = []
        seen: set[int] = set()
        for raw in items:
            if not isinstance(raw, dict):
                continue
            pid = gelbooru._int(raw.get("id"))
            if pid <= 0 or pid in seen:
                continue
            seen.add(pid)
            clean.append(
                {
                    "post_id": pid,
                    "status": "queued",
                    "bytes": 0,
                    "total_bytes": max(0, gelbooru._int(raw.get("file_size"))),
                    "error": None,
                    "filename": None,
                    "title": str(raw.get("title") or "")[:120],
                    "ext": str(raw.get("ext") or "")[:8],
                    "preview_url": str(raw.get("preview_url") or ""),
                    "is_video": raw.get("is_video") if isinstance(raw.get("is_video"), bool) else None,
                    "file_url": str(raw.get("file_url") or ""),
                    "detail": bool(raw.get("detail")),
                    "hint": raw,  # full normalized post, used for resolution/metadata
                }
            )
            if len(clean) >= 1000:
                break
        if not clean:
            raise ValueError("No valid post IDs were found in the request.")

        job = {
            "id": uuid.uuid4().hex[:10],
            "created_at": _now(),
            "finished_at": None,
            "status": "queued",
            "save_metadata": bool(options.get("save_metadata", True)),
            "download_dir": dest_dir,
            "total": len(clean),
            "items": clean,
            "_cancel": threading.Event(),
        }
        with self._lock:
            self._jobs[job["id"]] = job
            self._order.insert(0, job["id"])
            self._trim_history()
        for idx in range(len(clean)):
            self._queue.put((job["id"], idx))
        return self._public(job)

    def list_jobs(self) -> list[dict]:
        with self._lock:
            return [self._public(self._jobs[jid]) for jid in self._order if jid in self._jobs]

    def get_job(self, job_id: str) -> dict | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return self._public(job) if job else None

    def cancel(self, job_id: str) -> dict | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None
            if job["status"] in ("completed", "cancelled"):
                return self._public(job)
            job["_cancel"].set()
            job["status"] = "cancelled"
            for item in job["items"]:
                if item["status"] == "queued":
                    item["status"] = "cancelled"
            self._finalize_locked(job)
            return self._public(job)

    def remove(self, job_id: str) -> tuple[bool, str]:
        """Remove a finished job from history. Returns (ok, error_message)."""
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return False, "Job not found."
            counts = self._counts(job)
            if counts["queued"] or counts["downloading"]:
                return False, "Cancel the job before removing it."
            self._jobs.pop(job_id, None)
            if job_id in self._order:
                self._order.remove(job_id)
            return True, ""

    def clear_finished(self) -> int:
        removed = 0
        with self._lock:
            for job_id in list(self._order):
                job = self._jobs.get(job_id)
                if not job:
                    self._order.remove(job_id)
                    continue
                counts = self._counts(job)
                if not counts["queued"] and not counts["downloading"]:
                    self._jobs.pop(job_id, None)
                    self._order.remove(job_id)
                    removed += 1
        return removed

    # ------------------------------------------------------------------ #
    # Internals
    # ------------------------------------------------------------------ #
    def _trim_history(self) -> None:
        while len(self._order) > self.history_limit:
            for jid in reversed(self._order):
                job = self._jobs.get(jid)
                if job:
                    counts = self._counts(job)
                    if counts["queued"] or counts["downloading"]:
                        continue  # never drop active jobs
                self._order.remove(jid)
                self._jobs.pop(jid, None)
                break
            else:
                break

    @staticmethod
    def _counts(job: dict) -> dict[str, int]:
        counts = {"queued": 0, "downloading": 0, "done": 0, "skipped": 0, "error": 0, "cancelled": 0}
        for item in job["items"]:
            st = item["status"]
            counts[st] = counts.get(st, 0) + 1
        return counts

    def _public(self, job: dict) -> dict:
        counts = self._counts(job)
        status = job["status"]
        active = counts["queued"] + counts["downloading"] > 0
        if not active:
            if job["_cancel"].is_set() and counts["cancelled"]:
                status = "cancelled"
            elif status in ("queued", "running", "cancelled"):
                status = "completed"
        elif status != "cancelled":
            status = "running"
        items = []
        for item in job["items"]:
            items.append(
                {
                    "post_id": item["post_id"],
                    "status": item["status"],
                    "bytes": item["bytes"],
                    "total_bytes": item["total_bytes"],
                    "error": item["error"],
                    "filename": item["filename"],
                    "title": item["title"],
                    "ext": item["ext"],
                    "preview_url": item["preview_url"],
                    "is_video": item["is_video"],
                    "post_url": gelbooru.post_url(item["post_id"]),
                }
            )
        return {
            "id": job["id"],
            "created_at": job["created_at"],
            "finished_at": job["finished_at"],
            "status": status,
            "save_metadata": job["save_metadata"],
            "download_dir": job.get("download_dir") or self.download_dir,
            "total": job["total"],
            "counts": counts,
            "bytes_downloaded": sum(i["bytes"] for i in job["items"]),
            "bytes_total": sum(i["total_bytes"] for i in job["items"]),
            "items": items,
        }

    def _worker(self) -> None:
        while True:
            job_id, idx = self._queue.get()
            try:
                self._process(job_id, idx)
            except Exception as exc:  # keep the worker alive no matter what
                try:
                    with self._lock:
                        job = self._jobs.get(job_id)
                        if job:
                            item = job["items"][idx]
                            if item["status"] not in TERMINAL:
                                item["status"] = "error"
                                item["error"] = f"Unexpected error: {exc}"
                            self._finalize_locked(job)
                except Exception:
                    pass
            finally:
                self._queue.task_done()

    def _finalize_locked(self, job: dict) -> None:
        counts = self._counts(job)
        if counts["queued"] == 0 and counts["downloading"] == 0:
            if job["finished_at"] is None:
                job["finished_at"] = _now()
            if job["_cancel"].is_set() and counts["cancelled"]:
                job["status"] = "cancelled"
            elif job["status"] in ("queued", "running", "cancelled"):
                job["status"] = "completed"

    def _fail(self, job: dict, item: dict, message: str) -> None:
        with self._lock:
            item["status"] = "error"
            item["error"] = message[:300]
            self._finalize_locked(job)

    def _process(self, job_id: str, idx: int) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            item = job["items"][idx]
            if job["_cancel"].is_set():
                if item["status"] == "queued":
                    item["status"] = "cancelled"
                self._finalize_locked(job)
                return
            item["status"] = "downloading"
            hint = item.pop("hint", None) or {}
            save_metadata = job["save_metadata"]
            pid = item["post_id"]
            dest_dir = job.get("download_dir") or self.download_dir

        # ---- resolve full post details (network call; never under lock) --- #
        try:
            post = gelbooru.resolve_post(pid, hint)
        except gelbooru.GelbooruError as exc:
            self._fail(job, item, str(exc))
            return
        except Exception as exc:
            self._fail(job, item, f"Could not resolve post details: {exc}")
            return

        if job["_cancel"].is_set():
            with self._lock:
                item["status"] = "cancelled"
                self._finalize_locked(job)
            return

        url = str(post.get("file_url") or "")
        if not gelbooru.is_gelbooru_media_url(url):
            self._fail(job, item, "No valid Gelbooru media URL found for this post.")
            return

        ext = str(post.get("ext") or item["ext"] or "").lower()
        if not ext or not ext.isalnum():
            ext = "bin"
        md5 = str(post.get("md5") or "").strip().lower()
        if not re.fullmatch(r"[0-9a-f]{32}", md5):
            md5 = ""
        stem = f"{pid}_{md5[:12]}" if md5 else f"{pid}"
        filename = f"{stem}.{ext}"
        dest = os.path.join(dest_dir, filename)
        # Unique temp file so concurrent jobs for the same post cannot collide.
        tmp = f"{dest}.{job['id']}.{idx}.part"
        known_total = gelbooru._int(post.get("file_size")) or gelbooru._int(item.get("total_bytes"))

        with self._lock:
            item["ext"] = ext
            item["is_video"] = post.get("is_video")
            item["filename"] = filename
            if known_total and not item["total_bytes"]:
                item["total_bytes"] = known_total

        # ---- skip files we already have ----------------------------------- #
        if os.path.isfile(dest):
            size = os.path.getsize(dest)
            if size > 0 and (not known_total or size == known_total):
                with self._lock:
                    item["status"] = "skipped"
                    item["bytes"] = size
                    item["total_bytes"] = size
                    if save_metadata:
                        self._write_metadata(dest_dir, stem, post, filename, size)
                    self._finalize_locked(job)
                return

        # ---- stream the file ---------------------------------------------- #
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": gelbooru.UA,
                "Referer": gelbooru.MEDIA_REFERER,
                "Accept": "*/*",
            },
        )
        try:
            resp = urllib.request.urlopen(req, timeout=30)
        except urllib.error.HTTPError as exc:
            exc.close()
            self._fail(job, item, f"Media server returned HTTP {exc.code}.")
            return
        except Exception as exc:
            self._fail(job, item, f"Network error: {exc}")
            return

        cancelled = False
        try:
            content_length = gelbooru._int(resp.headers.get("Content-Length"))
            total = content_length or known_total
            with self._lock:
                item["total_bytes"] = total
                item["bytes"] = 0
            with open(tmp, "wb") as fh:
                while True:
                    if job["_cancel"].is_set():
                        cancelled = True
                        break
                    chunk = resp.read(CHUNK)
                    if not chunk:
                        break
                    fh.write(chunk)
                    with self._lock:
                        item["bytes"] += len(chunk)
            if cancelled:
                raise _Cancelled()
            written = os.path.getsize(tmp)
            if written == 0:
                raise RuntimeError("Media server returned an empty file.")
            os.replace(tmp, dest)
        except _Cancelled:
            _remove_quietly(tmp)
            with self._lock:
                item["status"] = "cancelled"
                item["bytes"] = 0
                self._finalize_locked(job)
            return
        except Exception as exc:
            _remove_quietly(tmp)
            self._fail(job, item, f"Download failed: {exc}")
            return
        finally:
            try:
                resp.close()
            except Exception:
                pass

        # ---- success ------------------------------------------------------- #
        if save_metadata:
            self._write_metadata(dest_dir, stem, post, filename, written)
        with self._lock:
            item["status"] = "done"
            item["bytes"] = written
            item["total_bytes"] = written
            self._finalize_locked(job)

    @staticmethod
    def _write_metadata(dest_dir: str, stem: str, post: dict, filename: str, size: int) -> None:
        meta = {
            "id": post.get("id"),
            "filename": filename,
            "bytes": size,
            "rating": post.get("rating"),
            "score": post.get("score"),
            "width": post.get("width"),
            "height": post.get("height"),
            "ext": post.get("ext"),
            "md5": post.get("md5"),
            "tags": post.get("tags"),
            "source": post.get("source"),
            "created_at": post.get("created_at"),
            "owner": post.get("owner"),
            "file_url": post.get("file_url"),
            "sample_url": post.get("sample_url"),
            "post_url": post.get("post_url"),
            "downloaded_at": _now(),
        }
        path = os.path.join(dest_dir, stem + ".json")
        try:
            tmp = f"{path}.{uuid.uuid4().hex[:8]}.tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(meta, fh, ensure_ascii=False, indent=2)
            os.replace(tmp, path)
        except OSError:
            pass


class _Cancelled(Exception):
    pass


def _remove_quietly(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass
