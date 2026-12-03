import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as versionModule from "../js/version.js";

// The admin app runs from the Capacitor origin https://localhost. From there a
// fetch to a github.com HTML page throws a CORS TypeError while api.github.com
// answers, so the release lookup must try the API first and only fall back to
// the /releases/latest redirect. These tests load the real admin updater and
// drive it with a fetch that behaves like the Capacitor origin, plus stubbed
// Capacitor plugins for the transfer and installer steps.

const SOURCE = readFileSync(new URL("../js/admin-updates.js", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => !line.startsWith("import "))
  .join("\n")
  .replace(/^export (const|async function|function) /gm, "$1 ");

const EXPORTS = ";({ ADMIN_APK_ASSET, ADMIN_REPO, MIN_SELF_UPDATE_VERSION, adminVersionCode, pickAdminRelease, " +
  "fetchAdminReleaseFeed, classifyDownloadError, classifyInstallError, validateDownloadedApk, " +
  "getAdminUpdateState, checkAdminUpdate, startAdminUpdate, retryAdminUpdate, cancelAdminUpdate, " +
  "dismissAdminUpdate })";

const MEMBER_ASSET = versionModule.ANDROID_APK_ASSET;
const CACHE_URI = "file:///data/user/0/com.lightbearer.admin/cache/lightbearer-admin.apk";

function makeHarness(options = {}) {
  const calls = [];
  const opened = [];
  const deleted = [];
  const downloads = [];
  const store = new Map();
  let statSize = options.fileSize == null ? 4 * 1024 * 1024 : options.fileSize;
  const fetchImpl = options.fetchImpl || (async () => { throw new TypeError("Failed to fetch"); });
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key)
  };
  // The updater reads native plugins from the Capacitor bridge at call time
  // (globalThis.Capacitor.Plugins), exactly like the real WebView. A bare
  // `App`/`Filesystem`/... global is not enough and is what broke v1.17.49.
  const bridgePlugins = {
    App: {
      getInfo: async () => ({
        version: options.installedVersion || versionModule.APP_VERSION,
        build: options.installedBuild
      }),
      addListener: async () => ({ remove: async () => {} })
    },
    FileTransfer: {
      addListener: async () => ({ remove: async () => {} }),
      downloadFile: (input) => {
        downloads.push(input);
        if (options.downloadFile) return options.downloadFile(input);
        return Promise.resolve();
      }
    },
    Filesystem: {
      getUri: async () => ({ uri: CACHE_URI }),
      stat: async () => ({ size: statSize }),
      deleteFile: async (input) => { deleted.push(input.path); }
    },
    FileOpener: {
      openFile: async (input) => {
        opened.push(input);
        if (options.openFile) await options.openFile(input);
      }
    }
  };
  if (options.removePlugin) delete bridgePlugins[options.removePlugin];
  const bridge = {
    Plugins: bridgePlugins,
    isNativePlatform: () => options.native !== false,
    getPlatform: () => "android"
  };
  const context = {
    console,
    fetch: (url, init) => {
      calls.push(String(url));
      return fetchImpl(String(url), init);
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    localStorage,
    Capacitor: bridge,
    window: {
      Capacitor: bridge,
      addEventListener: () => {},
      setTimeout
    },
    navigator: { onLine: true },
    Directory: { Cache: "CACHE" },
    APP_VERSION: versionModule.APP_VERSION,
    ANDROID_RELEASES_API: versionModule.ANDROID_RELEASES_API
  };
  const api = vm.runInNewContext(SOURCE + EXPORTS, context, { filename: "admin-updates.vm.js" });
  return {
    api,
    calls,
    opened,
    deleted,
    downloads,
    setStatSize: (size) => { statSize = size; }
  };
}

function tagFor(version) {
  return "v" + version;
}

function releasePayload(version, assets, extra = {}) {
  return Object.assign({
    tag_name: tagFor(version),
    name: tagFor(version),
    draft: false,
    prerelease: false,
    published_at: "2026-12-01T10:00:00Z",
    html_url: "https://github.com/consolationministry/lightbearer/releases/tag/" + tagFor(version),
    assets
  }, extra);
}

