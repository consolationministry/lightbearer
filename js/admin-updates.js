import { ANDROID_RELEASES_API, APP_VERSION } from "./version.js";

// Admin-only in-app updater.
//
// The admin workspace ships as plain ES modules (no bundler and no import map on
// either https://localhost inside the Capacitor WebView or GitHub Pages), so a
// bare `import { App } from "@capacitor/app"` throws "Failed to resolve module
// specifier" while the page is still parsing its module graph. That left the
// whole admin app stuck on the "Loading admin workspace…" screen. The native
// plugins are therefore read from the Capacitor bridge at call time, and the
// filesystem Directory values are the bridge's own string constants.
const DIRECTORY_CACHE = "CACHE";

function capacitorPlugin(name) {
  try {
    const capacitor = typeof globalThis === "undefined" ? null : globalThis.Capacitor;
    const plugins = capacitor && capacitor.Plugins;
    const plugin = plugins && plugins[name];
    return plugin && typeof plugin === "object" ? plugin : null;
  } catch (error) {
    return null;
  }
}

function appPlugin() { return capacitorPlugin("App"); }
function filesystemPlugin() { return capacitorPlugin("Filesystem"); }
function fileTransferPlugin() { return capacitorPlugin("FileTransfer"); }
function fileOpenerPlugin() { return capacitorPlugin("FileOpener"); }
// The member app keeps using js/updates.js + js/native-updates.js untouched.
// This module targets exactly one artefact: the signed admin APK published by
// .github/workflows/android-release.yml (cns-lightbearer-admin.apk). It never
// selects the member APK, never installs anything by itself and never tries to
// work around Android's package installer confirmation: it hands the verified
// file to the OS installer, which still checks the signing certificate and asks
// the person to confirm.

export const ADMIN_APK_ASSET = "cns-lightbearer-admin.apk";
export const ADMIN_REPO = "consolationministry/lightbearer";
const ADMIN_RELEASE_DOWNLOAD_PREFIX = "https://github.com/" + ADMIN_REPO + "/releases/download/";
const ADMIN_RELEASE_TAG_PREFIX = "https://github.com/" + ADMIN_REPO + "/releases/tag/";
export const ADMIN_RELEASES_PAGE = "https://github.com/" + ADMIN_REPO + "/releases";
const ADMIN_LATEST_REDIRECT_URL = "https://github.com/" + ADMIN_REPO + "/releases/latest";

// Oldest admin build that ships this updater. Builds before it have no in-app
// update path, so they are told to install once from GitHub instead of being
// offered a download that would fail to hand off.
export const MIN_SELF_UPDATE_VERSION = "1.17.47";

export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const RESUME_CHECK_INTERVAL_MS = 60 * 60 * 1000;
export const RATE_LIMIT_RETRY_MS = 45 * 1000;
export const MIN_APK_BYTES = 1024 * 1024;
const LAST_CHECK_STORAGE_KEY = "lb-admin-update-last-check";
const DISMISSED_STORAGE_KEY = "lb-admin-update-dismissed";

// Mirrors scripts/prepare-android.mjs so a tag maps to the same versionCode the
// APK was built with. Ordering by versionCode (not by string) is what makes
// 1.17.10 newer than 1.17.9 and stops a downgrade.
export function adminVersionCode(version) {
  const match = String(version == null ? "" : version).trim().replace(/^v/i, "").match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null;
  if (minor > 999 || patch > 999) return null;
  const code = major * 1000000 + minor * 1000 + patch;
  return code > 0 ? code : null;
}

function normalizeVersion(value) {
  const normalized = String(value == null ? "" : value).trim().replace(/^v/i, "");
  return /^\d+\.\d+\.\d+$/.test(normalized) ? normalized : null;
}

function clip(text, limit) {
  const value = String(text == null ? "" : text).replace(/\r/g, "").trim();
  if (value.length <= limit) return value;
  return value.slice(0, limit).trimEnd() + "…";
}

function isApkAssetForTag(asset, tag) {
  if (!asset || asset.name !== ADMIN_APK_ASSET) return false;
  if (asset.state && asset.state !== "uploaded") return false;
  const url = String(asset.browser_download_url || "").trim();
  // Exact host, exact repository and exact tag: an asset attached to another
  // release (or a different repository) can never be chosen.
  return url.startsWith(ADMIN_RELEASE_DOWNLOAD_PREFIX + tag + "/" + ADMIN_APK_ASSET);
}

