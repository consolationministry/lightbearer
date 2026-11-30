import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { parseTracksEnvelope, cleanTracks } from "../js/audio-library.js";

const root = new URL("../", import.meta.url);

test("regression: api envelope total is preserved so paging continues past page 1", () => {
  const envelope = { data: [{ slug: "a", title: "A", embed_url: "https://www.seraphmedia.com.ng/embed/a" }], page: 1, limit: 50, total: 3874, next: "/api/v1/tracks?page=2&limit=50" };
  const parsed = parseTracksEnvelope(envelope);
  assert.equal(parsed.total, 3874, "total must come from the envelope, not the page length (50)");
  assert.equal(parsed.tracks.length, 1);
  assert.ok(Math.ceil(parsed.total / 50) > 1, "caller must fetch more than one page");
  assert.equal(cleanTracks(parsed.tracks).length, 1);
});

test("regression: list grid slot uses display:contents so cards flow 2/3/5", async () => {
  const css = await readFile(new URL("css/live-audio.css", root), "utf8");
  assert.match(css, /#audio-library-root\.audio-library-seraph-slot\s*\{\s*display:\s*contents/);
  assert.match(css, /#audio-library-root > \.audio-library-seraph\s*\{\s*display:\s*contents/);
  assert.match(css, /\.audio-library-list\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*repeat\(2/);
  assert.match(css, /@media \(min-width: 621px\) and \(max-width: 1023px\)[\s\S]*?\.audio-library-list\s*\{\s*grid-template-columns:\s*repeat\(3/);
  assert.match(css, /@media \(min-width: 1024px\)[\s\S]*?\.audio-library-list\s*\{\s*grid-template-columns:\s*repeat\(5/);
});

test("regression: slot markup keeps church-first order with seraph inside the list", async () => {
  const views = await readFile(new URL("js/live-audio-views.js", root), "utf8");
  const lib = await readFile(new URL("js/audio-library.js", root), "utf8");
  assert.match(views, /audio-library-seraph-slot/);
  assert.match(views, /seraphSlot \+ '<\/div>'/);
  assert.match(lib, /API catalog total/);
  assert.doesNotMatch(lib, /body\.data : body;\s*\n\s*writeCache/);
});
