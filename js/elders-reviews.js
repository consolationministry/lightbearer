import { requireEldersAdmin, getEldersAccessToken, logoutElders } from './elders-auth.js';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from '../admin/config.js';

const base = String(SUPABASE_URL || '').replace(/\/+$/, '');
const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
let queue = { profiles: [], programmes: [], reports: [], gallery: [], payments: [], payment_summary: {} };
let tab = new URLSearchParams(location.search).get('tab') || 'profiles';
let admin = null;

function msg(message, error = false) {
  const element = $('#er-message');
  element.hidden = !message;
  element.textContent = message;
  element.style.background = error ? '#fff0f0' : '#edf8f0';
  element.style.color = error ? '#a12c39' : '#246c3f';
}

function headers() {
  return { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + getEldersAccessToken(), 'Content-Type': 'application/json' };
}

async function parse(response) {
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch {}
  if (!response.ok) throw new Error(data?.message || data?.msg || data?.error || 'The request failed.');
  return data;
}

async function rpc(name, args) {
  const response = await fetch(base + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(args)
  });
  return parse(response);
}

async function signed(path) {
  const response = await fetch(base + '/storage/v1/object/sign/pastor-portal-private/' + String(path).split('/').map(encodeURIComponent).join('/'), {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ expiresIn: 3600 })
  });
  const data = await parse(response);
  const url = data.signedURL || data.signedUrl || '';
  if (/^https?:\/\//i.test(url)) return url;
  return base + (url.startsWith('/storage/v1/') ? url : '/storage/v1' + (url.startsWith('/') ? url : '/' + url));
}

function statusCard(title, value) {
  return '<div class="pp-stat"><small>' + esc(title) + '</small><strong>' + esc(value) + '</strong></div>';
}

function field(title, value) {
  return '<div class="er-field"><small>' + esc(title) + '</small><strong>' + esc(value || '—') + '</strong></div>';
}

function actions(type, id, approveLabel = 'Approve') {
  return '<div class="er-actions"><textarea data-note="' + esc(id) + '" placeholder="Optional feedback for the pastor (required when requesting changes or rejecting)"></textarea><div class="er-buttons"><button class="er-approve" data-review="' + type + '" data-id="' + esc(id) + '" data-decision="approved">' + approveLabel + '</button><button class="er-revise" data-review="' + type + '" data-id="' + esc(id) + '" data-decision="revision_requested">Request changes</button><button class="er-reject" data-review="' + type + '" data-id="' + esc(id) + '" data-decision="rejected">Reject</button></div></div>';
}

function renderProfiles() {
  const rows = queue.profiles || [];
  if (!rows.length) return '<div class="er-empty">No profile changes are waiting for review.</div>';
  return rows.map((row) => '<article class="er-card"><div class="er-card-head"><div><h3>' + esc(row.full_name) + ' · Profile changes</h3><div class="er-meta">' + esc(row.reference) + ' · ' + esc(row.church_name) + ' · ' + new Date(row.created_at).toLocaleString() + '</div></div><span class="pp-status pending">Pending</span></div><div class="er-fields">' + Object.entries(row.payload || {}).map(([key, value]) => field(key.replaceAll('_', ' '), value)).join('') + '</div>' + (row.pastor_note ? '<p><b>Pastor note:</b> ' + esc(row.pastor_note) + '</p>' : '') + actions('profile', row.id) + '</article>').join('');
}

function renderProgrammes() {
  const rows = queue.programmes || [];
  if (!rows.length) return '<div class="er-empty">No special programmes are waiting for review.</div>';
  return rows.map((row) => '<article class="er-card"><div class="er-card-head"><div><h3>' + esc(row.title) + '</h3><div class="er-meta">' + esc(row.full_name) + ' · ' + esc(row.reference) + ' · ' + esc(row.church_name) + '</div></div><span class="pp-status pending">Pending</span></div><div class="er-fields">' + field('Venue', row.venue) + field('Start', new Date(row.starts_at).toLocaleString()) + field('End', row.ends_at ? new Date(row.ends_at).toLocaleString() : 'Not specified') + '</div><p>' + esc(row.description) + '</p>' + (row.flyer_path ? '<a class="er-link" target="_blank" rel="noopener" data-private-file="' + esc(row.flyer_path) + '">Open programme flyer</a>' : '') + actions('programme', row.id) + '</article>').join('');
}