// Picks the newest published admin release that is strictly newer than the
// build we are running. Returns null when there is nothing to install.
export function pickAdminRelease(releases, options) {
  if (!Array.isArray(releases)) return null;
  const settings = options || {};
  const installedCode = Number.isFinite(settings.currentVersionCode) && settings.currentVersionCode > 0
    ? settings.currentVersionCode
    : adminVersionCode(settings.currentVersion);
  let best = null;
  for (const release of releases) {
    if (!release || release.draft || release.prerelease) continue;
    const tag = String(release.tag_name || "").trim();
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) continue;
    const code = adminVersionCode(tag);
    if (!code) continue;
    if (installedCode && code <= installedCode) continue;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const asset = assets.find((entry) => isApkAssetForTag(entry, tag));
    if (!asset) continue;
    const size = Number(asset.size) > 0 ? Number(asset.size) : 0;
    if (best && best.versionCode >= code) continue;
    best = {
      version: tag.replace(/^v/i, ""),
      tag: tag,
      versionCode: code,
      apkUrl: String(asset.browser_download_url).trim(),
      releaseUrl: release.html_url || (ADMIN_RELEASE_TAG_PREFIX + tag),
      sizeBytes: size,
      notes: clip(release.body, 500),
      publishedAt: release.published_at || "",
      source: "api"
    };
  }
  return best;
}

function parseTagFromRedirectUrl(finalUrl) {
  const match = String(finalUrl == null ? "" : finalUrl).match(/\/releases\/tag\/(v\d+\.\d+\.\d+)(?:[?#]|$)/);
  return match ? match[1] : null;
}

async function fetchFromApi(fetchImpl) {
  const url = ANDROID_RELEASES_API + "?per_page=30";
  const response = await fetchImpl(url, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-store"
  });
  return response;
}

async function fetchFromTagPage(fetchImpl, tag) {
  // Fallback for when api.github.com is unreachable from the Capacitor origin.
  // The tag page redirect tells us the real latest tag; the download URL is
  // rebuilt from that tag with the admin asset name only. Asset existence is
  // confirmed by the download itself (a missing APK is a clear 404 message).
  const version = normalizeVersion(tag);
  if (!version) return null;
  const apkUrl = ADMIN_RELEASE_DOWNLOAD_PREFIX + "v" + version + "/" + ADMIN_APK_ASSET;
  return {
    synthetic: true,
    release: {
      tag_name: "v" + version,
      html_url: ADMIN_RELEASE_TAG_PREFIX + "v" + version,
      assets: [{ name: ADMIN_APK_ASSET, browser_download_url: apkUrl, state: "uploaded" }]
    }
  };
}

// Resolution order, fixed by the Capacitor origin (https://localhost):
// 1. api.github.com (sends CORS headers, works from the app).
// 2. github.com/releases/latest redirect (no CORS headers, only reachable when
//    the platform lets the request through; may throw from the app origin).
// A failing or rate limited API never blocks the fallback, and neither source
// failing never throws into the caller.
export async function fetchAdminReleaseFeed(options) {
  const settings = options || {};
  const fetchImpl = settings.fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) return { release: null, source: "unavailable", error: null };
  let apiStatus = 0;
  try {
    const response = await fetchFromApi(fetchImpl);
    apiStatus = response ? response.status : 0;
    if (response && response.ok) {
      const payload = await response.json();
      const releases = Array.isArray(payload) ? payload : (payload && payload.tag_name ? [payload] : []);
      return { release: pickAdminRelease(releases, settings), source: "api", apiStatus: 200, error: null };
    }
    if (apiStatus === 403 || apiStatus === 429) {
      return { release: null, source: "rate-limited", apiStatus, retryAfterMs: RATE_LIMIT_RETRY_MS, error: null };
    }
  } catch (error) {
    apiStatus = 0;
  }
  try {
    const redirect = await fetchImpl(ADMIN_LATEST_REDIRECT_URL, { cache: "no-store", redirect: "follow" });
    if (redirect && redirect.ok) {
      const tag = parseTagFromRedirectUrl(redirect.url || "");
      if (tag) {
        const page = await fetchFromTagPage(fetchImpl, tag);
        if (page) {
          const release = pickAdminRelease([page.release], settings);
          if (release) {
            release.source = "tag-page";
            release.sizeBytes = 0;
            return { release, source: "tag-page", apiStatus, error: null };
          }
          return { release: null, source: "tag-page", apiStatus, error: null };
        }
      }
    }
  } catch (error) {
    // Both sources unreachable (offline, DNS, CORS). Report, never throw.
  }
  return { release: null, source: "unreachable", apiStatus, error: null };
}

export function classifyDownloadError(error) {
  const status = error && (error.httpStatus || (error.data && error.data.httpStatus));
  const message = String((error && (error.message || error.errorMessage)) || "");
  if (status === 404 || status === 410) {
    return { code: "apk-missing", message: "This release has no admin APK yet.", hint: "The upload may still be running. Try again in a few minutes.", retryable: true };
  }
  if (status === 403 || status === 429) {
    return { code: "download-throttled", message: "GitHub refused the download for now.", hint: "Try again in a few minutes.", retryable: true };
  }
  if (/network|offline|timeout|timed out|unreachable|connect|socket|ENOTFOUND/i.test(message)) {
    return { code: "download-offline", message: "The download stopped before it finished.", hint: "Check your connection and tap Retry.", retryable: true };
  }
  return { code: "download-failed", message: "The admin APK could not be downloaded.", hint: "Tap Retry. Partial files are deleted before each attempt.", retryable: true };
}

export function classifyInstallError(error) {
  const message = String((error && (error.message || error.errorMessage)) || error || "").toLowerCase();
  const code = String((error && error.code) || "");
  const hint = "Open Android Settings, Apps, Lightbearer Admin, then allow Install unknown apps, and tap Retry.";
  if (/no activity|activitynotfound|unable to (open|find|resolve|start)|not found|no app/.test(message)) {
    return { code: "installer-unavailable", message: "Android did not open the package installer.", hint: hint, retryable: true };
  }
  if (/permission|denied|security|forbidden|EACCES/.test(message) || /PERMISSION|DENIED|SECURITY/.test(code)) {
    return { code: "installer-blocked", message: "Android blocked the install from this app.", hint: hint, retryable: true };
  }
  return { code: "installer-failed", message: "The Android installer could not be opened.", hint: hint, retryable: true };
}

export function validateDownloadedApk(stat, expectedBytes) {
  const size = Number(stat && (stat.size != null ? stat.size : stat));
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, code: "download-empty", message: "The downloaded file is empty." };
  }
  if (size < MIN_APK_BYTES) {
    return { ok: false, code: "download-truncated", message: "The downloaded file is too small to be the admin APK." };
  }
  const expected = Number(expectedBytes);
  if (Number.isFinite(expected) && expected > 0 && size !== expected) {
    return { ok: false, code: "download-partial", message: "The download did not complete (" + size + " of " + expected + " bytes)." };
  }
  return { ok: true, size: size };
}

