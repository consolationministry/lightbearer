import { isConfigured, newFolder, resizeImage, rpc, uploadPhoto } from './pastor-api.js';
import { digits, escapeHtml, timeRange } from './pastor-format.js';
import { pastorCreateAccount, pastorStoreSession } from './pastor-portal-auth.js';
import { passwordProblem, passwordStrength } from './pastor-auth-rules.js';

const form = document.querySelector('#pastor-form');
const submitButton = document.querySelector('#submit-button');
const submitStatus = document.querySelector('#submit-status');
const passwordInput = document.querySelector('#portal-password');
const passwordConfirm = document.querySelector('#portal-password-confirm');
const passwordMeter = document.querySelector('#password-meter');
const passwordHint = document.querySelector('#password-hint');
const photoGrid = document.querySelector('#photo-grid');
const churchWrap = document.querySelector('#church-photo-wrap');
const programmeList = document.querySelector('#programme-list');
const reviewBody = document.querySelector('#review-body');
const photoStatus = document.querySelector('#photo-status');
const stateInput = form.elements.state;
const lgaInput = form.elements.lga;

const MAX_PHOTOS = 5;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const photos = [];
let churchPhoto = null;
let programmes = [{ service_name: '', service_title: '', day_of_week: '', start_time: '', end_time: '' }];
let locations = null;
let submitting = false;

function positionsState() {
  return (form.querySelector('input[name="position"]:checked') || {}).value || 'pastor';
}

function setStatus(element, message, kind) {
  if (!element) return;
  element.textContent = message || '';
  element.className = 'pm-status' + (message ? ' show ' + (kind || 'info') : '');
}

/* ------------------------------------------------------------------ states */
const stateHint = document.querySelector('#state-hint');
const lgaHint = document.querySelector('#lga-hint');

function fallbackToTyping(message) {
  // If the Nigerian locations file cannot load, keep the form usable by
  // swapping the two dropdowns for plain text fields (same field names).
  [['state', 'State', 40], ['lga', 'Local Government Area', 60]].forEach(([name, label, max]) => {
    const field = form.elements[name];
    if (!field || field.tagName !== 'SELECT') return;
    const input = document.createElement('input');
    input.type = 'text';
    input.name = name;
    input.maxLength = max;
    input.required = true;
    input.placeholder = 'Type the ' + label.toLowerCase();
    input.value = field.value || '';
    field.parentElement.replaceWith(input);
  });
  if (lgaHint) lgaHint.textContent = message;
}

async function loadLocations() {
  try {
    const response = await fetch('./data/nigeria-locations.json', { cache: 'force-cache' });
    if (!response.ok) throw new Error('locations');
    const data = await response.json();
    locations = Array.isArray(data.states) ? data.states : null;
  } catch {
    locations = null;
  }
  if (!locations || !locations.length) {
    locations = null;
    fallbackToTyping('The state list could not load, so type the state and Local Government Area for now.');
    return;
  }
  if (stateInput.tagName === 'SELECT') {
    stateInput.innerHTML = '<option value="">Choose a state</option>' +
      locations.map((entry) => '<option value="' + escapeHtml(entry.name) + '">' + escapeHtml(entry.name) + '</option>').join('');
    if (stateHint) stateHint.textContent = locations.length + ' states and the FCT. Choose from the list.';
  }
}

function stateEntry(value) {
  if (!locations || !value) return null;
  const needle = String(value).trim().toLowerCase();
  return locations.find((entry) => entry.name.toLowerCase() === needle) || null;
}

function refreshLgas() {
  if (!locations || !lgaInput || lgaInput.tagName !== 'SELECT') return;
  const entry = stateEntry(stateInput.value);
  const previous = lgaInput.value;
  if (!entry) {
    lgaInput.innerHTML = '<option value="">Choose a state first</option>';
    lgaInput.value = '';
    lgaInput.disabled = true;
    if (lgaHint) lgaHint.textContent = 'Local Government Areas load automatically when you choose a state.';
    return;
  }
  lgaInput.innerHTML = '<option value="">Choose an LGA</option>' +
    entry.lgas.map((l) => '<option value="' + escapeHtml(l.name) + '">' + escapeHtml(l.name) + '</option>').join('');
  lgaInput.disabled = false;
  const match = entry.lgas.find((l) => l.name.toLowerCase() === String(previous).trim().toLowerCase());
  lgaInput.value = match ? match.name : '';
  if (lgaHint) lgaHint.textContent = entry.lgas.length + ' Local Government Areas in ' + entry.name + '.';
}

stateInput.addEventListener('change', () => { refreshLgas(); updateProgress(); review(); });

