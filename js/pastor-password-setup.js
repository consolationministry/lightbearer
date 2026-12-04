import { pastorSession, pastorPasswordSetup, pastorPasswordSetupStep } from './pastor-portal-auth.js';
import { passwordProblem, passwordStrength, looksLikeEmail } from './pastor-auth-rules.js';

// Pastor Portal: first-password setup for pastors who registered before passwords.
//
// Step 1 asks only for the registered email and always answers the same way, so this
// page cannot be used to discover which emails are registered. Step 2 needs the
// one-time setup code that an elder or the church office hands over in person, by
// phone or on WhatsApp, plus the new password. No code, no password change.

const form = document.querySelector('#setup-form');
const stepOne = document.querySelector('#setup-step-one');
const stepTwo = document.querySelector('#setup-step-two');
const tabOne = document.querySelector('#setup-tab-one');
const tabTwo = document.querySelector('#setup-tab-two');
const emailInput = document.querySelector('#setup-email');
const emailShown = document.querySelector('#setup-email-shown');
const codeInput = document.querySelector('#setup-code');
const passwordInput = document.querySelector('#setup-password');
const confirmInput = document.querySelector('#setup-password-confirm');
const continueButton = document.querySelector('#setup-continue');
const submitButton = document.querySelector('#setup-submit');
const toggle = document.querySelector('#setup-toggle');
const changeEmail = document.querySelector('#setup-change-email');
const messageOne = document.querySelector('#setup-message');
const messageTwo = document.querySelector('#setup-message-two');
const strength = document.querySelector('#setup-strength');
const strengthLabel = document.querySelector('#setup-strength-label');

const NEUTRAL_STEP_TWO =
  'Enter the setup code the church office gave you, then choose your password. ' +
  'This page cannot confirm email addresses over the internet, so the office will check your registration for you.';

let email = '';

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

function showStep(two) {
  if (stepOne) stepOne.hidden = two;
  if (stepTwo) stepTwo.hidden = !two;
  tabOne?.classList.toggle('is-done', two);
  tabOne?.classList.toggle('is-active', !two);
  tabTwo?.classList.toggle('is-active', two);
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

changeEmail?.addEventListener('click', () => {
  say(messageTwo, '');
  showStep(false);
  emailInput?.focus();
});

passwordInput?.addEventListener('input', () => {
  const value = passwordInput.value;
  const score = value ? passwordStrength(value).score : 0;
  if (strength) strength.dataset.score = String(score);
  if (strengthLabel) strengthLabel.textContent = value ? passwordStrength(value).label || '' : '';
});

codeInput?.addEventListener('input', () => {
  // Keep the typed code readable as LB-XXXX-XXXX while the pastor types.
  const raw = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
  const body = raw.startsWith('LB') ? raw.slice(2) : raw;
  codeInput.value = raw.startsWith('LB')
    ? 'LB-' + body.slice(0, 4) + (body.length > 4 ? '-' + body.slice(4, 8) : '')
    : raw;
});

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const onStepTwo = stepTwo && !stepTwo.hidden;

  if (!onStepTwo) {
    say(messageOne, '');
    const value = String(emailInput?.value || '').trim().toLowerCase();
    if (!value) { say(messageOne, 'Enter the email address you registered with.'); emailInput?.focus(); return; }
    if (!looksLikeEmail(value)) { say(messageOne, 'That does not look like an email address. Check it and try again.'); emailInput?.focus(); return; }

    email = value;
    busy(continueButton, true, 'Continue', 'Checking…');
    try {
      const data = await pastorPasswordSetupStep(value);
      if (emailShown) emailShown.textContent = value;
      showStep(true);
      say(messageTwo, data?.message || NEUTRAL_STEP_TWO, 'info');
      codeInput?.focus();
    } catch (error) {
      const detail = String(error?.message || '');
      if (/rate|too many|many attempts/i.test(detail)) {
        say(messageOne, 'Too many attempts. Wait a few minutes, then try again.');
      } else {
        say(messageOne, detail || 'We could not check that just now. Please try again.');
      }
    } finally {
      busy(continueButton, false, 'Continue', 'Checking…');
    }
    return;
  }

  say(messageTwo, '');
  const code = String(codeInput?.value || '').trim();
  const password = String(passwordInput?.value || '');
  const confirm = String(confirmInput?.value || '');

  if (!email) { showStep(false); say(messageOne, 'Enter your registered email address again.'); return; }
  if (code.replace(/[^A-Za-z0-9]/g, '').length < 6) {
    say(messageTwo, 'Enter the full setup code the church office gave you.');
    codeInput?.focus();
    return;
  }
  const problem = passwordProblem(password, { requireStrong: true });
  if (problem) { say(messageTwo, problem); passwordInput?.focus(); return; }
  if (password !== confirm) { say(messageTwo, 'The two passwords do not match.'); confirmInput?.focus(); return; }

  busy(submitButton, true, 'Save password and sign me in', 'Saving your password…');
  try {
    const data = await pastorPasswordSetup(email, code, password);
    if (data?.session) {
      say(messageTwo, 'Password saved. Opening your portal…', 'ok');
      location.replace('./pastor-dashboard.html');
      return;
    }
    say(messageTwo, 'Password saved. Sign in with this email address and your new password.', 'ok');
    setTimeout(() => location.replace('./pastor-login.html?email=' + encodeURIComponent(email)), 1400);
  } catch (error) {
    const detail = String(error?.message || '');
    if (/rate|too many|many attempts/i.test(detail)) {
      say(messageTwo, 'Too many attempts. Wait a few minutes, then try again.');
    } else {
      say(messageTwo, detail || 'We could not save your password. Please try again.');
    }
  } finally {
    busy(submitButton, false, 'Save password and sign me in', 'Saving your password…');
  }
});