function renderReports() {
  const rows = queue.reports || [];
  if (!rows.length) return '<div class="er-empty">No church reports are waiting for review.</div>';
  return rows.map((row) => '<article class="er-card"><div class="er-card-head"><div><h3>' + esc(row.title) + '</h3><div class="er-meta">' + esc(row.full_name) + ' · ' + esc(row.reference) + ' · ' + esc(row.church_name) + ' · ' + esc(row.report_period) + '</div></div><span class="pp-status pending">Pending</span></div><p>' + esc(row.report_body) + '</p>' + (row.attachment_paths?.length ? '<div class="er-files">' + row.attachment_paths.map((path) => '<a class="er-link" target="_blank" rel="noopener" data-private-file="' + esc(path) + '">Open attachment</a>').join('') + '</div>' : '<div class="er-meta">No attachments</div>') + actions('report', row.id) + '</article>').join('');
}

function renderGallery() {
  const rows = queue.gallery || [];
  if (!rows.length) return '<div class="er-empty">No gallery photos are waiting for review.</div>';
  return rows.map((row) => '<article class="er-card"><div class="er-card-head"><div><h3>New gallery photo</h3><div class="er-meta">' + esc(row.full_name) + ' · ' + esc(row.reference) + ' · ' + esc(row.church_name) + '</div></div><span class="pp-status pending">Pending</span></div><p>' + esc(row.caption || 'No caption supplied') + '</p><div data-gallery-preview="' + esc(row.id) + '" class="er-meta">Loading secure preview…</div>' + actions('gallery', row.id, 'Approve & publish photo') + '</article>').join('');
}

function renderPayments(term = '', filter = '') {
  const all = queue.payments || [];
  const summary = queue.payment_summary || {};
  const search = String(term).trim().toLowerCase();
  const rows = all.filter((row) => (!filter || row.status === filter) && (!search || [row.full_name, row.church_name, row.invoice_reference, row.reference, row.paystack_reference, row.invoice_type].join(' ').toLowerCase().includes(search)));
  const filters = '<div class="er-card"><div class="em-grid"><label class="em-field">Search invoices<input id="er-payment-search" type="search" value="' + esc(term) + '" placeholder="Pastor, church or reference"></label><label class="em-field">Payment status<select id="er-payment-status"><option value="">All statuses</option><option value="paid" ' + (filter === 'paid' ? 'selected' : '') + '>Paid</option><option value="pending" ' + (filter === 'pending' ? 'selected' : '') + '>Pending</option><option value="processing" ' + (filter === 'processing' ? 'selected' : '') + '>Processing</option><option value="failed" ' + (filter === 'failed' ? 'selected' : '') + '>Failed</option></select></label></div></div>';
  const items = rows.length ? rows.map((row) => '<article class="er-card"><div class="er-card-head"><div><h3>' + esc(row.full_name) + ' · ' + esc(row.invoice_type.replaceAll('_', ' ')) + '</h3><div class="er-meta">' + esc(row.church_name) + ' · ' + esc(row.reference) + ' · ' + esc(row.invoice_reference) + '</div></div><span class="pp-status ' + esc(row.status) + '">' + esc(row.status) + '</span></div><div class="er-fields">' + field('Amount', '₦' + Number(row.amount).toLocaleString()) + field('Created', new Date(row.created_at).toLocaleString()) + field('Paid at', row.paid_at ? new Date(row.paid_at).toLocaleString() : '—') + field('Paystack reference', row.paystack_reference || '—') + '</div><div class="er-actions"><textarea data-invoice-note="' + esc(row.id) + '" placeholder="Internal church-office note">' + esc(row.admin_note || '') + '</textarea><div class="er-buttons"><button class="er-approve" data-save-invoice="' + esc(row.id) + '">Save internal note</button></div></div></article>').join('') : '<div class="er-empty">No invoices match this filter.</div>';
  return filters + items;
}

function wireInvoiceNotes() {
  document.querySelectorAll('[data-save-invoice]').forEach((button) => button.addEventListener('click', async () => {
    const id = button.dataset.saveInvoice;
    const note = document.querySelector('[data-invoice-note="' + id + '"]').value;
    try {
      await rpc('pastor_admin_note_invoice', { p_key: '', p_id: id, p_note: note });
      msg('Internal invoice note saved.');
    } catch (error) { msg(error.message, true); }
  }));
}

function wirePaymentFilters() {
  const search = $('#er-payment-search');
  const status = $('#er-payment-status');
  if (!search && !status) return;
  const update = () => {
    const term = search?.value || '';
    const filter = status?.value || '';
    $('#er-queue').innerHTML = renderPayments(term, filter);
    wirePaymentFilters();
    wireInvoiceNotes();
  };
  if (search) search.addEventListener('input', update);
  if (status) status.addEventListener('change', update);
}

