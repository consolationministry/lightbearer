// Local browser check for the admin prayer requests dashboard.
// Stubs the Supabase endpoints so the real page, modules and styles run.
import { chromium } from "playwright";
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2" };
const server = http.createServer(async (req, res) => {
  const clean = decodeURIComponent(req.url.split("?")[0]);
  let file = path.join(ROOT, clean);
  if (clean.endsWith("/")) file = path.join(file, "index.html");
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": types[path.extname(file).toLowerCase()] || "application/octet-stream" });
    res.end(body);
  } catch (e) {
    res.writeHead(404); res.end("not found");
  }
});
await new Promise(resolve => server.listen(8765, "127.0.0.1", resolve));

const BASE = "http://127.0.0.1:8765";
const ADMIN_ID = "8f6f0f7e-1a2b-4c3d-9e8f-000000000001";

const now = Date.now();
const iso = daysAgo => new Date(now - daysAgo * 86400000).toISOString();

const rows = [
  { id: "9f1c2a40-1111-4a11-8a11-111111111111", contact: "grace.adeyemi@example.com", request: "Please pray for my mother's healing after surgery, and for peace at home for my family.", created_at: iso(0) },
  { id: "9f1c2a40-2222-4a11-8a11-222222222222", contact: "+234 803 555 0111", request: "I have a job interview on Friday. Praying for favour and clarity.", created_at: iso(1) },
  { id: "9f1c2a40-3333-4a11-8a11-333333333333", contact: "tunde.b@example.com", name: "Tunde Bakare", request: "Thanksgiving for a safe delivery and a healthy baby girl.", created_at: iso(3) },
  { id: "9f1c2a40-4444-4a11-8a11-444444444444", contact: "0803 555 0142", request: "Pray for my final year exams and for wisdom in my studies.", created_at: iso(9) },
  { id: "9f1c2a40-5555-4a11-8a11-555555555555", contact: "mercy.o@example.com", request: "Praying for my father's relocation and a new house for the family.", created_at: iso(40) },
  { id: "9f1c2a40-6666-4a11-8a11-666666666666", contact: "blessing@example.com", request: "Pray for our youth camp this December and the leaders travelling.", created_at: iso(120) },
  { id: "9f1c2a40-7777-4a11-8a11-777777777777", contact: "info@example.com", request: "Old request from last year kept for the year filter test.", created_at: iso(430) }
];

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
await context.addInitScript(() => {
  try {
    window.localStorage.setItem("cns-lightbearer-admin-session-v1", JSON.stringify({
      access_token: "stub-access-token",
      refresh_token: "stub-refresh-token",
      expires_in: 3600,
      user: { id: "8f6f0f7e-1a2b-4c3d-9e8f-000000000001" }
    }));
  } catch (e) {}
});

await context.route("https://onxqehhfzkuuyarxhcsz.supabase.co/**", async route => {
  const url = route.request().url();
  const json = body => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body), headers: { "access-control-allow-origin": "*" } });
  if (url.includes("/auth/v1/user")) return json({ id: ADMIN_ID, email: "admin@example.com" });
  if (url.includes("/rest/v1/admin_users")) return json([{ user_id: ADMIN_ID }]);
  if (url.includes("/rest/v1/prayer_requests")) {
    if (route.request().method() === "DELETE") return json(rows.slice(0, 1));
    return json(rows);
  }
  if (url.includes("/rest/v1/")) return json([]);
  return json({});
});

const page = await context.newPage();
const errors = [];
page.on("pageerror", e => errors.push("pageerror: " + e.message));
page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });

await page.goto(BASE + "/admin/index.html", { waitUntil: "networkidle" });
await page.locator('[data-view="prayer-requests"]').first().click();
await page.waitForSelector(".pr-table tbody tr", { timeout: 15000 });
await page.waitForTimeout(400);

const statText = await page.locator(".pr-stats").innerText();
const rowCount = await page.locator(".pr-table tbody tr").count();
const firstRow = await page.locator(".pr-table tbody tr").first().innerText();
await page.screenshot({ path: "/tmp/pr-1-dashboard.png", fullPage: true });

// filters
for (const preset of ["day", "week", "month", "year"]) {
  await page.locator(`.pr-chip[data-preset="${preset}"]`).click();
  await page.waitForTimeout(200);
  const count = await page.locator(".pr-table tbody tr").count();
  const status = await page.locator("#pr-status").innerText();
  console.log(`filter ${preset}: rows=${count} status="${status}"`);
}
await page.locator('.pr-chip[data-preset="all"]').click();
await page.waitForTimeout(200);

// detail drawer
await page.locator(".pr-table tbody tr").first().click();
await page.waitForSelector(".pr-drawer", { timeout: 5000 });
const drawerText = (await page.locator(".pr-drawer").innerText()).replace(/\n+/g, " | ");
await page.screenshot({ path: "/tmp/pr-2-detail.png" });
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// export modal
await page.getByRole("button", { name: "Export & print" }).click();
await page.waitForSelector(".pr-modal", { timeout: 5000 });
const previewHead = await page.locator(".pr-preview-table thead").innerText();
const note = await page.locator(".pr-preview p.pr-note").innerText();
await page.screenshot({ path: "/tmp/pr-3-export.png", fullPage: true });

const ranges = {};
for (const value of ["year", "month", "week", "day", "custom"]) {
  await page.locator(`.pr-range-option input[value="${value}"]`).check();
  await page.waitForTimeout(250);
  ranges[value] = (await page.locator(".pr-preview .pr-preview-head").innerText()).replace(/\n/g, " ");
}
await page.locator('.pr-range-option input[value="month"]').check();
await page.waitForTimeout(200);
await page.screenshot({ path: "/tmp/pr-4-export-month.png", fullPage: true });

// download every format
const formats = await page.locator(".pr-format").evaluateAll(nodes => nodes.map(n => ({ id: n.dataset.format, label: n.querySelector("strong").textContent })));
const downloads = [];
for (const format of formats) {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 20000 }),
    page.locator(`.pr-format[data-format="${format.id}"]`).click()
  ]);
  const name = download.suggestedFilename();
  const path = `/tmp/dl-${format.id}-${name}`;
  await download.saveAs(path);
  downloads.push({ id: format.id, label: format.label, name, path });
  await page.waitForTimeout(150);
}

// print preview opens an iframe
await page.getByRole("button", { name: "Print preview" }).click().catch(() => {});
await page.waitForTimeout(600);
const printFrame = await page.locator("#prayer-print-frame").count();

// responsive check
await page.locator('.pr-modal .pr-close').click();
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(400);
await page.screenshot({ path: "/tmp/pr-5-mobile.png", fullPage: true });

console.log(JSON.stringify({ statText, rowCount, firstRow, previewHead, note, ranges, formats, downloads, printFrame, errors }, null, 2));
await browser.close();
server.close();