function apkAsset(name, version, size) {
  return {
    name,
    size: size == null ? 4 * 1024 * 1024 : size,
    browser_download_url: "https://github.com/consolationministry/lightbearer/releases/download/" +
      tagFor(version) + "/" + name
  };
}

function nextVersion() {
  const parts = versionModule.APP_VERSION.split(".").map(Number);
  parts[2] += 1;
  return parts.join(".");
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

test("Capacitor origin: api.github.com is called first and the admin APK is offered", async () => {
  const version = nextVersion();
  const { api, calls } = makeHarness({
    fetchImpl: async (url) => {
      if (url.indexOf("api.github.com") >= 0) {
        return {
          ok: true,
          status: 200,
          json: async () => [releasePayload(version, [apkAsset(MEMBER_ASSET, version), apkAsset("cns-lightbearer-admin.apk", version)])]
        };
      }
      throw new TypeError("Failed to fetch");
    }
  });

  await api.checkAdminUpdate({ manual: true });
  const state = api.getAdminUpdateState();

  assert.ok(calls[0].startsWith("https://api.github.com/"), "first request must be the CORS-safe API, got " + calls[0]);
  assert.ok(calls[0].indexOf("/repos/consolationministry/lightbearer/releases") >= 0, "release list for the real repo");
  assert.equal(state.status, "available");
  assert.equal(state.update.version, version);
  assert.equal(state.source, "api");
  assert.ok(state.update.apkUrl.endsWith("/" + tagFor(version) + "/cns-lightbearer-admin.apk"), state.update.apkUrl);
});

test("API blocked by CORS: the /releases/latest redirect fallback still yields only the admin APK", async () => {
  const version = nextVersion();
  const { api, calls } = makeHarness({
    fetchImpl: async (url) => {
      if (url.indexOf("api.github.com") >= 0) throw new TypeError("Failed to fetch");
      return {
        ok: true,
        status: 200,
        url: "https://github.com/consolationministry/lightbearer/releases/tag/" + tagFor(version)
      };
    }
  });

  await api.checkAdminUpdate({ manual: true });
  const state = api.getAdminUpdateState();

  assert.ok(calls[0].startsWith("https://api.github.com/"));
  assert.ok(calls.some((url) => url.endsWith("/releases/latest")), "fallback page requested");
  assert.equal(state.status, "available");
  assert.equal(state.source, "tag-page");
  assert.equal(state.update.version, version);
  assert.equal(
    state.update.apkUrl,
    "https://github.com/consolationministry/lightbearer/releases/download/" + tagFor(version) + "/cns-lightbearer-admin.apk"
  );
  assert.ok(state.update.apkUrl.indexOf(MEMBER_ASSET) < 0, "the member APK must never be the target");
});

test("both sources failing leaves the app quiet instead of showing a broken update", async () => {
  const { api } = makeHarness({});
  await api.checkAdminUpdate({ manual: true });
  const state = api.getAdminUpdateState();
  assert.equal(state.status, "error");
  assert.equal(state.update, null);
  assert.equal(state.error.code, "check-unreachable");
});

test("a release that only carries the member APK is not offered to the admin app", () => {
  const { api } = makeHarness({});
  const version = nextVersion();
  const picked = api.pickAdminRelease([releasePayload(version, [apkAsset(MEMBER_ASSET, version)])], {
    currentVersion: versionModule.APP_VERSION,
    currentVersionCode: api.adminVersionCode(versionModule.APP_VERSION)
  });
  assert.equal(picked, null);
});

test("the admin asset must live on its own tag and repo, otherwise it is rejected", () => {
  const { api } = makeHarness({});
  const version = nextVersion();
  const wrongTag = releasePayload(version, [{
    name: "cns-lightbearer-admin.apk",
    browser_download_url: "https://github.com/consolationministry/lightbearer/releases/download/v0.0.1/cns-lightbearer-admin.apk"
  }]);
  const wrongRepo = releasePayload(version, [{
    name: "cns-lightbearer-admin.apk",
    browser_download_url: "https://github.com/someone/else/releases/download/" + tagFor(version) + "/cns-lightbearer-admin.apk"
  }]);
  const options = {
    currentVersion: versionModule.APP_VERSION,
    currentVersionCode: api.adminVersionCode(versionModule.APP_VERSION)
  };
  assert.equal(api.pickAdminRelease([wrongTag], options), null);
  assert.equal(api.pickAdminRelease([wrongRepo], options), null);
});

test("version codes order 1.17.9 below 1.17.10 and newer wins over a list ordered by publish time", () => {
  const { api } = makeHarness({});
  const options = {
    currentVersion: "1.17.9",
    currentVersionCode: api.adminVersionCode("1.17.9")
  };
  assert.equal(api.adminVersionCode("1.17.9"), 1017009);
  assert.equal(api.adminVersionCode("1.17.10"), 1017010);
  assert.ok(api.adminVersionCode("1.17.10") > api.adminVersionCode("1.17.9"));

  const picked = api.pickAdminRelease([
    releasePayload("1.17.9", [apkAsset("cns-lightbearer-admin.apk", "1.17.9")], { published_at: "2026-11-30T00:00:00Z" }),
    releasePayload("1.17.10", [apkAsset("cns-lightbearer-admin.apk", "1.17.10")], { published_at: "2026-11-01T00:00:00Z" })
  ], options);
  assert.equal(picked.version, "1.17.10", "the higher version code wins even if it was published earlier");
});

test("an older or equal release is never offered as an update", () => {
  const { api } = makeHarness({});
  const current = "1.17.46";
  const options = { currentVersion: current, currentVersionCode: api.adminVersionCode(current) };
  assert.equal(api.pickAdminRelease([releasePayload("1.17.46", [apkAsset("cns-lightbearer-admin.apk", "1.17.46")])], options), null);
  assert.equal(api.pickAdminRelease([releasePayload("1.16.99", [apkAsset("cns-lightbearer-admin.apk", "1.16.99")])], options), null);
});

test("draft, prerelease and unparseable tags are ignored", () => {
  const { api } = makeHarness({});
  const options = {
    currentVersion: versionModule.APP_VERSION,
    currentVersionCode: api.adminVersionCode(versionModule.APP_VERSION)
  };
  const asset = apkAsset("cns-lightbearer-admin.apk", "1.17.99");
  assert.equal(api.pickAdminRelease([releasePayload("1.17.99", [asset], { draft: true })], options), null);
  assert.equal(api.pickAdminRelease([releasePayload("1.17.99", [asset], { prerelease: true })], options), null);
  assert.equal(api.pickAdminRelease([releasePayload("nightly", [asset])], options), null);
});

test("a build below the minimum supported version is told to install manually and makes no network call", async () => {
  // Fixed below the minimum on purpose: deriving it from APP_VERSION breaks
  // once the release workflow bumps the app, because the minimum lags a patch.
  const oldVersion = "1.16.0";
  const { api, calls } = makeHarness({ installedVersion: oldVersion });

  await api.checkAdminUpdate({ manual: true });
  const state = api.getAdminUpdateState();

  assert.equal(calls.length, 0, "no release lookup from an unsupported build");
  assert.equal(state.status, "manual-required");
  assert.equal(state.source, "version-gate");
  assert.equal(state.error.code, "build-too-old");
  assert.match(state.error.hint, /cns-lightbearer-admin\.apk/);
});

test("a partial download is rejected, the file is deleted and the installer never opens", async () => {
  const version = nextVersion();
  const { api, deleted, opened, setStatSize } = makeHarness({
    fetchImpl: async (url) => ({
      ok: true,
      status: 200,
      json: async () => [releasePayload(version, [apkAsset("cns-lightbearer-admin.apk", version, 4 * 1024 * 1024)])]
    })
  });
  await api.checkAdminUpdate({ manual: true });
  setStatSize(3 * 1024 * 1024);
  await api.startAdminUpdate();

  const state = api.getAdminUpdateState();
  assert.equal(state.status, "error");
  assert.equal(state.error.code, "download-partial");
  assert.equal(state.error.retryable, true);
  assert.equal(opened.length, 0, "a truncated APK must never reach the installer");
  assert.ok(deleted.length >= 1, "the partial file is removed");
});

test("a download that errors leaves a retryable state and no installer", async () => {
  const version = nextVersion();
  const { api, opened } = makeHarness({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => [releasePayload(version, [apkAsset("cns-lightbearer-admin.apk", version)])]
    }),
    downloadFile: async () => { throw Object.assign(new Error("network timeout"), { httpStatus: 0 }); }
  });
  await api.checkAdminUpdate({ manual: true });
  await api.startAdminUpdate();

  const state = api.getAdminUpdateState();
  assert.equal(state.status, "error");
  assert.equal(state.error.code, "download-offline");
  assert.equal(state.error.retryable, true);
  assert.equal(opened.length, 0);
});

