/* Gelbooru Scraper — front-end logic (vanilla JS, no dependencies) */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const SVG = {
    check: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    star: '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z"/></svg>',
    download: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m0 0l-4.5-4.5M12 15l4.5-4.5M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg>',
    play: '<svg viewBox="0 0 24 24" width="9" height="9" fill="currentColor" aria-hidden="true"><path d="M6 4l14 8-14 8z"/></svg>',
  };

  const RATING_LABEL = { general: "General", sensitive: "Sensitive", questionable: "Questionable", explicit: "Explicit", unknown: "Unknown" };
  const RATING_SHORT = { general: "G", sensitive: "S", questionable: "Q", explicit: "E", unknown: "?" };
  const RATINGS = ["all", "general", "sensitive", "questionable", "explicit"];

  // ---------------------------------------------------------------- state --
  let cfg = JSON.parse($("app-config").textContent);

  const state = {
    mode: cfg.mode,
    rating: "general",
    limit: 24,
    query: "",
    page: 1,
    posts: [],
    hasMore: false,
    reqSeq: 0,
    selected: new Map(),       // id -> post (persists across pages)
    details: new Map(),        // id -> full detail post (from /api/post/<id>)
    jobs: [],
    jobStatus: new Map(),
    pollTimer: null,
    drawerOpen: false,
    expandedJobs: new Set(),
    preview: { open: false, index: -1, post: null, detailLoading: false, token: 0, mediaKey: "", infoOpen: false, tagMenu: { tag: "", chip: null } },
    suggest: { items: [], index: -1, timer: null, open: false },
  };

  // -------------------------------------------------------------- elements --
  const el = {
    modeBadge: $("mode-badge"), modeBadgeText: $("mode-badge-text"),
    btnDownloads: $("btn-downloads"), dlBadge: $("dl-badge"), btnSettings: $("btn-settings"),
    searchForm: $("search-form"), searchInput: $("search-input"), btnSearch: $("btn-search"), suggest: $("suggest"),
    ratingGroup: $("rating-group"), limitSelect: $("limit-select"),
    resultMeta: $("result-meta"), btnSelectPage: $("btn-select-page"), btnClearSel: $("btn-clear-sel"),
    resultsError: $("results-error"), errorText: $("error-text"), btnRetry: $("btn-retry"), btnErrorSettings: $("btn-error-settings"),
    grid: $("grid"), resultsLoading: $("results-loading"), resultsEmpty: $("results-empty"),
    emptyTitle: $("empty-title"), emptyHint: $("empty-hint"),
    pager: $("pager"), pageLabel: $("page-label"), btnPrev: $("btn-prev"), btnNext: $("btn-next"),
    selbar: $("selbar"), selCount: $("sel-count"), optMetadata: $("opt-metadata"),
    btnSelClear: $("btn-sel-clear"), btnSelDownload: $("btn-sel-download"), btnSelDownloadText: $("btn-sel-download-text"),
    btnDlFolder: $("btn-dl-folder"), dlFolderLabel: $("dl-folder-label"),
    // folder modal
    folderModal: $("folder-modal"), folderForm: $("folder-form"), folderInput: $("folder-input"),
    folderError: $("folder-error"), btnFolderDefault: $("btn-folder-default"), btnFolderCancel: $("btn-folder-cancel"),
    btnFolderSave: $("btn-folder-save"), btnFolderClose: $("btn-folder-close"), folderDefaultPath: $("folder-default-path"),
    // preview
    previewModal: $("preview-modal"), pvBackdrop: $("pv-backdrop"), pvMedia: $("pv-media"), pvDialog: $("pv-dialog"),
    pvStage: $("pv-stage"), pvInfo: $("pv-info"),
    pvImg: $("pv-img"), pvVideo: $("pv-video"), pvSpinner: $("pv-spinner"), pvMediaFail: $("pv-media-fail"),
    pvMediaOpen: $("pv-media-open"), pvKindBadge: $("pv-kind-badge"), pvCounter: $("pv-counter"),
    pvTitle: $("pv-title"), pvRating: $("pv-rating"), btnPvClose: $("btn-pv-close"), btnPvInfo: $("btn-pv-info"),
    btnPvInfoClose: $("btn-pv-info-close"),
    btnPvDownload: $("btn-pv-download"), btnPvSelect: $("btn-pv-select"), pvLink: $("pv-link"),
    pvDetailLoading: $("pv-detail-loading"), pvScore: $("pv-score"), pvDims: $("pv-dims"), pvSize: $("pv-size"),
    pvType: $("pv-type"), pvPosted: $("pv-posted"), pvOwner: $("pv-owner"), pvMd5: $("pv-md5"), pvSource: $("pv-source"),
    pvTagsCount: $("pv-tags-count"), pvTags: $("pv-tags"),
    tagMenu: $("tag-menu"), tagMenuTag: $("tag-menu-tag"), tagMenuSearch: $("tag-menu-search"), tagMenuCopy: $("tag-menu-copy"),
    // drawer
    drawerLayer: $("drawer-layer"), drawerBackdrop: $("drawer-backdrop"), drawerBody: $("drawer-body"),
    dlActiveCount: $("dl-active-count"), dlDir: $("dl-dir"), btnDrawerFolder: $("btn-drawer-folder"),
    btnClearFinished: $("btn-clear-finished"), btnDrawerClose: $("btn-drawer-close"),
    // settings
    settingsModal: $("settings-modal"), btnSettingsClose: $("btn-settings-close"), settingsForm: $("settings-form"),
    cfgKey: $("cfg-key"), cfgKeyHint: $("cfg-key-hint"), cfgUid: $("cfg-uid"), cfgModeNote: $("cfg-mode-note"),
    cfgTestResult: $("cfg-test-result"), btnCfgTest: $("btn-cfg-test"), btnCfgDisconnect: $("btn-cfg-disconnect"), btnCfgSave: $("btn-cfg-save"),
    toasts: $("toasts"),
  };

  // --------------------------------------------------------------- helpers --
  const mediaProxy = (url) => `/api/media?url=${encodeURIComponent(url)}`;
  const ratingLabel = (r) => RATING_LABEL[r] || "Unknown";

  // Cards follow the media's own aspect ratio (clamped for extreme sizes).
  const MIN_ASPECT = 0.56, MAX_ASPECT = 1.9, DEFAULT_ASPECT = 0.75;
  function clampAspect(w, h) {
    w = Number(w) || 0; h = Number(h) || 0;
    if (w <= 0 || h <= 0) return 0;
    return Math.round(Math.max(MIN_ASPECT, Math.min(MAX_ASPECT, w / h)) * 1000) / 1000;
  }
  const ratingClass = (r) => `r-${RATING_LABEL[r] ? r : "unknown"}`;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (!n) return "—";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n >= 100 || i === 0 ? n.toFixed(0) : n.toFixed(1)} ${units[i]}`;
  }

  function fmtNum(n) {
    const v = Number(n) || 0;
    return v.toLocaleString("en-US");
  }

  // Compact post counts: 100, 1.2k, 100k, 1M, 1T.
  function fmtCount(n) {
    n = Math.max(0, Number(n) || 0);
    if (n < 1000) return String(Math.round(n));
    const units = ["k", "M", "B", "T"];
    let i = -1;
    let v = n;
    while (v >= 1000 && i < units.length - 1) {
      v /= 1000;
      i++;
    }
    const round = (x) => (x >= 100 ? Math.round(x) : Math.round(x * 10) / 10);
    let rounded = round(v);
    if (rounded >= 1000 && i < units.length - 1) {
      i++;
      rounded = round(v / 1000);
    }
    return `${rounded}${units[i]}`;
  }

  function fmtDate(value) {
    const s = String(value || "").trim();
    if (!s) return "—";
    const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
    return m ? `${m[1]} ${m[2]}` : s;
  }

  function splitTags(post) {
    return String(post.tags || "").split(/\s+/).filter(Boolean);
  }

  async function api(path, options) {
    let res;
    try {
      res = await fetch(path, options);
    } catch {
      throw new Error("Cannot reach the local server. Is it still running?");
    }
    let data = null;
    try { data = await res.json(); } catch { /* not json */ }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (HTTP ${res.status})`);
    return data;
  }

  const postJSON = (path, body, method = "POST") =>
    api(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

  function toast(message, type = "info") {
    const node = document.createElement("div");
    node.className = `toast ${type}`;
    node.textContent = message;
    el.toasts.appendChild(node);
    setTimeout(() => {
      node.classList.add("leaving");
      setTimeout(() => node.remove(), 280);
    }, 3800);
  }

  function syncBodyScroll() {
    const locked = state.preview.open || state.drawerOpen || !el.settingsModal.hidden || !el.folderModal.hidden;
    document.body.classList.toggle("no-scroll", locked);
  }

  // ---------------------------------------------------------------- config --
  function baseName(path) {
    const parts = String(path || "").replace(/\/+$/, "").split("/").filter(Boolean);
    return parts.length ? parts[parts.length - 1] : String(path || "");
  }

  function applyDirUI() {
    const dir = cfg.download_dir || "downloads";
    const custom = !!cfg.custom_download_dir;
    el.dlDir.textContent = dir;
    el.dlFolderLabel.textContent = custom ? baseName(dir) : "Default folder";
    el.btnDlFolder.classList.toggle("custom", custom);
    el.btnDlFolder.title = `Download folder: ${dir}${custom ? " (custom)" : " (default)"} — click to change`;
    el.folderDefaultPath.textContent = cfg.default_download_dir || "downloads";
  }

  function applyDirInfo(data) {
    cfg.download_dir = data.download_dir;
    if (data.default_download_dir) cfg.default_download_dir = data.default_download_dir;
    cfg.custom_download_dir = !!data.custom_download_dir;
    applyDirUI();
  }

  function applyConfig(next) {
    cfg = next;
    state.mode = next.mode;
    const isApi = next.mode === "api";
    el.modeBadge.classList.toggle("api", isApi);
    el.modeBadge.classList.toggle("html", !isApi);
    el.modeBadgeText.textContent = isApi ? "API mode" : "Anonymous · HTML fallback";
    el.modeBadge.title = isApi
      ? `Connected with user ID ${next.user_id} — full JSON API`
      : "No API credentials — parsing public HTML pages (42 per page, details on demand)";
    el.limitSelect.disabled = !isApi;
    el.limitSelect.title = isApi ? "Results per page (API)" : "Anonymous HTML mode always returns 42 posts per page";
    applyDirUI();
  }

  // ------------------------------------------------------------ folder modal --
  function openFolderModal() {
    el.folderInput.value = cfg.custom_download_dir ? (cfg.download_dir || "") : "";
    el.folderInput.placeholder = cfg.default_download_dir || "/home/user/Downloads/gelbooru";
    el.folderDefaultPath.textContent = cfg.default_download_dir || "downloads";
    el.folderError.hidden = true;
    el.folderModal.hidden = false;
    syncBodyScroll();
    setTimeout(() => el.folderInput.focus(), 30);
  }

  function closeFolderModal() {
    el.folderModal.hidden = true;
    syncBodyScroll();
  }

  function showFolderError(message) {
    el.folderError.textContent = message;
    el.folderError.hidden = false;
  }

  async function saveFolder(event) {
    event.preventDefault();
    const path = el.folderInput.value.trim();
    el.btnFolderSave.classList.add("is-busy");
    el.folderError.hidden = true;
    try {
      const res = await postJSON("/api/downloads/dir", { path });
      applyDirInfo(res);
      closeFolderModal();
      toast(res.custom_download_dir ? `Download folder set to ${res.download_dir}.` : "Using the default download folder.", "success");
    } catch (err) {
      showFolderError(err.message);
    } finally {
      el.btnFolderSave.classList.remove("is-busy");
    }
  }

  async function resetFolder() {
    el.btnFolderDefault.classList.add("is-busy");
    el.folderError.hidden = true;
    try {
      const res = await postJSON("/api/downloads/dir", { path: "" });
      applyDirInfo(res);
      closeFolderModal();
      toast("Using the default download folder.", "info");
    } catch (err) {
      showFolderError(err.message);
    } finally {
      el.btnFolderDefault.classList.remove("is-busy");
    }
  }

  function modeNoteHTML(next) {
    if (next.mode === "api") {
      return `<strong>Connected · API mode.</strong> Credentials for user ID <code>${escapeText(next.user_id)}</code> ` +
        `(key ending in <code>••••${escapeText(next.api_key_last4)}</code>) are active. Up to 100 posts per request with full metadata.`;
    }
    return "<strong>Not connected · Anonymous HTML fallback.</strong> The public listing is parsed instead " +
      "(42 posts per page, each post's page is fetched on demand for previews and downloads). Add an API key and user ID for the full JSON API.";
  }

  function escapeText(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
    ));
  }

  // -------------------------------------------------------------- settings --
  function openSettings() {
    el.cfgKey.value = "";
    el.cfgKey.placeholder = cfg.api_key_set
      ? `Leave blank to keep current key (••••${cfg.api_key_last4})`
      : "Paste your Gelbooru API key";
    el.cfgUid.value = cfg.user_id || "";
    el.btnCfgDisconnect.hidden = !cfg.api_key_set;
    el.cfgModeNote.innerHTML = modeNoteHTML(cfg);
    el.cfgTestResult.hidden = true;
    el.settingsModal.hidden = false;
    syncBodyScroll();
    setTimeout(() => el.cfgKey.focus(), 30);
  }

  function closeSettings() {
    el.settingsModal.hidden = true;
    syncBodyScroll();
  }

  function showCfgResult(ok, message) {
    el.cfgTestResult.className = `settings-result ${ok ? "ok" : "bad"}`;
    el.cfgTestResult.textContent = message;
    el.cfgTestResult.hidden = false;
  }

  async function testCredentials() {
    const key = el.cfgKey.value.trim();
    const uid = el.cfgUid.value.trim();
    if (!key && !cfg.api_key_set) {
      showCfgResult(false, "Enter both an API key and a user ID first.");
      return;
    }
    el.btnCfgTest.classList.add("is-busy");
    el.btnCfgTest.textContent = "Testing…";
    try {
      const res = await postJSON("/api/config/test", { api_key: key, user_id: uid });
      if (res.ok) showCfgResult(true, res.message || "Credentials accepted.");
      else showCfgResult(false, res.error || "Credentials were rejected.");
    } catch (err) {
      showCfgResult(false, err.message);
    } finally {
      el.btnCfgTest.classList.remove("is-busy");
      el.btnCfgTest.textContent = "Test connection";
    }
  }

  async function saveSettings(event) {
    event.preventDefault();
    const key = el.cfgKey.value.trim();
    const uid = el.cfgUid.value.trim();
    if (!key && cfg.api_key_set) {
      if (!uid) { showCfgResult(false, "User ID cannot be empty."); return; }
      if (uid === cfg.user_id) { closeSettings(); return; }
    }
    if (!key || !uid) {
      showCfgResult(false, "Both an API key and a user ID are required to connect.");
      return;
    }
    el.btnCfgSave.classList.add("is-busy");
    try {
      const res = await postJSON("/api/config", { api_key: key, user_id: uid });
      const changed = res.config.mode !== state.mode;
      applyConfig(res.config);
      closeSettings();
      toast("Connected — API mode is now active.", "success");
      if (changed || state.posts.length || state.query) doSearch(1);
    } catch (err) {
      showCfgResult(false, err.message);
    } finally {
      el.btnCfgSave.classList.remove("is-busy");
    }
  }

  async function disconnectCredentials() {
    el.btnCfgDisconnect.classList.add("is-busy");
    try {
      const res = await postJSON("/api/config", { clear: true });
      applyConfig(res.config);
      closeSettings();
      toast("Disconnected — using anonymous HTML fallback.", "info");
      doSearch(1);
    } catch (err) {
      showCfgResult(false, err.message);
    } finally {
      el.btnCfgDisconnect.classList.remove("is-busy");
    }
  }

  // ------------------------------------------------------------ suggestions --
  function closeSuggest() {
    state.suggest.open = false;
    state.suggest.index = -1;
    el.suggest.hidden = true;
    el.suggest.replaceChildren();
    el.searchInput.setAttribute("aria-expanded", "false");
  }

  function renderSuggest() {
    const { items, index } = state.suggest;
    if (!items.length) { closeSuggest(); return; }
    el.suggest.replaceChildren(...items.map((item, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "suggest-item" + (i === index ? " active" : "");
      btn.setAttribute("role", "option");
      const dot = document.createElement("span");
      dot.className = `suggest-dot cat-${String(item.category || "tag").toLowerCase()}`;
      const label = document.createElement("span");
      label.className = "suggest-label";
      label.textContent = item.label || item.value;
      const parts = [dot, label];
      if (item.match === "contains") {
        const match = document.createElement("span");
        match.className = "suggest-match";
        match.textContent = "contains";
        parts.push(match);
      }
      const count = document.createElement("span");
      count.className = "suggest-count";
      count.textContent = item.count ? fmtNum(item.count) : "";
      parts.push(count);
      btn.title = item.value;
      btn.append(...parts);
      btn.addEventListener("mousedown", (e) => { e.preventDefault(); pickSuggestion(item.value); });
      return btn;
    }));
    el.suggest.hidden = false;
    state.suggest.open = true;
    el.searchInput.setAttribute("aria-expanded", "true");
    const active = el.suggest.children[index];
    if (active) active.scrollIntoView({ block: "nearest" });
  }

  function pickSuggestion(value) {
    const input = el.searchInput;
    const raw = input.value;
    const trailingSpace = /\s$/.test(raw);
    const tokens = raw.trim().length ? raw.trim().split(/\s+/) : [];
    if (trailingSpace || tokens.length === 0) tokens.push(value);
    else tokens[tokens.length - 1] = value;
    input.value = tokens.join(" ") + " ";
    closeSuggest();
    input.focus();
  }

  function scheduleSuggest() {
    clearTimeout(state.suggest.timer);
    const raw = el.searchInput.value;
    if (/\s$/.test(raw)) { closeSuggest(); return; }
    const token = raw.trim().split(/\s+/).pop() || "";
    if (token.length < 2 || token.startsWith("rating:")) { closeSuggest(); return; }
    state.suggest.timer = setTimeout(async () => {
      try {
        const data = await api(`/api/autocomplete?q=${encodeURIComponent(token)}`);
        if (el.searchInput.value.trim().split(/\s+/).pop() !== token) return;
        state.suggest.items = data.suggestions || [];
        state.suggest.index = -1;
        renderSuggest();
      } catch { /* autocomplete is best-effort */ }
    }, 220);
  }

  // ------------------------------------------------------------- search/UI --
  function storePref(key, value) {
    try { localStorage.setItem(`gs.${key}`, String(value)); } catch { /* private mode */ }
  }

  function syncRatingButtons() {
    for (const btn of el.ratingGroup.querySelectorAll(".seg-btn")) {
      btn.setAttribute("aria-pressed", btn.dataset.rating === state.rating ? "true" : "false");
    }
  }

  function setSearchBusy(busy) {
    el.btnSearch.classList.toggle("is-busy", busy);
    el.btnSearch.textContent = busy ? "Searching…" : "Search";
  }

  async function doSearch(page = 1) {
    const requestId = ++state.reqSeq;
    setSearchBusy(true);
    closeSuggest();
    el.resultsError.hidden = true;
    el.resultsEmpty.hidden = true;
    el.pager.hidden = true;
    el.grid.replaceChildren();
    el.resultsLoading.hidden = false;
    el.resultMeta.textContent = "Searching…";
    el.btnSelectPage.disabled = true;

    const params = new URLSearchParams({
      tags: state.query, rating: state.rating, page: String(page), limit: String(state.limit),
    });
    try {
      const data = await api(`/api/search?${params}`);
      if (requestId !== state.reqSeq) return;
      state.posts = data.posts || [];
      state.hasMore = !!data.has_more;
      state.page = data.page || page;
      state.effectiveLimit = data.limit;
      if (data.mode && data.mode !== state.mode) {
        // mode can only change through settings, but stay in sync just in case
        state.mode = data.mode;
      }
      renderResults();
    } catch (err) {
      if (requestId !== state.reqSeq) return;
      state.posts = [];
      state.hasMore = false;
      el.resultMeta.textContent = "Search failed";
      el.errorText.textContent = err.message;
      el.resultsError.hidden = false;
    } finally {
      if (requestId === state.reqSeq) {
        el.resultsLoading.hidden = true;
        setSearchBusy(false);
      }
    }
  }

  // Columns are dealt in JS (shortest column first) so thumbnails loading at
  // different speeds never shuffle cards between columns while scrolling.
  function gridMetrics() {
    const narrow = window.matchMedia("(max-width: 640px)").matches;
    return { min: narrow ? 148 : 176, gap: narrow ? 10 : 12 };
  }

  function gridColumnCount() {
    const { min, gap } = gridMetrics();
    const width = el.grid.clientWidth || window.innerWidth || 1000;
    return Math.max(1, Math.min(8, Math.floor((width + gap) / (min + gap))));
  }

  function renderGrid(cards) {
    const { gap } = gridMetrics();
    const count = gridColumnCount();
    const cols = Array.from({ length: count }, () => {
      const col = document.createElement("div");
      col.className = "grid-col";
      return col;
    });
    const heights = new Array(count).fill(0);
    const colWidth = ((el.grid.clientWidth || 1000) - gap * (count - 1)) / count;
    for (const card of cards) {
      let best = 0;
      for (let i = 1; i < count; i++) {
        if (heights[i] < heights[best] - 0.5) best = i;
      }
      cols[best].appendChild(card);
      const aspect = Number(card.dataset.aspect) || DEFAULT_ASPECT;
      heights[best] += colWidth / aspect + gap;
    }
    el.grid.replaceChildren(...cols);
  }

  function relayoutGrid() {
    if (!state.posts.length) return;
    const byId = new Map(Array.from(el.grid.querySelectorAll(".card")).map((c) => [c.dataset.id, c]));
    const cards = state.posts.map((p) => byId.get(String(p.id))).filter(Boolean);
    if (cards.length && gridColumnCount() !== el.grid.children.length) renderGrid(cards);
  }

  function renderResults() {
    const cards = state.posts.map((post) => buildCard(post));
    renderGrid(cards);
    el.resultsError.hidden = true;
    el.btnSelectPage.disabled = state.posts.length === 0;

    const perPage = state.effectiveLimit || state.limit;
    const bits = [plural(state.posts.length, "post"), `page ${state.page}`, `${perPage}/page`];
    if (state.query) bits.push(`“${state.query}”`);
    if (state.mode !== "api") bits.push("HTML fallback");
    el.resultMeta.textContent = bits.join(" · ");

    const empty = state.posts.length === 0;
    el.resultsEmpty.hidden = !empty;
    if (empty) {
      el.emptyTitle.textContent = state.query ? `No results for “${state.query}”` : "No posts found";
      el.emptyHint.textContent = state.rating !== "all"
        ? "Try switching the rating filter to All, or loosen your tags."
        : "Try broader tags, or check the spelling of a tag.";
      el.grid.replaceChildren();
    }

    el.pager.hidden = empty && state.page <= 1;
    el.pageLabel.textContent = `Page ${state.page}`;
    el.btnPrev.disabled = state.page <= 1;
    el.btnNext.disabled = !state.hasMore;
    updateSelectionUI();
  }

  function buildCard(post) {
    const card = document.createElement("article");
    card.className = "card" + (state.selected.has(post.id) ? " selected" : "");
    card.dataset.id = String(post.id);
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `Post ${post.id}${post.tags ? " — " + splitTags(post).slice(0, 6).join(", ") : ""}`);
    const metaAspect = clampAspect(post.width, post.height);
    card.dataset.aspect = String(metaAspect || DEFAULT_ASPECT);
    if (metaAspect) card.style.aspectRatio = String(metaAspect);

    // --- resolution badge (original dimensions when known) ----------------- #
    const resBadge = document.createElement("span");
    resBadge.className = "card-res";
    resBadge.hidden = true;
    let hasRes = false;
    const setRes = (w, h, fromThumb) => {
      w = Number(w) || 0; h = Number(h) || 0;
      if (w <= 0 || h <= 0) return;
      hasRes = true;
      resBadge.textContent = `${w}×${h}`;
      resBadge.title = fromThumb
        ? `Thumbnail size: ${fmtNum(w)} × ${fmtNum(h)}`
        : `Resolution: ${fmtNum(w)} × ${fmtNum(h)}`;
      resBadge.hidden = false;
    };
    setRes(post.width, post.height, false);

    // --- thumbnail (uncropped, natural aspect ratio) ----------------------- #
    const media = document.createElement("div");
    media.className = "card-media";
    const thumb = post.preview_url || post.sample_url || post.file_url || "";
    if (thumb) {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.decoding = "async";
      img.alt = "";
      img.src = mediaProxy(thumb);
      img.addEventListener("load", () => {
        img.classList.add("loaded");
        // HTML fallback has no dimensions up front: take them from the thumbnail
        if (!card.style.aspectRatio && img.naturalWidth > 0 && img.naturalHeight > 0) {
          const ratio = clampAspect(img.naturalWidth, img.naturalHeight);
          if (ratio) {
            card.style.aspectRatio = String(ratio);
            card.dataset.aspect = String(ratio);
          }
        }
        if (!hasRes) setRes(img.naturalWidth, img.naturalHeight, true);
      });
      img.addEventListener("error", () => { card.classList.add("no-thumb"); img.remove(); });
      media.appendChild(img);
    } else {
      card.classList.add("no-thumb");
    }

    // --- shade ------------------------------------------------------------ #
    const shade = document.createElement("div");
    shade.className = "card-shade";

    // --- select checkbox -------------------------------------------------- #
    const check = document.createElement("button");
    check.type = "button";
    check.className = "card-check";
    check.dataset.action = "select";
    check.innerHTML = SVG.check;
    check.setAttribute("aria-pressed", state.selected.has(post.id) ? "true" : "false");
    check.setAttribute("aria-label", state.selected.has(post.id) ? `Deselect post ${post.id}` : `Select post ${post.id}`);
    check.title = "Select";

    // --- badges ----------------------------------------------------------- #
    const badges = document.createElement("div");
    badges.className = "card-badges";
    const rBadge = document.createElement("span");
    rBadge.className = `badge ${ratingClass(post.rating)}`;
    rBadge.textContent = RATING_SHORT[post.rating] || "?";
    rBadge.title = `Rating: ${ratingLabel(post.rating)}`;
    badges.appendChild(rBadge);
    if (post.is_video === true) {
      const vBadge = document.createElement("span");
      vBadge.className = "badge badge-video";
      vBadge.innerHTML = `${SVG.play}<span>Video</span>`;
      vBadge.title = "Video post";
      badges.appendChild(vBadge);
    }

    // --- footer info ------------------------------------------------------ #
    const info = document.createElement("div");
    info.className = "card-info";
    const score = document.createElement("span");
    score.className = "card-score";
    score.innerHTML = `${SVG.star}<span></span>`;
    score.lastElementChild.textContent = fmtNum(post.score);
    score.title = `Score: ${fmtNum(post.score)}`;

    const dl = document.createElement("button");
    dl.type = "button";
    dl.className = "card-dl";
    dl.dataset.action = "download";
    dl.innerHTML = SVG.download;
    dl.title = "Download this post";
    dl.setAttribute("aria-label", `Download post ${post.id}`);
    const infoLeft = document.createElement("div");
    infoLeft.className = "card-info-left";
    infoLeft.append(score, resBadge);
    info.append(infoLeft, dl);

    card.append(media, shade, check, badges, info);

    check.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSelect(post);
    });
    dl.addEventListener("click", (e) => {
      e.stopPropagation();
      downloadSingle(post);
    });
    card.addEventListener("click", () => openPreview(post.id));
    card.addEventListener("keydown", (e) => {
      if (e.target !== card) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openPreview(post.id);
      }
    });
    return card;
  }

  // -------------------------------------------------------------- selection --
  function updateSelectionUI() {
    const count = state.selected.size;
    el.selbar.hidden = count === 0;
    el.selCount.textContent = String(count);
    el.btnSelDownloadText.textContent = `Download ${count}`;
    el.btnClearSel.hidden = count === 0;
    for (const card of el.grid.querySelectorAll(".card")) {
      card.classList.toggle("selected", state.selected.has(Number(card.dataset.id)));
    }
    if (state.preview.open && state.preview.post) syncPreviewSelectButton();
  }

  function toggleSelect(post) {
    if (state.selected.has(post.id)) state.selected.delete(post.id);
    else state.selected.set(post.id, post);
    updateSelectionUI();
  }

  function selectPage() {
    let added = 0;
    for (const post of state.posts) {
      if (!state.selected.has(post.id)) { state.selected.set(post.id, post); added++; }
    }
    updateSelectionUI();
    if (added) toast(`Selected ${plural(added, "post")}.`, "info");
  }

  function clearSelection() {
    if (!state.selected.size) return;
    state.selected.clear();
    updateSelectionUI();
  }

  // -------------------------------------------------------------- downloads --
  async function createDownload(items) {
    if (!items || !items.length) return;
    try {
      const res = await postJSON("/api/downloads", {
        items,
        options: { save_metadata: el.optMetadata.checked },
      });
      updateJobs(res.jobs, true);
      toast(`Queued ${plural(res.job.total, "download")}.`, "success");
      openDrawer();
      schedulePoll();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function downloadSelected() {
    const items = Array.from(state.selected.values());
    if (!items.length) return;
    createDownload(items);
  }

  function downloadSingle(post) {
    createDownload([post]);
  }

  function updateJobs(jobs, notify = true) {
    if (notify) {
      for (const job of jobs) {
        const prev = state.jobStatus.get(job.id);
        if (prev && prev !== job.status) {
          if (job.status === "completed") {
            const c = job.counts;
            const saved = c.done + c.skipped;
            const parts = [`${saved} saved`];
            if (c.error) parts.push(`${c.error} failed`);
            toast(`Batch finished — ${parts.join(", ")}.`, c.error ? "info" : "success");
          } else if (job.status === "cancelled") {
            toast("Batch cancelled.", "info");
          }
        }
      }
    }
    state.jobs = jobs;
    state.jobStatus = new Map(jobs.map((j) => [j.id, j.status]));
    renderJobs();
  }

  async function refreshDownloads(notify = true) {
    try {
      const data = await api("/api/downloads");
      if (data.download_dir && (data.download_dir !== cfg.download_dir || !!data.custom_download_dir !== !!cfg.custom_download_dir)) {
        applyDirInfo(data);
      }
      updateJobs(data.jobs, notify);
    } catch { /* server may be restarting */ }
  }

  function schedulePoll() {
    clearTimeout(state.pollTimer);
    const active = state.jobs.some((j) => j.status === "running" || j.status === "queued");
    if (!active && !state.drawerOpen) return;
    state.pollTimer = setTimeout(async () => {
      await refreshDownloads(true);
      schedulePoll();
    }, active ? 650 : 2500);
  }

  async function cancelJob(id) {
    try {
      const res = await postJSON(`/api/downloads/${id}/cancel`, {});
      updateJobs(res.jobs, true);
      schedulePoll();
    } catch (err) { toast(err.message, "error"); }
  }

  async function removeJob(id) {
    try {
      const res = await api(`/api/downloads/${id}`, { method: "DELETE" });
      updateJobs(res.jobs, true);
      schedulePoll();
    } catch (err) { toast(err.message, "error"); }
  }

  async function clearFinished() {
    try {
      const res = await postJSON("/api/downloads/clear-finished", {});
      updateJobs(res.jobs, true);
      schedulePoll();
      toast(res.removed ? `Cleared ${plural(res.removed, "finished job")}.` : "No finished jobs to clear.", "info");
    } catch (err) { toast(err.message, "error"); }
  }

  function jobPercent(job) {
    const c = job.counts;
    const finished = c.done + c.skipped + c.error + c.cancelled;
    if (job.bytes_total > 0) return Math.max(0, Math.min(100, (job.bytes_downloaded / job.bytes_total) * 100));
    return job.total ? Math.max(0, Math.min(100, (finished / job.total) * 100)) : 0;
  }

  function jobStatusInfo(job) {
    const c = job.counts;
    if (job.status === "running") return ["running", "Downloading"];
    if (job.status === "queued") return ["queued", "Queued"];
    if (job.status === "cancelled") return ["cancelled", "Cancelled"];
    if (c.error > 0) return ["completed has-errors", `Done · ${c.error} failed`];
    return ["completed", "Completed"];
  }

  function renderJobs() {
    // header badge
    let activeItems = 0;
    let activeJobs = 0;
    for (const job of state.jobs) {
      if (job.status === "running" || job.status === "queued") {
        activeJobs++;
        activeItems += job.counts.queued + job.counts.downloading;
      }
    }
    el.dlBadge.hidden = activeItems === 0;
    el.dlBadge.textContent = activeItems > 99 ? "99+" : String(activeItems);
    el.dlBadge.classList.toggle("busy", activeItems > 0);

    if (state.drawerOpen) {
      el.dlActiveCount.textContent = activeJobs
        ? `${activeJobs} active ${activeJobs === 1 ? "batch" : "batches"} · ${activeItems} item${activeItems === 1 ? "" : "s"} left`
        : "Idle";
      renderDrawerBody();
    }
  }

  function setClass(node, value) {
    if (node.className !== value) node.className = value;
  }

  function setText(node, value) {
    const next = String(value ?? "");
    if (node.textContent !== next) node.textContent = next;
  }

  function isJobExpanded(job) {
    const collapsedKey = `c:${job.id}`;
    return state.expandedJobs.has(job.id) || (job.total <= 8 && !state.expandedJobs.has(collapsedKey));
  }

  // Persistent job/item nodes keep the drawer from flickering and resetting
  // scroll or focus on every poll. Existing cards are patched in place.
  const jobViews = new Map();

  function renderDrawerBody() {
    if (!state.jobs.length) {
      if (jobViews.size) {
        for (const view of jobViews.values()) view.el.remove();
        jobViews.clear();
      }
      if (!el.drawerBody.querySelector(".drawer-empty")) {
        const empty = document.createElement("div");
        empty.className = "drawer-empty";
        empty.innerHTML = "<strong>No downloads yet</strong>Select posts and press Download. Batches run in the background with live progress and can be cancelled at any time.";
        el.drawerBody.replaceChildren(empty);
      }
      return;
    }

    const empty = el.drawerBody.querySelector(".drawer-empty");
    if (empty) empty.remove();

    const liveIds = new Set(state.jobs.map((job) => job.id));
    for (const [id, view] of jobViews) {
      if (!liveIds.has(id)) {
        view.el.remove();
        jobViews.delete(id);
      }
    }

    let prev = null;
    for (const job of state.jobs) {
      let view = jobViews.get(job.id);
      if (!view) {
        view = createJobView(job);
        jobViews.set(job.id, view);
      }
      updateJobView(view, job);
      const expected = prev ? prev.nextSibling : el.drawerBody.firstChild;
      if (expected !== view.el) el.drawerBody.insertBefore(view.el, expected);
      prev = view.el;
    }
  }

  function createJobView(job) {
    const card = document.createElement("section");
    card.className = "job";

    // head
    const head = document.createElement("div");
    head.className = "job-head";
    const left = document.createElement("div");
    const title = document.createElement("div");
    title.className = "job-title";
    title.textContent = `Batch · ${plural(job.total, "item")}`;
    const sub = document.createElement("div");
    sub.className = "job-sub";
    sub.textContent = `#${job.id} · ${fmtDate(job.created_at).slice(11)}`;
    left.append(title, sub);
    if (job.download_dir) {
      const dir = document.createElement("div");
      dir.className = "job-dir";
      dir.textContent = job.download_dir;
      dir.title = `Saved to: ${job.download_dir}`;
      left.appendChild(dir);
    }
    const right = document.createElement("div");
    right.className = "job-head-right";
    const pill = document.createElement("span");
    pill.className = "job-status";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "job-cancel";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => cancelJob(job.id));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "job-x";
    remove.textContent = "×";
    remove.title = "Remove from history";
    remove.setAttribute("aria-label", "Remove from history");
    remove.addEventListener("click", () => removeJob(job.id));
    right.append(pill, cancel, remove);
    head.append(left, right);

    // progress bar
    const bar = document.createElement("div");
    bar.className = "job-bar";
    const fill = document.createElement("div");
    fill.className = "job-fill";
    bar.appendChild(fill);

    // meta line
    const meta = document.createElement("div");
    meta.className = "job-meta";
    const mLeft = document.createElement("span");
    const mRight = document.createElement("span");
    meta.append(mLeft, mRight);

    // collapsible item list (rows are created on first expand)
    const list = document.createElement("div");
    list.className = "job-items";
    list.hidden = true;
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "job-toggle";
    toggle.hidden = true;

    card.append(head, bar, meta, list, toggle);

    const view = {
      el: card, pill, cancel, remove, fill,
      metaLeft: mLeft, metaRight: mRight,
      list, toggle, itemRows: null, job,
    };
    toggle.addEventListener("click", () => {
      const current = view.job;
      const collapsedKey = `c:${current.id}`;
      if (isJobExpanded(current)) {
        state.expandedJobs.delete(current.id);
        state.expandedJobs.add(collapsedKey);
      } else {
        state.expandedJobs.delete(collapsedKey);
        state.expandedJobs.add(current.id);
      }
      updateJobView(view, current);
    });
    return view;
  }

  function ensureItemRows(view, job) {
    if (view.itemRows && view.itemRows.length === job.items.length) return view.itemRows;
    view.itemRows = job.items.map(() => {
      const row = document.createElement("div");
      row.className = "job-item";
      const dot = document.createElement("span");
      dot.className = "ji-dot";
      const name = document.createElement("span");
      name.className = "ji-name";
      const stateEl = document.createElement("span");
      stateEl.className = "ji-state";
      row.append(dot, name, stateEl);
      return { row, dot, name, stateEl };
    });
    view.list.replaceChildren(...view.itemRows.map((refs) => refs.row));
    return view.itemRows;
  }

  function updateJobItem(refs, item) {
    const status = item.status || "queued";
    setClass(refs.dot, `ji-dot ${status}`);
    const label = `#${item.post_id}${item.filename ? " · " + item.filename : ""}`;
    setText(refs.name, label);
    const title = item.title || label;
    if (refs.name.title !== title) refs.name.title = title;

    let stateClass = "ji-state";
    let stateText = status;
    let stateTitle = "";
    switch (status) {
      case "queued":
        stateText = "Queued";
        break;
      case "downloading":
        stateText = item.total_bytes > 0
          ? `${fmtBytes(item.bytes)} / ${fmtBytes(item.total_bytes)}`
          : (item.bytes > 0 ? fmtBytes(item.bytes) : "Starting…");
        break;
      case "done":
        stateText = `Done · ${fmtBytes(item.bytes)}`;
        break;
      case "skipped":
        stateText = "Skipped · already saved";
        break;
      case "cancelled":
        stateText = "Cancelled";
        break;
      case "error":
        stateClass = "ji-state err";
        stateText = item.error || "Failed";
        stateTitle = item.error || "";
        break;
      default:
        stateText = String(status);
    }
    setClass(refs.stateEl, stateClass);
    setText(refs.stateEl, stateText);
    if (refs.stateEl.title !== stateTitle) refs.stateEl.title = stateTitle;
  }

  function updateJobView(view, job) {
    view.job = job;
    const c = job.counts;
    const [statusCls, statusText] = jobStatusInfo(job);
    const active = job.status === "running" || job.status === "queued";
    setClass(view.el, `job ${job.status}${statusCls.includes("has-errors") ? " has-errors" : ""}`);
    setClass(view.pill, `job-status ${statusCls}`);
    setText(view.pill, statusText);
    view.cancel.hidden = !active;
    view.remove.hidden = active;

    const indeterminate = active && job.bytes_total === 0 && job.bytes_downloaded === 0 && c.downloading > 0;
    setClass(view.fill, `job-fill${indeterminate ? " indeterminate" : ""}`);
    if (indeterminate) {
      if (view.fill.style.width) view.fill.style.width = "";
    } else {
      const width = `${jobPercent(job).toFixed(1)}%`;
      if (view.fill.style.width !== width) view.fill.style.width = width;
    }

    const leftBits = [`${c.done}/${job.total} done`];
    if (c.skipped) leftBits.push(`${c.skipped} skipped`);
    if (c.error) leftBits.push(`${c.error} failed`);
    if (c.cancelled) leftBits.push(`${c.cancelled} cancelled`);
    setText(view.metaLeft, leftBits.join(" · "));
    setText(view.metaRight, job.bytes_total > 0
      ? `${fmtBytes(job.bytes_downloaded)} / ${fmtBytes(job.bytes_total)}`
      : (job.bytes_downloaded > 0 ? fmtBytes(job.bytes_downloaded) : ""));

    const expanded = isJobExpanded(job);
    view.list.hidden = !expanded;
    if (expanded) {
      const rows = ensureItemRows(view, job);
      job.items.forEach((item, index) => updateJobItem(rows[index], item));
    }
    const canToggle = job.total > 1;
    view.toggle.hidden = !canToggle;
    if (canToggle) {
      setText(view.toggle, expanded ? `Hide items (${job.total})` : `Show items (${job.total})`);
      view.toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    }
  }

  function openDrawer() {
    state.drawerOpen = true;
    el.drawerLayer.hidden = false;
    syncBodyScroll();
    renderJobs();
    refreshDownloads(false).then(schedulePoll);
  }

  function closeDrawer() {
    state.drawerOpen = false;
    el.drawerLayer.hidden = true;
    syncBodyScroll();
    schedulePoll();
  }

  // ----------------------------------------------------------------- preview --
  function fullPost(listPost) {
    const known = state.details.get(listPost.id) ||
      (state.selected.get(listPost.id) && state.selected.get(listPost.id).detail ? state.selected.get(listPost.id) : null);
    if (!known) return listPost;
    return { ...listPost, ...known, preview_url: known.preview_url || listPost.preview_url, poster_url: known.poster_url || listPost.poster_url || "" };
  }

  function openPreview(postId) {
    const index = state.posts.findIndex((p) => p.id === postId);
    if (index < 0) return;
    state.preview.open = true;
    state.preview.mediaKey = "";
    state.preview.index = index;
    // The info panel is shown first on every screen; clicking the media,
    // pressing the chevron / Info button or the I key hides it for fullscreen.
    state.preview.infoOpen = true;
    syncPreviewInfo();
    el.previewModal.hidden = false;
    syncBodyScroll();
    showPreviewAt(index);
  }

  function syncPreviewInfo() {
    const open = !!state.preview.infoOpen;
    if (!open) closeTagMenu();
    el.pvDialog.classList.toggle("info-open", open);
    el.btnPvInfo.setAttribute("aria-pressed", open ? "true" : "false");
    el.btnPvInfo.title = open ? "Hide media information (I)" : "Show media information (I)";
  }

  function togglePreviewInfo(force) {
    if (!state.preview.open) return;
    state.preview.infoOpen = typeof force === "boolean" ? force : !state.preview.infoOpen;
    syncPreviewInfo();
  }

  // ---- tag action popover (search / copy) --------------------------------- #
  function closeTagMenu() {
    const chip = state.preview.tagMenu.chip;
    if (chip) {
      chip.classList.remove("active");
      chip.setAttribute("aria-expanded", "false");
    }
    state.preview.tagMenu.tag = "";
    state.preview.tagMenu.chip = null;
    if (!el.tagMenu.hidden) el.tagMenu.hidden = true;
  }

  function positionTagMenu(chip) {
    const menu = el.tagMenu;
    const chipRect = chip.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const gap = 6, pad = 8;
    let left = Math.min(chipRect.left, window.innerWidth - menuRect.width - pad);
    left = Math.max(pad, left);
    let top = chipRect.bottom + gap;
    if (top + menuRect.height > window.innerHeight - pad) {
      const above = chipRect.top - gap - menuRect.height;
      top = above >= pad ? above : Math.max(pad, window.innerHeight - menuRect.height - pad);
    }
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  function openTagMenu(tag, chip) {
    if (!el.tagMenu.hidden && state.preview.tagMenu.chip === chip) {
      closeTagMenu();
      return;
    }
    closeTagMenu();
    state.preview.tagMenu.tag = tag;
    state.preview.tagMenu.chip = chip;
    chip.classList.add("active");
    chip.setAttribute("aria-expanded", "true");
    el.tagMenuTag.textContent = tag;
    el.tagMenu.hidden = false;
    positionTagMenu(chip);
  }

  async function copyTagText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* fall back to execCommand below */ }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  // Clicks inside the native video control strip must not hide the info panel.
  function inVideoControls(event) {
    if (event.target !== el.pvVideo) return false;
    const rect = el.pvVideo.getBoundingClientRect();
    return rect.height > 0 && event.clientY - rect.top > rect.height - 54;
  }

  function handleStageClick(event) {
    if (!state.preview.open || !state.preview.infoOpen) return;
    if (Date.now() - previewSwipeAt < 450) return;
    if (event.target.closest("a, button")) return;
    if (inVideoControls(event)) return;
    togglePreviewInfo(false);
  }

  // Vertical swipes on the media reveal / dismiss the information sheet.
  // Horizontal swipes no longer change posts (use ← / → keys or the counter).
  let previewTouch = null;
  let previewSwipeAt = 0;
  function onPreviewTouchStart(event) {
    if (!state.preview.open || event.touches.length !== 1) { previewTouch = null; return; }
    const touch = event.touches[0];
    if (event.target.closest("a, button")) { previewTouch = null; return; }
    if (event.target === el.pvVideo) {
      const rect = el.pvVideo.getBoundingClientRect();
      if (rect.height > 0 && touch.clientY - rect.top > rect.height - 54) { previewTouch = null; return; }
    }
    previewTouch = { x: touch.clientX, y: touch.clientY, time: Date.now() };
  }

  function onPreviewTouchEnd(event) {
    if (!previewTouch || !state.preview.open) return;
    const touch = event.changedTouches[0];
    const start = previewTouch;
    previewTouch = null;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Date.now() - start.time > 700) return;
    if (Math.abs(dy) < 56 || Math.abs(dy) < Math.abs(dx) * 1.4) return;
    previewSwipeAt = Date.now();
    if (dy < 0) togglePreviewInfo(true);
    else togglePreviewInfo(false);
  }

  function closePreview() {
    closeTagMenu();
    if (!state.preview.open) return;
    state.preview.open = false;
    state.preview.token++;
    el.pvVideo.pause();
    el.pvVideo.removeAttribute("src");
    try { el.pvVideo.load(); } catch { /* noop */ }
    el.pvImg.removeAttribute("src");
    el.previewModal.hidden = true;
    state.preview.mediaKey = "";
    syncBodyScroll();
  }

  function showPreviewAt(index) {
    if (!state.preview.open || index < 0 || index >= state.posts.length) return;
    closeTagMenu();
    const listPost = state.posts[index];
    const post = fullPost(listPost);
    state.preview.index = index;
    const token = ++state.preview.token;
    renderPreview(post);
    const tagList = splitTags(post);
    const tagTypes = post.tag_types || {};
    const tagsKnown = tagList.length > 0 && tagList.every((tag) => tagTypes[tag]);
    const needsDetail = !post.detail || !tagsKnown;
    el.pvDetailLoading.hidden = !needsDetail;

    if (needsDetail) {
      api(`/api/post/${listPost.id}`).then((detail) => {
        state.details.set(listPost.id, detail);
        const existing = state.posts[index] && state.posts[index].id === listPost.id ? state.posts[index] : listPost;
        const merged = {
          ...existing, ...detail,
          preview_url: detail.preview_url || existing.preview_url || listPost.preview_url || "",
          poster_url: detail.poster_url || existing.poster_url || "",
        };
        if (state.posts[index] && state.posts[index].id === listPost.id) state.posts[index] = merged;
        if (state.selected.has(listPost.id)) state.selected.set(listPost.id, merged);
        if (state.preview.open && state.preview.token === token) {
          el.pvDetailLoading.hidden = true;
          renderPreview(merged);
        }
      }).catch((err) => {
        if (state.preview.open && state.preview.token === token) {
          el.pvDetailLoading.hidden = true;
          toast(`Could not fetch details for #${listPost.id}: ${err.message}`, "error");
        }
      });
    }
  }

  function syncPreviewSelectButton() {
    const post = state.preview.post;
    if (!post) return;
    const selected = state.selected.has(post.id);
    el.btnPvSelect.textContent = selected ? "Selected ✓" : "Select";
    el.btnPvSelect.setAttribute("aria-pressed", selected ? "true" : "false");
  }

  function showMediaFail(post) {
    el.pvSpinner.hidden = true;
    el.pvImg.hidden = true;
    el.pvVideo.hidden = true;
    el.pvMediaFail.hidden = false;
    el.pvMediaOpen.href = post.file_url ? mediaProxy(post.file_url) : (post.post_url || "#");
  }

  function renderPreviewMedia(post) {
    const isVideo = post.is_video === true;
    const src = isVideo
      ? (post.sample_url || post.file_url || "")
      : (post.sample_url || post.file_url || post.preview_url || "");
    if (!src) { showMediaFail(post); return; }
    const key = `${isVideo ? "v" : "i"}|${src}|${isVideo ? post.poster_url || "" : ""}`;
    if (state.preview.mediaKey === key) return; // already loaded / loading

    state.preview.mediaKey = key;
    el.pvSpinner.hidden = false;
    el.pvMediaFail.hidden = true;
    el.pvImg.hidden = true;
    el.pvVideo.hidden = true;

    if (isVideo) {
      el.pvVideo.pause();
      el.pvVideo.poster = post.poster_url ? mediaProxy(post.poster_url) : "";
      el.pvVideo.src = mediaProxy(src);
      el.pvVideo.hidden = false;
      try { el.pvVideo.load(); } catch { /* noop */ }
      el.pvVideo.play().catch(() => {});
    } else {
      el.pvVideo.pause();
      el.pvVideo.removeAttribute("src");
      try { el.pvVideo.load(); } catch { /* noop */ }
      el.pvImg.src = mediaProxy(src);
      el.pvImg.hidden = false;
    }
  }

  function renderPreviewTags(post) {
    const tags = splitTags(post);
    const types = post.tag_types || {};
    const counts = post.tag_counts || {};
    const openTag = el.tagMenu.hidden ? "" : state.preview.tagMenu.tag;
    closeTagMenu();
    el.pvTagsCount.textContent = tags.length ? plural(tags.length, "tag") : "";
    if (!tags.length) {
      const empty = document.createElement("span");
      empty.className = "pv-tags-empty";
      empty.textContent = "No tags listed.";
      el.pvTags.replaceChildren(empty);
      return;
    }
    let reopenChip = null;
    const chips = tags.map((tag) => {
      const chip = document.createElement("button");
      const cat = types[tag] || "general";
      chip.type = "button";
      chip.className = `tag-chip cat-${cat}`;
      const label = tag.replace(/_/g, " ");
      const count = counts[tag];
      const hasCount = count !== null && count !== undefined && Number.isFinite(Number(count));
      if (hasCount) {
        const nameEl = document.createElement("span");
        nameEl.className = "tag-chip-name";
        nameEl.textContent = label;
        const countEl = document.createElement("span");
        countEl.className = "tag-chip-count";
        countEl.textContent = fmtCount(count);
        chip.append(nameEl, countEl);
        chip.title = `${tag} · ${cat} · ${fmtNum(count)} posts`;
      } else {
        chip.textContent = label;
        chip.title = `${tag} · ${cat}`;
      }
      chip.setAttribute("aria-haspopup", "menu");
      chip.setAttribute("aria-expanded", "false");
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        openTagMenu(tag, chip);
      });
      if (openTag && tag === openTag) reopenChip = chip;
      return chip;
    });
    el.pvTags.replaceChildren(...chips);
    // Details finished loading while the tag menu was open: keep it anchored
    // to the re-rendered chip (or close it if the tag disappeared).
    if (openTag && reopenChip) openTagMenu(openTag, reopenChip);
  }

  function renderPreview(post) {
    state.preview.post = post;
    const isVideo = post.is_video === true;

    el.pvTitle.textContent = `Post #${post.id}`;
    el.pvRating.className = `rating-pill ${ratingClass(post.rating)}`;
    el.pvRating.textContent = ratingLabel(post.rating);

    const kind = post.ext
      ? `${post.ext.toUpperCase()}${isVideo ? " · video" : post.is_video === false ? " · image" : ""}`
      : (isVideo ? "Video" : post.detail ? "Image" : "");
    el.pvKindBadge.hidden = !kind;
    el.pvKindBadge.textContent = kind;

    el.pvScore.textContent = fmtNum(post.score);
    el.pvDims.textContent = post.width && post.height ? `${fmtNum(post.width)} × ${fmtNum(post.height)}` : "—";
    el.pvSize.textContent = post.file_size ? fmtBytes(post.file_size) : "—";
    el.pvType.textContent = post.ext ? post.ext.toUpperCase() + (isVideo ? " video" : post.is_video === false ? " image" : "") : (isVideo ? "Video" : post.detail ? "Image" : "—");
    el.pvPosted.textContent = fmtDate(post.created_at);
    el.pvOwner.textContent = post.owner || "—";
    el.pvMd5.textContent = post.md5 || "—";

    // source link / text
    const src = String(post.source || "").trim();
    if (!src) {
      el.pvSource.textContent = "—";
    } else if (/^https?:\/\//i.test(src)) {
      const link = document.createElement("a");
      link.href = src;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      let label = src;
      try {
        const u = new URL(src);
        label = `${u.hostname.replace(/^www\./, "")}${u.pathname}${u.search}`;
      } catch { /* keep raw */ }
      link.textContent = `${label.length > 56 ? label.slice(0, 55) + "…" : label} ↗`;
      link.title = src;
      el.pvSource.replaceChildren(link);
    } else {
      el.pvSource.textContent = src;
    }

    el.pvLink.href = post.post_url || `https://gelbooru.com/index.php?page=post&s=view&id=${post.id}`;
    renderPreviewTags(post);
    syncPreviewSelectButton();

    el.pvCounter.textContent = state.posts.length ? `${state.preview.index + 1} / ${state.posts.length}` : "";
    el.pvCounter.title = "Use ← → to browse posts";

    renderPreviewMedia(post);
  }

  function searchTag(tag) {
    closePreview();
    el.searchInput.value = tag;
    state.query = tag;
    doSearch(1);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ------------------------------------------------------------------ events --
  function bindEvents() {
    // search
    el.searchForm.addEventListener("submit", (e) => {
      e.preventDefault();
      closeSuggest();
      state.query = el.searchInput.value.trim();
      doSearch(1);
    });
    el.searchInput.addEventListener("input", scheduleSuggest);
    el.searchInput.addEventListener("keydown", (e) => {
      const s = state.suggest;
      if (e.key === "Escape") { closeSuggest(); return; }
      if (!s.open || !s.items.length) return;
      if (e.key === "ArrowDown") { e.preventDefault(); s.index = (s.index + 1) % s.items.length; renderSuggest(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); s.index = (s.index - 1 + s.items.length) % s.items.length; renderSuggest(); }
      else if (e.key === "Enter" && s.index >= 0) { e.preventDefault(); pickSuggestion(s.items[s.index].value); }
      else if (e.key === "Tab" && s.index >= 0) { e.preventDefault(); pickSuggestion(s.items[s.index].value); }
    });
    el.searchInput.addEventListener("blur", () => setTimeout(closeSuggest, 140));

    // rating filter
    el.ratingGroup.addEventListener("click", (e) => {
      const btn = e.target.closest(".seg-btn");
      if (!btn) return;
      const rating = btn.dataset.rating;
      if (!RATINGS.includes(rating) || rating === state.rating) return;
      state.rating = rating;
      storePref("rating", rating);
      syncRatingButtons();
      if (state.posts.length || state.query) doSearch(1);
    });

    // per-page
    el.limitSelect.addEventListener("change", () => {
      state.limit = Number(el.limitSelect.value) || 24;
      storePref("limit", state.limit);
      if (state.mode === "api" && (state.posts.length || state.query)) doSearch(1);
    });

    // results toolbar
    el.btnSelectPage.addEventListener("click", selectPage);
    el.btnClearSel.addEventListener("click", clearSelection);
    el.btnRetry.addEventListener("click", () => doSearch(state.page));
    el.btnErrorSettings.addEventListener("click", openSettings);
    el.btnPrev.addEventListener("click", () => {
      if (state.page > 1) { doSearch(state.page - 1); window.scrollTo({ top: 0, behavior: "smooth" }); }
    });
    el.btnNext.addEventListener("click", () => {
      if (state.hasMore) { doSearch(state.page + 1); window.scrollTo({ top: 0, behavior: "smooth" }); }
    });

    // selection bar
    el.btnSelClear.addEventListener("click", clearSelection);
    el.btnSelDownload.addEventListener("click", downloadSelected);
    el.optMetadata.addEventListener("change", () => storePref("saveMeta", el.optMetadata.checked ? "1" : "0"));
    el.btnDlFolder.addEventListener("click", openFolderModal);

    // preview modal
    el.btnPvClose.addEventListener("click", closePreview);
    el.pvBackdrop.addEventListener("click", closePreview);
    el.btnPvInfo.addEventListener("click", () => togglePreviewInfo());
    el.btnPvInfoClose.addEventListener("click", () => togglePreviewInfo(false));
    el.pvStage.addEventListener("click", handleStageClick);
    el.pvMedia.addEventListener("touchstart", onPreviewTouchStart, { passive: true });
    el.pvMedia.addEventListener("touchend", onPreviewTouchEnd, { passive: true });
    el.btnPvDownload.addEventListener("click", () => { if (state.preview.post) downloadSingle(state.preview.post); });
    el.btnPvSelect.addEventListener("click", () => { if (state.preview.post) toggleSelect(state.preview.post); });

    el.pvImg.addEventListener("load", () => {
      if (!state.preview.open || el.pvImg.hidden) return;
      el.pvSpinner.hidden = true;
      el.pvImg.hidden = false;
    });
    el.pvImg.addEventListener("error", () => {
      if (!state.preview.open || el.pvImg.hidden || !el.pvImg.getAttribute("src")) return;
      if (state.preview.post) showMediaFail(state.preview.post);
    });
    el.pvVideo.addEventListener("loadeddata", () => {
      if (!state.preview.open || el.pvVideo.hidden) return;
      el.pvSpinner.hidden = true;
    });
    el.pvVideo.addEventListener("error", () => {
      if (!state.preview.open || el.pvVideo.hidden || !el.pvVideo.getAttribute("src")) return;
      if (state.preview.post) showMediaFail(state.preview.post);
    });

    // tag action menu
    el.tagMenuSearch.addEventListener("click", () => {
      const tag = state.preview.tagMenu.tag;
      if (!tag) return;
      closeTagMenu();
      searchTag(tag);
    });
    el.tagMenuCopy.addEventListener("click", async () => {
      const tag = state.preview.tagMenu.tag;
      if (!tag) return;
      const ok = await copyTagText(tag);
      closeTagMenu();
      toast(ok ? `Copied tag: ${tag}` : "Could not copy tag to clipboard.", ok ? "success" : "error");
    });
    el.pvInfo.addEventListener("scroll", closeTagMenu, { passive: true });
    document.addEventListener("click", (event) => {
      if (el.tagMenu.hidden) return;
      if (event.target.closest("#tag-menu")) return;
      if (event.target.closest("#pv-tags .tag-chip")) return;
      closeTagMenu();
    });

    // drawer
    el.btnDownloads.addEventListener("click", openDrawer);
    el.btnDrawerClose.addEventListener("click", closeDrawer);
    el.drawerBackdrop.addEventListener("click", closeDrawer);
    el.btnClearFinished.addEventListener("click", clearFinished);
    el.btnDrawerFolder.addEventListener("click", openFolderModal);

    // folder modal
    el.folderForm.addEventListener("submit", saveFolder);
    el.btnFolderDefault.addEventListener("click", resetFolder);
    el.btnFolderCancel.addEventListener("click", closeFolderModal);
    el.btnFolderClose.addEventListener("click", closeFolderModal);
    el.folderModal.querySelector('[data-close="folder"]').addEventListener("click", closeFolderModal);

    // settings
    el.btnSettings.addEventListener("click", openSettings);
    el.btnSettingsClose.addEventListener("click", closeSettings);
    el.settingsModal.querySelector('[data-close="settings"]').addEventListener("click", closeSettings);
    el.settingsForm.addEventListener("submit", saveSettings);
    el.btnCfgTest.addEventListener("click", testCredentials);
    el.btnCfgDisconnect.addEventListener("click", disconnectCredentials);

    // masonry re-flow on resize / orientation change
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { closeTagMenu(); relayoutGrid(); }, 160);
    });

    // keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!el.folderModal.hidden) { closeFolderModal(); return; }
        if (!el.settingsModal.hidden) { closeSettings(); return; }
        if (!el.tagMenu.hidden) { closeTagMenu(); return; }
        if (state.preview.open) { closePreview(); return; }
        if (state.drawerOpen) { closeDrawer(); return; }
        closeSuggest();
        return;
      }
      if (state.preview.open) {
        if (e.key === "ArrowLeft") { e.preventDefault(); showPreviewAt(state.preview.index - 1); }
        else if (e.key === "ArrowRight") { e.preventDefault(); showPreviewAt(state.preview.index + 1); }
        else if (e.key === "i" || e.key === "I") { e.preventDefault(); togglePreviewInfo(); }
        return;
      }
      const tag = (e.target.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select" || e.target.isContentEditable;
      if (e.key === "/" && !typing && el.settingsModal.hidden && el.folderModal.hidden && !state.drawerOpen) {
        e.preventDefault();
        el.searchInput.focus();
        el.searchInput.select();
      }
    });
  }

  // -------------------------------------------------------------------- init --
  function init() {
    try {
      const savedRating = localStorage.getItem("gs.rating");
      if (savedRating && RATINGS.includes(savedRating)) state.rating = savedRating;
      const savedLimit = localStorage.getItem("gs.limit");
      if (["24", "48", "96"].includes(savedLimit)) state.limit = Number(savedLimit);
      const savedMeta = localStorage.getItem("gs.saveMeta");
      if (savedMeta !== null) el.optMetadata.checked = savedMeta === "1";
    } catch { /* ignore */ }

    syncRatingButtons();
    el.limitSelect.value = String(state.limit);
    applyConfig(cfg);
    bindEvents();
    refreshDownloads(false);
    doSearch(1);
  }

  init();
})();
