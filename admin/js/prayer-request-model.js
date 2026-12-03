// Pure helpers behind the admin prayer request dashboard and its exports.
// No DOM and no network here, so the date ranges, filters and export table
// can be unit tested under node.

export const PRAYER_RANGE_PRESETS = [
  { id: "all", label: "All time", short: "all" },
  { id: "day", label: "Today", short: "today" },
  { id: "week", label: "This week", short: "week" },
  { id: "month", label: "This month", short: "month" },
  { id: "year", label: "This year", short: "year" },
  { id: "custom", label: "Custom dates", short: "custom" }
];

const DAY_MS = 24 * 60 * 60 * 1000;

export function startOfDay(value) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  date.setHours(0, 0, 0, 0);
  return date;
}

export function endOfDay(value) {
  const date = startOfDay(value);
  if (!date) return null;
  date.setHours(23, 59, 59, 999);
  return date;
}

// Week starts on Monday, which is how the church office counts a week.
export function startOfWeek(value) {
  const date = startOfDay(value);
  if (!date) return null;
  const offset = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - offset);
  return date;
}

export function startOfMonth(value) {
  const date = startOfDay(value);
  if (!date) return null;
  date.setDate(1);
  return date;
}

export function startOfYear(value) {
  const date = startOfDay(value);
  if (!date) return null;
  date.setMonth(0, 1);
  return date;
}

function parseCustomDate(value) {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function resolveRange(preset, options) {
  const now = options && options.now instanceof Date ? options.now : new Date();
  const custom = (options && options.custom) || {};
  const id = PRAYER_RANGE_PRESETS.some(entry => entry.id === preset) ? preset : "all";
  if (id === "day") return { id, start: startOfDay(now), end: endOfDay(now) };
  if (id === "week") return { id, start: startOfWeek(now), end: endOfDay(now) };
  if (id === "month") return { id, start: startOfMonth(now), end: endOfDay(now) };
  if (id === "year") return { id, start: startOfYear(now), end: endOfDay(now) };
  if (id === "custom") {
    const from = parseCustomDate(custom.start);
    const to = parseCustomDate(custom.end) || from;
    if (!from) return { id, start: null, end: null, invalid: true };
    const start = from <= to ? from : to;
    const end = endOfDay(from <= to ? to : from);
    return { id, start, end };
  }
  return { id: "all", start: null, end: null };
}

export function formatDate(value, options) {
  if (!value) return "Date unavailable";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return date.toLocaleString(undefined, options || {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
  });
}

export function formatShortDate(value) {
  if (!value) return "Date unavailable";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function formatStamp(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const pad = part => String(part).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
    " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

// The public form collects a single "contact" field (email or phone). Older
// rows only have that. If a future schema adds name/email/phone columns we use
// them automatically instead of guessing.
export function prayerRowView(row) {
  const source = row || {};
  const raw = {};
  ["name", "full_name", "submitter_name"].forEach(key => {
    if (!raw.name && typeof source[key] === "string" && source[key].trim()) raw.name = source[key].trim();
  });
  const contact = typeof source.contact === "string" ? source.contact.trim() : "";
  const explicitEmail = typeof source.email === "string" && source.email.includes("@") ? source.email.trim() : "";
  const explicitPhone = typeof source.phone === "string" && !source.phone.includes("@") ? source.phone.trim() : "";
  const contactIsEmail = contact.includes("@");
  return {
    id: String(source.id || ""),
    request: typeof source.request === "string" ? source.request : "",
    contact,
    contactIsEmail,
    name: raw.name || "",
    email: explicitEmail || (contactIsEmail ? contact : ""),
    phone: explicitPhone || (!contactIsEmail ? contact : ""),
    createdAt: source.created_at || "",
    received: formatDate(source.created_at),
    date: formatShortDate(source.created_at)
  };
}

export function prayerRowMatchesRange(row, range) {
  if (!range || !range.start || !range.end) return true;
  const view = prayerRowView(row);
  const date = new Date(view.createdAt);
  if (Number.isNaN(date.getTime())) return false;
  return date >= range.start && date <= range.end;
}

export function filterPrayerRows(rows, range) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(row => prayerRowMatchesRange(row, range));
}

export function summarizePrayerRequests(rows, now) {
  const list = Array.isArray(rows) ? rows : [];
  const at = now instanceof Date ? now : new Date();
  const counts = { total: list.length, day: 0, week: 0, month: 0, year: 0 };
  const windows = {
    day: resolveRange("day", { now: at }),
    week: resolveRange("week", { now: at }),
    month: resolveRange("month", { now: at }),
    year: resolveRange("year", { now: at })
  };
  list.forEach(row => {
    const date = new Date(prayerRowView(row).createdAt);
    if (Number.isNaN(date.getTime())) return;
    ["day", "week", "month", "year"].forEach(key => {
      if (date >= windows[key].start && date <= windows[key].end) counts[key] += 1;
    });
  });
  return counts;
}

export function rangeDescription(range) {
  if (!range || !range.start || !range.end) return "All prayer requests, newest first";
  return formatDate(range.start, { day: "numeric", month: "short", year: "numeric" }) +
    " to " + formatDate(range.end, { day: "numeric", month: "short", year: "numeric" });
}

function safeCell(value) {
  const text = value == null ? "" : String(value);
  // Spreadsheet formula guard, without mangling real phone numbers ("+234...").
  if (/^[=@]/.test(text)) return "'" + text;
  if (/^[+\-]/.test(text) && !/^[+\-][\d\s\-().]{6,}$/.test(text)) return "'" + text;
  return text;
}

// Columns are exactly SN, User ID and Prayer Request, followed by whatever
// contact details the submission actually carried (never invented) and the
// submission date when asked for.
export function buildPrayerExportTable(rows, options) {
  const settings = options || {};
  const includeContact = settings.includeContact !== false;
  const includeDate = settings.includeDate !== false;
  const views = (Array.isArray(rows) ? rows : []).map(prayerRowView);
  const hasName = views.some(view => view.name);
  const hasEmail = views.some(view => view.email);
  const hasPhone = views.some(view => view.phone);
  const headers = ["SN", "User ID", "Prayer Request"];
  if (includeContact) {
    if (hasName) headers.push("Name");
    if (hasEmail) headers.push("Email");
    if (hasPhone) headers.push("Phone");
  }
  if (includeDate) headers.push("Date submitted");
  const body = views.map((view, index) => {
    const cells = [String(index + 1), view.id, view.request];
    if (includeContact) {
      if (hasName) cells.push(view.name);
      if (hasEmail) cells.push(view.email);
      if (hasPhone) cells.push(view.phone);
    }
    if (includeDate) cells.push(formatStamp(view.createdAt));
    return cells.map(safeCell);
  });
  return { headers: headers.map(safeCell), rows: body, count: body.length };
}

export function prayerExportStem(range, now) {
  const at = now instanceof Date ? now : new Date();
  const pad = part => String(part).padStart(2, "0");
  const stamp = at.getFullYear() + "-" + pad(at.getMonth() + 1) + "-" + pad(at.getDate());
  const preset = range && range.id ? range.id : "all";
  return "lightbearer-prayer-requests-" + preset + "-" + stamp;
}

export function prayerExportTitle(range) {
  return "Prayer requests - " + rangeDescription(range);
}

export function daysBetween(range) {
  if (!range || !range.start || !range.end) return Infinity;
  return Math.round((range.end.getTime() - range.start.getTime()) / DAY_MS);
}
