import { pastorSession, pastorTempPasswordSet, pastorTempPasswordStep } from './pastor-portal-auth.js';
import { passwordProblem, passwordStrength, looksLikeEmail } from './pastor-auth-rules.js';

// Pastor Portal: first-password setup for pastors who registered before passwords.
//
// Step 1 asks only for the registered email and always answers the same way, so this
// page cannot be used to discover which emails are registered.
//
// Step 2 needs the temporary password the church office gives out by phone or WhatsApp.
// It is checked on the server against a server-side secret, and passing it burns
// nothing: a reload or a mistyped new password costs the pastor nothing.
//
// Step 3 sets the pastor's own password. The temporary password is single-use per
// registration, so the same one cannot be replayed against the same registration.

const form = document.querySelector('#setup-form');
const stepOne = document.querySelector('#setup-step-one');
const stepTwo = document.querySelector('#setup-step-two');
const stepThree = document.querySelector('#setup-step-three');
const tabOne = document.querySelector('#setup-tab-one');
const tabTwo = document.querySelector('#setup-tab-two');
const tabThree = document.querySelector('#setup-tab-three');
const emailInput = document.querySelector('#setup-email');
const emailShown = document.querySelector('#setup-email-shown');
const temporaryInput = document.querySelector('#setup-temporary');
const toggleTemporary = document.querySelector('#setup-toggle-temporary');
const passwordInput = document.querySelector('#setup-password');
const confirmInput = document.querySelector('#setup-password-confirm');
const continueButton = document.querySelector('#setup-continue');
const verifyButton = document.querySelector('#setup-verify');
const submitButton = document.querySelector('#setup-submit');
const toggle = document.querySelector('#setup-toggle');
const changeEmail = document.querySelector('#setup-change-email');
const messageOne = document.querySelector('#setup-message');
const messageTwo = document.querySelector('#setup-message-two');
const messageThree = document.querySelector('#setup-message-three');
const strength = document.querySelector('#setup-strength');
const strengthLabel = document.querySelector('#setup-strength-label');

const NEUTRAL_STEP_TWO =
  'If that address is on a pastor registration that is still waiting for a password, the church office ' +
  'will have given you a temporary password. Enter it here. This page cannot confirm email addresses over ' +
  'the internet, so the office checks your registration for you.';

let email = '';
let temporaryPassword = '';

function say(box, text, kind = 'error') {
  if (!box) return;
  box.textContent = text || '';
  box.classList.toggle('show', !!text);
  box.classList.toggle('error', !!text && kind === 'error');
  box.classList.toggle('info', !!text && kind === 'info');
  box.classList.toggle('ok', !!text && kind === 'ok');
}

function busy(button, state, labelIdle, labelBusy) {
  if (!button) return;
  button.disabled = state;
  button.textContent = state ? labelBusy : labelIdle;
}

// stage: 1 email, 2 temporary password, 3 new password.
function showStage(stage) {
  if (stepOne) stepOne.hidden = stage !== 1;
  if (stepTwo) stepTwo.hidden = stage !== 2;
  if (stepThree) stepThree.hidden = stage !== 3;

  const tabs = [tabOne, tabTwo, tabThree];
  tabs.forEach((tab, index) => {
    if (!tab) return;
    const position = index + 1;
    tab.classList.toggle('is-active', position === stage);
    tab.classList.toggle('is-done', position < stage);
    tab.setAttribute('aria-current', position === stage ? 'step' : 'false');
  });
}

function currentStage() {
  if (stepThree && !stepThree.hidden) return 3;
  if (stepTwo && !stepTwo.hidden) return 2;
  return 1;
}

function resetToEmail(focus = true) {
  email = '';
  temporaryPassword = '';
  if (temporaryInput) temporaryInput.value = '';
  if (passwordInput) passwordInput.value = '';
  if (confirmInput) confirmInput.value = '';
  if (strength) strength.dataset.score = '0';
  if (strengthLabel) strengthLabel.textContent = '';
  say(messageOne, '');
  say(messageTwo, '');
  say(messageThree, '');
  showStage(1);
  if (focus) emailInput?.focus();
}

// Already signed in on this device: no need to set a password again.
pastorSession().then((user) => {
  if (user) location.replace('./pastor-dashboard.html');
}).catch(() => {});

const params = new URLSearchParams(location.search);
const preset = (params.get('email') || '').trim();
if (preset && emailInput) emailInput.value = preset;

toggle?.addEventListener('click', () => {
  if (!passwordInput) return;
  const showing = passwordInput.type === 'text';
  passwordInput.type = showing ? 'password' : 'text';
  toggle.textContent = showing ? 'SHOW' : 'HIDE';
  toggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
});

toggleTemporary?.addEventListener('click', () => {
  if (!temporaryInput) return;
  const showing = temporaryInput.type === 'text';
  temporaryInput.type = showing ? 'password' : 'text';
  toggleTemporary.textContent = showing ? 'SHOW' : 'HIDE';
  toggleTemporary.setAttribute('aria-label', showing ? 'Show temporary password' : 'Hide temporary password');
});

changeEmail?.addEventListener('click', () => resetToEmail());

