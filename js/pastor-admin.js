import { isConfigured, photoUrl, rpc } from './pastor-api.js';
import { requireEldersAdmin, logoutElders } from './elders-auth.js';
import { escapeHtml, initials, positionLabel, shortDate, timeRange } from './pastor-format.js';

const locked = document.querySelector('#locked');
const app = document.querySelector('#app');
const statsBox = document.querySelector('#stats');
const listBox = document.querySelector('#admin-list');
const emptyBox = document.querySelector('#admin-empty');
const countLabel = document.querySelector('#admin-count');
const flash = document.querySelector('#admin-flash');
const lightbox = document.querySelector('#lightbox');
const lightboxImage = lightbox.querySelector('img');

const filters = {
  search: document.querySelector('#admin-search'),
  position: document.querySelector('#admin-position'),
  status: document.querySelector('#admin-status'),
  church: document.querySelector('#admin-church'),
};

const state = { key: '', rows: [], stats: null, open: new Set(), detail: new Map(), portal: new Map(), issued: new Map(), busy: new Set(), timer: null };

/* ------------------------------------------------------------------ flash */
let flashTimer = null;
function say(message, kind) {
  flash.hidden = !message;
  flash.textContent = message || '';
  flash.className = 'pm-status show ' + (kind || 'info');
  clearTimeout(flashTimer);
  if (message) flashTimer = setTimeout(() => { flash.hidden = true; }, 6000);
}

