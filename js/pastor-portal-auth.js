// Keep public registration available while blocking all Pastor Portal entry points.
const __lbPortalPage = location.pathname.split('/').pop() || '';
if (/^pastor-(login|dashboard|password-reset|password-setup|payment-callback|receipt|submissions|temp-password|auth-callback)\.html$/i.test(__lbPortalPage)) {
  location.replace('./portals-disabled.html');
  throw new Error('Lightbearer portals are temporarily unavailable.');
}
// Temporary church-wide portal pause: preserve public pages and all stored records.
if (typeof window !== 'undefined' && /^(admin|elders|pastor)/i.test(location.pathname.split('/').pop() || '')) {
  location.replace("./portals-disabled.html");
  throw new Error('Lightbearer portals are temporarily unavailable.');
}
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../admin/config.js';

// Pastor Portal session handling.
//
// Sign-in is email address OR registered surname plus a password. There is no
// passwordless path: the password is checked by the pastor-auth edge function,
// which verifies it against Supabase Auth and only then returns a real session.
//
// "Stay signed in" is a persistent refresh session kept in localStorage. The
// access token still expires (one hour by default) and is refreshed on demand;
// the refresh token is what survives between visits and it can be revoked from
// the Supabase dashboard or by signing out.

const BASE = String(SUPABASE_URL || '').replace(/\/+$/, '');
const STORE = 'lightbearer-pastor-session-v2';
const LEGACY_STORE = 'lightbearer-pastor-session-v1';

function readStore(key) { try { return JSON.parse(localStorage.getItem(key) || 'null') } catch { return null } }
function sessionRead() {
  const current = readStore(STORE);
  if (current) return current;
  // Carry over a session stored by an earlier build so nobody is logged out by the upgrade.
  const legacy = readStore(LEGACY_STORE);
  if (legacy) { try { localStorage.setItem(STORE, JSON.stringify(legacy)); localStorage.removeItem(LEGACY_STORE) } catch {} return legacy }
  return null;
}
function sessionSave(value) { try { localStorage.setItem(STORE, JSON.stringify(value)) } catch { /* private mode */ } }
function sessionClear() { try { localStorage.removeItem(STORE); localStorage.removeItem(LEGACY_STORE) } catch {} }
function headers(token) { return { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + (token || SUPABASE_PUBLISHABLE_KEY), 'Content-Type': 'application/json' } }

async function parse(res) {
  const raw = await res.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null } catch {}
  if (!res.ok) throw new Error((data && (data.msg || data.message || data.error_description || data.error || data.hint)) || 'The request could not be completed.');
  return data;
}

async function rpc(name, args = {}, token = sessionRead()?.access_token) {
  const res = await fetch(BASE + '/rest/v1/rpc/' + name, { method: 'POST', headers: headers(token), body: JSON.stringify(args) });
  return parse(res);
}

function normalizeSession(data) {
  const expiresIn = Number(data.expires_in || 3600);
  return { ...data, expires_in: expiresIn, expires_at: Number(data.expires_at || Math.floor(Date.now() / 1000) + expiresIn) };
}

// Public registration saves a minister submission without creating portal credentials.
export async function pastorCreateAccount(payload) {
  const response = await fetch(BASE + '/functions/v1/pastor-register', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ payload }),
  });
  return parse(response);
}

// Sign-in: email address or surname plus password. No OTP, no email link.
export async function pastorSignIn(identifier, password) {
  const value = String(identifier || '').trim();
  if (value.length < 2) throw new Error('Enter your registered email address or surname.');
  if (!password) throw new Error('Enter your password.');
  const response = await fetch(BASE + '/functions/v1/pastor-auth', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ identifier: value, password }),
  });
  const data = await parse(response);
  if (!data?.access_token || !data?.refresh_token) throw new Error('The sign-in service did not return a session. Please try again.');
  return pastorStoreSession(data);
}

// First-password setup for pastors who registered before passwords existed.
//
// Step 1 sends only the email and always gets the same neutral answer back, so the
// page cannot be used to find out who is registered. Step 2 sends the email plus the
// one-time setup code an Elders administrator issued. Without that code nothing can
// be changed, because owning an email address is not proven by typing it.
export async function pastorPasswordSetupStep(email) {
  const response = await fetch(BASE + '/functions/v1/pastor-password-setup', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ email: String(email || '').trim() }),
  });
  return parse(response);
}

export async function pastorPasswordSetup(email, code, password) {
  const response = await fetch(BASE + '/functions/v1/pastor-password-setup', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      email: String(email || '').trim(),
      code: String(code || '').trim(),
      password: String(password || ''),
    }),
  });
  const data = await parse(response);
  if (data?.access_token && data?.refresh_token) return { ...data, session: pastorStoreSession(data) };
  return data;
}

// Temporary-password setup: a separate endpoint from the setup-code flow above, so
// neither flow can affect the other. Step 1 answers the same way for everyone; step 2
// sends the temporary password the church office handed over and burns nothing; step 3
// carries the pastor's own password and uses up the single chance for that registration.
export async function pastorTempPasswordStep(email, temporaryPassword) {
  const body = { email: String(email || '').trim() };
  if (typeof temporaryPassword === 'string' && temporaryPassword.length) body.temporaryPassword = temporaryPassword;
  const response = await fetch(BASE + '/functions/v1/pastor-temp-password', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
  });
  return parse(response);
}