function storageGet(key) {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(key);
  } catch (error) {
    return null;
  }
}

function storageSet(key, value) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, String(value));
  } catch (error) {
    // Private mode or a full quota: the updater still works without history.
  }
}

function isNativePlatform() {
  try {
    if (window.Capacitor && typeof window.Capacitor.isNativePlatform === "function") return window.Capacitor.isNativePlatform();
    if (window.Capacitor && typeof window.Capacitor.getPlatform === "function") return window.Capacitor.getPlatform() === "android";
  } catch (error) {
    return false;
  }
  return false;
}

let state = {
  status: "idle",
  currentVersion: APP_VERSION,
  currentVersionCode: adminVersionCode(APP_VERSION),
  update: null,
  progress: { bytes: 0, total: 0, percent: 0 },
  error: null,
  lastCheckedAt: 0,
  source: "",
  native: false,
  dismissed: false,
  manual: false
};
const listeners = new Set();
let transferToken = 0;
let cancelled = false;
let installedApkPath = "";
let installedApkVersion = "";
let scheduleTimer = null;
let autoCheckTimersSet = false;

export function getAdminUpdateState() {
  return Object.assign({}, state, { progress: Object.assign({}, state.progress) });
}

export function subscribeAdminUpdates(listener) {
  if (typeof listener !== "function") return function () {};
  listeners.add(listener);
  try { listener(getAdminUpdateState()); } catch (error) { /* a broken panel must not stop the updater */ }
  return function () { listeners.delete(listener); };
}

function setState(patch) {
  state = Object.assign({}, state, patch);
  for (const listener of Array.from(listeners)) {
    try { listener(getAdminUpdateState()); } catch (error) { /* ignore */ }
  }
}

async function readInstalledVersion() {
  let version = APP_VERSION;
  let code = adminVersionCode(APP_VERSION);
  try {
    const app = appPlugin();
    if (app && typeof app.getInfo === "function") {
      const info = await app.getInfo();
      if (info && info.version) version = String(info.version);
      const buildCode = Number(info && info.build);
      if (Number.isFinite(buildCode) && buildCode > 0) code = buildCode;
      else code = adminVersionCode(version) || code;
    }
  } catch (error) {
    // Plugin unavailable (web preview): keep the bundled version.
  }
  return { version: version, code: code };
}