lightbox.addEventListener('click', () => {
  lightbox.classList.remove('open');
  lightboxImage.removeAttribute('src');
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') lightbox.classList.remove('open'); });
function openLightbox(src) {
  lightboxImage.src = src;
  lightbox.classList.add('open');
}

/* ------------------------------------------------------------------ stats */
function renderStats(stats) {
  const data = stats || {};
  const tiles = [
    ['Total', data.total || 0],
    ['Pending', data.pending || 0],
    ['Published', data.published || 0],
    ['Rejected', data.rejected || 0],
  ];
  statsBox.innerHTML = tiles.map((tile) =>
    '<div class="pm-stat"><strong>' + escapeHtml(tile[1]) + '</strong><span>' + escapeHtml(tile[0]) + '</span></div>').join('');
}

/* ------------------------------------------------------------------- rows */
const STATUS_LABEL = { pending: 'Pending review', published: 'Published', rejected: 'Rejected' };

function summary(row) {
  const photo = photoUrl(row.photo);
  const place = [row.town, row.state].filter(Boolean).join(', ');
  return '<div class="pm-admin-row-head">' +
    '<div class="pm-avatar sm">' + (photo ? '<img alt="" loading="lazy" src="' + escapeHtml(photo) + '">' : escapeHtml(initials(row.full_name))) + '</div>' +
    '<div class="pm-admin-row-id">' +
    '<strong>' + escapeHtml(row.full_name || 'Unnamed') + '</strong>' +
    '<span>' + escapeHtml(positionLabel(row.position)) + ' · ' + escapeHtml(row.church_name || 'No church') + (place ? ' · ' + escapeHtml(place) : '') + '</span>' +
    '<span class="pm-admin-row-meta">' + escapeHtml(row.reference || '') + ' · submitted ' + escapeHtml(shortDate(row.created_at)) + '</span>' +
    '</div>' +
    '<span class="pm-pill ' + escapeHtml(row.status) + '">' + escapeHtml(STATUS_LABEL[row.status] || row.status) + '</span>' +
    '<button type="button" class="pm-secondary pm-admin-toggle" data-toggle="' + escapeHtml(row.id) + '">' +
    (state.open.has(row.id) ? 'Close' : 'Review') + '</button>' +
    '</div>';
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0 or 1: codes are read aloud

function randomSetupCode() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes).map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
  return 'LB-' + chars.slice(0, 4) + '-' + chars.slice(4, 8);
}

// Same normalisation the edge function uses, so the stored hash matches what the
// pastor types even with spaces, dashes or lower case.
async function hashCode(code) {
  const clean = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32);
  const bytes = new TextEncoder().encode(clean);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function detailHtml(row) {
  const photos = (row.photos || []).map(photoUrl);
  const fields = [
    ['Full name', row.full_name],
    ['Position', positionLabel(row.position) + (row.position === 'elder' && row.elder_department ? ' · ' + row.elder_department : '')],
    ['Phone', row.phone],
    ['WhatsApp', row.whatsapp],
    ['Email', row.email],
    ['Church', row.church_name],
    ['State', row.state],
    ['LGA', row.lga],
    ['Town', row.town],
    ['Church address', row.church_address],
    ['Country', row.country],
    ['Public consent', row.consent_public ? 'Given' : 'NOT given'],
    ['Submitted', shortDate(row.created_at)],
    ['Published', row.published_at ? shortDate(row.published_at) : ''],
    ['Rejected', row.rejected_at ? shortDate(row.rejected_at) : ''],
    ['Reference', row.reference],
  ].filter((pair) => pair[1]);

  const programmes = (row.programmes || []).map((p) =>
    '<li class="pm-schedule-row"><div><strong>' + escapeHtml([p.service_name, p.service_title].filter(Boolean).join(' · ') || 'Programme') +
    '</strong><span>' + escapeHtml(p.day_of_week || '') + '</span></div><em>' + escapeHtml(timeRange(p.start_time, p.end_time)) + '</em></li>').join('');

  const waNumber = String(row.whatsapp || row.phone || '').replace(/[^0-9]/g, '');
  const busy = state.busy.has(row.id);
  const actions = [
    row.consent_public
      ? '<button type="button" class="pm-primary" data-act="publish" data-id="' + escapeHtml(row.id) + '"' + (row.status === 'published' || busy ? ' disabled' : '') + '>' + (busy ? 'Working…' : 'Publish profile') + '</button>'
      : '<button type="button" class="pm-primary" disabled title="The minister did not consent to publication">No consent to publish</button>',
    row.status === 'published' || row.status === 'rejected'
      ? '<button type="button" class="pm-secondary" data-act="pending" data-id="' + escapeHtml(row.id) + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Working…' : 'Unpublish / back to review') + '</button>'
      : '',
    row.status !== 'rejected'
      ? '<button type="button" class="pm-danger" data-act="reject" data-id="' + escapeHtml(row.id) + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Working…' : 'Reject') + '</button>'
      : '<button type="button" class="pm-danger" data-act="pending" data-id="' + escapeHtml(row.id) + '"' + (busy ? ' disabled' : '') + '>Restore to review</button>',
  ].filter(Boolean).join('');

  return '<div class="pm-admin-row-body">' +
    '<div class="pm-admin-detail">' +
    '<dl class="pm-detail-list">' + fields.map((pair) =>
      '<div><dt>' + escapeHtml(pair[0]) + '</dt><dd>' + escapeHtml(String(pair[1])) + '</dd></div>').join('') + '</dl>' +
    (row.biography ? '<div class="pm-detail-extra"><h4>Biography</h4><p class="pm-prose">' + escapeHtml(row.biography) + '</p></div>' : '') +
    (programmes ? '<div class="pm-detail-extra"><h4>Weekly programmes</h4><ul class="pm-schedule">' + programmes + '</ul></div>' : '') +
    (photos.length ? '<div class="pm-detail-extra"><h4>Photographs (' + photos.length + ')</h4><div class="pm-gallery">' +
      photos.map((src, index) => '<button type="button" class="pm-gallery-item" data-src="' + escapeHtml(src) + '" aria-label="Photograph ' + (index + 1) + '"><img alt="" loading="lazy" src="' + escapeHtml(src) + '"></button>').join('') +
      '</div></div>' : '<div class="pm-detail-extra"><h4>Photographs</h4><p class="pm-upload-note">No photograph attached.</p></div>') +
    (row.church_photo_path ? '<div class="pm-detail-extra"><h4>Church photograph</h4><div class="pm-gallery"><button type="button" class="pm-gallery-item" data-src="' + escapeHtml(photoUrl(row.church_photo_path)) + '"><img alt="" loading="lazy" src="' + escapeHtml(photoUrl(row.church_photo_path)) + '"></button></div></div>' : '') +
    '</div>' +
    '<div class="pm-admin-actions">' + portalHtml(row.id, row) + actions +
    (waNumber ? '<a class="pm-secondary" target="_blank" rel="noopener" href="https://wa.me/' + escapeHtml(waNumber) + '">Message on WhatsApp</a>' : '') +
    (row.status === 'published' ? '<a class="pm-secondary" target="_blank" rel="noopener" href="./pastor.html?id=' + encodeURIComponent(row.id) + '">Open public profile</a>' : '') +
    '<p class="pm-upload-note" style="margin:.2rem 0 0">Publishing makes the profile public immediately. Unpublishing hides it again.</p>' +
    '</div></div>';
}

function portalHtml(id, row) {
  const info = state.portal.get(id);
  const issued = state.issued.get(id);
  const busy = state.busy.has(id);
  const hasLogin = info ? info.has_login === true : null;
  const blocked = row.status === 'rejected' || !(row.email || (info && info.email));
  const openUntil = info && info.open_code_expires_at ? shortDate(info.open_code_expires_at) : '';

  const statusLine = hasLogin === null
    ? 'Portal login: checking...'
    : hasLogin
      ? 'Portal login: password sign-in is active' + (info.last_seen_at ? ' - last opened ' + shortDate(info.last_seen_at) : '')
      : 'Portal login: registered, no password yet';

  let codeCard = '';
  if (issued) {
    codeCard = '<div class="pm-setup-code"><span>Give this code to ' + escapeHtml(row.full_name || 'the pastor') +
      ' by phone or WhatsApp</span><strong>' + escapeHtml(issued.code) + '</strong>' +
      '<button type="button" class="pm-secondary" data-act="copy-code" data-id="' + escapeHtml(id) + '">Copy code</button>' +
      '<small>Works once, for 14 days. It is not shown again after you leave this page.</small></div>';
  } else if (openUntil) {
    codeCard = '<p class="pm-upload-note">A setup code is already open until ' + escapeHtml(openUntil) + '. Issuing a new one cancels it.</p>';
  }

  const issueLabel = issued ? 'Issue another code' : hasLogin ? 'Issue a new setup code' : 'Issue setup code';

  return '<div class="pm-portal-block">' +
    '<h4>Password setup</h4>' +
    '<p class="pm-portal-status">' + escapeHtml(statusLine) + '</p>' +
    codeCard +
    '<div class="pm-portal-actions">' +
    '<button type="button" class="pm-secondary" data-act="issue-code" data-id="' + escapeHtml(id) + '"' + (busy || blocked ? ' disabled' : '') + '>' + issueLabel + '</button>' +
    (openUntil ? '<button type="button" class="pm-danger" data-act="cancel-code" data-id="' + escapeHtml(id) + '"' + (busy ? ' disabled' : '') + '>Cancel open code</button>' : '') +
    '</div>' +
    (blocked ? '<p class="pm-upload-note">' + (row.status === 'rejected' ? 'Restore this registration to review before issuing a portal code.' : 'This registration has no email address, so no login can be made for it yet.') + '</p>' : '') +
    '<p class="pm-upload-note">Pastors who registered before passwords can open <a href="./pastor-password-setup.html" target="_blank" rel="noopener">the password setup page</a> and enter their email plus this code. An email alone never sets a password.</p>' +
    '</div>';
}

function renderList() {
  const rows = state.rows;
  listBox.innerHTML = rows.map((row) => {
    const open = state.open.has(row.id);
    const detail = state.detail.get(row.id);
    return '<article class="pm-admin-row' + (open ? ' open' : '') + '" data-id="' + escapeHtml(row.id) + '">' + summary(row) +
      (open ? (detail ? detailHtml(detail) : '<div class="pm-admin-row-body"><p class="pm-upload-note">Loading submission…</p></div>') : '') +
      '</article>';
  }).join('');

  emptyBox.hidden = rows.length > 0;
  if (!rows.length) emptyBox.innerHTML = 'No submission matches these filters yet.';

  listBox.querySelectorAll('[data-toggle]').forEach((button) => {
    button.addEventListener('click', () => toggle(button.dataset.toggle));
  });
  listBox.querySelectorAll('.pm-gallery-item').forEach((button) => {
    button.addEventListener('click', () => openLightbox(button.dataset.src));
  });
  listBox.querySelectorAll('[data-act]').forEach((button) => {
    button.addEventListener('click', () => act(button.dataset.act, button.dataset.id));
  });
}

async function toggle(id) {
  if (state.open.has(id)) {
    state.open.delete(id);
    renderList();
    return;
  }
  state.open.add(id);
  renderList();
  if (!state.detail.has(id)) {
    try {
      const [detail, portal] = await Promise.all([
        rpc('pastor_admin_detail', { p_key: state.key, p_id: id }),
        rpc('pastor_admin_portal_state', { p_key: state.key, p_submission_id: id }).catch(() => null),
      ]);
      state.detail.set(id, detail);
      if (portal) state.portal.set(id, portal);
    } catch (error) {
      say(error.message, 'error');
      state.open.delete(id);
    }
    renderList();
  }
}

/* --------------------------------------------------------- password setup */
async function manageSetupCode(action, id) {
  const row = state.rows.find((item) => item.id === id) || {};
  const name = row.full_name || 'this pastor';

  if (action === 'cancel-code') {
    if (!window.confirm('Cancel the open setup code for ' + name + '? Any code already handed out will stop working.')) return;
    state.busy.add(id);
    renderList();
    try {
      await rpc('pastor_admin_cancel_setup_code', { p_key: state.key, p_submission_id: id });
      state.issued.delete(id);
      const info = state.portal.get(id);
      if (info) state.portal.set(id, { ...info, open_code_expires_at: null, open_code_created_at: null });
      say('The setup code for ' + name + ' was cancelled.', 'ok');
    } catch (error) {
      say(error.message, 'error');
    } finally {
      state.busy.delete(id);
      renderList();
    }
    return;
  }

  state.busy.add(id);
  renderList();
  try {
    const code = randomSetupCode();
    const hash = await hashCode(code);
    const result = await rpc('pastor_admin_issue_setup_code', {
      p_key: state.key,
      p_submission_id: id,
      p_code_hash: hash,
      p_valid_days: 14,
    });
    state.issued.set(id, { code, expiresAt: result && result.expires_at });
    const info = state.portal.get(id) || {};
    state.portal.set(id, { ...info, has_login: info.has_login === true, email: (result && result.email) || info.email, open_code_expires_at: (result && result.expires_at) || null });
    say('Setup code ready for ' + name + '. Send it by phone or WhatsApp; it works once and is not visible again after you leave this page.', 'ok');
  } catch (error) {
    say(error.message, 'error');
  } finally {
    state.busy.delete(id);
    renderList();
  }
}

async function act(action, id) {

  if (action === 'copy-code') {
    const issued = state.issued.get(id);
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.code);
      say('Setup code copied. Send it to the pastor by phone or WhatsApp.', 'ok');
    } catch {
      say('Copy failed. Select the code and copy it by hand: ' + issued.code, 'error');
    }
    return;
  }
  if (action === 'issue-code' || action === 'cancel-code') return manageSetupCode(action, id);
  const row = state.rows.find((item) => item.id === id);
  const name = row ? row.full_name : 'this minister';
  if (action === 'reject' && !window.confirm('Reject the submission from ' + name + '? It will disappear from the public directory and can be restored later.')) return;
  if (action === 'publish' && !window.confirm('Publish ' + name + ' to the public Connect With Our Pastors directory now?')) return;
  state.busy.add(id);
  renderList();
  try {
    const databaseStatus = ({ publish: 'published', reject: 'rejected', pending: 'pending' })[action] || action;
    const result = await rpc('pastor_admin_set_status', { p_key: state.key, p_id: id, p_status: databaseStatus });
    state.detail.delete(id);
    await load(false);
    say(action === 'publish'
      ? name + ' is now published and appears in the public directory.'
      : action === 'reject'
        ? name + ' was rejected and removed from the public directory.'
        : name + ' was moved back to review and is no longer public.', 'ok');
    if (result && result.status === 'published' && state.open.has(id)) {
      try {
        const detail = await rpc('pastor_admin_detail', { p_key: state.key, p_id: id });
        state.detail.set(id, detail);
      } catch { /* detail will reload on next open */ }
    }
  } catch (error) {
    say(error.message, 'error');
  } finally {
    state.busy.delete(id);
    renderList();
  }
}

