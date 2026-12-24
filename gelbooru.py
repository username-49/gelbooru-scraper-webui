"""Gelbooru client.

Two data sources are supported transparently:

* ``api``  - the official JSON API (``page=dapi``). Requires an ``api_key`` +
  ``user_id``; anonymous requests get HTTP 401.
* ``html`` - anonymous fallback that parses the public list / post pages
  (42 posts per page, per-post details fetched on demand).

Every post is normalized to the same dict shape, see ``_base_post``.
"""
from __future__ import annotations

import html as html_mod
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import datetime

BASE = "https://gelbooru.com/"
INDEX = BASE + "index.php"
UA = (
    "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
)
MEDIA_REFERER = "https://gelbooru.com/"

VIDEO_EXT = {"mp4", "webm", "mov", "mkv", "avi", "m4v"}
IMAGE_EXT = {"jpg", "jpeg", "png", "gif", "webp", "bmp", "avif"}

RATINGS = {
    "g": "general",
    "s": "sensitive",
    "q": "questionable",
    "e": "explicit",
    "general": "general",
    "sensitive": "sensitive",
    "questionable": "questionable",
    "explicit": "explicit",
}
FILTER_RATINGS = ("general", "sensitive", "questionable", "explicit")

# Gelbooru tag type ids -> category names (2 is unused, mapped to general).
TAG_TYPE_NAMES = {0: "general", 1: "artist", 2: "general", 3: "copyright", 4: "character", 5: "meta"}
TAG_CATEGORIES = ("general", "artist", "copyright", "character", "meta")

HTML_PER_PAGE = 42
API_MAX_LIMIT = 100

APP_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(APP_DIR, "config.json")


class GelbooruError(RuntimeError):
    """An error that should be shown to the user."""

    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


# --------------------------------------------------------------------------- #
# Credentials / config
# --------------------------------------------------------------------------- #
_cred_lock = threading.Lock()
_creds: dict | None = None


def _read_config_file() -> dict:
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {}


def _valid_creds(key: str, uid: str) -> bool:
    return bool(key and uid)


def get_credentials() -> dict:
    """Return ``{"api_key": str, "user_id": str}`` (cached)."""
    global _creds
    with _cred_lock:
        if _creds is None:
            cfg = _read_config_file()
            key = str(cfg.get("api_key") or "").strip()
            uid = str(cfg.get("user_id") or "").strip()
            if not _valid_creds(key, uid):
                key = os.environ.get("GELBOORU_API_KEY", "").strip()
                uid = os.environ.get("GELBOORU_USER_ID", "").strip()
            _creds = {"api_key": key, "user_id": uid}
        return dict(_creds)


def set_credentials(api_key: str, user_id: str) -> None:
    """Persist credentials to ``config.json`` (mode 0600) and update cache."""
    global _creds
    api_key = (api_key or "").strip()
    user_id = (user_id or "").strip()
    data = {"api_key": api_key, "user_id": user_id}
    tmp = CONFIG_PATH + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
    os.replace(tmp, CONFIG_PATH)
    try:
        os.chmod(CONFIG_PATH, 0o600)
    except OSError:
        pass
    with _cred_lock:
        _creds = data


def credentials_configured() -> bool:
    c = get_credentials()
    return _valid_creds(c["api_key"], c["user_id"])


def mode() -> str:
    return "api" if credentials_configured() else "html"