function render() {
  const profiles = queue.profiles || [];
  const programmes = queue.programmes || [];
  const reports = queue.reports || [];
  const gallery = queue.gallery || [];
  const payments = queue.payments || [];
  const summary = queue.payment_summary || {};
  const counts = {
    profiles: profiles.length,
    programmes: programmes.length,
    reports: reports.length,
    gallery: gallery.length,
    payments: payments.length
  };
  Object.entries(counts).forEach(([key, value]) => {
    const count = $('#count-' + key);
    if (count) count.textContent = value;
  });

  const latest = (rows, dateKey = 'created_at') => {
    const dates = rows.map(row => new Date(row[dateKey]).getTime()).filter(Number.isFinite);
    return dates.length ? new Date(Math.max(...dates)).toLocaleDateString() : '—';
  };
  const oldest = (rows, dateKey = 'created_at') => {
    const dates = rows.map(row => new Date(row[dateKey]).getTime()).filter(Number.isFinite);
    if (!dates.length) return '—';
    const days = Math.max(0, Math.floor((Date.now() - Math.min(...dates)) / 86400000));
    return days === 0 ? 'Today' : days + (days === 1 ? ' day' : ' days');
  };
  const dashboard = {
    profiles: {
      title: 'Profile review dashboard',
      description: 'A focused workspace for pastor and elder profile changes awaiting an Elders decision.',
      cards: [['Awaiting review', profiles.length], ['Latest submission', latest(profiles)], ['Oldest pending', oldest(profiles)]],
      note: 'Review submitted profile changes against the pastor’s existing public record before approving or requesting corrections.'
    },
    programmes: {
      title: 'Programme review dashboard',
      description: 'Manage special programme submissions, event details and supporting flyers.',
      cards: [['Awaiting review', programmes.length], ['Latest submission', latest(programmes)], ['Oldest pending', oldest(programmes)]],
      note: 'Check programme title, venue, schedule and flyer details before recording a decision.'
    },
    reports: {
      title: 'Church reports dashboard',
      description: 'A dedicated queue for church reports and their supporting documents.',
      cards: [['Awaiting review', reports.length], ['Latest report', latest(reports)], ['Oldest pending', oldest(reports)]],
      note: 'Read each report and its attachments carefully. Add clear written feedback whenever changes or rejection are requested.'
    },
    gallery: {
      title: 'Gallery review dashboard',
      description: 'Review submitted photographs before they are published on public pastor profiles.',
      cards: [['Awaiting review', gallery.length], ['Latest submission', latest(gallery)], ['Oldest pending', oldest(gallery)]],
      note: 'Use the secure image preview to check each photograph. Approved photographs are published through the protected publishing action.'
    },
    payments: {
      title: 'Payments & invoices dashboard',
      description: 'Monitor invoice records, payment progress and verified receipts.',
      cards: [
        ['Total received', '₦' + Number(summary.total_received || 0).toLocaleString()],
        ['Paid invoices', Number(summary.paid_count || 0)],
        ['Awaiting payment', Number(summary.pending_count || 0)],
        ['Paid rate', Number(summary.paid_percent || 0) + '%']
      ],
      note: 'Payment records are read from the invoice ledger. Internal notes are for Elders office use and do not change payment status.'
    }
  }[tab] || null;

  if (dashboard) {
    $('#er-page-title').textContent = dashboard.title;
    $('#er-page-description').textContent = dashboard.description;
    $('#er-stats').innerHTML = dashboard.cards.map(([label, value]) => statusCard(label, value)).join('');
    $('#er-queue').innerHTML =
      '<section class="er-dashboard-note"><strong>Workspace guide</strong><p>' + esc(dashboard.note) + '</p></section>' +
      '<div class="er-queue-heading"><h2>' + esc(({profiles:'Profile changes awaiting review',programmes:'Programmes awaiting review',reports:'Church reports awaiting review',gallery:'Gallery photos awaiting review',payments:'Invoice ledger'}[tab])) + '</h2><span>' + (tab === 'payments' ? payments.length : counts[tab]) + ' records</span></div>' +
      ({ profiles: renderProfiles, programmes: renderProgrammes, reports: renderReports, gallery: renderGallery, payments: renderPayments }[tab])();
    document.title = dashboard.title + ' · Lightbearer';
  }

  wirePaymentFilters();
  wireInvoiceNotes();
  document.querySelectorAll('[data-review]').forEach((button) => button.addEventListener('click', () => review(button)));
  document.querySelectorAll('[data-private-file]').forEach(async (anchor) => {
    try { anchor.href = await signed(anchor.dataset.privateFile); }
    catch { anchor.textContent = 'File preview unavailable'; }
  });
  document.querySelectorAll('[data-gallery-preview]').forEach(async (element) => {
    const row = queue.gallery.find((item) => item.id === element.dataset.galleryPreview);
    try {
      const url = await signed(row.storage_path);
      element.innerHTML = '<img class="er-image" alt="Submitted gallery photograph" src="' + esc(url) + '">';
    } catch { element.textContent = 'Secure preview unavailable'; }
  });
}

