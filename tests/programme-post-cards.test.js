import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const appSource = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
const styleSource = readFileSync(new URL("../css/style.css", import.meta.url), "utf8");

test("programme cards open a single-post detail view from the title", () => {
  assert.match(appSource, /data-action="open-programme"/);
  assert.match(appSource, /else if \(action === "open-programme"\) openProgrammePost/);
  assert.match(appSource, /data-action="close-programme"/);
  assert.match(appSource, /renderProgrammeCard\(selected, true\)/);
});

test("programme category is a clickable filter with hover and active states", () => {
  assert.match(appSource, /data-action="filter-programme-category"/);
  assert.match(appSource, /else if \(action === "filter-programme-category"\) showProgrammeCategory/);
  assert.match(styleSource, /body\.programmes-mode button\.programme-chip\.is-category:hover \{/);
  assert.match(styleSource, /\.public-program-post-category:hover \{/);
  assert.match(styleSource, /\.public-program-post-title-button:hover \{/);
});

test("a list card is one meta row, a one-line title and the open chevron: no per-card church banner", () => {
  // Approved design: no avatar, no second header block and no church banner inside a card.
  assert.doesNotMatch(appSource, /public-program-post-avatar/);
  assert.doesNotMatch(appSource, /public-program-post-header/);
  const listCard = appSource.slice(
    appSource.indexOf('return \'<article class="public-program-post programme-card">\' +'),
    appSource.indexOf("// Detail page: one hero")
  );
  assert.match(listCard, /class="programme-meta-row"/);
  assert.match(listCard, /statusChip \+ categoryMarkup \+ metaDate/);
  assert.match(listCard, /class="programme-open-row" type="button" data-action="open-programme"/);
  assert.match(listCard, /class="programme-title-line programme-title-text"/);
  assert.match(listCard, /class="programme-open-cta"><span>Open<\/span>' \+ icon\("chevron"\)/);
  assert.doesNotMatch(listCard, /church-logo-placeholder/);
});

test("card status, category and date stay visible, and the title is clamped to one line", () => {
  assert.match(appSource, /function programmeStatusChip\(status\)/);
  assert.match(appSource, /class="programme-chip ' \+ tone \+ '">/);
  assert.match(styleSource, /body\.programmes-mode \.programme-chip\.is-live \{/);
  assert.match(styleSource, /body\.programmes-mode \.programme-chip\.is-past \{/);
  assert.match(styleSource, /body\.programmes-mode \.programme-meta-date \{/);
  assert.match(styleSource, /\.programme-title-line \{[^}]*white-space: nowrap;[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;/s);
  assert.match(appSource, /function fitProgrammeTitles\(root\)/);
});

test("the flyer is shown on the card only when one was uploaded", () => {
  assert.match(appSource, /const flyer = flyerSource\n\s+\? '<img class="public-program-post-flyer"/);
  assert.match(appSource, /\(flyer \? '<div class="programme-card-media">' \+ flyer \+ '<\/div>' : ""\)/);
  assert.match(styleSource, /body\.programmes-mode \.programme-card-media \.public-program-post-flyer \{[^}]*object-fit: cover;/s);
});

test("the detail page shows venue and ministers, then the description, then the votes", () => {
  assert.match(appSource, /factRow\("calendar", "Date"/);
  assert.match(appSource, /factRow\("pin", "Venue"/);
  assert.match(appSource, /factRow\("mic", "Ministers"/);
  assert.match(appSource, /'<div class="programme-detail-body">' \+ facts \+ descriptionMarkup \+ renderProgrammeInteractions\(program\)/);
  assert.match(styleSource, /body\.programmes-mode \.public-program-details\.programme-facts \{/);
  assert.match(styleSource, /body\.programmes-mode \.public-program-detail-row \{/);
});

test("both programme pages carry exactly one header: the app's church header", () => {
  // The pages are rendered inside the app shell, which holds the one brand header
  // (logo + church name). Neither page renders a header of its own.
  assert.match(appSource, /document\.body\.classList\.toggle\("programmes-mode", state\.view === "programs"\)/);
  const listPage = appSource.slice(
    appSource.indexOf("function renderPublicProgramsPage()"),
    appSource.indexOf("function renderPublicProgramsPage()") + 2600
  );
  assert.doesNotMatch(listPage, /<header/);
  assert.doesNotMatch(listPage, /class="programme-page-eyebrow/);
  assert.doesNotMatch(listPage, /church-logo/);
  assert.match(listPage, /class="programme-page-head"><h1>Upcoming <em>Programmes<\/em><\/h1><\/div>/);
  // No count intro, no breadcrumb above the list.
  assert.doesNotMatch(listPage, /programmes-count|count-pill|breadcrumb/i);
});

test("the detail page's back control is a button, not another header", () => {
  assert.match(appSource, /class="programme-back-row"/);
  assert.match(appSource, /<button class="reader-back public-program-back programme-back" type="button" data-action="close-programme">/);
  const detailSlice = appSource.slice(
    appSource.indexOf("// Detail page: one hero"),
    appSource.indexOf("function renderProgrammeCard") + 8000
  );
  assert.doesNotMatch(detailSlice, /<header/);
  assert.match(styleSource, /body\.programmes-mode \.programme-back-row \{/);
});

test("programme list renders the post cards, not the old schedule rows", () => {
  // renderPublicPrograms must build the card feed from the snake_case public rows.
  assert.match(appSource, /return '<div class="public-program-list">' \+ programs\.map\(function \(program\) \{/);
  assert.match(appSource, /return renderProgrammeCard\(program, false\);/);
  // The old Listen-style schedule rows read program.startDate, which public rows never have,
  // so every row lost its date and printed a lone bullet.
  assert.doesNotMatch(appSource, /service-schedule-day/);
  assert.doesNotMatch(appSource, /service-schedule-row/);
  assert.doesNotMatch(appSource, /program\.startDate/);
});

test("the programme pages use the hymn navy and gold shell, scoped to the programmes view", () => {
  assert.match(styleSource, /body\.programmes-mode \{/);
  assert.match(styleSource, /body\.programmes-mode \.brand-header \{/);
  assert.match(styleSource, /body\.programmes-mode \.public-program-list \{\n  display: grid;\n  width: 100%;/);
});

test("programme header date is a from-to range or a single date, in human form", () => {
  assert.match(appSource, /function programmeShortDate\(value\)/);
  assert.match(appSource, /const monthNames = \["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"\];/);
  assert.match(appSource, /return startLabel \+ " to " \+ endLabel;/);
  assert.match(appSource, /if \(!endLabel \|\| end === start\) return startLabel;/);
});