export async function checkAdminUpdate(options) {
  const settings = options || {};
  const manual = settings.manual === true;
  const native = isNativePlatform();
  const current = await readInstalledVersion();
  const currentCode = current.code || 0;
  const minCode = adminVersionCode(MIN_SELF_UPDATE_VERSION) || 0;
  if (state.status === "downloading" || state.status === "installing") {
    return getAdminUpdateState();
  }
  setState({
    status: "checking",
    native: native,
    manual: manual,
    currentVersion: current.version,
    currentVersionCode: currentCode,
    error: null
  });
  if (minCode && currentCode && currentCode < minCode) {
    setState({
      status: "manual-required",
      source: "version-gate",
      lastCheckedAt: Date.now(),
      update: null,
      error: {
        code: "build-too-old",
        message: "This admin build is older than the in-app updater.",
        hint: "Install " + ADMIN_APK_ASSET + " from the release page once, then updates appear inside the app."
      }
    });
    return getAdminUpdateState();
  }
  const feed = await fetchAdminReleaseFeed({
    currentVersion: current.version,
    currentVersionCode: currentCode
  });
  const checkedAt = Date.now();
  storageSet(LAST_CHECK_STORAGE_KEY, checkedAt);
  if (feed.release) {
    const dismissedVersion = storageGet(DISMISSED_STORAGE_KEY);
    // A manual check is an explicit ask, so it un-dismisses that version.
    if (manual) storageSet(DISMISSED_STORAGE_KEY, "");
    setState({
      status: "available",
      update: feed.release,
      source: feed.source,
      lastCheckedAt: checkedAt,
      error: null,
      progress: { bytes: 0, total: feed.release.sizeBytes || 0, percent: 0 },
      dismissed: manual ? false : dismissedVersion === feed.release.version
    });
    return getAdminUpdateState();
  }
  if (feed.source === "rate-limited") {
    setState({
      status: "error",
      source: feed.source,
      lastCheckedAt: 0,
      update: null,
      error: {
        code: "rate-limited",
        message: "GitHub is limiting update checks right now.",
        hint: "The app will check again on its own in a few minutes.",
        retryable: true
      }
    });
    scheduleCheckIn(feed.retryAfterMs || RATE_LIMIT_RETRY_MS);
    return getAdminUpdateState();
  }
  if (feed.source === "unreachable") {
    setState({
      status: "error",
      source: feed.source,
      lastCheckedAt: 0,
      update: null,
      error: {
        code: "check-unreachable",
        message: manual ? "Could not reach GitHub to check for updates." : "Update check skipped, GitHub was unreachable.",
        hint: "Check your connection, then try again.",
        retryable: true
      }
    });
    return getAdminUpdateState();
  }
  setState({
    status: "up-to-date",
    source: feed.source,
    lastCheckedAt: checkedAt,
    update: null,
    error: null
  });
  return getAdminUpdateState();
}

function scheduleCheckIn(delayMs) {
  if (typeof window === "undefined" || typeof window.setTimeout !== "function") return;
  if (scheduleTimer && typeof window.clearTimeout === "function") window.clearTimeout(scheduleTimer);
  scheduleTimer = window.setTimeout(function () {
    scheduleTimer = null;
    checkAdminUpdate({ manual: false }).catch(function () {});
  }, Math.max(1000, delayMs));
}

async function removePartialFile(path) {
  try {
    const filesystem = filesystemPlugin();
    if (!filesystem || typeof filesystem.deleteFile !== "function") return;
    await filesystem.deleteFile({ path: path, directory: DIRECTORY_CACHE });
  } catch (error) {
    // Nothing to delete.
  }
}

async function abortNativeTransfer() {
  try {
    const transfer = fileTransferPlugin();
    if (!transfer) return;
    if (typeof transfer.cancel === "function") await transfer.cancel({});
    else if (typeof transfer.abort === "function") await transfer.abort();
  } catch (error) {
    // The installed plugin has no abort; the download finishes into a file we
    // delete, and the installer is never opened.
  }
}