async function load() {
  msg('');
  $('#er-queue').innerHTML = '<div class="er-empty">Refreshing secure review queue…</div>';
  try {
    queue = await rpc('pastor_admin_review_queue', { p_key: '' });
    render();
  } catch (error) {
    msg(error.message, true);
    $('#er-queue').innerHTML = '<div class="er-empty">The review queue could not be loaded.</div>';
  }
}

async function review(button) {
  const id = button.dataset.id;
  const type = button.dataset.review;
  const decision = button.dataset.decision;
  const note = document.querySelector('[data-note="' + id + '"]')?.value || '';
  if (decision !== 'approved' && !note.trim()) {
    msg('Please add written feedback when requesting changes or rejecting a submission.', true);
    return;
  }
  const card = button.closest('.er-card');
  card.classList.add('er-busy');
  try {
    if (type === 'gallery' && decision === 'approved') {
      const response = await fetch(base + '/functions/v1/pastor-publish-gallery', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ asset_id: id, note })
      });
      await parse(response);
    } else {
      const functionName = {
        profile: 'pastor_admin_review_profile',
        programme: 'pastor_admin_review_programme',
        report: 'pastor_admin_review_report',
        gallery: 'pastor_admin_review_gallery'
      }[type];
      const args = type === 'profile'
        ? { p_key: '', p_revision_id: id, p_decision: decision, p_note: note }
        : { p_key: '', p_id: id, p_decision: decision, p_note: note };
      await rpc(functionName, args);
    }
    msg(type === 'gallery' && decision === 'approved' ? 'Photo approved and published to the public pastor profile.' : 'Review decision saved and the pastor has been notified.');
    await load();
  } catch (error) {
    card.classList.remove('er-busy');
    msg(error.message, true);
  }
}

function syncReviewRoute() {
  const url = new URL(location.href);
  url.searchParams.set('tab', tab);
  history.replaceState({ ...history.state, eldersReviewTab: tab }, '', url);
  document.querySelectorAll('#er-tabs [data-tab]').forEach((button) => {
    const selected = button.dataset.tab === tab;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  document.querySelectorAll('#ea-nav a').forEach((link) => {
    const target = new URL(link.href, location.href);
    const selected = target.pathname === location.pathname &&
      target.searchParams.get('tab') === tab;
    link.classList.toggle('active', selected);
    if (selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

$('#er-tabs').addEventListener('click', (event) => {
  const button = event.target.closest('[data-tab]');
  if (!button || button.hidden) return;
  tab = button.dataset.tab;
  syncReviewRoute();
  render();
});

window.addEventListener('popstate', () => {
  const requested = new URLSearchParams(location.search).get('tab') || 'profiles';
  const button = document.querySelector('#er-tabs [data-tab="' + requested + '"]:not([hidden])');
  if (!button) return;
  tab = requested;
  syncReviewRoute();
  render();
});
$('#er-refresh').addEventListener('click', load);

requireEldersAdmin().then((currentAdmin) => {
  if (!currentAdmin) return;
  admin = currentAdmin;
  const permissions = admin.permissions || {};
  const visibility = { profiles: 'pastor_submissions', gallery: 'pastor_submissions', programmes: 'programmes', reports: 'reports', payments: 'payments' };
  document.querySelectorAll('#er-tabs [data-tab]').forEach((button) => {
    const permission = visibility[button.dataset.tab];
    button.hidden = Boolean(permission && permissions[permission] !== true && admin.role !== 'super_admin');
  });
  const requestedTab = tab;
  const requestedButton = document.querySelector('#er-tabs [data-tab="' + requestedTab + '"]:not([hidden])');
  const firstTab = document.querySelector('#er-tabs [data-tab]:not([hidden])');
  const selected = requestedButton || firstTab;
  if (selected) {
    tab = selected.dataset.tab;
    syncReviewRoute();
  }
  const pageCopy = {
    profiles: ['Profile Reviews', 'Review pastor profile changes and approve, reject or request revisions.'],
    programmes: ['Programme Reviews', 'Review special programme submissions and their supporting flyers.'],
    reports: ['Church Reports', 'Review submitted church reports and supporting documents.'],
    gallery: ['Gallery Reviews', 'Review submitted gallery photographs before public publication.'],
    payments: ['Payments & Invoices', 'Oversee pastor invoices, payment status and internal church-office notes.']
  }[tab];
  if (pageCopy) {
    $('#er-page-title').textContent = pageCopy[0];
    $('#er-page-description').textContent = pageCopy[1];
    document.title = pageCopy[0] + ' · Lightbearer';
  }
  load();
}).catch(() => location.replace('./elders-login.html'));