test("a complete download opens the package installer once with the APK mime type", async () => {
  const version = nextVersion();
  const { api, opened, downloads } = makeHarness({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => [releasePayload(version, [apkAsset("cns-lightbearer-admin.apk", version)])]
    })
  });
  await api.checkAdminUpdate({ manual: true });
  await api.startAdminUpdate();

  const state = api.getAdminUpdateState();
  assert.equal(state.status, "installer-open");
  assert.equal(opened.length, 1);
  assert.equal(opened[0].path, CACHE_URI);
  assert.equal(opened[0].mimeType, "application/vnd.android.package-archive");
  assert.ok(downloads[0].url.endsWith("/cns-lightbearer-admin.apk"));
});

test("installer permission denied is reported with the unknown-sources hint and retry reopens without downloading again", async () => {
  const version = nextVersion();
  let attempt = 0;
  const { api, opened, downloads } = makeHarness({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => [releasePayload(version, [apkAsset("cns-lightbearer-admin.apk", version)])]
    }),
    openFile: async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("Permission denied: REQUEST_INSTALL_PACKAGES not allowed");
    }
  });
  await api.checkAdminUpdate({ manual: true });
  await api.startAdminUpdate();

  let state = api.getAdminUpdateState();
  assert.equal(state.status, "installer-blocked");
  assert.equal(state.error.code, "installer-blocked");
  assert.match(state.error.hint, /Install unknown apps/);

  await api.retryAdminUpdate();
  state = api.getAdminUpdateState();
  assert.equal(state.status, "installer-open");
  assert.equal(opened.length, 2);
  assert.equal(downloads.length, 1, "retrying the installer must reuse the verified file");
});