/* -------------------------------------------------------------------- load */
async function load(showSpinner = true) {
  if (!isConfigured()) {
    app.hidden = false;
    locked.hidden = true;
    say('The pastors directory is not connected yet. Check the admin config before reviewing submissions.', 'error');
    countLabel.textContent = '';
    return;
  }
  if (showSpinner) countLabel.textContent = 'Loading submissions…';
  try {
    const result = await rpc('pastor_admin_list', {
      p_key: state.key,
      p_search: filters.search.value.trim(),
      p_position: filters.position.value,
      p_status: filters.status.value,
      p_state: '',
      p_church: filters.church.value.trim(),
      p_sort: 'newest',
      p_limit: 200,
      p_offset: 0,
    });
    const rows = (result && result.rows) || [];
    state.rows = rows;
    state.stats = (result && result.stats) || null;
    renderStats(state.stats);
    renderList();
    countLabel.textContent = rows.length
      ? 'Showing ' + rows.length + (rows.length === 1 ? ' submission' : ' submissions') + ' in this view.'
      : 'No submissions in this view.';
  } catch (error) {
    const message = String(error.message || '');
    say(message || 'Submissions could not be loaded. Check your administrator access and try again.', 'error');
    countLabel.textContent = '';
  }
}

function debouncedLoad() {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => load(false), 280);
}

filters.search.addEventListener('input', debouncedLoad);
filters.church.addEventListener('input', debouncedLoad);
filters.position.addEventListener('change', () => load(false));
filters.status.addEventListener('change', () => load(false));
document.querySelector('#refresh').addEventListener('click', () => { state.detail.clear(); load(true); });

/* -------------------------------------------------------------------- init */
app.hidden = true;
locked.hidden = true;
requireEldersAdmin().then((admin) => {
  if (!admin) return;
  const identity = document.querySelector('#elders-admin-identity');
  if (identity) identity.textContent = admin.email || 'Authorised administrator';
  const manageLink = document.querySelector('#elders-manage-admins-link');
  if (manageLink && (admin.role === 'super_admin' || admin.permissions?.manage_admins === true)) manageLink.hidden = false;
  locked.hidden = true;
  app.hidden = false;
  load(true);
}).catch(() => { location.replace('./elders-login.html'); });
const logoutButton = document.querySelector('#elders-logout');
if (logoutButton) logoutButton.addEventListener('click', () => logoutElders());