export async function startAdminUpdate() {
  const update = state.update;
  if (!update || !update.apkUrl) return getAdminUpdateState();
  if (state.status === "downloading" || state.status === "installing") return getAdminUpdateState();
  if (!isNativePlatform() && !state.native) {
    setState({
      status: "error",
      error: {
        code: "native-only",
        message: "Installing happens in the Android app.",
        hint: "Open Lightbearer Admin on Android to install this update.",
        retryable: false
      }
    });
    return getAdminUpdateState();
  }
  cancelled = false;
  const token = ++transferToken;
  const filename = "lightbearer-admin-" + update.version + ".apk";
  setState({
    status: "downloading",
    error: null,
    progress: { bytes: 0, total: update.sizeBytes || 0, percent: 0 }
  });
  let listenerHandle = null;
  let uri = "";
  try {
    const filesystem = filesystemPlugin();
    const transfer = fileTransferPlugin();
    if (!filesystem || typeof filesystem.getUri !== "function") throw new Error("Storage is unavailable in this build.");
    if (!transfer || typeof transfer.downloadFile !== "function") throw new Error("The download plugin is unavailable in this build.");
    const location = await filesystem.getUri({ path: filename, directory: DIRECTORY_CACHE });
    uri = location && location.uri ? location.uri : "";
    if (!uri) throw new Error("No writable cache location for the update file.");
    await removePartialFile(filename);
    try {
      listenerHandle = await transfer.addListener("progress", function (progress) {
        if (token !== transferToken) return;
        if (!progress) return;
        if (progress.type && progress.type !== "download") return;
        if (progress.url && String(progress.url).indexOf(ADMIN_APK_ASSET) < 0) return;
        const total = Number(progress.contentLength) > 0 ? Number(progress.contentLength) : (update.sizeBytes || 0);
        const bytes = Number(progress.bytes) || 0;
        const percent = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : 0;
        setState({ progress: { bytes: bytes, total: total, percent: percent } });
      });
    } catch (error) {
      listenerHandle = null;
    }
    await transfer.downloadFile({
      url: update.apkUrl,
      path: uri,
      progress: true,
      connectTimeout: 30000,
      readTimeout: 60000
    });
    if (listenerHandle && typeof listenerHandle.remove === "function") {
      try { await listenerHandle.remove(); } catch (error) { /* ignore */ }
      listenerHandle = null;
    }
    if (cancelled || token !== transferToken) {
      await removePartialFile(filename);
      setState({ status: "cancelled", progress: { bytes: 0, total: 0, percent: 0 }, error: null });
      return getAdminUpdateState();
    }
    const stat = await filesystem.stat({ path: filename, directory: DIRECTORY_CACHE });
    const check = validateDownloadedApk(stat, update.sizeBytes);
    if (!check.ok) {
      await removePartialFile(filename);
      setState({
        status: "error",
        progress: { bytes: 0, total: 0, percent: 0 },
        error: {
          code: check.code,
          message: check.message,
          hint: "Nothing was installed. Tap Retry to download the admin APK again.",
          retryable: true
        }
      });
      return getAdminUpdateState();
    }
    return await launchInstaller(uri, update, filename, check.size);
  } catch (error) {
    if (listenerHandle && typeof listenerHandle.remove === "function") {
      try { await listenerHandle.remove(); } catch (removeError) { /* ignore */ }
    }
    await removePartialFile(filename);
    if (cancelled || token !== transferToken) {
      setState({ status: "cancelled", progress: { bytes: 0, total: 0, percent: 0 }, error: null });
      return getAdminUpdateState();
    }
    const classified = classifyDownloadError(error);
    setState({
      status: "error",
      progress: { bytes: 0, total: 0, percent: 0 },
      error: {
        code: classified.code,
        message: classified.message,
        hint: classified.hint,
        retryable: classified.retryable
      }
    });
    return getAdminUpdateState();
  }
}

async function launchInstaller(uri, update, filename, size) {
  setState({
    status: "installing",
    progress: { bytes: size, total: size, percent: 100 },
    error: null
  });
  // Record the verified file before the intent is fired so Retry re-opens the
  // installer instead of downloading the same APK again when Android refuses.
  installedApkPath = uri;
  installedApkVersion = update.version;
  try {
    const opener = fileOpenerPlugin();
    if (!opener || typeof opener.openFile !== "function") throw new Error("The installer plugin is unavailable in this build.");
    await opener.openFile({ path: uri, mimeType: "application/vnd.android.package-archive" });
    setState({
      status: "installer-open",
      error: null,
      lastCheckedAt: Date.now()
    });
    return getAdminUpdateState();
  } catch (error) {
    const classified = classifyInstallError(error);
    // Keep the downloaded file: Retry re-opens the installer without another
    // download. Android still verifies the signature and asks to confirm.
    setState({
      status: "installer-blocked",
      error: {
        code: classified.code,
        message: classified.message,
        hint: classified.hint,
        retryable: true
      }
    });
    return getAdminUpdateState();
  }
}