test("cancelling mid download aborts the attempt, deletes the file and never opens the installer", async () => {
  const version = nextVersion();
  let finishDownload;
  const { api, opened, deleted } = makeHarness({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => [releasePayload(version, [apkAsset("cns-lightbearer-admin.apk", version)])]
    }),
    downloadFile: () => new Promise((resolve) => { finishDownload = resolve; })
  });
  await api.checkAdminUpdate({ manual: true });
  const running = api.startAdminUpdate();
  await settle();
  assert.equal(api.getAdminUpdateState().status, "downloading");

  api.cancelAdminUpdate();
  assert.equal(api.getAdminUpdateState().status, "cancelled");
  finishDownload();
  await running;

  const state = api.getAdminUpdateState();
  assert.equal(state.status, "cancelled", "a late resolve after cancel must not install");
  assert.equal(opened.length, 0);
  assert.ok(deleted.length >= 1, "the cancelled partial file is deleted");
});

test("cancelling is only possible while a transfer is running", async () => {
  const version = nextVersion();
  const { api } = makeHarness({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => [releasePayload(version, [apkAsset("cns-lightbearer-admin.apk", version)])]
    })
  });
  await api.checkAdminUpdate({ manual: true });
  api.cancelAdminUpdate();
  assert.equal(api.getAdminUpdateState().status, "available", "an idle updater ignores cancel");
});

test("on the web build nothing is installed, the person is told to use the Android app", async () => {
  const version = nextVersion();
  const { api, opened, downloads } = makeHarness({
    native: false,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => [releasePayload(version, [apkAsset("cns-lightbearer-admin.apk", version)])]
    })
  });
  const booted = await api.checkAdminUpdate({ manual: true });
  assert.equal(booted.status, "available");
  await api.startAdminUpdate();
  assert.equal(api.getAdminUpdateState().error.code, "native-only");
  assert.equal(downloads.length, 0);
  assert.equal(opened.length, 0);
});

