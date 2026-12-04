import assert from "node:assert/strict";
import test from "node:test";
import {
  PRAYER_RANGE_PRESETS,
  buildPrayerExportTable,
  filterPrayerRows,
  prayerRowView,
  rangeDescription,
  resolveRange,
  summarizePrayerRequests
} from "../admin/js/prayer-request-model.js?v=1";
import {
  PRAYER_EXPORT_FORMATS,
  buildPrayerExport,
  prayerCsv,
  prayerDocx,
  prayerHtml,
  prayerJson,
  prayerOds,
  prayerText,
  prayerXlsx
} from "../admin/js/prayer-export.js?v=1";

const NOW = new Date(2026, 11, 3, 14, 4, 0); // Thu 3 Dec 2026, local time

const rows = [
  { id: "req-today", contact: "grace@example.test", request: "Healing for my mother", created_at: new Date(2026, 11, 3, 9, 15).toISOString() },
  { id: "req-week", contact: "+2348012345678", request: "Safe delivery\nand strength", created_at: new Date(2026, 11, 1, 18, 0).toISOString() },
  { id: "req-month", contact: "tunde@example.test", request: "Job interview on Friday", created_at: new Date(2026, 11, 2, 7, 30).toISOString() },
  { id: "req-year", contact: "08099887766", request: "Peace at home", created_at: new Date(2026, 1, 14, 12, 0).toISOString() },
  { id: "req-old", contact: "older@example.test", request: "Thanksgiving", created_at: new Date(2025, 5, 1, 8, 0).toISOString() }
];

const inRange = (preset, extra) => filterPrayerRows(rows, resolveRange(preset, { now: NOW, ...(extra || {}) }));

test("dashboard presets cover day, week, month and year", () => {
  assert.deepEqual(PRAYER_RANGE_PRESETS.map(entry => entry.id), ["all", "day", "week", "month", "year", "custom"]);
});

test("day, week, month and year filters pick the right submissions", () => {
  assert.deepEqual(inRange("day").map(row => row.id), ["req-today"]);
  assert.deepEqual(inRange("week").map(row => row.id), ["req-today", "req-week", "req-month"]);
  assert.deepEqual(inRange("month").map(row => row.id), ["req-today", "req-week", "req-month"]);
  assert.deepEqual(inRange("year").map(row => row.id), ["req-today", "req-week", "req-month", "req-year"]);
  assert.equal(inRange("all").length, 5);
});

test("custom dates include both ends and survive a reversed pair", () => {
  const custom = inRange("custom", { custom: { start: "2026-11-25", end: "2026-12-02" } });
  assert.deepEqual(custom.map(row => row.id), ["req-week", "req-month"]);
  const reversed = inRange("custom", { custom: { start: "2026-12-03", end: "2026-11-25" } });
  assert.equal(reversed.length, 3);
  assert.equal(resolveRange("custom", { now: NOW, custom: { start: "" } }).invalid, true);
});

test("counts summarise the whole set, not the current filter", () => {
  const counts = summarizePrayerRequests(rows, NOW);
  assert.deepEqual(counts, { total: 5, day: 1, week: 3, month: 3, year: 4 });
});

test("list row exposes name plus phone or email without inventing a name", () => {
  const email = prayerRowView(rows[0]);
  assert.equal(email.email, "grace@example.test");
  assert.equal(email.phone, "");
  assert.equal(email.name, "");
  const phone = prayerRowView(rows[1]);
  assert.equal(phone.phone, "+2348012345678");
  assert.equal(phone.email, "");
  const named = prayerRowView({ id: "x", name: "Sister Ada", contact: "ada@example.test", request: "Grace" });
  assert.equal(named.name, "Sister Ada");
  assert.equal(named.email, "ada@example.test");
});

test("export table starts with exactly SN, User ID and Prayer Request", () => {
  const table = buildPrayerExportTable(rows);
  assert.deepEqual(table.headers.slice(0, 3), ["SN", "User ID", "Prayer Request"]);
  assert.equal(table.rows[0][0], "1");
  assert.equal(table.rows[0][1], "req-today");
  assert.equal(table.rows[0][2], "Healing for my mother");
  assert.equal(table.count, 5);
  const headerSet = table.headers.slice(3);
  assert.ok(headerSet.includes("Email"));
  assert.ok(headerSet.includes("Phone"));
  assert.equal(headerSet.includes("Name"), false, "no name column when nothing submitted a name");
});