/* ------------------------------------------------------------------ photos */
function renderPhotos() {
  photoGrid.innerHTML = '';
  photos.forEach((photo, index) => {
    const figure = document.createElement('figure');
    figure.className = 'pm-thumb';
    figure.innerHTML = '<img alt="" src="' + photo.preview + '">' +
      '<button type="button" aria-label="Remove photograph ' + (index + 1) + '">&times;</button>' +
      (index === 0 ? '<span class="pm-thumb-tag">Profile</span>' : '');
    figure.querySelector('button').addEventListener('click', () => {
      photos.splice(index, 1);
      renderPhotos();
    });
    photoGrid.appendChild(figure);
  });

  if (photos.length < MAX_PHOTOS) {
    const add = document.createElement('label');
    add.className = 'pm-photo-add';
    add.innerHTML = '<span>+</span>Add photo (' + photos.length + '/' + MAX_PHOTOS + ')' +
      '<input type="file" accept="image/*" multiple>';
    add.querySelector('input').addEventListener('change', async (event) => {
      const files = Array.from(event.target.files || []);
      event.target.value = '';
      if (!files.length) return;
      setStatus(photoStatus, 'Preparing photographs…', 'info');
      const failed = [];
      for (const file of files) {
        if (photos.length >= MAX_PHOTOS) break;
        try {
          const blob = await resizeImage(file, 1400, 0.84);
          photos.push({ blob, preview: URL.createObjectURL(blob) });
        } catch (error) {
          failed.push(error.message || 'A photograph could not be read.');
        }
        if (photos.length === MAX_PHOTOS) break;
      }
      renderPhotos();
      if (failed.length) {
        const added = photos.length ? ' The other photographs were added.' : '';
        setStatus(photoStatus, failed[0] + added, 'error');
      } else if (photos.length) {
        setStatus(photoStatus, photos.length + (photos.length === 1 ? ' photograph added.' : ' photographs added.'), 'ok');
      }
    });
    photoGrid.appendChild(add);
  }
}

function renderChurchPhoto() {
  churchWrap.innerHTML = '';
  if (churchPhoto) {
    const figure = document.createElement('figure');
    figure.className = 'pm-thumb wide';
    figure.innerHTML = '<img alt="" src="' + churchPhoto.preview + '"><button type="button" aria-label="Remove church photograph">&times;</button>';
    figure.querySelector('button').addEventListener('click', () => {
      churchPhoto = null;
      renderChurchPhoto();
    });
    churchWrap.appendChild(figure);
    return;
  }
  const add = document.createElement('label');
  add.className = 'pm-photo-add wide';
  add.innerHTML = '<span>+</span>Church photo<input type="file" accept="image/*">';
  add.querySelector('input').addEventListener('change', async (event) => {
    const file = (event.target.files || [])[0];
    event.target.value = '';
    if (!file) return;
    try {
      const blob = await resizeImage(file, 1600, 0.82);
      churchPhoto = { blob, preview: URL.createObjectURL(blob) };
      renderChurchPhoto();
    } catch (error) {
      setStatus(photoStatus, error.message, 'error');
    }
  });
  churchWrap.appendChild(add);
}

/* -------------------------------------------------------------- programmes */
function renderProgrammes() {
  programmeList.innerHTML = '';
  programmes.forEach((programme, index) => {
    const block = document.createElement('div');
    block.className = 'pm-programme';
    block.innerHTML =
      '<div class="pm-programme-head"><strong>Programme ' + (index + 1) + '</strong>' +
      (programmes.length > 1 ? '<button type="button" class="pm-link-btn">Remove</button>' : '') + '</div>' +
      '<div class="pm-grid two">' +
      '<label class="pm-field"><span>Service name</span><input data-k="service_name" maxlength="60" placeholder="e.g. Sunday Service" value="' + escapeHtml(programme.service_name) + '"></label>' +
      '<label class="pm-field"><span>Title</span><input data-k="service_title" maxlength="80" placeholder="e.g. Hour of Mercy" value="' + escapeHtml(programme.service_title) + '"></label>' +
      '<label class="pm-field"><span>Day <i class="req">*</i></span><select data-k="day_of_week"><option value="">Choose a day</option>' +
      DAYS.map((d) => '<option' + (programme.day_of_week === d ? ' selected' : '') + '>' + d + '</option>').join('') +
      '</select></label>' +
      '<div class="pm-grid two" style="gap:.85rem">' +
      '<label class="pm-field"><span>Start <i class="req">*</i></span><input data-k="start_time" type="time" step="300" value="' + escapeHtml(programme.start_time) + '"></label>' +
      '<label class="pm-field"><span>End <i class="req">*</i></span><input data-k="end_time" type="time" step="300" value="' + escapeHtml(programme.end_time) + '"></label>' +
      '</div></div>';
    block.querySelectorAll('[data-k]').forEach((field) => {
      const sync = () => { programmes[index][field.dataset.k] = field.value; };
      field.addEventListener('input', sync);
      field.addEventListener('change', sync);
    });
    const remove = block.querySelector('.pm-link-btn');
    if (remove) remove.addEventListener('click', () => { programmes.splice(index, 1); renderProgrammes(); });
    programmeList.appendChild(block);
  });
}