passwordInput?.addEventListener('input', () => {
  const value = passwordInput.value;
  const score = value ? passwordStrength(value).score : 0;
  if (strength) strength.dataset.score = String(score);
  if (strengthLabel) strengthLabel.textContent = value ? passwordStrength(value).label || '' : '';
});

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const stage = currentStage();

  // ---- Step 1: the registered email. The answer never reveals whether it is known.
  if (stage === 1) {
    say(messageOne, '');
    const value = String(emailInput?.value || '').trim().toLowerCase();
    if (!value) { say(messageOne, 'Enter the email address you registered with.'); emailInput?.focus(); return; }
    if (!looksLikeEmail(value)) { say(messageOne, 'That does not look like an email address. Check it and try again.'); emailInput?.focus(); return; }

    email = value;
    busy(continueButton, true, 'Continue', 'Please wait…');
    try {
      const data = await pastorTempPasswordStep(value);
      if (emailShown) emailShown.textContent = value;
      showStage(2);
      say(messageTwo, '', 'info');
      say(messageOne, '');
      temporaryInput?.focus();
      // The neutral text above is shown on the step itself; only a server hint replaces it.
      const hint = document.querySelector('#setup-temporary-hint');
      if (hint && data?.message) hint.textContent = data.message;
    } catch (error) {
      const detail = String(error?.message || '');
      if (/rate|too many|many attempts/i.test(detail)) {
        say(messageOne, 'Too many attempts. Wait a few minutes, then try again.');
      } else if (!detail) {
        showStage(2);
        if (emailShown) emailShown.textContent = value;
        temporaryInput?.focus();
      } else {
        say(messageOne, detail);
      }
    } finally {
      busy(continueButton, false, 'Continue', 'Please wait…');
    }
    return;
  }

  // ---- Step 2: the temporary password. Checked on the server, burns nothing.
  if (stage === 2) {
    say(messageTwo, '');
    if (!email) { resetToEmail(); say(messageOne, 'Enter your registered email address again.'); return; }

    const temporary = String(temporaryInput?.value || '').trim();
    if (!temporary) {
      say(messageTwo, 'Enter the temporary password the church office gave you.');
      temporaryInput?.focus();
      return;
    }

    busy(verifyButton, true, 'Continue', 'Checking…');
    try {
      const data = await pastorTempPasswordStep(email, temporary);
      temporaryPassword = temporary;
      if (data?.pastor?.reference && emailShown) {
        emailShown.textContent = `${email} · ${data.pastor.reference}`;
      }
      if (temporaryInput) temporaryInput.value = '';
      showStage(3);
      say(messageThree, '', 'info');
      passwordInput?.focus();
    } catch (error) {
      const detail = String(error?.message || '');
      if (/rate|too many|many attempts/i.test(detail)) {
        say(messageTwo, 'Too many attempts. Wait a few minutes, then try again.');
      } else {
        say(messageTwo, detail || 'That did not match. Check the temporary password and try again.');
      }
      temporaryInput?.select?.();
    } finally {
      busy(verifyButton, false, 'Continue', 'Checking…');
    }
    return;
  }

  // ---- Step 3: the pastor's own password. The temporary password is spent here.
  say(messageThree, '');
  const password = String(passwordInput?.value || '');
  const confirm = String(confirmInput?.value || '');

  if (!email || !temporaryPassword) {
    resetToEmail();
    say(messageOne, 'Start again with your email address and the temporary password.');
    return;
  }
  const problem = passwordProblem(password, { requireStrong: true });
  if (problem) { say(messageThree, problem); passwordInput?.focus(); return; }
  if (password !== confirm) { say(messageThree, 'The two passwords do not match.'); confirmInput?.focus(); return; }
  if (password === temporaryPassword) {
    say(messageThree, 'Choose a password that is different from the temporary one.');
    passwordInput?.focus();
    return;
  }

  busy(submitButton, true, 'Save password and sign me in', 'Saving your password…');
  try {
    const data = await pastorTempPasswordSet(email, temporaryPassword, password);
    if (data?.session) {
      say(messageThree, 'Password saved. Opening your portal…', 'ok');
      location.replace('./pastor-dashboard.html');
      return;
    }
    say(messageThree, data?.message || 'Password saved. Sign in with this email address and your new password.', 'ok');
    temporaryPassword = '';
    setTimeout(() => location.replace('./pastor-login.html?email=' + encodeURIComponent(email)), 1400);
  } catch (error) {
    const detail = String(error?.message || '');
    if (/rate|too many|many attempts/i.test(detail)) {
      say(messageThree, 'Too many attempts. Wait a few minutes, then try again.');
    } else if (/already been used/i.test(detail)) {
      // The registration's one use is gone: signing in is the right next move now.
      say(messageThree, detail, 'info');
      setTimeout(() => location.replace('./pastor-login.html?email=' + encodeURIComponent(email)), 2200);
    } else {
      say(messageThree, detail || 'We could not save your password. Please try again.');
    }
  } finally {
    busy(submitButton, false, 'Save password and sign me in', 'Saving your password…');
  }
});

// Start on the email step, with the neutral temporary-password text ready in the hint.
const temporaryHint = document.querySelector('#setup-temporary-hint');
if (temporaryHint) temporaryHint.textContent = NEUTRAL_STEP_TWO;
