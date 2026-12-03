import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../admin/config.js';

export const base = String(SUPABASE_URL || '').replace(/\/+$/, '');
export const key = String(SUPABASE_PUBLISHABLE_KEY || '');
export const PHOTO_BUCKET = 'pastor-photos';

export function isConfigured() {
  return /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base) && /^sb_publishable_[A-Za-z0-9_-]+$/.test(key);
}

function headers(extra) {
  return Object.assign({ apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, extra || {});
}

export async function rpc(fn, body, timeout = 20000) {
  if (!isConfigured()) throw new Error('The pastor directory is not connected yet. Please contact the church office.');
  const response = await fetch(base + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!response.ok) {
    const detail = payload && (payload.message || payload.hint || payload.details);
    throw new Error(String(detail || 'Request failed (' + response.status + ')').replace(/^.*?:\s*/, ''));
  }
  return payload;
}

export function photoUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) return path;
  return base + '/storage/v1/object/public/' + PHOTO_BUCKET + '/' + String(path).replace(/^\/+/, '');
}

export async function uploadPhoto(blob, folder, name) {
  const safe = String(name || 'photo').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'photo';
  const path = 'submissions/' + folder + '/' + safe + '-' + Math.random().toString(36).slice(2, 10) + '.jpg';
  const response = await fetch(base + '/storage/v1/object/' + PHOTO_BUCKET + '/' + path, {
    method: 'POST',
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'image/jpeg', 'x-upsert': 'false', 'cache-control': '31536000' },
    body: blob,
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error('A photograph could not be uploaded. Check your connection and try again.');
  return path;
}

export function newFolder() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function resizeImage(file, maxSide = 1400, quality = 0.84) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) { reject(new Error('Choose a JPEG, PNG or WebP photograph.')); return; }
    if (file.size > 15 * 1024 * 1024) { reject(new Error('That photograph is larger than 15MB. Please choose a smaller one.')); return; }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('That photograph could not be processed.'))), 'image/jpeg', quality);
    };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That photograph could not be read.')); };
    image.src = url;
  });
}