document.querySelector('#add-programme').addEventListener('click', () => {
  programmes.push({ service_name: '', service_title: '', day_of_week: '', start_time: '', end_time: '' });
  renderProgrammes();
});

/* --------------------------------------------------------------- role swap */
function syncRole() {
  const isElder = positionsState() === 'elder';
  document.querySelector('#elder-department-field').hidden = !isElder;
  document.querySelector('#programme-block').hidden = isElder;
  document.querySelector('#ministry-title').textContent = isElder ? 'Elder service' : 'About the minister';
  document.querySelector('#ministry-help').textContent = isElder
    ? 'The department served and a short profile the church can publish.'
    : 'The weekly programmes led and a short profile the church can publish.';
  const chip = document.querySelector('.pm-progress [data-step="5"]');
  if (chip) chip.textContent = '5 · ' + (isElder ? 'Department' : 'Ministry');
  review();
}

form.querySelectorAll('input[name="position"]').forEach((radio) => radio.addEventListener('change', syncRole));

/* -------------------------------------------------------------- validation */
function programmeProblems() {
  if (positionsState() === 'elder') return '';
  const filled = programmes.filter((p) => p.day_of_week || p.start_time || p.end_time);
  if (!filled.length) return 'Add at least one weekly programme.';
  for (const p of filled) {
    if (!p.day_of_week) return 'Choose a day for every programme.';
    if (!/^[0-2][0-9]:[0-5][0-9]$/.test(p.start_time) || !/^[0-2][0-9]:[0-5][0-9]$/.test(p.end_time)) {
      return 'Enter a 24-hour start and end time for every programme.';
    }
    if (Number(p.start_time.slice(0, 2)) > 23) return 'Times must be between 00:00 and 23:59.';
    if (p.end_time <= p.start_time) return 'A programme must end after it starts.';
  }
  const seen = new Set();
  for (const p of filled) {
    const token = p.day_of_week + '|' + p.start_time;
    if (seen.has(token)) return 'Two programmes start at the same time on the same day.';
    seen.add(token);
  }
  return '';
}

function sectionProblems(step, highlight = true) {
  const problems = [];
  const value = (name) => String((form.elements[name] || {}).value || '').trim();
  const mark = (name, bad) => {
    const field = form.elements[name];
    if (highlight && field && field.closest('.pm-field')) field.closest('.pm-field').classList.toggle('invalid', !!bad);
  };
  if (step === 2) {
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value('email'));
    if (value('first_name').length < 2) problems.push('Enter the first name.');
    if (value('surname').length < 2) problems.push('Enter the surname.');
    if (digits(value('phone')).length < 10) problems.push('Enter a valid phone number.');
    if (digits(value('whatsapp')).length < 10) problems.push('Enter a valid WhatsApp number.');
    if (!emailOk) problems.push('Enter a valid email address.');
    mark('first_name', value('first_name').length < 2);
    mark('surname', value('surname').length < 2);
    mark('phone', digits(value('phone')).length < 10);
    mark('whatsapp', digits(value('whatsapp')).length < 10);
    mark('email', !emailOk);
  }
  if (step === 3) {
    if (photos.length < 1) problems.push('Add at least one photograph.');
    if (photos.length > MAX_PHOTOS) problems.push('Use at most five photographs.');
  }
  if (step === 4) {
    const entry = stateEntry(value('state'));
    if (value('church_name').length < 3) problems.push('Enter the church name.');
    if (!value('state')) problems.push('Choose a state.');
    else if (locations && !entry) problems.push('Choose a state from the list.');
    if (entry) {
      const names = entry.lgas.map((l) => l.name.toLowerCase());
      if (!value('lga')) problems.push('Choose a Local Government Area.');
      else if (!names.includes(value('lga').toLowerCase())) problems.push('Choose a Local Government Area in ' + entry.name + '.');
    }
    if (value('church_address').length < 6) problems.push('Enter the church address.');
    mark('church_name', value('church_name').length < 3);
    mark('state', locations ? !entry : !value('state'));
    mark('lga', entry ? !entry.lgas.some((l) => l.name.toLowerCase() === value('lga').toLowerCase()) : !value('lga'));
    mark('church_address', value('church_address').length < 6);
  }
  if (step === 5) {
    if (value('biography').length < 40) problems.push('Write a biography of at least 40 characters.');
    if (positionsState() === 'elder' && !value('elder_department')) problems.push('Choose the department served.');
    mark('biography', value('biography').length < 40);
    const programmeIssue = programmeProblems();
    if (programmeIssue) problems.push(programmeIssue);
  }
  return problems;
}

