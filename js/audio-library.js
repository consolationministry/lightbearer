// Seraphmedia Audio Library client (read-only public API, no key needed).
// Used by audio.html. Server-side rate limit is ~60 requests/min, so every
// response is kept in a session-scoped in-memory cache and repeated views
// do not refetch. Playback uses the track embed_url iframe player because
// raw audio files are not part of the API.
const API_BASE = "https://www.seraphmedia.com.ng/api/v1";
// Seraph API live measurement: server caps limit at 50 per page,
// cache-control max-age=3600 (Cloudflare s-maxage=21600). Total 3,874 tracks
// (message 3,488, music 354, hymns 32) in 78 pages, last page 24.
// Fetching all pages at once = 78 requests, which would hammer the ~60 req/min
// visitor limit. So we keep a persistent local snapshot and stream remaining
// pages in the background, a few at a time, while the user sees and hears the
// first page immediately. The API serves a few duplicate slugs across pages;
// the library renders every record (no dedupe) so the All view count matches
// the API total exactly.
const PAGE_LIMIT = 50;
const CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6h hard expiry, matches API s-maxage window
const LOCAL_FRESH_MS = 1000 * 60 * 5; // local snapshot <5m old is served instantly, then revalidated
// Measured against the live API on 2026-12-01 (scripts/measure-seraph.js):
// 78 pages at limit=50 returned all 3,876 tracks in 2.8s with 8 pages in flight,
// p50 223ms, and zero 429/403 responses. The API publishes no RateLimit headers
// and no written quota, so instead of guessing we run a deliberately gentler
// shape: 4 pages in flight with a 250ms gap per worker (~16 req/s peak, about
// half the rate that was measured clean) which fills the catalog in roughly
// 5-6s. The old 1 page per 1.1s paced 78 pages over ~86s, which is why the
// library looked like it was loading for a minute or two.
const BACKGROUND_PAGES_PER_TICK = 4;
const BACKGROUND_TICK_MS = 250;
const MAX_BACKGROUND_CONCURRENCY = 6;
const cache = new Map();
const inFlight = new Map();
const etagCache = new Map();
const hasDocument = typeof document !== "undefined";
const hasSessionStorage = typeof sessionStorage !== "undefined";

function cacheKey(url) { return url; }

function readCache(url) {
  const entry = cache.get(cacheKey(url));
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) { cache.delete(cacheKey(url)); return null; }
  return entry.data;
}

function writeCache(url, data) {
  cache.set(cacheKey(url), { at: Date.now(), data });
  if (hasSessionStorage) {
    try { sessionStorage.setItem("lightbearer-seraph:" + url, JSON.stringify(data)); } catch (_) {}
  }
}

function readStoredCache(url) {
  if (!hasSessionStorage) return null;
  try {
    const raw = sessionStorage.getItem("lightbearer-seraph:" + url);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") writeCache(url, parsed);
    return parsed;
  } catch (_) { return null; }
}

async function fetchJson(url) {
  const hit = readCache(url) || readStoredCache(url);
  if (hit) return hit;
  if (inFlight.has(url)) return inFlight.get(url);
  const headers = {};
  const etag = etagCache.get(url);
  if (etag) headers["If-None-Match"] = etag;
  const pending = fetch(url, { method: "GET", credentials: "omit", headers }).then(async (response) => {
    if (response.status === 304) return readCache(url) || readStoredCache(url);
    if (!response.ok) {
      if (response.status === 429) {
        const err = new Error("The audio library is busy right now. Please try again in a minute.");
        err.status = 429;
        err.retryAfterMs = 30000;
        throw err;
      }
      throw new Error("Audio library could not be loaded right now.");
    }
    const freshEtag = response.headers && response.headers.get && response.headers.get("etag");
    if (freshEtag) etagCache.set(url, freshEtag);
    const body = await response.json();
    writeCache(url, body);
    return body;
  });
  inFlight.set(url, pending);
  try { return await pending; } finally { inFlight.delete(url); }
}

export function tracksUrl({ type = "", q = "", page = 1, limit = PAGE_LIMIT } = {}) {
  const params = new URLSearchParams();
  if (type) params.set("type", type);
  if (q.trim()) params.set("q", q.trim());
  params.set("page", String(Math.max(1, Number(page) || 1)));
  params.set("limit", String(Math.min(50, Math.max(1, Number(limit) || PAGE_LIMIT))));
  return API_BASE + "/tracks?" + params.toString();
}

export function fetchTracks(options) { return fetchJson(tracksUrl(options)); }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function parseTracksEnvelope(body) {
  if (Array.isArray(body)) return { tracks: body, total: body.length, page: 1, next: null };
  if (!body || typeof body !== "object") return { tracks: [], total: 0, page: 1, next: null };
  const tracks = Array.isArray(body.data) ? body.data : [];
  return { tracks, total: Number(body.total) || tracks.length, page: Number(body.page) || 1, next: body.next || null };
}

// Drives the full Seraph catalog load: every page in the envelope
// (78 pages x 50 = 3,874 tracks today) is fetched until the whole catalog
// is in memory. Fatal failures are reported via onPageError and the page is
// queued in failedPages so a single dead page cannot silently drop tracks
// or block the rest. fetchPage is injected so the loop is unit-testable;
// the default uses the real API client. Returns the accumulated records in
// API order (page 1 first), exactly as the API serves them.
export async function fetchAllPages({ fetchPage, total, onPage, onPageError, concurrency = BACKGROUND_PAGES_PER_TICK, tickMs = BACKGROUND_TICK_MS, maxConcurrency = MAX_BACKGROUND_CONCURRENCY } = {}) {
  const tracks = [];
  // Parallel workers finish out of order, so page results are kept per page and
  // flattened at the end to preserve the API's own ordering.
  const tracksByPage = new Map();
  const failedPages = [];
  if (!fetchPage) throw new Error("fetchAllPages requires a fetchPage function");
  const totalPages = Math.max(1, Math.ceil((Number(total) || 1) / PAGE_LIMIT));
  const pending = [];
  for (let page = 1; page <= totalPages; page += 1) pending.push(page);
  let index = 0;
  let fatal = null;
  async function worker() {
    while (index < pending.length && !fatal) {
      const page = pending[index];
      index += 1;
      let ok = false;
      for (let attempt = 1; attempt <= 4 && !ok; attempt += 1) {
        try {
          const envelope = parseTracksEnvelope(await fetchPage({ page, limit: PAGE_LIMIT }));
          if (!envelope.tracks.length && envelope.total > 0 && page > 1) {
            const err = new Error("Track page " + page + " returned no tracks.");
            err.page = page;
            throw err;
          }
          tracksByPage.set(page, envelope.tracks.slice());
          tracks.push(...envelope.tracks);
          if (onPage) onPage(envelope.tracks.slice(), tracks.length, Number(total) || tracks.length);
          ok = true;
        } catch (error) {
          if (error && error.fatal) {
            fatal = error;
            if (onPageError) onPageError({ page, error, fatal: true });
            break;
          }
          if (error && error.status === 429) {
            if (onPageError) onPageError({ page, error, fatal: false });
            await sleep(error.retryAfterMs || 30000);
            continue;
          }
          if (attempt === 4) {
            const failure = { page, error };
            failedPages.push(failure);
            if (onPageError) onPageError({ page, error, fatal: false });
            console.warn("[seraph] track page " + page + " failed after 4 attempts", error && error.message);
          } else {
            await sleep(1200 * attempt);
          }
        }
      }
      if (index < pending.length) await sleep(tickMs);
    }
  }
  const workerCount = Math.max(1, Math.min(concurrency, maxConcurrency, pending.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  // Second pass: pages that still failed (usually rate limited) get one more
  // slow attempt so the displayed catalog reaches the API total instead of
  // quietly stopping short.
  if (!fatal && failedPages.length) {
    const retry = failedPages.splice(0, failedPages.length);
    for (const failure of retry) {
      const page = failure.page;
      try {
        await sleep(Math.max(tickMs, 1100));
        const envelope = parseTracksEnvelope(await fetchPage({ page, limit: PAGE_LIMIT }));
        if (envelope.tracks.length) {
          tracksByPage.set(page, envelope.tracks.slice());
          tracks.push(...envelope.tracks);
          if (onPage) onPage(envelope.tracks.slice(), tracks.length, Number(total) || tracks.length);
        } else {
          failedPages.push(failure);
        }
      } catch (error) {
        failedPages.push(failure);
      }
    }
    if (failedPages.length && onPageError) {
      for (const failure of failedPages) onPageError({ page: failure.page, error: failure.error, fatal: false });
    }
  }
  const ordered = [];
  for (let page = 1; page <= totalPages; page += 1) {
    const pageTracks = tracksByPage.get(page);
    if (pageTracks) ordered.push(...pageTracks);
  }
  return { tracks: ordered.length === tracks.length ? ordered : tracks, failedPages, fatal, total: Number(total) || tracks.length, pagesFetched: totalPages - failedPages.length };
}

// One line the UI can read to know whether the full catalog is in memory.
export function catalogStatus({ loaded = 0, total = 0, failedPages = [], loading = false, error = "" } = {}) {
  const failed = Array.isArray(failedPages) ? failedPages.length : 0;
  if (error) return { complete: false, message: "The full Seraph catalog could not be loaded. Please try again." };
  if (total > 0 && loaded >= total) return { complete: true, message: "" };
  if (failed > 0 && !loading) return { complete: false, message: "Some Seraph tracks could not be loaded. Please try again." };
  if (loading) return { complete: false, message: "Loading the full Seraph catalog (" + loaded + " of " + total + " loaded)." };
  return { complete: false, message: "Loading the full Seraph catalog (" + loaded + " of " + total + " loaded)." };
}

// The All view renders one card per record the API returned, so the
// displayed count must match the API total (3,874 records today), not a
// deduplicated or first-page subset.
export function countRenderableTracks(tracks) {
  return cleanTracks(tracks).length;
}

export function sortTracks(tracks) {
  return tracks.slice().sort((a, b) => {
    const da = Date.parse(a.published_at || a.release_year || "") || 0;
    const db = Date.parse(b.published_at || b.release_year || "") || 0;
    if (db !== da) return db - da;
    return String(b.title || "").localeCompare(String(a.title || ""));
  });
}
export function fetchTrack(slug) { return fetchJson(API_BASE + "/tracks/" + encodeURIComponent(slug)).then(function (body) { return body && typeof body === "object" && "data" in body ? body.data : body; }); }
export function fetchCategories() { return fetchJson(API_BASE + "/categories").then(function (body) { return body && typeof body === "object" && "data" in body ? body.data : body; }); }
export function clearAudioLibraryCache() { cache.clear(); inFlight.clear(); etagCache.clear(); }

export const AUDIO_LIBRARY_REFRESH_MS = LOCAL_FRESH_MS;

// Dedicated Seraph player page state: the slug the user tapped Play on.
// Kept at module level so app.js can read it even when the embedded root
// is detached during the view switch.
let currentSeraphTrackSlug = "";
export function setSeraphPlayTrack(slug) { currentSeraphTrackSlug = String(slug || ""); }
export function getSeraphPlayTrack() { return currentSeraphTrackSlug; }


export function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[character]));
}

