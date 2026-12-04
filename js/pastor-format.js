
export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function digits(value) {
  return String(value || '').replace(/[^0-9]/g, '');
}

export function waLink(number) {
  let n = digits(number);
  if (!n) return '';
  if (n.startsWith('0')) n = '234' + n.slice(1);
  else if (!n.startsWith('234') && n.length === 10) n = '234' + n;
  return 'https://wa.me/' + n;
}

export function telLink(number) {
  const n = digits(number);
  return n ? 'tel:+' + (n.startsWith('0') ? '234' + n.slice(1) : n) : '';
}

export function mailLink(email) {
  const e = String(email || '').trim();
  return e ? 'mailto:' + encodeURIComponent(e) : '';
}

export function initials(name) {
  return String(name || '').trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join('') || 'LB';
}

export function fullName(row) {
  if (!row) return '';
  if (row.full_name) return String(row.full_name).trim();
  return [row.first_name, row.middle_name, row.surname].filter(Boolean).join(' ').trim();
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function shortDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}

export function from24h(value) {
  const match = /^([0-9]{2}):([0-9]{2})$/.exec(String(value || ''));
  if (!match) return '';
  const h = parseInt(match[1], 10);
  const suffix = h < 12 ? 'am' : 'pm';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return hour12 + ':' + match[2] + suffix;
}

export function timeRange(start, end) {
  const a = from24h(start);
  const b = from24h(end);
  if (a && b) return a + ' to ' + b;
  return a || b || '';
}

export function positionLabel(position) {
  return String(position || '').toLowerCase() === 'elder' ? 'Elder' : 'Pastor';
}

export function lgaList(locations, state) {
  if (!locations || !state) return [];
  const entry = locations[state] || locations[state.toUpperCase()];
  return Array.isArray(entry) ? entry : [];
}