function canonicalise() {
  const entry = stateEntry(stateInput.value);
  if (entry) {
    stateInput.value = entry.name;
    const match = entry.lgas.find((l) => l.name.toLowerCase() === lgaInput.value.trim().toLowerCase());
    if (match) lgaInput.value = match.name;
  }
}

/* ------------------------------------------------------------------ review */
function review() {
  if (!reviewBody) return;
  const value = (name) => String((form.elements[name] || {}).value || '').trim();
  const isElder = positionsState() === 'elder';
  const name = [value('first_name'), value('middle_name'), value('surname')].filter(Boolean).join(' ');
  const rows = (pairs) => pairs.filter((pair) => pair[1]).map((pair) =>
    '<div><dt>' + escapeHtml(pair[0]) + '</dt><dd>' + escapeHtml(pair[1]) + '</dd></div>').join('');
  const programmeRows = isElder ? '' : programmes
    .filter((p) => p.day_of_week || p.start_time)
    .map((p) => '<div><dt>' + escapeHtml(p.day_of_week || 'Day') + '</dt><dd>' +
      escapeHtml([p.service_name, p.service_title].filter(Boolean).join(' · ') || 'Programme') + ' · ' +
      escapeHtml(timeRange(p.start_time, p.end_time)) + '</dd></div>').join('');
  reviewBody.innerHTML =
    '<div class="pm-review-block"><h3>' + (isElder ? 'Elder' : 'Pastor') + '</h3><dl>' +
    rows([['Name', name], ['Phone', value('phone')], ['WhatsApp', value('whatsapp')], ['Email', value('email')]]) + '</dl></div>' +
    '<div class="pm-review-block"><h3>Church</h3><dl>' +
    rows([['Church', value('church_name')], ['State', value('state')], ['LGA', value('lga')], ['Town', value('town')], ['Address', value('church_address')]]) +
    '</dl></div>' +
    '<div class="pm-review-block"><h3>Profile</h3><dl>' +
    (isElder
      ? rows([['Department', value('elder_department')]])
      : rows([['Programmes', programmes.filter((p) => p.start_time).length + ' weekly']])) +
    (value('biography') ? rows([['Biography', value('biography')]]) : '') +
    programmeRows + '</dl></div>' +
    '<div class="pm-review-block"><h3>Photographs</h3><dl><div><dt>Profile photos</dt><dd>' +
    photos.length + ' uploaded' + (churchPhoto ? ', plus a church photograph' : '') + '</dd></div></dl></div>';
}

form.addEventListener('input', (event) => {
  const holder = event.target.closest('.pm-field');
  if (holder) holder.classList.remove('invalid');
  if (event.target.name === 'biography') {
    document.querySelector('#bio-count').textContent = event.target.value.length + ' / 1500';
  }
  updateProgress();
  review();
});

function updateProgress() {
  document.querySelectorAll('.pm-progress [data-step]').forEach((chip) => {
    const step = Number(chip.dataset.step);
    const done = step === 1 ? true : step === 6 ? false : sectionProblems(step, false).length === 0;
    chip.classList.toggle('done', done);
  });
}

