import { isConfigured, photoUrl, rpc } from './pastor-api.js';
import { escapeHtml, initials, mailLink, positionLabel, shortDate, telLink, waLink } from './pastor-format.js';

const grid = document.querySelector('#directory');
const emptyBox = document.querySelector('#dir-empty');

const ICONS = {
  wa: '<svg viewBox="0 0 24 24"><path d="M21 11.8a8.5 8.5 0 0 1-12.6 7.4L3 21l1.9-5.2A8.5 8.5 0 1 1 21 11.8Z"/><path d="M8.8 8.2c.3-.6.9-.6 1.2-.2l.9 1.6c.2.3.1.6-.1.9l-.5.6c.6 1.2 1.5 2 2.7 2.5l.6-.5c.3-.2.6-.3.9-.1l1.6.9c.4.3.4 1-.2 1.3-.8.5-1.9.6-3-.1-1.6-.9-2.9-2.2-3.7-3.8-.6-1.1-.5-2.2-.4-3.1Z"/></svg>',
  call: '<svg viewBox="0 0 24 24"><path d="M6.5 3.5h3l1.5 4-2 1.3a11 11 0 0 0 6.2 6.2l1.3-2 4 1.5v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7a2 2 0 0 1 2-2.2Z"/></svg>',
  mail: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/></svg>',
};

let requestId = 0;

function card(row) {
  const name = row.full_name || '';
  const place = [row.town, row.state].filter(Boolean).join(', ');
  const wa = waLink(row.whatsapp || row.phone);
  const tel = telLink(row.phone || row.whatsapp);
  const mail = mailLink(row.email);
  const photo = photoUrl(row.photo);
  const actions = [
    wa ? '<a class="pm-act wa" href="' + escapeHtml(wa) + '" target="_blank" rel="noopener">' + ICONS.wa + 'WhatsApp</a>' : '',
    tel ? '<a class="pm-act call" href="' + escapeHtml(tel) + '">' + ICONS.call + 'Call</a>' : '',
    mail ? '<a class="pm-act mail" href="' + escapeHtml(mail) + '">' + ICONS.mail + 'Email</a>' : '',
  ].filter(Boolean).join('');
  return '<article class="pm-pastor">' +
    '<div class="pm-pastor-top">' +
    '<div class="pm-avatar">' + (photo ? '<img alt="" loading="lazy" src="' + escapeHtml(photo) + '">' : escapeHtml(initials(name))) + '</div>' +
    '<div class="pm-pastor-id"><h3>' + escapeHtml(name) + '</h3>' +
    '<p>' + escapeHtml(row.church_name || 'C&S Bible Church') + '</p>' +
    (place ? '<p>' + escapeHtml(place) + '</p>' : '') +
    '<span class="pm-badge">' + escapeHtml(positionLabel(row.position)) + (row.elder_department && row.position === 'elder' ? ' · ' + escapeHtml(row.elder_department) : '') + '</span>' +
    '</div></div>' +
    (row.biography ? '<p class="pm-pastor-bio">' + escapeHtml(row.biography) + '</p>' : '') +
    (actions ? '<div class="pm-pastor-actions">' + actions + '</div>' : '') +
    '<a class="pm-view" href="./pastor.html?id=' + encodeURIComponent(row.id) + '">View full profile</a>' +
    '</article>';
}

async function load() {
  const id = ++requestId;
  if (!isConfigured()) {
    grid.innerHTML = '';
    emptyBox.hidden = false;
    emptyBox.innerHTML = 'The pastors directory is not connected yet. Please check back later.';
    return;
  }
  try {
    const rows = await rpc('pastor_directory', { p_search: '', p_state: '', p_town: '' });
    if (id !== requestId) return;
    const list = (Array.isArray(rows) ? rows : []).filter(row => String(row.full_name || '').trim().toLowerCase() !== 'daramola peter');
    grid.innerHTML = list.map(card).join('');
    emptyBox.hidden = list.length > 0;
    if (!list.length) {
      emptyBox.innerHTML = 'No published profile matches yet.<br>Profiles appear here once the church office publishes them.';
    }
  } catch (error) {
    if (id !== requestId) return;
    grid.innerHTML = '';
    emptyBox.hidden = false;
    emptyBox.textContent = error.message || 'The directory could not be loaded. Please try again.';
  }
}

load();


// Rotating Scripture quotations in the public directory hero.
const verseText = document.querySelector('#pm-verse-text');
const verseReference = document.querySelector('#pm-verse-reference');
if (verseText && verseReference) {
  const verses = [
    { text: '“Feed the flock of God which is among you…”', reference: '1 Peter 5:2 (KJV)' },
    { text: '“Preach the word; be instant in season, out of season…”', reference: '2 Timothy 4:2 (KJV)' },
    { text: '“Let your light so shine before men…”', reference: 'Matthew 5:16 (KJV)' },
    { text: '“How beautiful are the feet of them that preach the gospel of peace…”', reference: 'Romans 10:15 (KJV)' }
  ];
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let verseIndex = 0;
  let character = verseText.textContent.length;
  let deleting = false;
  let timerId;
  const typeVerse = () => {
    const verse = verses[verseIndex];
    const target = verse.text;
    if (!deleting) {
      character = Math.min(character + 1, target.length);
      verseText.textContent = target.slice(0, character);
      if (character === target.length) {
        verseReference.textContent = verse.reference;
        deleting = true;
        timerId = window.setTimeout(typeVerse, 2600);
        return;
      }
      timerId = window.setTimeout(typeVerse, 48);
      return;
    }
    character = Math.max(0, character - 1);
    verseText.textContent = target.slice(0, character);
    if (character === 0) {
      deleting = false;
      verseIndex = (verseIndex + 1) % verses.length;
      verseReference.textContent = verses[verseIndex].reference;
      timerId = window.setTimeout(typeVerse, 450);
      return;
    }
    timerId = window.setTimeout(typeVerse, 24);
  };
  if (!reduceMotion.matches) {
    verseReference.textContent = verses[0].reference;
    timerId = window.setTimeout(typeVerse, 1800);
    reduceMotion.addEventListener?.('change', event => {
      if (event.matches) {
        window.clearTimeout(timerId);
        verseText.textContent = verses[verseIndex].text;
        verseReference.textContent = verses[verseIndex].reference;
      }
    });
  }
}