export async function pastorTempPasswordSet(email, temporaryPassword, password) {
  const response = await fetch(BASE + '/functions/v1/pastor-temp-password', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      email: String(email || '').trim(),
      temporaryPassword: String(temporaryPassword || ''),
      password: String(password || ''),
    }),
  });
  const data = await parse(response);
  if (data?.access_token && data?.refresh_token) return { ...data, session: pastorStoreSession(data) };
  return data;
}

export function pastorStoreSession(data) {
  if (!data?.access_token || !data?.refresh_token) throw new Error('The login service did not return a valid session. Please try again.');
  const session = normalizeSession(data);
  if (data.user) session.user = data.user;
  if (data.pastor) session.pastor = data.pastor;
  sessionSave(session);
  return session;
}

async function refreshSession(session) {
  if (!session?.refresh_token) return null;
  try {
    const response = await fetch(BASE + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });
    if (!response.ok) return null;
    const next = normalizeSession(await parse(response));
    if (!next.refresh_token) next.refresh_token = session.refresh_token;
    if (session.user) next.user = session.user;
    if (session.pastor) next.pastor = session.pastor;
    sessionSave(next);
    return next;
  } catch { return null }
}

// Returns the signed-in user, refreshing the session when the access token has
// expired. Returns null when there is no usable session (expired, revoked or
// signed out), which is the only case that sends a pastor back to the login page.
export async function pastorSession() {
  let session = sessionRead();
  if (!session) return null;
  if (!session.access_token || !session.expires_at || session.expires_at * 1000 < Date.now() + 60000) {
    session = await refreshSession(session);
  }
  if (!session?.access_token) { sessionClear(); return null }
  try {
    const response = await fetch(BASE + '/auth/v1/user', { headers: headers(session.access_token) });
    const user = await parse(response);
    session.user = user;
    sessionSave(session);
    return user;
  } catch {
    sessionClear();
    return null;
  }
}

export async function pastorClaim() { return rpc('pastor_claim_account', {}) }
export async function pastorDashboard() { return rpc('pastor_portal_dashboard', {}) }
export async function pastorRpc(name, args) { return rpc(name, args) }
export function pastorClearSession() { sessionClear() }
export async function pastorSignOut() {
  const session = sessionRead();
  try {
    if (session?.access_token) await fetch(BASE + '/auth/v1/logout', { method: 'POST', headers: headers(session.access_token) });
  } finally { sessionClear(); location.replace('./pastor-login.html') }
}
export function pastorEmail() { return sessionRead()?.user?.email || '' }
export function pastorAccessToken() { return sessionRead()?.access_token || '' }

export async function pastorCompletePasswordReset(accessToken, password) {
  if (!accessToken) throw new Error('The reset link is missing or expired. Request another reset link from the sign-in page.');
  const response = await fetch(BASE + '/auth/v1/user', {
    method: 'PUT',
    headers: headers(accessToken),
    body: JSON.stringify({ password }),
  });
  return parse(response);
}

export async function pastorUploadFile(file, submissionId, category) {
  const session = sessionRead();
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.');
  if (!file || !submissionId) throw new Error('Choose a file to upload.');
  const allowed = category === 'gallery'
    ? ['image/jpeg', 'image/png', 'image/webp']
    : ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/plain'];
  if (!allowed.includes(file.type)) throw new Error('This file type is not supported for this upload.');
  if (file.size > 15 * 1024 * 1024) throw new Error('Each upload must be 15 MB or smaller.');
  const safe = String(file.name || 'file').normalize('NFKD').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-90) || 'file';
  const path = [session.user?.id || '', submissionId, category, crypto.randomUUID() + '-' + safe].join('/');
  const response = await fetch(BASE + '/storage/v1/object/pastor-portal-private/' + path.split('/').map(encodeURIComponent).join('/'), {
    method: 'POST',
    headers: { ...headers(session.access_token), 'Content-Type': file.type, 'x-upsert': 'false', 'cache-control': '3600' },
    body: file,
  });
  return parse(response).then(() => path);
}

export async function pastorSignedFileUrl(path, expiresIn = 3600) {
  const session = sessionRead();
  if (!session?.access_token) throw new Error('Your session has expired.');
  const response = await fetch(BASE + '/storage/v1/object/sign/pastor-portal-private/' + String(path).split('/').map(encodeURIComponent).join('/'), {
    method: 'POST',
    headers: headers(session.access_token),
    body: JSON.stringify({ expiresIn }),
  });
  const data = await parse(response);
  const signed = data.signedURL || data.signedUrl || '';
  if (signed.startsWith('https://') || signed.startsWith('http://')) return signed;
  return BASE + (signed.startsWith('/storage/v1/') ? signed : '/storage/v1' + (signed.startsWith('/') ? signed : '/' + signed));
}