export function cleanTracks(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((track) => track && track.slug && track.title && track.embed_url && String(track.embed_url).startsWith("https://www.seraphmedia.com.ng/embed/"));
}

export function trackCredit(track) {
  const url = track && track.url ? String(track.url) : "https://www.seraphmedia.com.ng/";
  return 'Audio courtesy of <a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">Seraph Media - seraphmedia.com.ng</a>';
}

export function renderCategoryTabs(categories, activeSlug) {
  const rows = categories.map((category) => {
    const slug = String(category.slug || "");
    const label = String(category.name || slug);
    const active = slug === activeSlug;
    return '<button class="audio-cat-tab' + (active ? " is-active" : "") + '" type="button" role="tab" aria-selected="' + active + '" data-audio-category="' + escapeHtml(slug) + '">' + escapeHtml(label) + '</button>';
  }).join("");
  return '<div class="audio-cat-tabs" role="tablist" aria-label="Audio categories">' +
    '<button class="audio-cat-tab' + (!activeSlug ? " is-active" : "") + '" type="button" role="tab" aria-selected="' + (!activeSlug) + '" data-audio-category="">All</button>' + rows + '</div>';
}

export function trackMatchesQuery(track, query) {
  const q = String(query || "").trim().toLocaleLowerCase();
  if (!q) return true;
  const haystack = [track.title, track.artist, track.type, track.duration, track.category, track.category_name, track.genre, track.description]
    .filter(Boolean).join(" ").toLocaleLowerCase();
  return haystack.includes(q);
}

export function renderTrackCard(track) {
  const artwork = track.image_url
    ? '<img src="' + escapeHtml(track.image_url) + '" alt="" loading="lazy" referrerpolicy="no-referrer">'
    : '<span class="audio-card-art-fallback" aria-hidden="true">&#9654;</span>';
  const meta = [track.artist, track.type, track.duration].filter(Boolean).map(escapeHtml).join(" &middot; ");
  return '<article class="audio-track-card">' +
    '<div class="audio-card-art">' + artwork + '</div>' +
    '<div class="audio-card-body">' +
      '<h3 class="audio-card-title">' + escapeHtml(track.title) + '</h3>' +
    (meta ? '<p class="audio-card-meta">' + meta + '</p>' : "") +
    '<p class="audio-card-source">' + trackCredit(track) + '</p>' +
    '<button class="audio-play-btn" type="button" data-audio-play="' + escapeHtml(track.slug) + '" aria-expanded="false">Play</button>' +
    '<div class="audio-player-wrap" hidden>' +
    '<p class="audio-card-source">' + trackCredit(track) + '</p></div>' +
    '</div></article>';
}

// Same row treatment as the church programme rows (live-audio-views), so the
// Listen page reads as one list: church recordings first, Seraph tracks
// continuing after them in the same rows. Playback stays embed-only.
export function renderTrackRow(track) {
  const art = track.image_url
    ? '<div class="audio-library-row-art"><img src="' + escapeHtml(track.image_url) + '" alt="" loading="lazy" referrerpolicy="no-referrer"></div>'
    : '<div class="audio-library-row-art audio-library-art-placeholder"><span class="audio-library-art-glow"></span><img src="./assets/church-logo-placeholder.png" alt="" loading="lazy"></div>';
  const meta = [track.artist, track.type, track.duration].filter(Boolean);
  const source = '<p class="audio-library-row-meta"><a href="' + escapeHtml(track.url ? String(track.url) : "https://www.seraphmedia.com.ng/") + '" target="_blank" rel="noopener noreferrer">Seraph Media</a>' +
    (meta.length ? ' <span aria-hidden="true">·</span> ' + meta.map(escapeHtml).join(' <span aria-hidden="true">·</span> ') : "") + '</p>';
  return '<article class="audio-library-row audio-library-row-seraph" data-testid="audio-seraph-' + escapeHtml(track.slug) + '">' +
    art +
    '<div class="audio-library-row-body"><div class="audio-library-row-copy"><div class="audio-library-row-kicker"><span>Seraph Media</span><span class="audio-library-recorded-label">Audio</span></div>' +
    '<h3>' + escapeHtml(track.title) + '</h3>' + source + '</div>' +
    '<div class="audio-library-row-actions"><button class="audio-library-row-play" type="button" data-audio-play="' + escapeHtml(track.slug) + '" aria-expanded="false" aria-label="Play ' + escapeHtml(track.title) + ' on Seraph Media">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 9 6-9 6z"/></svg></button></div>' +
    '<div class="audio-player-wrap audio-library-row-player" hidden>' +
    '<p class="audio-card-source">' + trackCredit(track) + '</p></div></div></article>';
}

export const EMBEDDED_FILTERS = [
  { slug: "", label: "All" },
  { slug: "music", label: "Music" },
  { slug: "hymns", label: "Hymns" },
  { slug: "message", label: "Messages" }
];

export function isHymnTrack(track) {
  if (!track) return false;
  const text = [track.title, track.artist, track.type, track.category]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return text.includes("hymn") || text.includes("hymnal");
}