export async function retryAdminUpdate() {
  if (state.status === "installer-blocked" && installedApkPath && (!state.update || installedApkVersion === state.update.version)) {
    try {
      const opener = fileOpenerPlugin();
      if (!opener || typeof opener.openFile !== "function") throw new Error("The installer plugin is unavailable in this build.");
      await opener.openFile({ path: installedApkPath, mimeType: "application/vnd.android.package-archive" });
      setState({ status: "installer-open", error: null });
      return getAdminUpdateState();
    } catch (error) {
      const classified = classifyInstallError(error);
      setState({
        status: "installer-blocked",
        error: { code: classified.code, message: classified.message, hint: classified.hint, retryable: true }
      });
      return getAdminUpdateState();
    }
  }
  if (!state.update) return checkAdminUpdate({ manual: true });
  return startAdminUpdate();
}

export function cancelAdminUpdate() {
  if (state.status !== "downloading") return getAdminUpdateState();
  cancelled = true;
  transferToken += 1;
  abortNativeTransfer();
  setState({ status: "cancelled", progress: { bytes: 0, total: 0, percent: 0 }, error: null });
  return getAdminUpdateState();
}

export function dismissAdminUpdate() {
  if (state.update) storageSet(DISMISSED_STORAGE_KEY, state.update.version);
  setState({ dismissed: true });
  return getAdminUpdateState();
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return "";
  if (value >= 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + " MB";
  if (value >= 1024) return Math.round(value / 1024) + " KB";
  return value + " B";
}

function panelCopy(current) {
  const update = current.update;
  switch (current.status) {
    case "checking":
      return { title: "Checking for admin updates", body: "Looking at the latest signed release on GitHub.", tone: "info" };
    case "available":
      return {
        title: "Admin update available" + (update ? " · v" + update.version : ""),
        body: (update && update.sizeBytes ? formatBytes(update.sizeBytes) + " · " : "") + "Signed admin APK. Android asks you to confirm before it installs.",
        tone: "available"
      };
    case "downloading":
      return { title: "Downloading admin update" + (update ? " · v" + update.version : ""), body: current.progress.percent + "% of " + (formatBytes(current.progress.total) || "the file"), tone: "info" };
    case "installing":
      return { title: "Opening the Android installer", body: "Confirm the install there. The app restarts when it replaces itself.", tone: "info" };
    case "installer-open":
      return { title: "Installer opened", body: "Finish the install in Android's prompt, then reopen the admin app.", tone: "done" };
    case "installer-blocked":
      return { title: "Android did not open the installer", body: (current.error && current.error.hint) || "", tone: "error" };
    case "cancelled":
      return { title: "Update cancelled", body: "Nothing was installed. The partial file was removed.", tone: "info" };
    case "up-to-date":
      return { title: "Admin app is up to date", body: "You are on v" + current.currentVersion + ".", tone: "done" };
    case "manual-required":
      return { title: "Install this release once from GitHub", body: (current.error && current.error.hint) || "", tone: "error" };
    case "error":
      return { title: (current.error && current.error.message) || "Update check failed", body: (current.error && current.error.hint) || "", tone: "error" };
    default:
      return { title: "", body: "", tone: "info" };
  }
}

function button(label, className, onClick) {
  const element = document.createElement("button");
  element.type = "button";
  element.className = className;
  element.textContent = label;
  element.addEventListener("click", onClick);
  return element;
}

export function mountAdminUpdatePanel() {
  if (typeof document === "undefined" || !document.body) return null;
  let panel = document.getElementById("admin-update-panel");
  if (panel) return panel;
  panel = document.createElement("section");
  panel.id = "admin-update-panel";
  panel.className = "admin-update-panel";
  panel.setAttribute("role", "status");
  panel.setAttribute("aria-live", "polite");
  panel.hidden = true;

  const head = document.createElement("div");
  head.className = "admin-update-head";
  const title = document.createElement("strong");
  title.id = "admin-update-title";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "admin-update-close";
  close.setAttribute("aria-label", "Dismiss update notice");
  close.textContent = "×";
  close.addEventListener("click", function () { dismissAdminUpdate(); renderPanel(); });
  head.append(title, close);

  const body = document.createElement("p");
  body.id = "admin-update-body";
  body.className = "admin-update-body";

  const bar = document.createElement("div");
  bar.id = "admin-update-progress";
  bar.className = "admin-update-progress";
  bar.hidden = true;
  const track = document.createElement("div");
  track.className = "admin-update-track";
  const fill = document.createElement("span");
  fill.id = "admin-update-fill";
  track.append(fill);
  bar.append(track);

  const actions = document.createElement("div");
  actions.id = "admin-update-actions";
  actions.className = "admin-update-actions";

  panel.append(head, body, bar, actions);
  document.body.append(panel);

  const renderPanel = function () { renderAdminUpdatePanel(); };
  const unsubscribe = subscribeAdminUpdates(renderPanel);
  panel._unsubscribe = unsubscribe;
  renderAdminUpdatePanel();
  return panel;
}

export function renderAdminUpdatePanel() {
  if (typeof document === "undefined") return;
  const panel = document.getElementById("admin-update-panel");
  if (!panel) return;
  const current = getAdminUpdateState();
  const copy = panelCopy(current);
  const showable = current.status === "available" ||
    current.status === "downloading" ||
    current.status === "installing" ||
    current.status === "installer-open" ||
    current.status === "installer-blocked" ||
    current.status === "cancelled" ||
    current.status === "manual-required" ||
    ((current.status === "error" || current.status === "up-to-date") && current.manual === true);
  const visible = showable && !(current.status === "available" && current.dismissed);
  panel.dataset.status = current.status;
  panel.dataset.tone = copy.tone;
  panel.hidden = !visible;
  if (panel.hidden) return;
  const title = document.getElementById("admin-update-title");
  const body = document.getElementById("admin-update-body");
  if (title) title.textContent = copy.title;
  if (body) body.textContent = copy.body;

  // While a download is running the only exit is Cancel, which also deletes the
  // partial file; hiding the notice would leave the transfer invisible.
  const close = panel.querySelector(".admin-update-close");
  if (close) close.hidden = current.status === "downloading" || current.status === "installing";

  const bar = document.getElementById("admin-update-progress");
  const fill = document.getElementById("admin-update-fill");
  if (bar) bar.hidden = current.status !== "downloading" && current.status !== "installing";
  if (fill) fill.style.width = Math.max(0, Math.min(100, current.progress.percent || 0)) + "%";

  const actions = document.getElementById("admin-update-actions");
  if (!actions) return;
  actions.replaceChildren();
  if (current.status === "available") {
    actions.append(
      button("Update now", "button button-primary admin-update-primary", function () { startAdminUpdate(); }),
      button("Later", "button button-secondary", function () { dismissAdminUpdate(); })
    );
  } else if (current.status === "downloading") {
    actions.append(button("Cancel", "button button-secondary", function () { cancelAdminUpdate(); }));
  } else if (current.status === "installer-blocked" || current.status === "error") {
    if (!current.error || current.error.retryable !== false) {
      actions.append(button("Retry", "button button-primary", function () { retryAdminUpdate(); }));
    }
    const link = document.createElement("a");
    link.className = "button button-secondary";
    link.href = (current.update && current.update.releaseUrl) || ADMIN_RELEASES_PAGE;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Release page";
    actions.append(link);
  } else if (current.status === "manual-required") {
    const link = document.createElement("a");
    link.className = "button button-primary";
    link.href = ADMIN_RELEASES_PAGE;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Open releases";
    actions.append(link, button("Dismiss", "button button-secondary", function () { dismissAdminUpdate(); }));
  } else if (current.status === "cancelled") {
    actions.append(
      button("Retry", "button button-primary", function () { startAdminUpdate(); }),
      button("Dismiss", "button button-secondary", function () { dismissAdminUpdate(); })
    );
  } else if (current.status === "installer-open") {
    actions.append(button("Close", "button button-secondary", function () { dismissAdminUpdate(); }));
  }
}

export function renderAdminUpdatesSettings() {
  const current = getAdminUpdateState();
  const checked = current.lastCheckedAt ? new Date(current.lastCheckedAt).toLocaleString() : "Not checked yet";
  let statusLine = "Checking happens automatically when the app opens, when it comes back to the foreground, and every few hours.";
  if (current.update) statusLine = "Version " + current.update.version + " is available (" + (current.update.sizeBytes ? formatBytes(current.update.sizeBytes) : "size unknown") + ").";
  else if (current.status === "checking") statusLine = "Checking GitHub for a newer admin release.";
  else if (current.status === "up-to-date") statusLine = "You are on the latest signed admin release.";
  else if (current.status === "error" && current.error) statusLine = current.error.message;
  return '<section class="panel settings-module admin-updates-settings">' +
    '<header class="panel-header"><div><h2>App updates</h2><p>Signed releases of the admin Android app.</p></div></header>' +
    '<div class="panel-body">' +
    '<dl class="admin-update-facts">' +
    '<div><dt>Installed version</dt><dd id="admin-update-current">v' + escapeText(current.currentVersion) + '</dd></div>' +
    '<div><dt>Last check</dt><dd id="admin-update-last-check">' + escapeText(checked) + '</dd></div>' +
    '</dl>' +
    '<p class="settings-module-copy" id="admin-update-status">' + escapeText(statusLine) + '</p>' +
    '<div class="admin-update-settings-actions">' +
    '<button class="button button-secondary" type="button" data-action="check-admin-update">Check for updates</button>' +
    '</div>' +
    '<p class="field-hint">The update downloads the admin APK only, then hands it to Android, which verifies the signature and asks you to confirm. Allow "Install unknown apps" for Lightbearer Admin when Android asks.</p>' +
    '</div></section>';
}

function escapeText(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, function (character) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[character];
  });
}

