import assert from "node:assert/strict";
import { test } from "node:test";
import { renderAudioLibrarySection, renderEmbeddedTracks, renderTrackRow, trackMatchesQuery, trackMatchesFilter, renderEmbeddedFilterTabs, cleanTracks, renderSeraphPlayerPage } from "../js/audio-library.js";
import { renderAudioLibraryPage, renderLiveAudioPage } from "../js/live-audio-views.js";

const church = { id: "p1", status: "published", title: "Sunday Service", speaker: "Pastor A", onAir: false, liveSessionId: "", category: "Sunday Service", recordingUrl: "https://example.invalid/r.mp3", date: "2026-01-01" };
const data = { programs: [church], savedPrograms: [], comments: [], error: "", loading: false };

test("listen page shows church audio only; seraph lives on its own Audio Library page", () => {
  const html = renderLiveAudioPage(data, "", "");
  assert.ok(html.indexOf('data-testid="audio-program-p1"') >= 0, "church recording is on the Listen page");
  assert.doesNotMatch(html, /id="audio-library-root"/, "no seraph mount on the Listen page");
  // The page identifies itself as Listen, and the app's own bottom nav (not an
  // in-page duplicate nav) is what carries the Listen / Audio Library split.
  assert.match(html, /<small>Listen<\/small>/);
  assert.doesNotMatch(html, /audio-library-bottom-nav/, "no duplicate in-page nav on Listen");
  assert.match(html, /id="live-audio-search"/);
  assert.match(html, /id="live-audio-programme"/);
  const library = renderAudioLibraryPage("");
  assert.match(library, /data-testid="page-audio-library"/);
  assert.match(library, /id="audio-library-root" class="[^"]*" data-seraph-slot="grid"/);
  assert.match(library, /Audio courtesy of Seraph Media/);
  assert.doesNotMatch(library, /audio-program-p1/);
});

test("live and saved filter views never mount seraph", () => {
  assert.doesNotMatch(renderLiveAudioPage(data, "", "__live__"), /id="audio-library-root"/);
  assert.doesNotMatch(renderLiveAudioPage(data, "", "__saved__"), /id="audio-library-root"/);
});

test("embedded seraph rows match the church row style and keep embed-only credit", () => {
  const track = { slug: "seraph-hymn", title: "Holy Holy", artist: "Seraph Choir", type: "music", duration: "3:12", category: "Hymns", url: "https://www.seraphmedia.com.ng/tracks/seraph-hymn", embed_url: "https://www.seraphmedia.com.ng/embed/seraph-hymn" };
  const row = renderTrackRow(track);
  assert.match(row, /audio-library-row audio-library-row-seraph/);
  assert.match(row, /data-testid="audio-seraph-seraph-hymn"/);
  assert.match(row, /audio-library-row-play/);
  assert.match(row, /Seraph Media/);
  assert.match(row, /href="https:\/\/www\.seraphmedia\.com\.ng\/tracks\/seraph-hymn"/);
    // Play opens the dedicated player page; rows no longer carry a hidden iframe
  // (3,876 hidden frames starved the player iframe and it never loaded).
  assert.match(row, /data-audio-play="seraph-hymn"/);
  assert.doesNotMatch(row, /<iframe/);
  assert.doesNotMatch(row, /<audio|<source|<iframe[^>]*\ssrc=/);
  const html = renderEmbeddedTracks({ tracks: [track], query: "", loading: false, total: 1, loaded: 1 });
  assert.match(html, /Audio courtesy of/);
  assert.match(html, /seraphmedia\.com\.ng/);
  assert.doesNotMatch(html, /audio-hero|data-audio-search/);
  assert.match(html, /data-audio-filter=""/);
});

test("shared church search filters seraph tracks client-side", () => {
  const tracks = [
    { slug: "a", title: "Grace Upon Grace", artist: "Seraph Choir", embed_url: "https://www.seraphmedia.com.ng/embed/a" },
    { slug: "b", title: "Holy Anthem", artist: "Seraph Choir", embed_url: "https://www.seraphmedia.com.ng/embed/b" }
  ];
  assert.equal(trackMatchesQuery(tracks[0], "grace"), true);
  assert.equal(trackMatchesQuery(tracks[1], "grace"), false);
  assert.equal(trackMatchesQuery(tracks[0], ""), true);
  const html = renderEmbeddedTracks({ tracks, query: "grace", loading: false, total: 2, loaded: 2 });
  assert.match(html, /audio-seraph-a/);
  assert.doesNotMatch(html, /audio-seraph-b/);
  assert.match(renderEmbeddedTracks({ tracks, query: "zzz", loading: false, total: 2, loaded: 2 }), /No Seraph audio matches that search\./);
});

