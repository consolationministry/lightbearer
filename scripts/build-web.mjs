import { cp, copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = path.join(root, "dist");

// `npm test` runs three site tests that each build the web bundle, so several
// copies used to write dist at the same time and raced each other (EEXIST on a
// shared mkdir, then ENOENT on chmod of a file another copy was rewriting).
// That flaked the release job's tests. Serialise whole runs on a lock dir.
const lockDir = path.join(root, ".build-web.lock");
async function acquireBuildLock() {
  const startedAt = Date.now();
  for (;;) {
    try {
      await mkdir(lockDir);
      return;
    } catch (error) {
      if (!error || error.code !== "EEXIST") throw error;
      if (Date.now() - startedAt > 120000) {
        rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}
await acquireBuildLock();
process.on("exit", function releaseBuildLock() {
  try { rmSync(lockDir, { recursive: true, force: true }); } catch (_) {}
});
const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const versionSource = await readFile(path.join(root, "js/version.js"), "utf8");
const workerTemplate = await readFile(path.join(root, "public/service-worker.js"), "utf8");
const appVersion = versionSource.match(/APP_VERSION\s*=\s*"([^"]+)"/)?.[1];
if (appVersion !== packageJson.version) {
  throw new Error(`package.json version (${packageJson.version}) and js/version.js (${appVersion || "missing"}) must match.`);
}

await mkdir(path.join(dist, "assets"), { recursive: true });
await copyFile(path.join(root, "assets/church-logo-placeholder.png"), path.join(dist, "assets/church-logo-placeholder.png"));
await copyFile(path.join(root, "assets/church-logo-placeholder.png"), path.join(dist, "assets/church-logo-placeholder.png"));
await copyFile(path.join(root, "assets/demo-church-mark.png"), path.join(dist, "assets/demo-church-mark.png"));
await cp(path.join(root, "assets/church"), path.join(dist, "assets/church"), { recursive: true });

// GitHub Pages must include the separate static admin app and the source modules it imports.
await cp(path.join(root, "admin"), path.join(dist, "admin"), { recursive: true });
for (const [directory, filenames] of [
  ["admin/js", ["cms-settings.js", "social-videos-admin.js"]],
  ["js", ["hymnal-selection.js", "programme-interactions.js", "programme-feed-utils.js", "local-store.js", "cloudinary-live-audio.js", "live-audio-recording.js", "live-audio-realtime.js", "live-audio-webrtc.js", "library-data.js", "updates.js", "version.js", "native-updates.js", "admin-updates.js", "social-videos.js", "videos-page.js", "audio-library.js"]],
  ["data", ["uploaded-hymns.js", "uploaded-yoruba-hymns.js", "nigeria-locations.json"]]
]) {
  await mkdir(path.join(dist, directory), { recursive: true });
  await Promise.all(filenames.map(filename =>
    copyFile(path.join(root, directory, filename), path.join(dist, directory, filename))
  ));
}
await copyFile(path.join(root, "manifest.webmanifest"), path.join(dist, "manifest.webmanifest"));
const sourceWorker = await readFile(path.join(root, "service-worker.js"), "utf8");
if (!sourceWorker.includes(`cns-lightbearer-${packageJson.version}`)) {
  throw new Error(`service-worker.js cache version must match package.json (${packageJson.version}).`);
}

async function collectFiles(directory, relative = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const childRelative = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectFiles(path.join(directory, entry.name), childRelative));
    } else if (entry.name !== "service-worker.js" && !entry.name.endsWith(".map")) {
      files.push("./" + childRelative);
    }
  }
  return files;
}

const precacheUrls = await collectFiles(dist);
const worker = workerTemplate
  .replace("__CACHE_NAME__", `cns-lightbearer-${packageJson.version}`)
  .replace("__PRECACHE_URLS__", JSON.stringify(precacheUrls));
await writeFile(path.join(dist, "service-worker.js"), worker);

console.log(`Prepared ${precacheUrls.length} offline app files for version ${packageJson.version}.`);