export function trackMatchesFilter(track, filter = "") {
  const slug = String(filter || "").trim().toLowerCase();
  if (!slug || slug === "all") return true;
  if (slug === "hymns") return isHymnTrack(track);
  return String(track && track.type || "").trim().toLowerCase() === slug;
}

export function renderEmbeddedFilterTabs(activeFilter = "", counts = {}) {
  const normalized = String(activeFilter || "").trim().toLowerCase();
  const rows = EMBEDDED_FILTERS.map(function (entry) {
    const slug = String(entry.slug || "");
    const active = slug === normalized;
    const countKey = slug === "" ? "all" : slug;
    const count = counts[countKey] != null ? String(counts[countKey]) : "";
    const label = count !== "" ? entry.label + " (" + count + ")" : entry.label;
    return '<button class="audio-cat-tab' + (active ? " is-active" : "") + '" type="button" role="tab" aria-selected="' + active + '" data-audio-filter="' + escapeHtml(slug) + '">' + escapeHtml(label) + '</button>';
  }).join("");
  return '<div class="audio-cat-tabs audio-filter-tabs" role="tablist" aria-label="Seraph audio filters">' + rows + '</div>';
}

// ---------------------------------------------------------------------------
// One shared catalog for the whole session.
// The listen page rebuilds #audio-library-root on every app render, so each
// mount used to build a fresh controller and refetch all 78 API pages, and
// every streamed page called render() and rebuilt thousands of rows. That is
// what made the library crawl in 50-track steps and feel laggy. The catalog
// now lives here once: a mount reads it synchronously, pages stream into it
// without touching the DOM, and the list is swapped in a single render when
// the whole catalog is in memory.
// ---------------------------------------------------------------------------
const CATALOG_KEY = "lightbearer-seraph-catalog-v1";
const catalogStore = {
  tracks: [],
  total: 0,
  loaded: 0,
  complete: false,
  at: 0,
  loading: false,
  failedPages: [],
  error: "",
  promise: null
};
const catalogListeners = new Set();

function hydrateStoreFromSnapshot() {
  if (catalogStore.tracks.length) return;
  try {
    const raw = localStorage.getItem(CATALOG_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || !Array.isArray(parsed.tracks) || !parsed.tracks.length) return;
    catalogStore.tracks = parsed.tracks;
    catalogStore.loaded = parsed.tracks.length;
    catalogStore.total = Number(parsed.total) || parsed.tracks.length;
    catalogStore.complete = Boolean(parsed.complete);
    catalogStore.at = Number(parsed.at) || 0;
  } catch (_) {}
}

// Only a complete catalog is ever written: a partial run must never replace a
// good snapshot, and the UI reads the honest total from the API envelope.
function saveStoreSnapshot() {
  try {
    localStorage.setItem(CATALOG_KEY, JSON.stringify({
      at: catalogStore.at,
      total: catalogStore.total,
      complete: true,
      tracks: catalogStore.tracks
    }));
  } catch (_) {}
}

function notifyCatalog() {
  catalogListeners.forEach((listener) => { try { listener(); } catch (_) {} });
}

export function subscribeCatalog(listener) {
  if (typeof listener !== "function") return function () {};
  catalogListeners.add(listener);
  return function () { catalogListeners.delete(listener); };
}

export function getSharedCatalogTrack(slug) {
  const key = String(slug || "");
  if (!key) return null;
  if (!catalogStore.tracks.length) hydrateStoreFromSnapshot();
  const list = cleanTracks(catalogStore.tracks);
  return list.find((track) => track.slug === key) || null;
}

export function getSharedCatalog() {
  if (!catalogStore.tracks.length) hydrateStoreFromSnapshot();
  return {
    loaded: catalogStore.loaded,
    total: catalogStore.total,
    complete: catalogStore.complete,
    loading: catalogStore.loading
  };
}

export function seraphProgressHtml(loaded = 0, total = 0) {
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((loaded / total) * 100))) : 0;
  return '<div class="audio-library-progress" data-seraph-progress role="status" aria-live="polite">' +
    '<p><span class="audio-library-spinner" aria-hidden="true"></span> Loading all audio… <strong data-seraph-percent>' + pct + '%</strong></p>' +
    '<p class="audio-library-progress-count">' + Number(loaded || 0).toLocaleString() + ' of ' +
    (total > 0 ? Number(total).toLocaleString() : "…") + ' tracks</p>' +
    '<div class="audio-library-progress-track" aria-hidden="true"><span style="width:' + pct + '%"></span></div>' +
    '</div>';
}

// Loads every page of the Seraph catalog into the shared store. Concurrent
// callers share one run, so remounting the page cannot start a second sweep.
export function ensureSharedCatalog({ force = false } = {}) {
  if (!force && catalogStore.complete && catalogStore.tracks.length && Date.now() - catalogStore.at < CACHE_TTL_MS) {
    return Promise.resolve(catalogStore);
  }
  if (catalogStore.promise) return catalogStore.promise;
  catalogStore.promise = (async () => {
    const hadTracks = catalogStore.tracks.length > 0;
    catalogStore.loading = true;
    catalogStore.error = "";
    catalogStore.failedPages = [];
    if (!hadTracks) { catalogStore.loaded = 0; catalogStore.total = 0; }
    notifyCatalog();
    try {
      const first = await fetchTracks({ page: 1, limit: PAGE_LIMIT });
      const envelope = parseTracksEnvelope(first);
      catalogStore.total = envelope.total || catalogStore.total || 0;
      notifyCatalog();
      const result = await fetchAllPages({
        fetchPage: (opts) => fetchTracks(opts),
        total: envelope.total,
        onPage: (pageTracks, loaded) => {
          // Progress counter only. No list rebuild, no scroll jump.
          catalogStore.loaded = Number(loaded) || catalogStore.loaded;
          notifyCatalog();
        },
        onPageError: (failure) => {
          if (failure && failure.fatal) return;
          catalogStore.failedPages = catalogStore.failedPages.concat([failure]);
        }
      });
      const nextTracks = result.tracks;
      const total = result.total || nextTracks.length;
      const complete = !result.fatal && result.failedPages.length === 0 && nextTracks.length > 0 && nextTracks.length >= total;
      if (complete || !catalogStore.tracks.length) {
        catalogStore.tracks = nextTracks;
        catalogStore.loaded = nextTracks.length;
      }
      catalogStore.total = total || catalogStore.total;
      catalogStore.failedPages = result.failedPages;
      catalogStore.complete = complete;
      if (complete) {
        catalogStore.at = Date.now();
        saveStoreSnapshot();
      }
      if (!complete) {
        catalogStore.error = "Some Seraph tracks could not be loaded. Please try again.";
      }
    } catch (error) {
      catalogStore.error = error && error.message ? error.message : "Audio library could not be loaded right now.";
    } finally {
      catalogStore.loading = false;
      catalogStore.promise = null;
      notifyCatalog();
    }
    return catalogStore;
  })();
  return catalogStore.promise;
}

// The full catalog stays in memory, but the DOM only ever holds a window of
// it. Painting 3,876 cards in one innerHTML (7.5 MB of markup) froze the
// Android WebView for 12s+ on the released build; the tap looked dead. Callers
// ask for the first ROW_BATCH rows and the mount appends the next window as the
// reader scrolls, all from the same in-memory catalog (no network chunking).
export const ROW_BATCH = 60;

export function visibleTracks(tracks, filter = "", query = "") {
  return cleanTracks(tracks).filter(function (track) {
    return trackMatchesFilter(track, filter) && trackMatchesQuery(track, query);
  });
}

export function renderMoreSentinel(shown, total) {
  if (!(total > shown)) return "";
  return '<div class="audio-library-more" data-seraph-more data-shown="' + shown + '" data-total="' + total + '" role="status">Showing ' +
    Number(shown).toLocaleString() + " of " + Number(total).toLocaleString() + " tracks…</div>";
}