test("non-seraph-embed tracks are dropped and the section keeps one mount point", () => {
  const bad = { slug: "x", title: "Bad", embed_url: "https://example.invalid/raw.mp3" };
  assert.deepEqual(cleanTracks([bad]), []);
  assert.match(renderAudioLibrarySection("grace"), /id="audio-library-root" data-seraph-query="grace"/);
});

test("embedded filter tabs restore the All option and split music hymns messages", () => {
  const music = { slug: "m1", title: "Ere Emi", artist: "Tobi", type: "music", embed_url: "https://www.seraphmedia.com.ng/embed/m1" };
  const hymn = { slug: "h1", title: "Hymn 12 Great Is Thy Faithfulness", artist: "Seraph Choir", type: "music", category: "Hymns", embed_url: "https://www.seraphmedia.com.ng/embed/h1" };
  const message = { slug: "msg1", title: "Sunday Message", artist: "Pastor", type: "message", embed_url: "https://www.seraphmedia.com.ng/embed/msg1" };
  assert.equal(trackMatchesFilter(music, ""), true);
  assert.equal(trackMatchesFilter(music, "all"), true);
  assert.equal(trackMatchesFilter(music, "music"), true);
  assert.equal(trackMatchesFilter(hymn, "music"), true);
  assert.equal(trackMatchesFilter(hymn, "hymns"), true);
  assert.equal(trackMatchesFilter(music, "hymns"), false);
  assert.equal(trackMatchesFilter(message, "message"), true);
  assert.equal(trackMatchesFilter(music, "message"), false);
  const tabs = renderEmbeddedFilterTabs("", { all: 3, music: 2, hymns: 1, message: 1 });
  assert.match(tabs, /data-audio-filter=""/);
  assert.match(tabs, />All \(3\)</);
  assert.match(tabs, />Music \(2\)</);
  assert.match(tabs, />Hymns \(1\)</);
  assert.match(tabs, />Messages \(1\)</);
  const allHtml = renderEmbeddedTracks({ tracks: [music, hymn, message], query: "", filter: "", loading: false, total: 3, loaded: 3 });
  assert.match(allHtml, /audio-seraph-m1/);
  assert.match(allHtml, /audio-seraph-h1/);
  assert.match(allHtml, /audio-seraph-msg1/);
  const hymnHtml = renderEmbeddedTracks({ tracks: [music, hymn, message], query: "", filter: "hymns", loading: false, total: 3, loaded: 3 });
  assert.match(hymnHtml, /audio-seraph-h1/);
  assert.doesNotMatch(hymnHtml, /audio-seraph-m1/);
  assert.doesNotMatch(hymnHtml, /audio-seraph-msg1/);
});

test("dedicated seraph player page renders the selected track embed-only", () => {
  const track = { slug: "holy-holy", title: "Holy Holy", artist: "Seraph Choir", durr: "3:12", url: "https://www.seraphmedia.com.ng/tracks/holy-holy", embed_url: "https://www.seraphmedia.com.ng/embed/holy-holy" };
  const html = renderSeraphPlayerPage({ track, trackSlug: "holy-holy", loaded: 3874, total: 3874 });
  assert.match(html, /data-testid="seraph-player-page"/);
  assert.match(html, /data-seraph-embed="https:\/\/www\.seraphmedia\.com\.ng\/embed\/holy-holy"/);
  assert.match(html, /Holy Holy/);
  assert.match(html, /data-seraph-embed="https:\/\/www\.seraphmedia\.com\.ng\/embed\/holy-holy"/);
  assert.match(html, /Seraph Media/);
  assert.match(html, /data-action="back-to-live-audio"/);
  assert.doesNotMatch(html, /<audio/);
});

test("dedicated seraph player page shows proper states when track is missing", () => {
  const loading = renderSeraphPlayerPage({ track: null, trackSlug: "missing", loaded: 50, total: 3874 });
  assert.match(loading, /Loading the full Seraph catalog \(50 of 3874 loaded\)/);
  const gone = renderSeraphPlayerPage({ track: null, trackSlug: "missing", loaded: 3874, total: 3874 });
  assert.match(gone, /not in the loaded Seraph catalog yet/);
});
