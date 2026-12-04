import { pastorSession, pastorSignIn } from './pastor-portal-auth.js';
import { validateIdentifier } from './pastor-auth-rules.js';

// Pastor Portal sign-in: email address OR registered surname plus password.
// Password field is visible from the first paint; there is no lookup step, no
// OTP and no verification link. A stored session skips the form entirely.

const form = document.querySelector('#pastor-auth-form');
const identifier = document.querySelector('#pastor-identifier');
const password = document.querySelector('#pastor-password');
const button = document.querySelector('#auth-submit');
const message = document.querySelector('#auth-message');

function say(text, kind = 'error') {
  if (!message) return;
  message.textContent = text || '';
  message.dataset.kind = text ? kind : '';
  message.classList.toggle('is-error', kind === 'error' && !!text);
}

function busy(state) {
  if (!button) return;
  button.disabled = state;
  button.textContent = state ? 'Signing you in…' : 'Log in';
}

const params = new URLSearchParams(location.search);
const preset = params.get('email') || params.get('identifier') || '';
if (preset && identifier) identifier.value = preset;

// Already signed in on this device: go straight to the portal.
pastorSession().then((user) => {
  if (user) location.replace('./pastor-dashboard.html');
}).catch(() => {});

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  say('');
  const who = String(identifier?.value || '').trim();
  const problem = validateIdentifier(who);
  if (problem) { say(problem); identifier?.focus(); return; }
  if (!password?.value) { say('Enter your password.'); password?.focus(); return; }
  if (password.value.length < 8) { say('Passwords are at least 8 characters long.'); password?.focus(); return; }

  busy(true);
  try {
    await pastorSignIn(who, password.value);
    say('Signed in. Opening your portal…', 'ok');
    location.replace('./pastor-dashboard.html');
  } catch (error) {
    const detail = String(error?.message || '');
    if (/rate|too many|many attempts/i.test(detail)) {
      say('Too many attempts. Wait a few minutes, then try again.');
    } else if (/password|credential|invalid/i.test(detail)) {
      say('That email or surname and password do not match. Check them and try again.');
    } else {
      say(detail || 'We could not sign you in. Please try again.');
    }
    busy(false);
  }
});