# --------------------------------------------------------------------------- #
# Low level HTTP
# --------------------------------------------------------------------------- #
class _ValidatedRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Follow redirects only when the new target passes ``validator``."""

    def __init__(self, validator):
        super().__init__()
        self._validator = validator

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not self._validator(newurl):
            raise GelbooruError("Gelbooru redirected to a disallowed URL.", status=502)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def open_url(
    url: str,
    headers: dict | None = None,
    timeout: float = 25,
    redirect_validator=None,
):
    """Open a URL with our UA and return the ``http.client`` response object.

    When ``redirect_validator`` is given, every redirect target is checked
    with it before being followed.
    """
    hdrs = {"User-Agent": UA, "Accept": "*/*"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    handlers = []
    if redirect_validator is not None:
        handlers.append(_ValidatedRedirectHandler(redirect_validator))
    opener = urllib.request.build_opener(*handlers)
    try:
        return opener.open(req, timeout=timeout)
    except urllib.error.HTTPError as exc:
        exc.close()
        raise GelbooruError(f"Gelbooru returned HTTP {exc.code}.", status=exc.code) from None
    except GelbooruError:
        raise
    except Exception as exc:  # URLError, timeout, ssl ...
        raise GelbooruError(f"Network error contacting Gelbooru: {exc}") from None


def _get_text(url: str, timeout: float = 25) -> str:
    resp = open_url(url, headers={"Accept": "text/html,application/json;q=0.9,*/*;q=0.8"}, timeout=timeout)
    try:
        raw = resp.read()
    except Exception as exc:
        raise GelbooruError(f"Network error while reading response: {exc}") from None
    finally:
        resp.close()
    return raw.decode("utf-8", errors="replace")


def _api_json(params: dict, timeout: float = 25) -> dict:
    """Call the Gelbooru JSON API. Raises GelbooruError with a friendly hint."""
    creds = get_credentials()
    full = dict(params)
    full["api_key"] = creds["api_key"]
    full["user_id"] = creds["user_id"]
    url = INDEX + "?" + urllib.parse.urlencode(full)
    try:
        text = _get_text(url, timeout=timeout)
    except GelbooruError as exc:
        if exc.status in (401, 403):
            raise GelbooruError(
                "Gelbooru rejected the API credentials. Check your API key and user ID "
                "in Settings, or disconnect to use anonymous HTML mode.",
                status=exc.status,
            ) from None
        raise
    text = text.strip()
    if not text:
        return {}
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        raise GelbooruError("Gelbooru API returned an unexpected (non-JSON) response.") from None
    return data if isinstance(data, dict) else {}


# --------------------------------------------------------------------------- #
# Normalization helpers
# --------------------------------------------------------------------------- #
def is_gelbooru_url(url: str) -> bool:
    """True for http(s) URLs hosted on gelbooru.com or its subdomains."""
    try:
        parsed = urllib.parse.urlsplit((url or "").strip())
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https"):
        return False
    try:
        port = parsed.port
    except ValueError:
        return False
    if port not in (None, 80, 443):
        return False
    host = (parsed.hostname or "").lower()
    return host == "gelbooru.com" or host.endswith(".gelbooru.com")


def is_gelbooru_media_url(url: str) -> bool:
    """True for media URLs on gelbooru.com hosts (not site pages)."""
    if not is_gelbooru_url(url):
        return False
    path = urllib.parse.urlsplit(url.strip()).path.lower()
    return not (path.startswith("/index.php") or path.startswith("/hotlink.php"))


def ext_from_url(url: str) -> str:
    path = urllib.parse.urlsplit(url or "").path.lower()
    _, dot, ext = path.rpartition(".")
    if dot and 1 <= len(ext) <= 5 and ext.isalnum():
        return ext
    return ""


def _int(value, default: int = 0) -> int:
    try:
        return int(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return default


def _rating(value) -> str:
    return RATINGS.get(str(value or "").strip().lower(), "unknown")


def _norm_date(value) -> str:
    """Normalize API dates ("Sat Dec 19 23:00:21 -0600 2026") to "YYYY-MM-DD HH:MM:SS"."""
    s = str(value or "").strip()
    if not s:
        return ""
    for fmt in ("%a %b %d %H:%M:%S %z %Y", "%a %b %d %H:%M:%S %Y %z"):
        try:
            return datetime.strptime(s, fmt).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
    return s


def post_url(pid: int) -> str:
    return f"{INDEX}?page=post&s=view&id={int(pid)}"


def _base_post(pid: int) -> dict:
    return {
        "id": int(pid),
        "rating": "unknown",
        "score": 0,
        "width": 0,
        "height": 0,
        "file_size": 0,
        "tags": "",
        "tag_types": {},
        "tag_counts": {},
        "file_url": "",
        "sample_url": "",
        "preview_url": "",
        "poster_url": "",
        "is_video": None,
        "ext": "",
        "source": "",
        "created_at": "",
        "owner": "",
        "md5": "",
        "post_url": post_url(pid),
        "detail": False,
    }


def _compose_tags(tags: str, rating: str = "") -> str:
    clean = " ".join((tags or "").split())[:500]
    rating = (rating or "").strip().lower()
    if rating in FILTER_RATINGS and "rating:" not in clean.lower():
        clean = f"{clean} rating:{rating}".strip()
    return clean


def _decode_tag_text(text) -> str:
    """Decode HTML entities in tag names.

    Gelbooru stores some characters HTML-encoded in tags (for example
    ``hand_on_another&#039;s_head`` or ``&gt;_&lt;``). The HTML pages are
    unescaped when parsed, and the API needs the same treatment.
    """
    return html_mod.unescape(str(text or ""))


def _clean_tags(tags) -> str:
    return " ".join(_decode_tag_text(tags).split())


def _split_tags(tags) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for tag in _decode_tag_text(tags).split():
        if tag and tag not in seen:
            seen.add(tag)
            out.append(tag)
    return out


# --------------------------------------------------------------------------- #
# Tag categories (artist / character / copyright / general / meta)
# --------------------------------------------------------------------------- #
_tag_type_lock = threading.Lock()
_tag_type_cache: dict[str, str] = {}
_tag_count_cache: dict[str, int] = {}
_TAG_TYPE_CACHE_MAX = 20000


def _trim_tag_caches_locked() -> None:
    if len(_tag_type_cache) > _TAG_TYPE_CACHE_MAX:
        overflow = len(_tag_type_cache) - _TAG_TYPE_CACHE_MAX
        for key in list(_tag_type_cache)[:overflow]:
            _tag_type_cache.pop(key, None)
    if len(_tag_count_cache) > _TAG_TYPE_CACHE_MAX:
        overflow = len(_tag_count_cache) - _TAG_TYPE_CACHE_MAX
        for key in list(_tag_count_cache)[:overflow]:
            _tag_count_cache.pop(key, None)


def cached_tag_types(tags: str) -> dict[str, str]:
    """Only categories already known locally (never hits the network)."""
    out: dict[str, str] = {}
    with _tag_type_lock:
        for tag in _split_tags(tags):
            cat = _tag_type_cache.get(tag)
            if cat:
                out[tag] = cat
    return out


def cached_tag_counts(tags: str) -> dict[str, int]:
    """Only post counts already known locally (never hits the network)."""
    out: dict[str, int] = {}
    with _tag_type_lock:
        for tag in _split_tags(tags):
            count = _tag_count_cache.get(tag)
            if count is not None:
                out[tag] = count
    return out


def tag_categories(tags: str) -> dict[str, str]:
    """Map each tag to its category, using the tag API in API mode.

    In HTML mode the categories come straight from the post page's tag list
    (see ``_parse_post_html``); unknown tags default to ``general`` so callers
    can tell when the mapping is complete. In API mode the same tag-index
    response also supplies each tag's post count, cached alongside the type.
    """
    names = _split_tags(tags)[:120]
    out: dict[str, str] = {}
    missing: list[str] = []
    missing_types: set[str] = set()
    with _tag_type_lock:
        for tag in names:
            cat = _tag_type_cache.get(tag)
            if cat:
                out[tag] = cat
            else:
                missing_types.add(tag)
            if not cat or tag not in _tag_count_cache:
                missing.append(tag)
    if not missing or mode() != "api":
        return out

    fetched: dict[str, str] = {}
    fetched_counts: dict[str, int] = {}
    failed = False
    for start in range(0, len(missing), 40):
        chunk = missing[start:start + 40]
        try:
            data = _api_json(
                {
                    "page": "dapi",
                    "s": "tag",
                    "q": "index",
                    "json": "1",
                    "names": " ".join(chunk),
                    "limit": "100",
                }
            )
        except GelbooruError:
            failed = True
            break
        raw = data.get("tag") or []
        if isinstance(raw, dict):
            raw = [raw]
        for item in raw:
            if not isinstance(item, dict):
                continue
            # The tag index returns names HTML-encoded (e.g. &#039;); decode
            # them so they match the decoded tag names on the post.
            name = _decode_tag_text(item.get("name")).strip()
            if not name:
                continue
            fetched[name] = TAG_TYPE_NAMES.get(_int(item.get("type")), "general")
            fetched_counts[name] = max(0, _int(item.get("count")))

    # Tags the API did not return are still shown with the default colour.
    if not failed:
        for tag in missing:
            if tag in missing_types:
                fetched.setdefault(tag, "general")
            fetched_counts.setdefault(tag, 0)
    if fetched or fetched_counts:
        with _tag_type_lock:
            _tag_type_cache.update(fetched)
            _tag_count_cache.update(fetched_counts)
            _trim_tag_caches_locked()
    out.update(fetched)
    return out


def tag_counts(tags: str) -> dict[str, int]:
    """Map each tag to its post count, fetching unknown counts when possible.

    API mode uses the tag index (via ``tag_categories``, which caches types
    and counts together). HTML mode has no key, so it asks the public
    autocomplete2 endpoint for each missing tag and reads ``post_count``.
    Tags whose count cannot be found are simply omitted.
    """
    names = _split_tags(tags)[:120]
    out: dict[str, int] = {}
    missing: list[str] = []
    with _tag_type_lock:
        for tag in names:
            if tag in _tag_count_cache:
                out[tag] = _tag_count_cache[tag]
            else:
                missing.append(tag)
    if not missing:
        return out

    if mode() == "api":
        tag_categories(tags)
    else:
        futures = {
            _ac_pool.submit(_autocomplete_query, _escape_ac_term(tag)): tag
            for tag in missing
        }
        # Wait for the whole batch within one budget: tag-heavy posts can have
        # up to 120 missing tags while the autocomplete pool runs 4 at a time.
        # Counts that miss the budget are left for a later call and cached then.
        done, _ = wait(futures, timeout=_AC_COUNT_BUDGET)
        fetched: dict[str, int] = {}
        for future in done:
            tag = futures[future]
            try:
                items = future.result()
            except Exception:
                continue
            target = tag.lower()
            for item in items:
                value = _decode_tag_text(item.get("value", "")).strip().lower()
                if value == target:
                    fetched[tag] = max(0, _int(item.get("count")))
                    break
        # Cancel queued lookups that did not start in time so they do not keep
        # occupying the shared autocomplete pool after this request returns.
        for future in futures:
            if not future.done():
                future.cancel()
        if fetched:
            with _tag_type_lock:
                _tag_count_cache.update(fetched)
                _trim_tag_caches_locked()

    with _tag_type_lock:
        for tag in names:
            if tag in _tag_count_cache:
                out[tag] = _tag_count_cache[tag]
    return out


# --------------------------------------------------------------------------- #
# API source
# --------------------------------------------------------------------------- #
def _normalize_api_post(raw: dict) -> dict:
    pid = _int(raw.get("id"))
    post = _base_post(pid)
    file_url = str(raw.get("file_url") or "")
    if not file_url and raw.get("directory") and raw.get("image"):
        file_url = f"https://img.gelbooru.com/images/{raw['directory']}/{raw['image']}"
    sample_url = str(raw.get("sample_url") or "")
    ext = ext_from_url(file_url)
    is_video = (ext in VIDEO_EXT) if ext else None
    tags = _clean_tags(raw.get("tags"))
    post.update(
        rating=_rating(raw.get("rating")),
        score=_int(raw.get("score")),
        width=_int(raw.get("width")),
        height=_int(raw.get("height")),
        file_size=_int(raw.get("file_size")),
        tags=tags,
        tag_types=cached_tag_types(tags),
        tag_counts=cached_tag_counts(tags),
        file_url=file_url,
        sample_url=sample_url,
        preview_url=str(raw.get("preview_url") or ""),
        poster_url=str(raw.get("preview_url") or ""),
        is_video=is_video,
        ext=ext,
        source=str(raw.get("source") or ""),
        created_at=_norm_date(raw.get("created_at")),
        owner=str(raw.get("owner") or ""),
        md5=str(raw.get("md5") or ""),
        detail=True,
    )
    return post


def _search_api(tags: str, page: int, limit: int, rating: str) -> dict:
    query = _compose_tags(tags, rating)
    params = {
        "page": "dapi",
        "s": "post",
        "q": "index",
        "json": "1",
        "limit": str(limit),
        "pid": str(max(0, page - 1)),
    }
    if query:
        params["tags"] = query
    data = _api_json(params)
    raw = data.get("post") or []
    if isinstance(raw, dict):
        raw = [raw]
    posts = [_normalize_api_post(item) for item in raw if isinstance(item, dict)]
    return {"mode": "api", "posts": posts, "page": page, "limit": limit, "has_more": len(posts) >= limit}


def test_credentials(api_key: str, user_id: str) -> None:
    """Raise GelbooruError if the given credentials are not accepted."""
    params = {
        "page": "dapi",
        "s": "post",
        "q": "index",
        "json": "1",
        "limit": "1",
        "tags": "rating:general",
        "api_key": (api_key or "").strip(),
        "user_id": (user_id or "").strip(),
    }
    url = INDEX + "?" + urllib.parse.urlencode(params)
    try:
        text = _get_text(url, timeout=20)
    except GelbooruError as exc:
        if exc.status in (401, 403):
            raise GelbooruError("Gelbooru rejected these credentials (HTTP 401). Double-check the API key and user ID.", status=401) from None
        raise
    # A valid key returns JSON; an HTML/challenge page with HTTP 200 must fail.
    try:
        data = json.loads(text.strip() or "{}")
    except json.JSONDecodeError:
        raise GelbooruError(
            "Gelbooru returned an unexpected (non-JSON) response while testing credentials.",
            status=502,
        ) from None
    if not isinstance(data, dict):
        raise GelbooruError(
            "Gelbooru returned an unexpected response while testing credentials.",
            status=502,
        )
    problem = data.get("error") or data.get("message")
    if problem:
        raise GelbooruError(f"Gelbooru rejected these credentials: {problem}", status=400)


# --------------------------------------------------------------------------- #
# HTML fallback source
# --------------------------------------------------------------------------- #
_ARTICLE_RE = re.compile(r'<article class="thumbnail-preview">(.*?)</article>', re.S)
_PID_RE = re.compile(r'id="p(\d+)"')
_HREF_ID_RE = re.compile(r'[?&](?:amp;)?id=(\d+)')
_IMG_SRC_RE = re.compile(r'<img[^>]*\bsrc="([^"]+)"', re.I)
_IMG_TITLE_RE = re.compile(r'<img[^>]*\btitle="([^"]*)"', re.I)


def _parse_list_thumb(block: str) -> dict | None:
    pid_m = _PID_RE.search(block) or _HREF_ID_RE.search(block)
    if not pid_m:
        return None
    pid = int(pid_m.group(1))
    post = _base_post(pid)
    src_m = _IMG_SRC_RE.search(block)
    if src_m:
        thumb = html_mod.unescape(src_m.group(1))
        if thumb.startswith("//"):
            thumb = "https:" + thumb
        post["preview_url"] = thumb
    title_m = _IMG_TITLE_RE.search(block)
    if title_m:
        tokens = html_mod.unescape(title_m.group(1)).split()
        tags, score, rating = [], 0, "unknown"
        for tok in tokens:
            low = tok.lower()
            if low.startswith("score:"):
                score = _int(tok.split(":", 1)[1])
            elif low.startswith("rating:"):
                rating = _rating(tok.split(":", 1)[1])
            else:
                tags.append(tok)
        post["tags"] = " ".join(tags)
        post["score"] = score
        post["rating"] = rating
    return post


def _search_html(tags: str, page: int, limit: int, rating: str) -> dict:
    offset = max(0, page - 1) * HTML_PER_PAGE
    query = _compose_tags(tags, rating)
    params = {"page": "post", "s": "list", "tags": query, "pid": str(offset)}
    text = _get_text(INDEX + "?" + urllib.parse.urlencode(params))
    posts = []
    for block in _ARTICLE_RE.findall(text):
        post = _parse_list_thumb(block)
        if post:
            posts.append(post)
    next_offset = offset + HTML_PER_PAGE
    has_more = bool(re.search(rf'[?&](?:amp;)?pid={next_offset}(?!\d)', text))
    return {"mode": "html", "posts": posts, "page": page, "limit": HTML_PER_PAGE, "has_more": has_more}


_TAGS_TEXTAREA_RE = re.compile(r'<textarea[^>]*\bid="tags"[^>]*>(.*?)</textarea>', re.S | re.I)
_TAG_LIST_RE = re.compile(r'<ul[^>]*\bid="tag-list"[^>]*>(.*?)</ul>', re.S | re.I)
_TAG_ITEM_RE = re.compile(r'<li class="tag-type-([a-z]+)"[^>]*>(.*?)</li>', re.S | re.I)
_TAG_POST_LINK_RE = re.compile(r'href="([^"]*page=post&s=list&tags=[^"]+)"', re.I)
_ORIGINAL_LINK_RE = re.compile(
    r'<a\s+href="([^"]+)"[^>]*>\s*Original\s+(?:image|video|file)\s*</a>', re.I
)
_SOURCE_TAG_RE = re.compile(r'<source[^>]+src="([^"]+)"', re.I)
_VIDEO_TAG_RE = re.compile(r'<video\b[^>]*>', re.I)
_IMAGE_TAG_RE = re.compile(r'<img\b[^>]*\bid="image"[^>]*>', re.I)
_MD5_INPUT_RE = re.compile(r'name="md5"[^>]*value="([0-9a-fA-F]{32})"')


def _grab(pattern: str, text: str, group: int = 1, default: str = "") -> str:
    m = re.search(pattern, text, re.I | re.S)
    return html_mod.unescape(m.group(group)).strip() if m else default


def _parse_tag_categories(text: str) -> dict[str, str]:
    """Parse the categorized ``ul#tag-list`` on a post page."""
    block_m = _TAG_LIST_RE.search(text)
    if not block_m:
        return {}
    block = html_mod.unescape(block_m.group(1))
    out: dict[str, str] = {}
    for item in _TAG_ITEM_RE.finditer(block):
        cat = item.group(1).lower()
        link = _TAG_POST_LINK_RE.search(item.group(2))
        if not link:
            continue
        query = urllib.parse.urlsplit(link.group(1)).query
        tag = (urllib.parse.parse_qs(query).get("tags") or [""])[0].strip().replace(" ", "_")
        if tag:
            out[tag] = cat if cat in TAG_CATEGORIES else "general"
    return out


def _parse_post_html(pid: int, text: str) -> dict:
    post = _base_post(pid)
    post["detail"] = True

    # --- tags (canonical, underscore separated) --------------------------- #
    m = _TAGS_TEXTAREA_RE.search(text)
    tags = _clean_tags(m.group(1)) if m else ""
    tag_types = _parse_tag_categories(text)

    # --- media urls -------------------------------------------------------- #
    original = _grab(r'<a\s+href="([^"]+)"[^>]*>\s*Original\s+(?:image|video|file)\s*</a>', text)
    sources = [html_mod.unescape(s) for s in _SOURCE_TAG_RE.findall(text)]
    video_tag = _VIDEO_TAG_RE.search(text)
    image_tag = _IMAGE_TAG_RE.search(text)
    image_src = ""
    if image_tag:
        src_m = re.search(r'\bsrc="([^"]+)"', image_tag.group(0), re.I)
        if src_m:
            image_src = html_mod.unescape(src_m.group(1))
    poster = ""
    if video_tag:
        poster = _grab(r'poster="([^"]+)"', video_tag.group(0))

    is_video = bool(video_tag or sources) or ext_from_url(original) in VIDEO_EXT
    if is_video:
        mp4 = next((s for s in sources if s.lower().split("?")[0].endswith(".mp4")), "")
        sample = mp4 or (sources[0] if sources else "") or original or image_src
        if not original:
            webm = next((s for s in sources if s.lower().split("?")[0].endswith(".webm")), "")
            original = webm or sample
    else:
        sample = image_src or original
        if not original:
            original = image_src

    file_url = original
    ext = ext_from_url(file_url) or ext_from_url(sample)
    if is_video and ext in IMAGE_EXT:  # "Original image" was a poster; use source
        file_url = sample
        ext = ext_from_url(file_url)

    if not file_url:
        raise GelbooruError("Could not find the media file on this post page.", status=502)

    # md5: prefer the hidden edit-form input, fall back to an element attribute
    md5 = _grab(r'name="md5"[^>]*value="([0-9a-fA-F]{32})"', text)
    if not md5:
        md5 = _grab(r'\bmd5="([0-9a-fA-F]{32})"', text)
    if not md5:
        md5 = _grab(r"name=['\"]md5['\"][^>]*value=['\"]([0-9a-fA-F]{32})['\"]", text)
    if not md5:
        # Gelbooru names media files after their MD5 hash
        stem = urllib.parse.urlsplit(file_url).path.rsplit("/", 1)[-1].rsplit(".", 1)[0]
        if re.fullmatch(r"[0-9a-fA-F]{32}", stem):
            md5 = stem
    # collapse accidental double slashes in media URLs (e.g. /samples paths)
    sample = re.sub(r"(?<!:)/{2,}", "/", sample) if sample else ""
    file_url = re.sub(r"(?<!:)/{2,}", "/", file_url) if file_url else ""

    post.update(
        file_url=file_url,
        sample_url=sample,
        poster_url=poster if is_video else "",
        is_video=is_video,
        ext=ext,
        md5=md5.lower(),
        tag_types=tag_types,
    )

    # --- statistics -------------------------------------------------------- #
    size_m = re.search(r"Size:\s*(\d+)\s*x\s*(\d+)", text, re.I)
    if size_m:
        post["width"], post["height"] = int(size_m.group(1)), int(size_m.group(2))
    post["score"] = _int(_grab(r'Score:\s*<span[^>]*>\s*(-?[\d,]+)\s*</span>', text))
    post["rating"] = _rating(_grab(r"Rating:\s*([A-Za-z]+)", text))
    posted = _grab(r"Posted:\s*([0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9:]+)", text)
    post["created_at"] = posted
    post["owner"] = _grab(r'Uploader:\s*<a[^>]*>([^<]+)</a>', text)
    source = _grab(r'Source:\s*<a[^>]*href="([^"]+)"', text)
    if not source:
        source = _grab(r'<input[^>]*\bname="source"[^>]*\bvalue="([^"]*)"', text)
    post["source"] = source

    if not tags:
        alt = _grab(r'<textarea[^>]*\bid="tags"[^>]*>(.*?)</textarea>', text)
        tags = alt
    post["tags"] = _clean_tags(tags)

    return post


# --------------------------------------------------------------------------- #
# Public API used by the Flask app / download manager
# --------------------------------------------------------------------------- #
_cache_lock = threading.Lock()
_detail_cache: "OrderedDict[int, dict]" = OrderedDict()
_CACHE_MAX = 600


def _cache_get(pid: int) -> dict | None:
    with _cache_lock:
        post = _detail_cache.get(pid)
        if post is not None:
            _detail_cache.move_to_end(pid)
            return dict(post)
    return None


def _cache_put(pid: int, post: dict) -> None:
    with _cache_lock:
        _detail_cache[pid] = dict(post)
        _detail_cache.move_to_end(pid)
        while len(_detail_cache) > _CACHE_MAX:
            _detail_cache.popitem(last=False)


def clear_cache() -> None:
    with _cache_lock:
        _detail_cache.clear()


def search(tags: str = "", page: int = 1, limit: int = 24, rating: str = "general") -> dict:
    """Search posts. Uses the JSON API when credentials exist, HTML otherwise."""
    page = max(1, _int(page, 1))
    limit = max(1, min(API_MAX_LIMIT, _int(limit, 24)))
    rating = (rating or "").strip().lower()
    if rating not in FILTER_RATINGS:
        rating = ""
    if mode() == "api":
        return _search_api(tags, page, limit, rating)
    return _search_html(tags, page, max(1, min(limit, HTML_PER_PAGE)), rating)


def _fetch_detail(pid: int) -> dict:
    if mode() == "api":
        data = _api_json(
            {
                "page": "dapi",
                "s": "post",
                "q": "index",
                "json": "1",
                "limit": "1",
                "tags": f"id:{pid}",
            }
        )
        raw = data.get("post") or []
        if isinstance(raw, dict):
            raw = [raw]
        if not raw:
            raise GelbooruError(f"Post #{pid} was not found (it may have been deleted).", status=404)
        return _normalize_api_post(raw[0])
    text = _get_text(INDEX + "?" + urllib.parse.urlencode({"page": "post", "s": "view", "id": str(pid)}))
    return _parse_post_html(pid, text)


def _enrich_tag_types(post: dict) -> dict:
    """Complete ``post["tag_types"]`` and ``post["tag_counts"]``.

    In API mode both come from the tag index; in HTML mode categories come
    from the post page and counts from autocomplete2.
    """
    tags = post.get("tags") or ""
    names = _split_tags(tags)
    types = dict(post.get("tag_types") or {})
    counts = dict(post.get("tag_counts") or {})
    if names:
        if any(name not in types for name in names):
            types.update(tag_categories(tags))
            post["tag_types"] = types
        if any(name not in counts for name in names):
            counts.update(tag_counts(tags))
            post["tag_counts"] = counts
    return post


def resolve_post(pid: int, hint: dict | None = None, with_tag_types: bool = False) -> dict:
    """Return full details (file_url, tags, dimensions ...) for one post.

    ``hint`` is an already-normalized list item; if it is already a complete
    detail (``detail`` is true and it has a valid gelbooru ``file_url``) it is
    returned directly without any network call. With ``with_tag_types`` the
    tag -> category map is completed as well (used by the preview panel).
    """
    pid = _int(pid)
    if pid <= 0:
        raise GelbooruError("Invalid post id.", status=400)
    if hint and hint.get("detail") and is_gelbooru_url(str(hint.get("file_url") or "")):
        post = _base_post(pid)
        post.update(hint)
        post["id"] = pid
        post["detail"] = True
        if with_tag_types:
            _enrich_tag_types(post)
        return post
    cached = _cache_get(pid)
    if cached:
        if hint:
            for key in ("preview_url", "sample_url", "poster_url"):
                if not cached.get(key) and hint.get(key):
                    cached[key] = hint[key]
            if cached.get("is_video") is None and isinstance(hint.get("is_video"), bool):
                cached["is_video"] = hint["is_video"]
        if with_tag_types:
            before = (
                len(cached.get("tag_types") or {}),
                len(cached.get("tag_counts") or {}),
            )
            _enrich_tag_types(cached)
            after = (
                len(cached.get("tag_types") or {}),
                len(cached.get("tag_counts") or {}),
            )
            if after != before:
                _cache_put(pid, cached)
        return cached
    post = _fetch_detail(pid)
    if hint:
        for key in ("preview_url", "sample_url", "poster_url"):
            if not post.get(key) and hint.get(key):
                post[key] = hint[key]
    if with_tag_types:
        _enrich_tag_types(post)
    _cache_put(pid, post)
    return post


def _escape_ac_term(text: str) -> str:
    """Escape autocomplete2 wildcards so the typed characters match literally."""
    out = []
    for ch in text:
        if ch in ("\\", "*", "_", "%"):
            out.append("\\" + ch)
        else:
            out.append(ch)
    return "".join(out)


def _autocomplete_query(pattern: str) -> list[dict]:
    url = INDEX + "?" + urllib.parse.urlencode({"page": "autocomplete2", "term": pattern, "type": "tag"})
    try:
        data = json.loads(_get_text(url, timeout=10))
    except (GelbooruError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    out = []
    for item in data:
        if not isinstance(item, dict) or not item.get("value"):
            continue
        out.append(
            {
                "value": str(item.get("value", "")),
                "label": str(item.get("label", item.get("value", ""))),
                "count": _int(item.get("post_count")),
                "category": str(item.get("category", "tag")),
            }
        )
    return out


_ac_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="autocomplete")
_ac_cache_lock = threading.Lock()
_ac_cache: dict[str, tuple[float, list[dict]]] = {}
_AC_CACHE_TTL = 300.0
_AC_CACHE_MAX = 200
_AC_COUNT_BUDGET = 6.0  # max seconds one post waits for HTML-mode tag counts


def autocomplete(term: str) -> list[dict]:
    """Tag suggestions matching the typed fragment anywhere in the tag name.

    Gelbooru's autocomplete2 endpoint returns at most 10 tags and matches from
    the start of the name unless wildcards are used. We query prefix matches
    and ``*term*`` substring matches in parallel and merge them: prefix
    matches first, then substring matches ordered by post count.
    """
    term = (term or "").strip()[:80]
    if len(term) < 2:
        return []
    now = time.time()
    with _ac_cache_lock:
        hit = _ac_cache.get(term)
        if hit and now - hit[0] < _AC_CACHE_TTL:
            return [dict(item) for item in hit[1]]

    escaped = _escape_ac_term(term)
    f_prefix = _ac_pool.submit(_autocomplete_query, escaped)
    f_infix = _ac_pool.submit(_autocomplete_query, f"*{escaped}*")
    try:
        prefix = f_prefix.result(timeout=15)
    except Exception:
        prefix = []
    try:
        infix = f_infix.result(timeout=15)
    except Exception:
        infix = []

    merged: list[dict] = []
    seen: set[str] = set()
    for item in prefix:
        key = item["value"].lower()
        if key in seen:
            continue
        seen.add(key)
        merged.append({**item, "match": "prefix"})
    for item in sorted(infix, key=lambda x: x["count"], reverse=True):
        key = item["value"].lower()
        if key in seen:
            continue
        seen.add(key)
        merged.append({**item, "match": "contains"})
    merged = merged[:16]

    if merged:
        with _ac_cache_lock:
            _ac_cache[term] = (time.time(), [dict(item) for item in merged])
            if len(_ac_cache) > _AC_CACHE_MAX:
                oldest = min(_ac_cache, key=lambda k: _ac_cache[k][0])
                _ac_cache.pop(oldest, None)
    return merged
