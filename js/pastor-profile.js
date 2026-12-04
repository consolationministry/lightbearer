import { isConfigured, photoUrl, rpc } from './pastor-api.js';
import { escapeHtml, initials, mailLink, positionLabel, telLink, timeRange, waLink } from './pastor-format.js';

const root = document.querySelector('#profile-root');
const status = document.querySelector('#profile-status');
const lightbox = document.querySelector('#lightbox');
const lightboxImage = lightbox.querySelector('img');

const DAY_ORDER = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
function dayOrder(value) {
  const day = String(value || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(DAY_ORDER, day) ? DAY_ORDER[day] : 7;
}

const ICONS = {
  wa: '<svg viewBox="0 0 24 24"><path d="M21 11.8a8.5 8.5 0 0 1-12.6 7.4L3 21l1.9-5.2A8.5 8.5 0 1 1 21 11.8Z"/><path d="M8.8 8.2c.3-.6.9-.6 1.2-.2l.9 1.6c.2.3.1.6-.1.9l-.5.6c.6 1.2 1.5 2 2.7 2.5l.6-.5c.3-.2.6-.3.9-.1l1.6.9c.4.3.4 1-.2 1.3-.8.5-1.9.6-3-.1-1.6-.9-2.9-2.2-3.7-3.8-.6-1.1-.5-2.2-.4-3.1Z"/></svg>',
  call: '<svg viewBox="0 0 24 24"><path d="M6.5 3.5h3l1.5 4-2 1.3a11 11 0 0 0 6.2 6.2l1.3-2 4 1.5v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7a2 2 0 0 1 2-2.2Z"/></svg>',
  mail: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/></svg>',
};

function closeLightbox() {
  lightbox.classList.remove('show');
  lightboxImage.removeAttribute('src');
}

lightbox.addEventListener('click', closeLightbox);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeLightbox(); });

function openLightbox(src) {
  lightboxImage.src = src;
  lightbox.classList.add('show');
}