test("the admin app ships the updater, its styles and the installer permissions, and the member app is untouched", async () => {
  const { readFile } = await import("node:fs/promises");
  const root = new URL("../", import.meta.url);
  const prepare = await readFile(new URL("scripts/prepare-android.mjs", root), "utf8");
  const indexHtml = await readFile(new URL("admin/index.html", root), "utf8");
  const buildWeb = await readFile(new URL("scripts/build-web.mjs", root), "utf8");
  const adminApp = await readFile(new URL("admin/js/admin-app.js", root), "utf8");
  const memberUpdater = await readFile(new URL("js/native-updates.js", root), "utf8");
  const adminUpdater = readFileSync(new URL("../js/admin-updates.js", import.meta.url), "utf8");

  assert.match(prepare, /REQUEST_INSTALL_PACKAGES/, "install permission requested");
  assert.match(prepare, /androidx\.core\.content\.FileProvider/, "the file provider the firmware needs is declared");
  assert.match(prepare, /android:resource="@xml\/file_paths"/);
  assert.match(prepare, /file_paths\.xml/);
  assert.match(indexHtml, /admin-updates\.css/, "admin page loads the updater styles");
  assert.match(buildWeb, /admin-updates\.js/, "the admin web bundle ships the updater module");
  assert.match(adminApp, /initializeAdminUpdates/);
  assert.match(adminApp, /renderAdminUpdatesSettings/);
  assert.ok(adminUpdater.indexOf(MEMBER_ASSET) < 0, "the admin updater never names the member APK");
  assert.match(memberUpdater, /ANDROID_APK_ASSET as MEMBER_APK_ASSET/, "the member updater keeps its own asset");
  assert.match(memberUpdater, /: MEMBER_APK_ASSET;/, "the member app still resolves to its own APK");
  assert.match(memberUpdater, /window\.__LIGHTBEARER_ADMIN__/, "the shared updater only swaps the asset for the admin build");
});

// Regression: v1.17.49 shipped js/admin-updates.js with bare
// `import { App } from "@capacitor/app"` (and three more) at the top. The admin
// workspace is plain ES modules served from https://localhost inside the
// Capacitor WebView: there is no bundler step for it and no import map on either
// the APK or GitHub Pages, so the module graph failed to resolve and
// admin/js/admin-app.js never executed. The app stayed on the boot screen
// "Loading admin workspace…" forever. Native plugins must be read from the
// Capacitor bridge at call time, and nothing may import a bare specifier.
test("the admin app boots in the WebView: the updater imports only relative modules and reaches native plugins through the bridge", async () => {
  const source = readFileSync(new URL("../js/admin-updates.js", import.meta.url), "utf8");
  const specifiers = Array.from(source.matchAll(/^\s*import\s+[^;]*?from\s+"([^"]+)"/gms)).map((m) => m[1]);
  assert.ok(specifiers.length > 0, "the updater imports its version module");
  const bare = specifiers.filter((s) => !s.startsWith("./") && !s.startsWith("../") && !s.startsWith("/"));
  assert.deepEqual(bare, [], "no bare specifiers: the admin page has no bundler and no import map");

  // Resolve every specifier the way the WebView does: relative to this file.
  const { access } = await import("node:fs/promises");
  for (const specifier of specifiers) {
    await access(new URL(specifier, new URL("../js/admin-updates.js", import.meta.url)));
  }

  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/@capacitor\/|@capawesome-team\//.test(code), "no @capacitor or @capawesome-team package references in code");
  assert.match(code, /globalThis\.Capacitor/, "the bridge is the only way plugins are read");
  assert.match(code, /function fileOpenerPlugin\(\)/);

  // And the real module must evaluate with no bundler and no Capacitor present,
  // exactly like a cold start of the admin WebView before initializeAdminUpdates.
  const module = await import("../js/admin-updates.js");
  assert.equal(typeof module.initializeAdminUpdates, "function");
  assert.equal(module.ADMIN_APK_ASSET, "cns-lightbearer-admin.apk");
  assert.equal(module.getAdminUpdateState().status, "idle");
});