export function renderEmbeddedTracks({ tracks = [], query = "", filter = "", loading = false, error = "", loaded = 0, total = 0, failedPages = [], slotOnly = false, rowsLimit = Infinity } = {}) {
  const cleaned = cleanTracks(tracks);
  const counts = {
    all: cleaned.length,
    music: cleaned.filter(function (track) { return trackMatchesFilter(track, "music"); }).length,
    hymns: cleaned.filter(function (track) { return trackMatchesFilter(track, "hymns"); }).length,
    message: cleaned.filter(function (track) { return trackMatchesFilter(track, "message"); }).length
  };
  const list = cleaned.filter(function (track) { return trackMatchesFilter(track, filter) && trackMatchesQuery(track, query); });
  const status = catalogStatus({ loaded, total, failedPages, loading, error });
  const streamingNote = status.message
    ? '<p class="audio-library-streaming" role="' + (error || (Array.isArray(failedPages) && failedPages.length) ? "alert" : "status") + '">' + escapeHtml(status.message) +
      ((error || (Array.isArray(failedPages) && failedPages.length)) ? ' <button type="button" class="audio-library-retry" data-audio-retry>Retry</button>' : "") + '</p>'
    : "";
  const progressHtml = loading ? seraphProgressHtml(loaded, total) : "";
  const limit = Number.isFinite(rowsLimit) ? Math.max(0, rowsLimit) : list.length;
  const shown = limit < list.length ? list.slice(0, limit) : list;
  const rows = shown.map(renderTrackRow).join("");
  const moreHtml = renderMoreSentinel(shown.length, list.length);
  const listHtml = (slotOnly ? rows : '<div class="audio-library-list" aria-live="polite">' + rows + '</div>') + moreHtml;
  // While the catalog streams in, show honest progress instead of a half-built
  // list. A complete list from a previous mount stays on screen and only gains
  // the progress strip, so nothing flickers or reflows underneath the reader.
  const body = loading && !list.length
    ? progressHtml
    : list.length
      ? progressHtml + listHtml
      : error
        ? '<p class="audio-library-streaming" role="alert">' + escapeHtml(error) + '</p>'
        : (String(query || "").trim() || String(filter || "").trim())
          ? '<p class="audio-library-streaming">No Seraph audio matches that search.</p>'
          : '<p class="audio-library-streaming">No Seraph audio shows here yet. New audio will appear here once it is published.</p>';
  var tabs = renderEmbeddedFilterTabs(filter, counts);
  return '<section class="audio-library-seraph" aria-label="Seraph Media audio"><h3 class="audio-library-seraph-heading">Seraph Media <span>music, hymns and messages</span></h3>' + tabs + body + streamingNote +
    '<p class="audio-card-source audio-library-credit">Audio courtesy of <a href="https://www.seraphmedia.com.ng/" target="_blank" rel="noopener noreferrer">Seraph Media - seraphmedia.com.ng</a>. Free to listen, no ads, no paid tier.</p></section>';
}

export function renderAudioLibrary({ categories = [], tracks = [], activeCategory = "", query = "", loading = false, error = "", page = 1, loaded = 0, total = 0, failedPages = [], catalogReady = false } = {}) {
  const list = cleanTracks(tracks);
  const failedCount = Array.isArray(failedPages) ? failedPages.length : 0;
  const streamingNote = !loading && total > list.length && loaded > 0
    ? '<p class="audio-status" role="status">Showing ' + list.length + ' of ' + total + ' tracks — the rest are still loading.</p>'
    : failedCount
    ? '<p class="audio-status" role="alert">Some Seraph tracks could not be loaded. Please try again. <button type="button" class="audio-library-retry" data-audio-retry>Retry</button></p>'
    : "";
  const cards = list.map(renderTrackCard).join("");
  const body = loading
    ? '<p class="audio-status" role="status">Loading audio…</p>'
    : error
      ? '<p class="audio-status" role="alert">' + escapeHtml(error) + '</p>'
      : cards || (query || activeCategory ? '<p class="audio-status">No audio found for that search. Try another title or artist.</p>' : '<p class="audio-status">No audio shows here yet. New audio will appear here once it is published.</p>');
  return '<section class="audio-hero"><p class="eyebrow">C&S BIBLE CHURCH · FREE AUDIO</p><h1>Audio Library.</h1>' +
    '<p>Messages, music, chants and spoken word, free to listen. Audio courtesy of <a href="https://www.seraphmedia.com.ng/" target="_blank" rel="noopener noreferrer">Seraph Media - seraphmedia.com.ng</a>.</p></section>' +
    '<section class="audio-controls" aria-label="Audio search and categories">' +
      '<form class="audio-search-form" role="search" data-audio-search><label class="sr-only" for="audio-search">Search by title or artist</label>' +
      '<input id="audio-search" type="search" inputmode="search" autocomplete="off" value="' + escapeHtml(query) + '" placeholder="Search title or artist…" data-testid="input-audio-search">' +
      '<button type="submit" data-testid="button-audio-search">Search</button></form>' +
      renderCategoryTabs(categories, activeCategory) +
    '</section>' +
    '<section class="audio-track-grid" aria-label="Audio tracks" data-page="' + page + '">' + body + '</section>' +
    streamingNote +
    '<p class="audio-credit-note">Audio courtesy of <a href="https://www.seraphmedia.com.ng/" target="_blank" rel="noopener noreferrer">Seraph Media - seraphmedia.com.ng</a>. Free to listen, no ads, no paid tier.</p>';
}


const SERAPH_CATALOG_KEY = "lightbearer-seraph-catalog-v1";
const SERAPH_LIKES_KEY = "lightbearer-seraph-likes";

