import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ANDROID_APK_ASSET, ANDROID_LATEST_APK_URL, APP_VERSION, buildAndroidApkUrlFromTag, getAndroidApkRelease, isNewerVersion, parseLatestReleaseRedirectUrl } from "../js/version.js";

const PACKAGE_VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

function nextPatchVersion(version) {
  const parts = version.split(".").map(Number);
  parts[2] += 1;
  return parts.join(".");
}

test("Android update checks compare semantic version components", () => {
  assert.equal(APP_VERSION, PACKAGE_VERSION);
  assert.equal(isNewerVersion("v1.1.1", "1.0.9"), true);
  assert.equal(isNewerVersion("v1.0.10", "1.0.9"), true);
  assert.equal(isNewerVersion("v1.0.0", "1.0.0"), false);
  assert.equal(isNewerVersion("v1.0.0", "1.1.4"), false);
  assert.equal(isNewerVersion("latest", "1.0.0"), false);
});

test("Android updater accepts only a newer signed APK from this GitHub release", () => {
  const nextVersion = nextPatchVersion(APP_VERSION);
  const release = {
    tag_name: "v" + nextVersion,
    html_url: "https://github.com/consolationministry/lightbearer/releases/tag/v" + nextVersion,
    assets: [{
      name: ANDROID_APK_ASSET,
      browser_download_url: "https://github.com/consolationministry/lightbearer/releases/download/v" + nextVersion + "/cns-lightbearer-android.apk"
    }]
  };
  assert.deepEqual(getAndroidApkRelease(release, APP_VERSION), {
    version: nextVersion,
    apkUrl: release.assets[0].browser_download_url,
    releaseUrl: release.html_url
  });
  assert.equal(getAndroidApkRelease({ ...release, tag_name: "v" + APP_VERSION }, APP_VERSION), null);
  assert.equal(getAndroidApkRelease(release, nextPatchVersion(nextVersion)), null);
  assert.equal(getAndroidApkRelease({ ...release, draft: true }, APP_VERSION), null);
  assert.equal(getAndroidApkRelease({ ...release, prerelease: true }, APP_VERSION), null);
  assert.equal(getAndroidApkRelease({ ...release, assets: [{ ...release.assets[0], browser_download_url: "https://attacker.example/update.apk" }] }, APP_VERSION), null);
});

test("release-list payload and member/admin asset names map to apkUrl and releaseUrl", () => {
  // Mirrors the actual GitHub releases list response for v1.17.7.
  const releases = [
    {
      tag_name: "v1.17.7",
      html_url: "https://github.com/consolationministry/lightbearer/releases/tag/v1.17.7",
      draft: false,
      prerelease: false,
      assets: [
        { name: "cns-lightbearer-admin.apk", browser_download_url: "https://github.com/consolationministry/lightbearer/releases/download/v1.17.7/cns-lightbearer-admin.apk" },
        { name: "cns-lightbearer-android.apk", browser_download_url: "https://github.com/consolationministry/lightbearer/releases/download/v1.17.7/cns-lightbearer-android.apk" }
      ]
    },
    {
      tag_name: "v1.17.6",
      html_url: "https://github.com/consolationministry/lightbearer/releases/tag/v1.17.6",
      draft: false,
      prerelease: false,
      assets: [
        { name: "cns-lightbearer-admin.apk", browser_download_url: "https://github.com/consolationministry/lightbearer/releases/download/v1.17.6/cns-lightbearer-admin.apk" },
        { name: "cns-lightbearer-android.apk", browser_download_url: "https://github.com/consolationministry/lightbearer/releases/download/v1.17.6/cns-lightbearer-android.apk" }
      ]
    }
  ];
  const member = getAndroidApkRelease(releases, "1.17.6", ANDROID_APK_ASSET);
  assert.deepEqual(member, {
    version: "1.17.7",
    apkUrl: "https://github.com/consolationministry/lightbearer/releases/download/v1.17.7/cns-lightbearer-android.apk",
    releaseUrl: "https://github.com/consolationministry/lightbearer/releases/tag/v1.17.7"
  });
  const admin = getAndroidApkRelease(releases, "1.17.6", "cns-lightbearer-admin.apk");
  assert.equal(admin.apkUrl, "https://github.com/consolationministry/lightbearer/releases/download/v1.17.7/cns-lightbearer-admin.apk");
  assert.equal(admin.version, "1.17.7");
  assert.equal(getAndroidApkRelease(releases, "1.17.7"), null);
  assert.equal(getAndroidApkRelease([], "1.17.6"), null);
  assert.equal(getAndroidApkRelease(null, "1.17.6"), null);
  assert.equal(getAndroidApkRelease([{ tag_name: "v9.9.9", draft: true, assets: releases[0].assets }], "1.17.6"), null);
  assert.equal(getAndroidApkRelease([{ tag_name: "v9.9.9", assets: [{ name: "other.apk", browser_download_url: "https://github.com/consolationministry/lightbearer/releases/download/v9.9.9/other.apk" }] }], "1.17.6"), null);
});

test("regressions: latest-release redirect builds a real member and admin APK URL", () => {
  assert.equal(ANDROID_LATEST_APK_URL, "https://github.com/consolationministry/lightbearer/releases/latest/download/cns-lightbearer-android.apk");
  assert.equal(parseLatestReleaseRedirectUrl("https://github.com/consolationministry/lightbearer/releases/tag/v1.17.11"), "v1.17.11");
  assert.equal(parseLatestReleaseRedirectUrl("https://github.com/consolationministry/lightbearer/releases/tag/v1.17.11?foo=1"), "v1.17.11");
  assert.equal(parseLatestReleaseRedirectUrl("https://github.com/consolationministry/lightbearer/releases"), null);
  assert.equal(parseLatestReleaseRedirectUrl(""), null);
  assert.equal(parseLatestReleaseRedirectUrl(undefined), null);
  assert.equal(buildAndroidApkUrlFromTag("v1.17.11"), "https://github.com/consolationministry/lightbearer/releases/download/v1.17.11/cns-lightbearer-android.apk");
  assert.equal(buildAndroidApkUrlFromTag("v1.17.11", "cns-lightbearer-admin.apk"), "https://github.com/consolationministry/lightbearer/releases/download/v1.17.11/cns-lightbearer-admin.apk");
  // A missing or malformed tag or asset name must never produce a URL the downloader rejects.
  assert.equal(buildAndroidApkUrlFromTag(""), null);
  assert.equal(buildAndroidApkUrlFromTag(undefined), null);
  assert.equal(buildAndroidApkUrlFromTag("1.17.11"), null);
  assert.equal(buildAndroidApkUrlFromTag("v1.17.11", ""), null);
  assert.equal(buildAndroidApkUrlFromTag("v1.17.11", "../evil.apk"), null);
  assert.equal(buildAndroidApkUrlFromTag("v1.17.11", "https://attacker.example/x.apk"), null);
});
