// Keep minister registration public while blocking every Elders Portal page.
const __lbEldersPage = location.pathname.split('/').pop() || '';
if (/^elders-(admin|login|manage-admins|reviews|password-setup)\.html$/i.test(__lbEldersPage)) {
  location.replace('./portals-disabled.html');
  throw new Error('Lightbearer portals are temporarily unavailable.');
}
// Temporary church-wide portal pause: preserve public pages and all stored records.
if (typeof window !== 'undefined' && /^(admin|elders|pastor)/i.test(location.pathname.split('/').pop() || '')) {
  location.replace("./portals-disabled.html");
  throw new Error('Lightbearer portals are temporarily unavailable.');
}
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../admin/config.js';

const BASE = String(SUPABASE_URL || '').replace(/\/+$/, '');
const STORAGE_KEY = 'lightbearer-elders-session-v1';
let currentAdmin = null;

function storedSession() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); }
  catch { return null; }
}
function saveSession(session) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}
function clearSession() {
  localStorage.removeItem(STORAGE_KEY);
  currentAdmin = null;
}
function authHeaders(token) {
  return {
    apikey: SUPABASE_PUBLISHABLE_KEY,
    Authorization: 'Bearer ' + (token || SUPABASE_PUBLISHABLE_KEY),
    'Content-Type': 'application/json'
  };
}
async function parse(response) {
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch {}
  if (!response.ok) {
    const error = data && (data.msg || data.message || data.error_description || data.error);
    throw new Error(error || 'The authentication request could not be completed.');
  }
  return data;
}
async function refresh(session) {
  if (!session || !session.refresh_token) return null;
  const response = await fetch(BASE + '/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ refresh_token: session.refresh_token })
  });
  if (!response.ok) return null;
  const next = await parse(response);
  saveSession(next);
  return next;
}
async function verify(session) {
  const userResponse = await fetch(BASE + '/auth/v1/user', { headers: authHeaders(session.access_token) });
  const user = await parse(userResponse);
  if (!user || !user.id) throw new Error('Your session is not valid. Please sign in again.');
  const query = '/rest/v1/elders_admin_users?select=user_id,email,role,permissions&user_id=eq.' + encodeURIComponent(user.id) + '&limit=1';
  const membershipResponse = await fetch(BASE + query, { headers: authHeaders(session.access_token) });
  const rows = await parse(membershipResponse);
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error('This account has not been authorised to use the Elders Portal.');
  }
  currentAdmin = { id: user.id, email: user.email || rows[0].email, role: rows[0].role, permissions: rows[0].permissions || {} };
  return currentAdmin;
}
export async function loginElders(email, password) {
  const address = String(email || '').trim().toLowerCase();
  if (!address || !password) throw new Error('Enter your email address and password.');
  const response = await fetch(BASE + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: address, password })
  });
  const session = await parse(response);
  saveSession(session);
  try {
    return await verify(session);
  } catch (error) {
    clearSession();
    throw error;
  }
}
export async function initializeEldersSession() {
  let session = storedSession();
  if (!session) return null;
  try {
    if (!session.access_token || !session.expires_at || session.expires_at * 1000 <= Date.now() + 30000) {
      session = await refresh(session);
    }
    if (!session || !session.access_token) throw new Error('Your session has expired.');
    return await verify(session);
  } catch (error) {
    clearSession();
    return null;
  }
}
export async function requireEldersAdmin() {
  const admin = await initializeEldersSession();
  if (!admin) {
    location.replace('./elders-login.html');
    return null;
  }
  return admin;
}
export function getEldersAccessToken() {
  const session = storedSession();
  return session && session.access_token ? session.access_token : '';
}
export async function logoutElders() {
  const session = storedSession();
  try {
    if (session && session.access_token) {
      await fetch(BASE + '/auth/v1/logout', {
        method: 'POST',
        headers: authHeaders(session.access_token)
      });
    }
  } finally {
    clearSession();
    location.replace('./elders-login.html');
  }
}
