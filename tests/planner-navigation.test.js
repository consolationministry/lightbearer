import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const adminApp = readFileSync(new URL("../admin/js/admin-app.js", import.meta.url), "utf8");
const memberApp = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
const liveAudioViews = readFileSync(new URL("../js/live-audio-views.js", import.meta.url), "utf8");
const memberContent = readFileSync(new URL("../js/public-content.js", import.meta.url), "utf8");
const memberStyles = readFileSync(new URL("../css/style.css", import.meta.url), "utf8");

test("Service Planner and Upcoming Programmes have distinct navigation pages", () => {
  assert.match(adminApp, /\{ id: "services", label: "Service Planner"/);
  assert.match(adminApp, /\{ id: "programs", label: "Upcoming Programmes"/);
  assert.match(adminApp, /else if \(state\.activeView === "services"\) renderServiceWorkspace\(\);\s*else if \(state\.activeView === "programs"\) renderProgramWorkspace\(\);/);
  assert.match(adminApp, /make\("h1", "", "Service Planner"\)/);
  assert.match(adminApp, /make\("h1", "", "Upcoming Programmes"\)/);
  assert.match(adminApp, /\["Open Service Planner", "calendar", "navigate", "services"\]/);
  assert.match(adminApp, /\["Open Upcoming Programmes", "event", "navigate", "programs"\]/);
});

test("Upcoming Programmes renders the approved single-header list and full detail page", () => {
  assert.match(memberContent, /programmeSortTime/);
  assert.match(memberContent, /return programmeSortTime\(right\) - programmeSortTime\(left\)/);
  assert.match(memberApp, /function programmeCategory\(program\) \{/);
  assert.match(memberApp, /class="programme-chip is-category public-program-post-category"/);
  assert.match(memberApp, /data-action="open-programme"/);
  assert.match(memberApp, /const minister = repairMojibake\(String\(program\.minister \|\| ""\)\)\.trim\(\);/);
  assert.match(memberApp, /class="public-program-post-flyer"/);
  // list: one card shell, one meta row (status/category/date), one-line title + chevron
  assert.match(memberApp, /return '<article class="public-program-post programme-card">'/);
  assert.match(memberApp, /'<div class="programme-meta-row">' \+ statusChip \+ categoryMarkup \+ metaDate/);
  assert.match(memberApp, /class="programme-title-line programme-title-text"/);
  // detail: same page, a back button (not a header), facts, description, then the votes
  assert.match(memberApp, /class="programme-back-row"><button class="reader-back public-program-back programme-back"/);
  assert.match(memberApp, /'<div class="programme-detail-body">' \+ facts \+ descriptionMarkup \+ renderProgrammeInteractions\(program\)/);
  assert.match(memberApp, /class="programme-desc public-program-post-description/);
  // exactly one header: the page heading only, never an in-card / in-page second header
  assert.match(memberApp, /'<div class="programme-page-head"><h1>Upcoming <em>Programmes<\/em><\/h1><\/div>'/);
  assert.doesNotMatch(memberApp, /public-program-post-header/);
  assert.doesNotMatch(memberApp, /Church programme|public-program-post-kicker/);
  assert.doesNotMatch(memberApp, /pageHeading\("Upcoming Programmes"\)/);
  assert.match(memberStyles, /body\.programmes-mode \.programme-page-head h1 \{/);
  assert.match(memberStyles, /body\.programmes-mode \.public-program-list \{\n  display: grid;\n  width: 100%;\n  max-width: none;/);
  assert.match(memberStyles, /\.public-program-post-flyer\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*object-fit:\s*cover;/);
});

test("service plan cards dispatch navigation to their matching detail and back actions", () => {
  assert.match(memberApp, /data-action="open-service-plan" data-plan-id=/);
  assert.match(memberApp, /else if \(action === "open-service-plan"\) openServicePlan\(target\.dataset\.planId\);/);
  assert.match(memberApp, /function openServicePlan\(planId\) \{[\s\S]*?state\.serviceSelectedId = String\(planId\);[\s\S]*?render\(\);/);
  assert.match(memberApp, /else if \(action === "close-service-plan"\) closeServicePlan\(\);/);
  assert.match(memberApp, /function renderServicePlanDetail\(plan\)/);
});

test("programme posts keep admin-configured anonymous attendance votes and remove comments", () => {
  assert.match(memberApp, /renderProgrammeInteractions\(program\)/);
  assert.match(memberApp, /data-action="cast-programme-vote"/);
  assert.match(memberApp, /program\.response_question/);
  assert.match(memberApp, /program\.yes_label/);
  assert.match(memberApp, /program\.no_label/);
  assert.match(memberApp, /Voting is temporarily unavailable/);
  assert.doesNotMatch(memberApp, /data-programme-comment-form|programme-comments|submitPublicProgrammeComment|postProgrammeComment|Comment #|Comments are public and posted without a name or account/);
  assert.doesNotMatch(memberApp, /data-action="toggle-programme-like"/);
  assert.match(memberStyles, /\.programme-vote-button/);
  assert.doesNotMatch(memberStyles, /\.programme-comment/);
});