function readSeraphCatalog() {
  try {
    const raw = localStorage.getItem(SERAPH_CATALOG_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && Array.isArray(parsed.tracks) ? parsed.tracks : [];
  } catch (_) { return []; }
}

function readSeraphLikes() {
  try {
    const raw = localStorage.getItem(SERAPH_LIKES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) { return []; }
}

// Playback modes for the Seraph player page. Seraph's official embed is
// cross-origin and exposes no player API or end-of-track event (the embed page
// has no postMessage listener and posts nothing back), so Lightbearer cannot
// start or stop the sound inside it or know when a track finishes. These modes
// therefore control the one thing Lightbearer genuinely can: what the Next
// button does, and where in the catalog it stops.
export const SERAPH_PLAY_MODES = [
  { id: "play-once", label: "Play once", hint: "Plays this track, then Next moves on. Stops at the end of the catalog." },
  { id: "play-all", label: "Play all", hint: "Next keeps going through the whole catalog and wraps back to the start." },
  { id: "repeat-one", label: "Repeat one", hint: "Stays on this track: Next replays it instead of moving on." }
];
export const SERAPH_PLAY_MODE_KEY = "lightbearer-seraph-play-mode";
export const DEFAULT_SERAPH_PLAY_MODE = "play-all";

export function normalizeSeraphPlayMode(value) {
  const found = SERAPH_PLAY_MODES.filter(function (mode) { return mode.id === value; })[0];
  return found ? found.id : DEFAULT_SERAPH_PLAY_MODE;
}

export function readSeraphPlayMode() {
  try { return normalizeSeraphPlayMode(localStorage.getItem(SERAPH_PLAY_MODE_KEY)); }
  catch (_) { return DEFAULT_SERAPH_PLAY_MODE; }
}

export function writeSeraphPlayMode(value) {
  const mode = normalizeSeraphPlayMode(value);
  try { localStorage.setItem(SERAPH_PLAY_MODE_KEY, mode); } catch (_) {}
  return mode;
}

// Where Next goes for a mode. Returns the catalog index to open, or -1 when the
// mode says stop (play once, on the last track).
export function seraphStepIndex(mode, index, count) {
  const total = Number(count) || 0;
  const at = Number(index);
  if (!total || at < 0 || at >= total) return -1;
  const safeMode = normalizeSeraphPlayMode(mode);
  if (safeMode === "repeat-one") return at;
  if (safeMode === "play-once") return at + 1 < total ? at + 1 : -1;
  return (at + 1) % total;
}

export function seraphSlugAt(index) {
  const catalog = readSeraphCatalog();
  const at = Number(index);
  if (!Number.isInteger(at) || at < 0 || at >= catalog.length) return "";
  const item = catalog[at];
  return item && item.slug ? String(item.slug) : "";
}

export function renderSeraphPlayerPage({ track = null, trackSlug = "", loaded = 0, total = 0, backLabel = "Back to Listen", playMode = "" } = {}) {
  const t = track && track.slug === trackSlug ? track : null;
  const mode = playMode ? normalizeSeraphPlayMode(playMode) : readSeraphPlayMode();
  const back = '<button type="button" class="audio-listener-back audio-seraph-back" data-action="back-to-live-audio" aria-label="' + escapeHtml(backLabel) + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 7-5 5 5 5"/></svg></button>';
  if (!t) {
    return '<section class="audio-listener-page audio-seraph-page" data-testid="seraph-player-page" data-seraph-missing="true">' +
      '<div class="audio-seraph-topbar">' + back + '<span class="audio-seraph-topbar-tag">Seraph Media</span></div>' +
      '<div class="audio-listener-content"><div class="audio-listener-body">' +
      (loaded > 0 && total > loaded
        ? '<p class="audio-library-streaming" role="status">Loading the full Seraph catalog (' + loaded + ' of ' + total + ' loaded).</p>'
        : '<p class="audio-library-streaming" role="alert">That track is not in the loaded Seraph catalog yet.</p>') +
      '</div></div></section>';
  }

  // Playback stays inside Seraph's official embed. Their API publishes
  // slug/title/artist/duration/image/embed_url only (no stream URL), and the
  // embed page is a self-contained cross-origin document, so it is the
  // authorised media engine and cannot be replaced with an <audio> element.
  // That also means the app cannot drive it: the player below is the real one.
  const catalog = readSeraphCatalog();
  const index = catalog.findIndex(function (item) { return item && item.slug === t.slug; });
  const count = catalog.length;
  const stepIndex = seraphStepIndex(mode, index, count);
  const nextSlug = stepIndex >= 0 ? seraphSlugAt(stepIndex) : "";
  const nextLabel = mode === "repeat-one" ? "Replay" : "Next";
  const likes = readSeraphLikes();
  const liked = likes.indexOf(String(t.slug)) >= 0;
  const meta = [t.artist, t.duration].filter(Boolean)
    .map(function (value) { return escapeHtml(String(value)); }).join(" \u00b7 ");

  const nextIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 5l9 7-9 7V5Z"/><path d="M19 5v14"/></svg>';
  const replayIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4.5V10h5.5"/></svg>';
  const heartIcon = '<svg viewBox="0 0 24 24" fill="' + (liked ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 5.9a5.1 5.1 0 0 0-7.2 0L12 7.5l-1.6-1.6a5.1 5.1 0 1 0-7.2 7.2L12 21.6l8.8-8.5a5.1 5.1 0 0 0 0-7.2Z"/></svg>';
  const shareIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/></svg>';

  const modes = SERAPH_PLAY_MODES.map(function (item) {
    const on = item.id === mode;
    return '<button type="button" class="audio-seraph-mode' + (on ? ' is-on' : '') + '" data-action="seraph-mode" data-mode="' + item.id + '"' +
      ' aria-pressed="' + (on ? "true" : "false") + '" title="' + escapeHtml(item.hint) + '">' + escapeHtml(item.label) + '</button>';
  }).join("");

  const modeHint = (SERAPH_PLAY_MODES.filter(function (item) { return item.id === mode; })[0] || SERAPH_PLAY_MODES[1]).hint;

  return '<section class="audio-listener-page audio-seraph-page audio-seraph-stage" data-testid="seraph-player-page"' +
      ' data-seraph-player-page data-seraph-slug="' + escapeHtml(t.slug) + '"' +
      ' data-seraph-index="' + index + '" data-seraph-count="' + count + '"' +
      ' data-seraph-play-mode="' + mode + '" data-seraph-next-slug="' + escapeHtml(nextSlug) + '">' +
    '<div class="audio-seraph-topbar">' + back +
      '<span class="audio-seraph-topbar-tag">Seraph Media player</span>' +
      '<a class="audio-seraph-topbar-link" href="' + escapeHtml(t.url || "https://www.seraphmedia.com.ng/") + '" target="_blank" rel="noopener noreferrer">Open on Seraph</a>' +
    '</div>' +
    '<div class="audio-seraph-stage-frame">' +
      '<div class="audio-seraph-frame-slot" data-seraph-frame-slot data-seraph-embed="' + escapeHtml(t.embed_url) + '" data-seraph-title="' + escapeHtml(t.title) + '"></div>' +
    '</div>' +
    '<div class="audio-seraph-deck">' +
      '<div class="audio-seraph-deck-head">' +
        '<p class="audio-seraph-deck-title">' + escapeHtml(t.title) + '</p>' +
        (meta ? '<p class="audio-seraph-deck-meta">' + meta + '</p>' : '') +
      '</div>' +
      // The mode strip and the like/next/share row sit at the bottom of the
      // page, under the player, so the stage above gets the screen and the
      // controls land within thumb reach instead of floating mid-page.
      '<div class="audio-seraph-deck-lower">' +
      '<div class="audio-seraph-modes" role="group" aria-label="Playback mode">' + modes + '</div>' +
      '<p class="audio-seraph-mode-hint" data-seraph-mode-hint>' + escapeHtml(modeHint) + '</p>' +
      '<div class="audio-seraph-actions">' +
        '<button type="button" class="audio-seraph-action audio-seraph-action-like' + (liked ? ' is-on' : '') + '" data-action="seraph-like" data-slug="' + escapeHtml(t.slug) + '" aria-pressed="' + (liked ? "true" : "false") + '" aria-label="' + (liked ? "Remove from favourites" : "Save to favourites") + '">' + heartIcon + '</button>' +
        '<button type="button" class="audio-seraph-action audio-seraph-action-next" data-action="seraph-next"' +
          ' data-slug="' + escapeHtml(nextSlug) + '" data-label="' + nextLabel + '"' +
          (nextSlug ? '' : ' disabled aria-disabled="true"') + ' aria-label="' + (nextSlug ? (mode === "repeat-one" ? "Replay this track" : "Play the next track") : "No more tracks in this mode") + '">' +
          (mode === "repeat-one" ? replayIcon : nextIcon) + '<span>' + nextLabel + '</span></button>' +
        '<button type="button" class="audio-seraph-action audio-seraph-action-share" data-action="seraph-share" data-slug="' + escapeHtml(t.slug) + '" data-url="' + escapeHtml(t.url || "https://www.seraphmedia.com.ng/") + '" data-title="' + escapeHtml(t.title) + '" aria-label="Share this track">' + shareIcon + '</button>' +
      '</div>' +
      '<p class="audio-seraph-credit">Audio courtesy of <a href="https://www.seraphmedia.com.ng/" target="_blank" rel="noopener noreferrer">Seraph Media</a>. Used with permission.</p>' +
      '</div>' +
    '</div>' +
  '</section>';
}

// ------- Persistent Seraph player frame -------------------------------------
// The Seraph player is a cross-origin iframe document: our page cannot reach
// into it, cannot read its media session, and cannot reparent it without the
// browser tearing the document down and reloading it. A reload is precisely
// what silenced the track whenever the player page was re-rendered or the
// member walked to another page. So the iframe is created once inside one host
// element that lives directly under <body>, outside #main. The host is parked
// over the player page's slot while that page is open and shrunk into the
// corner (still rendered, still playing) when the member moves elsewhere.
let seraphFrameHost = null;
let seraphFrameSlot = null;
let seraphFrameEmbed = "";
let seraphFrameTrack = null;
let seraphFrameSyncTimer = 0;

function seraphFrameEnsureHost() {
  if (seraphFrameHost && seraphFrameHost.isConnected) return seraphFrameHost;
  const host = document.createElement("div");
  host.className = "seraph-frame-host is-parked";
  host.setAttribute("data-seraph-frame-host", "");
  document.body.appendChild(host);
  seraphFrameHost = host;
  window.addEventListener("resize", seraphFramePlace);
  window.addEventListener("scroll", seraphFramePlace, { passive: true });
  document.addEventListener("visibilitychange", seraphFramePlace);
  return host;
}

function seraphFramePlace() {
  if (!seraphFrameHost || !seraphFrameHost.isConnected) return;
  const slot = seraphFrameSlot;
  if (!slot || !slot.isConnected || seraphFrameHost.classList.contains("is-parked")) return;
  const rect = slot.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const style = seraphFrameHost.style;
  style.top = Math.round(rect.top) + "px";
  style.left = Math.round(rect.left) + "px";
  style.width = Math.round(rect.width) + "px";
  style.height = Math.round(rect.height) + "px";
  style.right = "auto";
  style.bottom = "auto";
}

export function mountSeraphFrame(slot) {
  if (!slot) return;
  const embed = slot.getAttribute("data-seraph-embed") || "";
  if (!embed) return;
  const title = slot.getAttribute("data-seraph-title") || "Seraph Media player";
  const host = seraphFrameEnsureHost();
  let frame = host.querySelector("iframe");
  if (!frame || seraphFrameEmbed !== embed) {
    // A different track genuinely needs a new document; the same track must
    // never be reloaded just because the page re-rendered.
    const next = document.createElement("iframe");
    next.className = "audio-seraph-frame-iframe";
    next.title = title + " - Seraph Media player";
    next.setAttribute("allow", "autoplay; encrypted-media; fullscreen");
    next.setAttribute("allowfullscreen", "");
    next.setAttribute("referrerpolicy", "no-referrer");
    next.src = embed;
    if (frame && frame.parentNode) frame.parentNode.removeChild(frame);
    host.appendChild(next);
    seraphFrameEmbed = embed;
  } else {
    frame.title = title + " - Seraph Media player";
  }
  seraphFrameTrack = { embedUrl: embed, title: title };
  seraphFrameSlot = slot;
  host.classList.remove("is-parked");
  seraphFramePlace();
  // Header, nav and safe-area heights settle a frame or two after the render,
  // so re-measure briefly instead of trusting the first rect.
  if (seraphFrameSyncTimer) clearInterval(seraphFrameSyncTimer);
  let ticks = 0;
  seraphFrameSyncTimer = setInterval(function () {
    seraphFramePlace();
    ticks += 1;
    if (ticks > 12 || !slot.isConnected) { clearInterval(seraphFrameSyncTimer); seraphFrameSyncTimer = 0; }
  }, 120);
}

export function parkSeraphFrame() {
  if (!seraphFrameHost || !seraphFrameHost.isConnected) return;
  seraphFrameSlot = null;
  seraphFrameHost.classList.add("is-parked");
  if (seraphFrameSyncTimer) { clearInterval(seraphFrameSyncTimer); seraphFrameSyncTimer = 0; }
}

export function stopSeraphFrame() {
  parkSeraphFrame();
  if (seraphFrameHost && seraphFrameHost.isConnected) seraphFrameHost.replaceChildren();
  seraphFrameEmbed = "";
  seraphFrameTrack = null;
}

export function getSeraphFrameTrack() {
  return seraphFrameTrack ? { embedUrl: seraphFrameTrack.embedUrl, title: seraphFrameTrack.title } : null;
}

// Rotates the player banner every few seconds. Safe to call after every render.
export function startSeraphBannerRotation(root) {
  const banner = root && root.querySelector ? root.querySelector("[data-seraph-banner]") : null;
  if (!banner) return;
  const slides = Array.prototype.slice.call(banner.querySelectorAll(".audio-seraph-banner-slide"));
  if (!slides.length) return;
  if (!banner.querySelector(".audio-seraph-banner-slide.is-current")) slides[0].classList.add("is-current");
  if (slides.length < 2) return;
  const dots = Array.prototype.slice.call(banner.querySelectorAll(".audio-seraph-banner-dots i"));
  let index = 0;
  const timer = setInterval(function () {
    if (!banner.isConnected) { clearInterval(timer); return; }
    slides[index].classList.remove("is-current");
    if (dots[index]) dots[index].classList.remove("is-current");
    index = (index + 1) % slides.length;
    slides[index].classList.add("is-current");
    if (dots[index]) dots[index].classList.add("is-current");
  }, 4500);
}

export async function initAudioLibrary(root) {
  if (!root) return;
  const view = { categories: [], tracks: [], activeCategory: "", query: "", loading: true, error: "", page: 1, loaded: 0, total: 0, failedPages: [], catalogReady: false };
  const CATALOG_KEY = "lightbearer-seraph-catalog-v1";

  function render() { root.innerHTML = renderAudioLibrary(view); }
  function loadCatalogSnapshot() {
    try {
      const raw = localStorage.getItem(CATALOG_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && Array.isArray(parsed.tracks) && parsed.tracks.length ? parsed : null;
    } catch (_) { return null; }
  }
  function saveCatalogSnapshot() {
    try {
      // A partial load must never overwrite a longer snapshot. Writing 150 of
      // 3,876 tracks over a good catalog is what made the Listen page come back
      // stuck at 150 forever. Also record whether the catalog is complete so a
      // stale prefix is known to be a prefix.
      const raw = localStorage.getItem(CATALOG_KEY);
      const previous = raw ? JSON.parse(raw) : null;
      const previousLength = previous && Array.isArray(previous.tracks) ? previous.tracks.length : 0;
      const total = Number(view.total) || view.tracks.length;
      const failed = Array.isArray(view.failedPages) ? view.failedPages.length : 0;
      const complete = !view.error && !failed && view.tracks.length >= total && total > 0;
      if (view.tracks.length < previousLength && !complete) return;
      localStorage.setItem(CATALOG_KEY, JSON.stringify({ at: Date.now(), total: total, complete: complete, tracks: view.tracks }));
    } catch (_) {}
  }

  let loadToken = 0;
  async function load() {
    const token = ++loadToken;
    view.loading = true; view.error = ""; view.catalogReady = false; view.loaded = 0; view.failedPages = []; view.tracks = []; view.total = 0;
    render();
    try {
      const [categories, first] = await Promise.all([
        fetchCategories().catch(() => []),
        fetchTracks({ type: view.activeCategory, q: view.query, page: 1, limit: PAGE_LIMIT }).catch(() => null)
      ]);
      view.categories = Array.isArray(categories) ? categories : (categories && categories.data) || [];
      if (token !== loadToken) return;
      if (!first) { view.error = "Audio library could not be loaded right now."; view.loading = false; render(); return; }
      const envelope = parseTracksEnvelope(first);
      const type = view.activeCategory;
      const q = view.query;
      view.total = envelope.total;
      const result = await fetchAllPages({
        fetchPage: (opts) => fetchTracks(Object.assign({}, opts, { type, q })),
        total: envelope.total,
        onPage: (pageTracks) => {
          if (token !== loadToken) return;
          view.tracks = view.tracks.concat(pageTracks);
          view.loaded = view.tracks.length;
          view.loading = true;
          render();
        },
        onPageError: () => {}
      });
      if (token !== loadToken) return;
      view.tracks = result.tracks;
      view.loaded = result.tracks.length;
      view.total = result.total;
      view.failedPages = result.failedPages;
      view.loading = false;
      view.catalogReady = result.failedPages.length === 0 && !result.fatal;
      if (result.failedPages.length || result.fatal) {
        view.error = "Some Seraph tracks could not be loaded. Please try again.";
      }
      saveCatalogSnapshot();
      render();
    } catch (error) {
      if (token !== loadToken) return;
      const snapshot = loadCatalogSnapshot();
      if (snapshot) {
        view.tracks = snapshot.tracks;
        view.total = Number(snapshot.total) || snapshot.tracks.length;
        view.loaded = snapshot.tracks.length;
        view.error = "";
        view.catalogReady = true;
      } else {
        view.error = error && error.message ? error.message : "Audio library could not be loaded right now.";
      }
    } finally {
      if (token === loadToken) { view.loading = false; render(); }
    }
  }

  let refreshTimer = null;
  function scheduleRefresh() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => { if (!document.hidden && navigator.onLine !== false) void load(); }, LOCAL_FRESH_MS);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && navigator.onLine !== false) void load();
    });
  }

  const onRootClick = (event) => {
    const tab = event.target.closest("[data-audio-category]");
    if (tab) { view.activeCategory = tab.dataset.audioCategory || ""; view.page = 1; void load(); return; }
    const retry = event.target.closest("[data-audio-retry]");
    if (retry) { void load(); return; }
    const play = event.target.closest("[data-audio-play]");
    if (!play || !play.dataset.audioPlay) return;
    // Same rule as the embedded list: Play opens the dedicated player page.
    setSeraphPlayTrack(play.dataset.audioPlay);
    if (root.dataset) root.dataset.seraphPlay = play.dataset.audioPlay;
    try {
      const nav = new CustomEvent("seraph:open-player", { detail: { slug: play.dataset.audioPlay }, bubbles: true });
      if (typeof window !== "undefined" && window.dispatchEvent) window.dispatchEvent(nav);
      else if (typeof document !== "undefined" && document.dispatchEvent) document.dispatchEvent(nav);
    } catch (_) {}
  };
  root.addEventListener("click", onRootClick);
  root.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-audio-search]");
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector("#audio-search");
    view.query = input ? input.value : "";
    view.page = 1;
    void load();
  });
  await load();
  scheduleRefresh();
}
// One auto-refresh timer for the whole page, not one per mount. The listen and
// library pages rebuild their root on every state change (each keystroke in the
// search box), and a per-mount setInterval meant a new timer every time the
// catalog was remounted, each one firing a forced full re-download later.
let sharedRefreshTimer = null;
let sharedRefreshTarget = null;
function startSharedRefresh(getRoot) {
  sharedRefreshTarget = getRoot;
  if (sharedRefreshTimer || typeof setInterval !== "function") return sharedRefreshTimer;
  sharedRefreshTimer = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const root = sharedRefreshTarget ? sharedRefreshTarget() : null;
    if (!root || (typeof document !== "undefined" && document.contains && !document.contains(root))) return;
    void ensureSharedCatalog({ force: true });
  }, LOCAL_FRESH_MS);
  return sharedRefreshTimer;
}

