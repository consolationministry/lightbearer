import { writeFile } from "node:fs/promises";
import { buildPrayerExportTable } from "../admin/js/prayer-request-model.js?v=1";
import { prayerXlsx, prayerDocx, prayerOds, prayerCsv } from "../admin/js/prayer-export.js?v=1";

const rows = [
  { id: "req-1", contact: "grace@example.test", request: "Healing for my mother\nand peace at home", created_at: "2026-12-03T09:15:00.000Z" },
  { id: "req-2", contact: "+2348012345678", request: "Safe delivery & strength <b>", created_at: "2026-12-01T18:00:00.000Z" }
];
const table = buildPrayerExportTable(rows);
const meta = { title: "Prayer requests - Dec 1, 2026 to Dec 3, 2026", generatedAt: "3 Dec 2026, 14:04" };
const out = "/tmp/pr-verify";
await writeFile(out + ".csv", prayerCsv(table));
await writeFile(out + ".xlsx", Buffer.from(await prayerXlsx(table).arrayBuffer()));
await writeFile(out + ".docx", Buffer.from(await prayerDocx(table, meta).arrayBuffer()));
await writeFile(out + ".ods", Buffer.from(await prayerOds(table, meta).arrayBuffer()));
console.log("headers", JSON.stringify(table.headers));