test("contact and date columns are optional and phones stay phone numbers", () => {
  const bare = buildPrayerExportTable(rows, { includeContact: false, includeDate: false });
  assert.deepEqual(bare.headers, ["SN", "User ID", "Prayer Request"]);
  assert.deepEqual(bare.rows[0], ["1", "req-today", "Healing for my mother"]);
  const withName = buildPrayerExportTable([{ id: "y", name: "Bro Tunde", contact: "08099887766", request: "Peace" }]);
  const phoneIndex = withName.headers.indexOf("Phone");
  assert.equal(withName.rows[0][phoneIndex], "08099887766");
});

test("formula injection is defused but phone numbers are untouched", () => {
  const table = buildPrayerExportTable([
    { id: "z", contact: "+2348012345678", request: "=HYPERLINK(\"http://evil\")" },
    { id: "w", contact: "y@example.test", request: "@SUM(1+1)" }
  ]);
  assert.equal(table.rows[0][2], "'=HYPERLINK(\"http://evil\")");
  assert.equal(table.rows[1][2], "'@SUM(1+1)");
  assert.equal(table.rows[0][table.headers.indexOf("Phone")], "+2348012345678");
});

test("at least eight distinct real export formats with matching extensions", () => {
  assert.ok(PRAYER_EXPORT_FORMATS.length >= 8, "expected 8 or more formats");
  const extensions = PRAYER_EXPORT_FORMATS.map(format => format.extension);
  assert.equal(new Set(extensions).size, extensions.length);
  for (const id of ["csv", "xlsx", "pdf", "docx", "ods", "html", "json", "txt"]) {
    assert.ok(extensions.includes(id), "missing " + id);
  }
});

test("CSV is quoted utf-8 and TXT is tab separated", () => {
  const table = buildPrayerExportTable(rows);
  const csv = prayerCsv(table);
  assert.ok(csv.startsWith("\uFEFF\"SN\",\"User ID\",\"Prayer Request\""));
  assert.ok(csv.includes("\"Safe delivery\nand strength\""));
  const txt = prayerText(table);
  assert.ok(txt.startsWith("SN\tUser ID\tPrayer Request"));
  assert.equal(txt.split("\r\n").length, 6);
});

test("JSON and HTML keep every request and escape the markup", () => {
  const table = buildPrayerExportTable([{ id: "a&b", contact: "x@example.test", request: "<script>alert(1)</script>\nlove" }]);
  const payload = JSON.parse(prayerJson(table, { title: "Prayer requests" }));
  assert.equal(payload.total, 1);
  assert.equal(payload.requests[0].userId, "a&b");
  assert.equal(payload.requests[0].prayerRequest, "<script>alert(1)</script>\nlove");
  assert.equal(payload.requests[0].email, "x@example.test");
  const html = prayerHtml(table, { title: "Prayer requests" });
  assert.equal(html.includes("<script>alert(1)</script>"), false);
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});

test("XLSX, DOCX and ODS are real zip packages with the right parts", async () => {
  const table = buildPrayerExportTable(rows);
  const xlsx = new Uint8Array(await prayerXlsx(table).arrayBuffer());
  assert.deepEqual([...xlsx.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const docx = new Uint8Array(await prayerDocx(table, { title: "Prayer requests" }).arrayBuffer());
  assert.deepEqual([...docx.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const ods = new Uint8Array(await prayerOds(table, { title: "Prayer requests" }).arrayBuffer());
  assert.deepEqual([...ods.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);

  const asText = bytes => Buffer.from(bytes).toString("latin1");
  const sheet = asText(xlsx);
  assert.ok(sheet.includes("xl/worksheets/sheet1.xml"));
  assert.ok(sheet.includes("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
  const word = asText(docx);
  assert.ok(word.includes("word/document.xml"));
  assert.ok(word.includes("application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
  const odsText = asText(ods);
  assert.ok(odsText.indexOf("mimetype") < odsText.indexOf("content.xml"), "ODS mimetype entry must come first");
  assert.ok(odsText.includes("application/vnd.oasis.opendocument.spreadsheet"));
});

test("export dispatcher refuses formats it cannot actually write", async () => {
  const table = buildPrayerExportTable(rows);
  const csv = await buildPrayerExport("csv", table, {});
  assert.equal(csv.type, "text/csv;charset=utf-8");
  await assert.rejects(() => buildPrayerExport("doc", table, {}), /not supported/);
  await assert.rejects(() => buildPrayerExport("xls", table, {}), /not supported/);
});

test("range description and file stem name the period", () => {
  const range = resolveRange("month", { now: NOW });
  assert.match(rangeDescription(range), /^Dec 1, 2026 to Dec 3, 2026$/);
  assert.equal(rangeDescription(resolveRange("all", { now: NOW })), "All prayer requests, newest first");
});
