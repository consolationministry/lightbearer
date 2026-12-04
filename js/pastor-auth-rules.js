// Shared, side-effect-free rules for Pastor Portal sign-in and registration.
// Imported by the login page, the registration form and the node tests.
// No DOM access here on purpose.

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function looksLikeEmail(value) {
  return EMAIL_PATTERN.test(normalizeIdentifier(value));
}

export function normalizeIdentifier(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

export function validateIdentifier(value) {
  const identifier = normalizeIdentifier(value);
  if (identifier.length < 2) return 'Enter your registered email address or surname.';
  if (identifier.length > 120) return 'That email address or surname is too long.';
  if (identifier.includes('@') && !EMAIL_PATTERN.test(identifier)) {
    return 'That email address does not look complete. Check it and try again.';
  }
  return '';
}

export function passwordProblem(value, { requireStrong = false } = {}) {
  const password = String(value ?? '');
  if (password.length === 0) return 'Enter your password.';
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > MAX_PASSWORD_LENGTH) return 'That password is too long.';
  if (requireStrong) {
    const hasLetter = /[a-z]/i.test(password);
    const hasNumber = /[0-9]/.test(password);
    if (!hasLetter || !hasNumber) return 'Use letters and at least one number.';
  }
  return '';
}

export function passwordStrength(value) {
  const password = String(value ?? '');
  if (!password) return { score: 0, label: 'Empty' };
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/[0-9]/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  const capped = Math.min(4, score);
  const labels = ['Weak', 'Weak', 'Fair', 'Good', 'Strong'];
  return { score: capped, label: labels[capped] };
}

// Surname sign-in is only safe while it still requires the password. The login
// page uses this to keep the copy honest and the tests use it to lock the rule in.
export function describesPasswordRequired(identifier) {
  return looksLikeEmail(identifier)
    ? 'Signing in with your email address and password.'
    : 'Signing in with your surname and password.';
}
