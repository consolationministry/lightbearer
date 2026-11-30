import { App } from "@capacitor/app";
import { FileTransfer } from "@capacitor/file-transfer";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { FileOpener } from "@capawesome-team/capacitor-file-opener";
import { ANDROID_RELEASES_API, ANDROID_APK_ASSET as MEMBER_APK_ASSET, APP_VERSION, buildAndroidApkUrlFromTag, getAndroidApkRelease, getAndroidApkReleaseFromList, parseLatestReleaseRedirectUrl } from "./version.js";
const ANDROID_LATEST_RELEASE_URL = "https://github.com/consolationministry/lightbearer/releases/latest";
const ADMIN_APK_ASSET = "cns-lightbearer-admin.apk";

let availableUpdate = null;
let onUpdateAvailable = null;

function currentApkAsset() {
  return (window.__LIGHTBEARER_ADMIN__ === true || window.location.pathname.indexOf("/admin") >= 0) ? ADMIN_APK_ASSET : MEMBER_APK_ASSET;
}

async function buildUpdateFromLatestRedirect(currentVersion, apkAsset) {
  // github.com/releases/latest redirects to the newest tag page and is not
  // subject to the api.github.com rate limit that made checks fail silently.
  const response = await fetch(ANDROID_LATEST_RELEASE_URL, { cache: "no-store", redirect: "follow" });
  if (!response || !response.ok) return null;
  const tag = parseLatestReleaseRedirectUrl(response.url || "");
  if (!tag) return null;
  const apkUrl = buildAndroidApkUrlFromTag(tag, apkAsset);
  if (!apkUrl) return null;
  const version = tag.replace(/^v/i, "");
  const newer = version === getAndroidApkRelease({ tag_name: tag, assets: [{ name: apkAsset, browser_download_url: apkUrl }] }, currentVersion, apkAsset)?.version;
  if (!newer) return null;
  return {
    version,
    apkUrl,
    releaseUrl: "https://github.com/consolationministry/lightbearer/releases/tag/" + tag,
    tag_name: tag,
    html_url: "https://github.com/consolationministry/lightbearer/releases/tag/" + tag
  };
}

async function checkAndroidRelease() {
  if (!navigator.onLine) return;
  try {
    const appInfo = await App.getInfo();
    const currentVersion = appInfo.version || APP_VERSION;
    const apkAsset = currentApkAsset();
    let update = await buildUpdateFromLatestRedirect(currentVersion, apkAsset);
    if (!update) {
      const response = await fetch(ANDROID_RELEASES_API, {
        headers: { Accept: "application/vnd.github+json" },
        cache: "no-store"
      });
      if (!response.ok) {
        if (response.status === 403 || response.status === 429) {
          window.setTimeout(checkAndroidRelease, 45 * 1000);
        }
        return;
      }
      const payload = await response.json();
      const singleRelease = payload && !Array.isArray(payload) && payload.tag_name ? payload : null;
      update = singleRelease
        ? getAndroidApkRelease(singleRelease, currentVersion, apkAsset)
        : getAndroidApkRelease(payload, currentVersion, apkAsset);
    }
    if (!update || !update.apkUrl) return;
    availableUpdate = update;
    if (onUpdateAvailable) {
      onUpdateAvailable({ kind: "android", version: availableUpdate.version, releaseUrl: availableUpdate.releaseUrl, apkUrl: availableUpdate.apkUrl });
    }
  } catch (error) {
    // Offline launches are expected. A later online event retries the check.
  }
}

export async function initializeNativeUpdates(onAvailable) {
  onUpdateAvailable = onAvailable;
  checkAndroidRelease();
  window.addEventListener("online", checkAndroidRelease);
  // Keep checking so the popup can appear on any screen, even minutes after launch.
  window.setInterval(checkAndroidRelease, 2 * 60 * 1000);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) checkAndroidRelease();
  });
}

export async function applyNativeUpdate(onProgress) {
  if (!availableUpdate) throw new Error("There is no update ready to install.");
  const apkUrl = String(availableUpdate.apkUrl || "").trim();
  if (!apkUrl || !apkUrl.startsWith("https://github.com/consolationministry/lightbearer/")) {
    // Never hand the downloader an empty URL: it surfaces as a bare "URL is required".
    const rebuilt = buildAndroidApkUrlFromTag(availableUpdate.tag_name, currentApkAsset());
    if (!rebuilt) throw new Error("The update download link is missing. Open the release page to download the new version instead.");
    availableUpdate = { ...availableUpdate, apkUrl: rebuilt };
  }
  const filename = "cns-lightbearer-update-" + availableUpdate.version + ".apk";
  const destination = await Filesystem.getUri({ directory: Directory.Cache, path: filename });
  const progressListener = await FileTransfer.addListener("progress", function (progress) {
    if (onProgress && progress.contentLength > 0) {
      const percent = Math.min(100, Math.round((progress.bytes / progress.contentLength) * 100));
      onProgress("Downloading update… " + percent + "%");
    } else if (onProgress) {
      onProgress("Downloading the update…");
    }
  });

  try {
    await FileTransfer.downloadFile({
      url: availableUpdate.apkUrl,
      path: destination.uri,
      progress: true,
      connectTimeout: 30000,
      readTimeout: 120000
    });
  } finally {
    await progressListener.remove();
  }

  if (onProgress) onProgress("Opening Android's installer…");
  await FileOpener.openFile({
    path: destination.uri,
    mimeType: "application/vnd.android.package-archive"
  });
  return { installerOpened: true };
}