function render(row) {
  const name = row.full_name || 'Minister';
  const gallery = Array.isArray(row.photos) ? row.photos.filter(Boolean).map(photoUrl) : [];
  const cover = gallery[0] || '';
  const churchPhotoUrl = row.church_photo_path ? photoUrl(row.church_photo_path) : '';
  const place = [row.town, row.lga, row.state].filter(Boolean).join(', ');
  const wa = waLink(row.whatsapp || row.phone);
  const tel = telLink(row.phone || row.whatsapp);
  const mail = mailLink(row.email);

  const programmes = (Array.isArray(row.programmes) ? row.programmes : []).slice().sort((a, b) =>
    dayOrder(a.day_of_week) - dayOrder(b.day_of_week) || String(a.start_time).localeCompare(String(b.start_time)));
  const programmeBlocks = programmes.map((p) =>
    '<li class="pm-schedule-row"><div><strong>' + escapeHtml([p.service_name, p.service_title].filter(Boolean).join(' · ') || 'Programme') +
    '</strong><span>' + escapeHtml(p.day_of_week || '') + '</span></div>' +
    '<em>' + escapeHtml(timeRange(p.start_time, p.end_time)) + '</em></li>').join('');

  const actions = [
    wa ? '<a class="pm-act wa" href="' + escapeHtml(wa) + '" target="_blank" rel="noopener">' + ICONS.wa + 'WhatsApp</a>' : '',
    tel ? '<a class="pm-act call" href="' + escapeHtml(tel) + '">' + ICONS.call + 'Call</a>' : '',
    mail ? '<a class="pm-act mail" href="' + escapeHtml(mail) + '">' + ICONS.mail + 'Email</a>' : '',
  ].filter(Boolean).join('');

  root.innerHTML =
    '<div class="pm-profile">' +
    '<div class="pm-profile-card">' +
    '<div class="pm-profile-photo">' +
    (cover ? '<img alt="' + escapeHtml(name) + '" src="' + escapeHtml(cover) + '">' : '<span class="pm-avatar-xl">' + escapeHtml(initials(name)) + '</span>') +
    '</div>' +
    '<div class="pm-profile-head">' +
    '<span class="pm-badge">' + escapeHtml(positionLabel(row.position)) +
    (row.position === 'elder' && row.elder_department ? ' · ' + escapeHtml(row.elder_department) : '') + '</span>' +
    '<h1>' + escapeHtml(name) + '</h1>' +
    '<p class="pm-profile-church">' + escapeHtml(row.church_name || 'C&S Bible Church') + '</p>' +
    (place ? '<p class="pm-profile-place">' + escapeHtml(place) + '</p>' : '') +
    (actions ? '<div class="pm-pastor-actions" style="margin-top:.9rem">' + actions + '</div>' : '') +
    '</div></div>' +

    (row.biography ? '<section class="pm-card pm-profile-section"><h2>Biography</h2><p class="pm-prose">' + escapeHtml(row.biography) + '</p></section>' : '') +

    (programmes.length ? '<section class="pm-card pm-profile-section"><h2>Weekly programmes</h2><ul class="pm-schedule">' + programmeBlocks + '</ul></section>' : '') +

    (gallery.length > 1 ? '<section class="pm-card pm-profile-section"><h2>Photographs</h2><div class="pm-gallery">' +
      gallery.map((src, index) => '<button type="button" class="pm-gallery-item" data-src="' + escapeHtml(src) + '" aria-label="Photograph ' + (index + 1) + '"><img alt="" loading="lazy" src="' + escapeHtml(src) + '"></button>').join('') +
      '</div></section>' : '') +

    ((row.church_address || churchPhotoUrl) ?
      '<section class="pm-card pm-profile-section"><h2>Church</h2>' +
      (row.church_address ? '<p class="pm-prose">' + escapeHtml(row.church_address) + '</p>' : '') +
      (churchPhotoUrl ? '<button type="button" class="pm-church-photo" data-src="' + escapeHtml(churchPhotoUrl) + '"><img alt="' + escapeHtml(row.church_name || 'Church') + '" loading="lazy" src="' + escapeHtml(churchPhotoUrl) + '"></button>' : '') +
      '</section>' : '') +

    '<p class="pm-note" style="text-align:center">Published by the church office of C&amp;S Bible Church.</p>' +
    '<div style="text-align:center"><a class="pm-secondary" href="./pastors.html">Back to all pastors</a></div>' +
    '</div>';

  const coverImg = root.querySelector('.pm-profile-photo img');
  if (coverImg) coverImg.addEventListener('click', () => openLightbox(coverImg.src));

  const churchButton = root.querySelector('.pm-church-photo');
  if (churchButton) {
    const image = churchButton.querySelector('img');
    image.src = churchButton.dataset.src;
    churchButton.addEventListener('click', () => openLightbox(churchButton.dataset.src));
  }

  root.querySelectorAll('.pm-gallery-item').forEach((button) => {
    button.addEventListener('click', () => openLightbox(button.dataset.src));
  });

  root.hidden = false;
  status.hidden = true;
}

async function load() {
  const id = new URLSearchParams(window.location.search).get('id') || '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    status.textContent = 'This profile link is incomplete.';
    status.className = 'pm-empty show';
    return;
  }
  if (!isConfigured()) {
    status.textContent = 'The pastors directory is not connected yet.';
    return;
  }
  try {
    const row = await rpc('pastor_public_profile', { p_id: id });
    if (!row) {
      status.innerHTML = 'This profile is not published. It may have been removed or set back to review.<br><a href="./pastors.html">See all pastors</a>';
      status.className = 'pm-empty show';
      return;
    }
    document.title = row.full_name + ' · Lightbearer';
    render(row);
  } catch (error) {
    status.textContent = error.message || 'This profile could not be loaded.';
    status.className = 'pm-empty show';
  }
}

load();