export function wireAdminUpdatesSettings(container) {
  if (!container) return;
  const trigger = container.querySelector('[data-action="check-admin-update"]');
  if (!trigger || trigger.dataset.wired === "1") return;
  trigger.dataset.wired = "1";
  trigger.addEventListener("click", function () {
    trigger.disabled = true;
    trigger.textContent = "Checking…";
    checkAdminUpdate({ manual: true }).then(function (next) {
      const status = container.querySelector("#admin-update-status");
      const current = container.querySelector("#admin-update-current");
      if (current) current.textContent = "v" + next.currentVersion;
      if (status) {
        if (next.update) status.textContent = "Version " + next.update.version + " is available. Use the update panel to install it.";
        else if (next.status === "up-to-date") status.textContent = "You are on the latest signed admin release.";
        else if (next.error) status.textContent = next.error.message;
      }
    }).catch(function () {
      const status = container.querySelector("#admin-update-status");
      if (status) status.textContent = "The update check failed. Try again.";
    }).then(function () {
      trigger.disabled = false;
      trigger.textContent = "Check for updates";
      renderAdminUpdatePanel();
    });
  });
}

export async function initializeAdminUpdates(options) {
  const settings = options || {};
  const native = isNativePlatform();
  setState({ native: native, currentVersion: APP_VERSION, currentVersionCode: adminVersionCode(APP_VERSION) });
  if (typeof document !== "undefined" && settings.mount !== false) mountAdminUpdatePanel();
  const current = await readInstalledVersion();
  setState({ currentVersion: current.version, currentVersionCode: current.code });
  const lastRaw = Number(storageGet(LAST_CHECK_STORAGE_KEY));
  const lastCheckedAt = Number.isFinite(lastRaw) ? lastRaw : 0;
  const due = settings.forceCheck === true || !lastCheckedAt || (Date.now() - lastCheckedAt) > AUTO_CHECK_INTERVAL_MS;
  if (due) {
    // Let the admin shell paint first; a failed check must never block login.
    await checkAdminUpdate({ manual: false });
  } else {
    setState({ lastCheckedAt: lastCheckedAt, status: "idle" });
  }
  if (!autoCheckTimersSet && typeof window !== "undefined") {
    autoCheckTimersSet = true;
    window.setInterval(function () {
      if (typeof document !== "undefined" && document.hidden) return;
      checkAdminUpdate({ manual: false }).catch(function () {});
    }, AUTO_CHECK_INTERVAL_MS);
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", function () {
        if (document.hidden) return;
        const since = Date.now() - (state.lastCheckedAt || 0);
        if (since > RESUME_CHECK_INTERVAL_MS) checkAdminUpdate({ manual: false }).catch(function () {});
      });
    }
    if (typeof window.addEventListener === "function") {
      window.addEventListener("online", function () {
        if (!state.update) checkAdminUpdate({ manual: false }).catch(function () {});
      });
    }
    const app = native ? appPlugin() : null;
    if (app && typeof app.addListener === "function") {
      try {
        app.addListener("appStateChange", function (status) {
          if (!status || !status.isActive) return;
          if (state.status === "installer-open") {
            // The installer replaced the app or the person cancelled it; a new
            // check settles both cases on the next resume. Clear the dismissal
            // so a cancelled install is still offered instead of hidden.
            storageSet(DISMISSED_STORAGE_KEY, "");
            setState({ dismissed: false });
            checkAdminUpdate({ manual: false }).catch(function () {});
            return;
          }
          if (Date.now() - (state.lastCheckedAt || 0) > RESUME_CHECK_INTERVAL_MS) {
            checkAdminUpdate({ manual: false }).catch(function () {});
          }
        });
      } catch (error) {
        // Older Capacitor builds: the interval check still runs.
      }
    }
  }
  return getAdminUpdateState();
}