/* ------------------------------------------------------------------ submit */
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submitting) return;
  canonicalise();

  const order = [[2, 'personal'], [3, 'photos'], [4, 'church'], [5, 'ministry']];
  for (const [step, id] of order) {
    const problems = sectionProblems(step);
    if (problems.length) {
      setStatus(submitStatus, problems[0], 'error');
      const section = document.querySelector('#section-' + id);
      if (section) section.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
  }
  const passwordIssue = passwordProblem(passwordInput.value, { requireStrong: true });
  if (passwordIssue) {
    setStatus(submitStatus, 'Password: ' + passwordIssue, 'error');
    passwordInput.focus();
    return;
  }
  if (passwordInput.value !== passwordConfirm.value) {
    setStatus(submitStatus, 'The two passwords do not match.', 'error');
    passwordConfirm.focus();
    return;
  }
  if (!form.elements.consent.checked) {
    setStatus(submitStatus, 'Please give permission to publish the profile.', 'error');
    return;
  }
  if (!isConfigured()) {
    setStatus(submitStatus, 'The pastors directory is not connected yet, so this form cannot submit. Please contact the church office.', 'error');
    return;
  }

  submitting = true;
  submitButton.disabled = true;
  submitButton.textContent = 'Uploading photographs…';
  setStatus(submitStatus, 'Preparing your submission. Keep this page open.', 'info');

  try {
    const folder = newFolder();
    const uploaded = [];
    for (let i = 0; i < photos.length; i += 1) {
      submitButton.textContent = 'Uploading photographs ' + (i + 1) + ' of ' + photos.length + '…';
      uploaded.push(await uploadPhoto(photos[i].blob, folder, 'profile-' + (i + 1)));
    }
    let churchPath = '';
    if (churchPhoto) {
      submitButton.textContent = 'Uploading church photograph…';
      churchPath = await uploadPhoto(churchPhoto.blob, folder, 'church');
    }

    submitButton.textContent = 'Sending to the church office…';
    const isElder = positionsState() === 'elder';
    const payload = {
      position: positionsState(),
      first_name: form.elements.first_name.value.trim(),
      middle_name: form.elements.middle_name.value.trim(),
      surname: form.elements.surname.value.trim(),
      phone: form.elements.phone.value.trim(),
      whatsapp: form.elements.whatsapp.value.trim(),
      email: form.elements.email.value.trim(),
      consent: true,
      consent_public: true,
      biography: form.elements.biography.value.trim(),
      elder_department: isElder ? form.elements.elder_department.value : '',
      church_name: form.elements.church_name.value.trim(),
      country: 'Nigeria',
      state: form.elements.state.value.trim(),
      lga: form.elements.lga.value.trim(),
      town: form.elements.town.value.trim(),
      church_address: form.elements.church_address.value.trim(),
      church_photo_path: churchPath,
      photos: uploaded,
      programmes: isElder ? [] : programmes.filter((p) => p.day_of_week && p.start_time && p.end_time),
    };
    submitButton.textContent = 'Creating your portal login…';
    const result = await pastorCreateAccount(payload, passwordInput.value);
    if (result && result.signed_in && result.access_token && result.refresh_token) {
      try {
        pastorStoreSession({
          access_token: result.access_token,
          refresh_token: result.refresh_token,
          expires_in: result.expires_in,
          token_type: result.token_type,
          user: result.user,
        });
      } catch { /* the success page offers a Login button either way */ }
    }
    const receipt = {
      reference: result.receipt.reference,
      name: [payload.first_name, payload.surname].filter(Boolean).join(' '),
      position: payload.position,
      church: payload.church_name,
      surname: result.receipt.surname || payload.surname,
      email: payload.email,
      signed_in: !!(result && result.signed_in),
    };
    try { sessionStorage.setItem('lb-pastor-receipt', JSON.stringify(receipt)); } catch { /* private mode */ }
    setStatus(submitStatus, 'Submitted. Taking you to the confirmation…', 'ok');
    window.location.replace('./pastor-registration-success.html');
  } catch (error) {
    setStatus(submitStatus, error.message || 'We could not submit the form. Please try again.', 'error');
    submitButton.disabled = false;
    submitButton.textContent = 'Submit registration';
    submitting = false;
  }
});

/* ------------------------------------------------------------------ password */
function paintPasswordMeter() {
  const value = passwordInput.value;
  if (!passwordMeter) return;
  if (!value) {
    passwordMeter.dataset.score = '0';
    passwordHint.textContent = 'Use at least 8 characters, with letters and a number. You will stay signed in on this device after the first login.';
    return;
  }
  const strength = passwordStrength(value);
  passwordMeter.dataset.score = String(strength.score);
  passwordHint.textContent = strength.score >= 3
    ? 'Good password. You will stay signed in on this device after the first login.'
    : 'Add a few more characters, or mix letters with numbers, for a stronger password.';
}
if (passwordInput) {
  passwordInput.addEventListener('input', paintPasswordMeter);
  passwordConfirm.addEventListener('input', () => {
    passwordConfirm.setCustomValidity(
      passwordConfirm.value && passwordConfirm.value !== passwordInput.value ? 'Passwords do not match.' : ''
    );
  });
}

/* -------------------------------------------------------------------- init */
renderPhotos();
renderChurchPhoto();
renderProgrammes();
syncRole();
loadLocations().then(() => refreshLgas());