export function renderAudioLibrarySection(query) {
  return '<section id="audio-library-root" data-seraph-query="' + escapeHtml(query || "") + '" aria-label="Seraph Media audio"></section>';
}

// The listen page is a single list: church recordings first, Seraph tracks
// continuing after them. There is no second search, hero or category tabs
// here; the church search box is the only search and it filters both sides
// client-side against the cached catalog, with no extra fetch.
export async function initEmbeddedSeraphTracks(root, initialQuery = "") {
  if (!root) return null;
  const slotOnly = root.dataset && root.dataset.seraphSlot === "grid";
  const view = { tracks: [], loading: false, error: "", loaded: 0, total: 0, failedPages: [], complete: false, query: String(initialQuery || ""), filter: root.dataset ? String(root.dataset.seraphFilter || "") : "" };

  function syncFromStore() {
    view.tracks = catalogStore.tracks;
    view.loaded = catalogStore.loaded || catalogStore.tracks.length;
    view.total = catalogStore.total || catalogStore.tracks.length;
    view.loading = catalogStore.loading;
    view.complete = catalogStore.complete;
    view.failedPages = catalogStore.failedPages;
    view.error = catalogStore.error;
  }
  function render() { root.innerHTML = renderEmbeddedTracks({ ...view, slotOnly, rowsLimit: ROW_BATCH }); armMore(); }

  // Scroll window: the first ROW_BATCH rows are in the DOM; the rest are
  // appended from the in-memory catalog as the sentinel approaches, one batch
  // per frame, so no single paint can block the WebView thread.
  let moreObserver = null;
  let moreScheduled = false;
  function stopMoreObserver() {
    if (moreObserver) { try { moreObserver.disconnect(); } catch (_) {} moreObserver = null; }
  }
  function appendMore() {
    moreScheduled = false;
    const sentinel = root.querySelector("[data-seraph-more]");
    if (!sentinel) { stopMoreObserver(); return; }
    const list = visibleTracks(view.tracks, view.filter, view.query);
    const shown = root.querySelectorAll(".audio-library-row").length;
    const next = list.slice(shown, shown + ROW_BATCH);
    if (!next.length) { stopMoreObserver(); sentinel.remove(); return; }
    sentinel.insertAdjacentHTML("beforebegin", next.map(renderTrackRow).join(""));
    const now = shown + next.length;
    if (now >= list.length) { stopMoreObserver(); sentinel.remove(); return; }
    sentinel.dataset.shown = String(now);
    sentinel.textContent = "Showing " + now.toLocaleString() + " of " + list.length.toLocaleString() + " tracks…";
  }
  function armMore() {
    stopMoreObserver();
    const sentinel = root.querySelector("[data-seraph-more]");
    if (!sentinel) return;
    if (typeof IntersectionObserver !== "function") {
      let guard = 0;
      while (root.querySelector("[data-seraph-more]") && guard++ < 500) appendMore();
      return;
    }
    moreObserver = new IntersectionObserver(function (entries) {
      if (!entries.some(function (entry) { return entry.isIntersecting; })) return;
      if (moreScheduled) return;
      moreScheduled = true;
      appendMore();
      // Re-arm: the sentinel usually stays on screen, and a fresh observer
      // reports that immediately instead of waiting for a threshold crossing.
      if (root.querySelector("[data-seraph-more]")) armMore();
    }, { rootMargin: "900px 0px" });
    try { moreObserver.observe(sentinel); } catch (_) {}
  }

  // Paint synchronously from whatever is already in memory (session catalog or
  // the last complete snapshot) so the page never opens on an empty list.
  hydrateStoreFromSnapshot();
  syncFromStore();
  render();

  const onRootClick = (event) => {
    const retry = event.target.closest("[data-audio-retry]");
    if (retry) { void api.refresh(); return; }
    const filterTab = event.target.closest("[data-audio-filter]");
    if (filterTab) {
      view.filter = filterTab.dataset.audioFilter || "";
      root.dataset.seraphFilter = view.filter;
      render();
      return;
    }
    const play = event.target.closest("[data-audio-play]");
    if (!play || !play.dataset.audioPlay) return;
    // Wale asked Play to open a dedicated player page, not expand the embed inside the card.
    // Do NOT unhide/expand the inline iframe here. Flash the slug on the root and
    // let app.js switch to the player view; the shared catalog keeps the track
    // resolvable even after this root is detached.
    setSeraphPlayTrack(play.dataset.audioPlay);
    if (root.dataset) root.dataset.seraphPlay = play.dataset.audioPlay;
    try {
      const nav = new CustomEvent("seraph:open-player", { detail: { slug: play.dataset.audioPlay }, bubbles: true });
      if (typeof window !== "undefined" && window.dispatchEvent) window.dispatchEvent(nav);
      else if (typeof document !== "undefined" && document.dispatchEvent) document.dispatchEvent(nav);
    } catch (_) {}
  };
  root.addEventListener("click", onRootClick);

  const api = {
    setQuery(query) {
      view.query = String(query || "");
      root.dataset.seraphQuery = view.query;
      render();
    },
    setFilter(filter) {
      view.filter = String(filter || "");
      root.dataset.seraphFilter = view.filter;
      render();
    },
    getTrack(slug) {
      const list = cleanTracks(view.tracks.length ? view.tracks : catalogStore.tracks);
      return list.find((t) => t.slug === slug) || null;
    },
    // Repointing at a new root keeps the listener, the interval and the store
    // subscription exactly as they are, so a re-render never restarts the sweep.
    attach(nextRoot, nextQuery) {
      if (!nextRoot || nextRoot === root) return false;
      root.removeEventListener("click", onRootClick);
      root = nextRoot;
      root.dataset.mounted = "true";
      if (nextQuery !== undefined) {
        view.query = String(nextQuery || "");
        root.dataset.seraphQuery = view.query;
      }
      if (view.filter) root.dataset.seraphFilter = view.filter;
      root.addEventListener("click", onRootClick);
      render();
      return true;
    },
    get root() { return root; },
    get loaded() { return view.loaded; },
    get total() { return view.total; },
    get complete() { return view.complete; },
    get query() { return view.query; },
    get filter() { return view.filter; }
  };

  // Streamed pages only tick the counter. The list itself is rebuilt once, when
  // the full catalog lands, so the reader never watches rows appear in steps.
  const unsubscribe = subscribeCatalog(() => {
    if (typeof document !== "undefined" && document.contains && !document.contains(root)) {
      unsubscribe();
      return;
    }
    syncFromStore();
    const progressEl = root.querySelector("[data-seraph-progress]");
    if (catalogStore.loading && progressEl && root.querySelector("[data-audio-play]")) {
      progressEl.outerHTML = seraphProgressHtml(view.loaded, view.total);
      return;
    }
    render();
  });

  api.refresh = async function () {
    await ensureSharedCatalog({ force: true });
  };

  void ensureSharedCatalog();

  startSharedRefresh(function current() { return root; });
  return api;
}

