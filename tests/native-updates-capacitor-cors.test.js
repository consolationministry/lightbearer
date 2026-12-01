import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as versionModule from "../js/version.js";

// The Android app runs from the Capacitor origin https://localhost. From that
// origin a fetch to the github.com HTML release page throws a CORS TypeError,
// while api.github.com sends CORS headers and works. The updater used to try
// the HTML page first, swallow the throw and never reach the API, so the popup
// never appeared. These tests load the real updater source and drive it with a
// fetch that behaves like the Capacitor origin.

const SOURCE = readFileSync(new URL("../js/native-updates.js", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => !line.startsWith("import "))
  .join("\n")
  .replace(/^export (async )?function /gm, "$1function ");

function makeHarness({ fetchImpl, currentVersion = versionModule.APP_VERSION }) {
  const calls = [];
  const timers = [];
  const listeners = [];
  const fetchMock = (url, options) => {
    calls.push(String(url));
    return fetchImpl(String(url), options, calls.length);
  };
  const windowMock = {
    __LIGHTBEARER_ADMIN__: false,
    location: { pathname: "/" },
    addEventListener: (name, handler) => listeners.push([name, handler]),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    setInterval: () => 0
  };
  const context = {
    window: windowMock,
    document: { hidden: false, addEventListener: () => {} },
    navigator: { onLine: true },
    fetch: fetchMock,
    console,
    App: { getInfo: async () => ({ version: currentVersion }) },
    FileTransfer: { addListener: async () => ({ remove: async () => {} }), downloadFile: async () => {} },
    Filesystem: { getUri: async () => ({ uri: "file:///tmp/update.apk" }) },
    FileOpener: { openFile: async () => {} },
    Directory: { Cache: "CACHE" },
    ANDROID_RELEASES_API: versionModule.ANDROID_RELEASES_API,
    MEMBER_APK_ASSET: versionModule.ANDROID_APK_ASSET,
    APP_VERSION: versionModule.APP_VERSION,
    buildAndroidApkUrlFromTag: versionModule.buildAndroidApkUrlFromTag,
    getAndroidApkRelease: versionModule.getAndroidApkRelease,
    getAndroidApkReleaseFromList: versionModule.getAndroidApkReleaseFromList,
    parseLatestReleaseRedirectUrl: versionModule.parseLatestReleaseRedirectUrl
  };
  const api = vm.runInNewContext(
    SOURCE + "\n;({ initializeNativeUpdates, applyNativeUpdate, checkAndroidRelease })",
    context,
    { filename: "native-updates.vm.js" }
  );
  return { api, calls, timers, listeners };
}

function releasePayload(version) {
  const tag = "v" + version;
  return {
    tag_name: tag,
    html_url: "https://github.com/consolationministry/lightbearer/releases/tag/" + tag,
    assets: [{
      name: versionModule.ANDROID_APK_ASSET,
      browser_download_url:
        "https://github.com/consolationministry/lightbearer/releases/download/" + tag + "/" + versionModule.ANDROID_APK_ASSET
    }]
  };
}

function nextVersion() {
  const parts = versionModule.APP_VERSION.split(".").map(Number);
  parts[2] += 1;
  return parts.join(".");
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("Capacitor origin: api.github.com is called first and shows the popup even though github.com would throw", async () => {
  const version = nextVersion();
  const { api, calls } = makeHarness({
    fetchImpl: async (url) => {
      if (url.indexOf("api.github.com") >= 0) {
        return { ok: true, status: 200, json: async () => releasePayload(version) };
      }
      throw new TypeError("Failed to fetch");
    }
  });
  const shown = [];
  await api.initializeNativeUpdates((payload) => shown.push(payload));
  await settle();

  assert.ok(calls[0].startsWith("https://api.github.com/"), "first request must be the CORS-safe API, got " + calls[0]);
  assert.ok(calls.every((url) => url.indexOf("github.com/consolationministry/lightbearer/releases/latest") < 0),
    "the throwing HTML release page must not be requested at all when the API answers");
  assert.equal(shown.length, 1, "the update popup callback must fire");
  assert.equal(shown[0].kind, "android");
  assert.equal(shown[0].version, version);
  assert.match(shown[0].apkUrl, /^https:\/\/github\.com\/consolationministry\/lightbearer\/releases\/download\/v/);
});

test("Capacitor origin: if the API also throws, the github.com redirect fallback is still attempted and can show the popup", async () => {
  const version = nextVersion();
  const { api, calls } = makeHarness({
    fetchImpl: async (url) => {
      if (url.indexOf("api.github.com") >= 0) throw new TypeError("Failed to fetch");
      return {
        ok: true,
        status: 200,
        url: "https://github.com/consolationministry/lightbearer/releases/tag/v" + version
      };
    }
  });
  const shown = [];
  await api.initializeNativeUpdates((payload) => shown.push(payload));
  await settle();

  assert.ok(calls[0].startsWith("https://api.github.com/"));
  assert.ok(calls.some((url) => url.endsWith("/releases/latest")), "fallback page fetch attempted");
  assert.equal(shown.length, 1);
  assert.equal(shown[0].version, version);
});

test("both sources failing never throws and never shows a stale popup", async () => {
  const { api, calls } = makeHarness({
    fetchImpl: async () => { throw new TypeError("Failed to fetch"); }
  });
  const shown = [];
  await api.initializeNativeUpdates((payload) => shown.push(payload));
  await settle();

  assert.equal(shown.length, 0);
  assert.equal(calls.length, 2, "one API attempt plus one redirect attempt, got " + calls.join(", "));
});

test("an API 403/429 backs off instead of hammering, and still never stalls the check", async () => {
  const { api, timers } = makeHarness({
    fetchImpl: async (url) => {
      if (url.indexOf("api.github.com") >= 0) return { ok: false, status: 403 };
      throw new TypeError("Failed to fetch");
    }
  });
  const shown = [];
  await api.initializeNativeUpdates((payload) => shown.push(payload));
  await settle();

  assert.equal(shown.length, 0);
  assert.ok(timers.some((timer) => timer.ms === 45000), "a 45s retry must be scheduled on 403");
});

test("applyNativeUpdate downloads from the API-provided apk url and opens the installer", async () => {
  const version = nextVersion();
  const opened = [];
  const { api } = makeHarness({
    fetchImpl: async (url) => {
      if (url.indexOf("api.github.com") >= 0) return { ok: true, status: 200, json: async () => releasePayload(version) };
      throw new TypeError("Failed to fetch");
    }
  });
  await api.initializeNativeUpdates(() => {});
  await settle();
  const result = await api.applyNativeUpdate((label) => opened.push(label));
  assert.equal(result.installerOpened, true);
  assert.ok(opened.some((label) => /Opening Android/.test(label)));
});