// The standalone Audio Library page (audio.html) loads this module without
// app.js, and app.js is the only thing that listens for the seraph:open-player
// event the grid raises on Play. That left Play dead on audio.html: the tap
// fired an event nobody handled, so the page in the user's screenshot never
// moved to the player. Mount the same full-screen player page the app renders,
// in its own container next to the grid, so a catalog refresh cannot repaint
// over an open player.
function setupStandaloneSeraphPlayer() {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const root = document.getElementById("audio-library-root");
  if (!root || !root.parentNode) return;
  let mount = null;
  let openSlug = "";

  const getMount = () => {
    if (mount && mount.isConnected) return mount;
    mount = document.createElement("div");
    mount.id = "audio-player-mount";
    root.parentNode.insertBefore(mount, root.nextSibling);
    return mount;
  };

  const pageTitle = document.title;

  const open = (slug) => {
    const clean = String(slug || "").trim();
    if (!clean) return;
    const catalog = readSeraphCatalog();
    const track = getSharedCatalogTrack(clean) || catalog.find((item) => item && item.slug === clean) || null;
    const box = getMount();
    box.innerHTML = renderSeraphPlayerPage({
      track,
      trackSlug: clean,
      loaded: catalog.length,
      total: catalog.length,
      backLabel: "Back to Audio Library"
    });
    startSeraphBannerRotation(box);
    // Standalone pages have no app router, so this page has to mount the
    // official embed itself; without it the stage renders empty.
    try { mountSeraphFrame(box.querySelector("[data-seraph-frame-slot]")); } catch (_) {}
    openSlug = clean;
    root.hidden = true;
    // Same body state the app router sets, so the standalone page picks up the
    // exact player stylesheet (stage height, deck spacing) instead of a bare div.
    document.body.classList.add("audio-player-open", "audio-seraph-page-mode");
    if (track && track.title) document.title = track.title + " | C&S Bible Church";
    try { history.replaceState(null, "", location.pathname + location.search + "#player/" + encodeURIComponent(clean)); } catch (_) {}
    window.scrollTo(0, 0);
  };

  const close = () => {
    // Park the host first so the embed never floats over the library.
    try { parkSeraphFrame(); } catch (_) {}
    if (mount) mount.innerHTML = "";
    openSlug = "";
    root.hidden = false;
    if (root.style) root.style.display = "";
    document.body.classList.remove("audio-player-open", "audio-seraph-page-mode");
    document.title = pageTitle;
    try { history.replaceState(null, "", location.pathname + location.search); } catch (_) {}
    window.scrollTo(0, 0);
    if (root.focus) root.focus({ preventScroll: true });
  };

  window.addEventListener("seraph:open-player", (event) => open(event && event.detail && event.detail.slug));

  document.addEventListener("click", function (event) {
    const target = event.target.closest ? event.target.closest("[data-action]") : null;
    if (!target) return;
    const action = target.dataset.action;
    if (action === "back-to-live-audio") {
      event.preventDefault();
      close();
    } else if (action === "seraph-next") {
      const nextSlug = target.dataset.slug;
      if (nextSlug) open(nextSlug);
    } else if (action === "seraph-mode") {
      // Cross-origin embed with no player API and no end-of-track event, so the
      // modes change what Next does rather than pretending to autoplay.
      const page = target.closest("[data-seraph-player-page]");
      const mode = writeSeraphPlayMode(target.dataset.mode || "");
      if (page) {
        Array.prototype.slice.call(page.querySelectorAll('[data-action="seraph-mode"]')).forEach(function (button) {
          const on = button.dataset.mode === mode;
          button.classList.toggle("is-on", on);
          button.setAttribute("aria-pressed", on ? "true" : "false");
        });
        page.setAttribute("data-seraph-play-mode", mode);
        const hint = page.querySelector("[data-seraph-mode-hint]");
        const meta = SERAPH_PLAY_MODES.filter(function (item) { return item.id === mode; })[0];
        if (hint && meta) hint.textContent = meta.hint;
        const stepIndex = seraphStepIndex(mode, Number(page.dataset.seraphIndex), Number(page.dataset.seraphCount));
        const slug = stepIndex >= 0 ? seraphSlugAt(stepIndex) : "";
        const nextButton = page.querySelector('[data-action="seraph-next"]');
        if (nextButton) {
          const label = mode === "repeat-one" ? "Replay" : "Next";
          nextButton.dataset.slug = slug;
          nextButton.disabled = !slug;
          nextButton.setAttribute("aria-disabled", slug ? "false" : "true");
          nextButton.setAttribute("aria-label", slug ? (mode === "repeat-one" ? "Replay this track" : "Play the next track") : "No more tracks in this mode");
          const label2 = nextButton.querySelector("span");
          if (label2) label2.textContent = label;
        }
        page.setAttribute("data-seraph-next-slug", slug);
      }
    } else if (action === "seraph-like") {
      const slug = String(target.dataset.slug || "");
      const key = "lightbearer-seraph-likes";
      let likes = [];
      try { const raw = localStorage.getItem(key); likes = raw ? JSON.parse(raw) : []; } catch (_) { likes = []; }
      if (!Array.isArray(likes)) likes = [];
      const at = likes.indexOf(slug);
      if (at >= 0) likes.splice(at, 1);
      else if (slug) likes.push(slug);
      try { localStorage.setItem(key, JSON.stringify(likes)); } catch (_) {}
      const on = likes.indexOf(slug) >= 0;
      target.classList.toggle("is-on", on);
      target.setAttribute("aria-pressed", on ? "true" : "false");
      target.setAttribute("aria-label", on ? "Remove from favourites" : "Save to favourites");
      const heart = target.querySelector("svg");
      if (heart) heart.setAttribute("fill", on ? "currentColor" : "none");
    } else if (action === "seraph-share") {
      const url = target.dataset.url || "https://www.seraphmedia.com.ng/";
      const title = target.dataset.title ? target.dataset.title + " - Seraph Media" : "Audio on Seraph Media";
      if (navigator.share) navigator.share({ title: title, text: title, url: url }).catch(function () {});
      else if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).catch(function () { window.open(url, "_blank", "noopener"); });
      else window.open(url, "_blank", "noopener");
    }
  });

  // Deep link: /audio.html#player/<slug> opens straight on the player.
  const hashSlug = () => {
    const hash = String(location.hash || "");
    return hash.indexOf("#player/") === 0 ? decodeURIComponent(hash.slice(8)) : "";
  };
  const initial = hashSlug();
  if (initial) {
    let tries = 0;
    const timer = setInterval(function () {
      tries += 1;
      if (getSharedCatalogTrack(initial) || readSeraphCatalog().length || tries > 40) {
        clearInterval(timer);
        open(initial);
      }
    }, 500);
  }
  window.addEventListener("hashchange", function () {
    const slug = hashSlug();
    if (slug && slug !== openSlug) open(slug);
    else if (!slug && openSlug) close();
  });
}

(function bootStandalonePlayer() {
  if (typeof document === "undefined") return;
  if (!document.getElementById("audio-library-root")) return;
  setupStandaloneSeraphPlayer();
})();

if (hasDocument) initAudioLibrary(document.getElementById("audio-library-root"));
