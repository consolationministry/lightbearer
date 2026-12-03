import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../admin/config.js';
import { getEldersAccessToken } from './elders-auth.js';

export const base = String(SUPABASE_URL || '').replace(/\/+$/, '');
export const key = String(SUPABASE_PUBLISHABLE_KEY || '');
export const PHOTO_BUCKET = 'pastor-photos';

export function isConfigured() {
  return /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base) && /^sb_publishable_[A-Za-z0-9_-]+$/.test(key);
}

function headers(extra, useEldersSession = false) {
  const token = useEldersSession ? getEldersAccessToken() : '';
  return Object.assign({ apikey: key, Authorization: 'Bearer ' + (token || key), 'Content-Type': 'application/json' }, extra || {});
}

export async function rpc(fn, body, timeout = 20000) {
  if (!isConfigured()) throw new Error('The pastor directory is not connected yet. Please contact the church office.');
  const response = await fetch(base + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: headers(null, String(fn || '').startsWith('pastor_admin_') || fn === 'pastor_require_key'),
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

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve({ image, url });
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('read')); };
    image.src = url;
  });
}

async function decodeImage(file) {
  // createImageBitmap decodes formats the <img> path rejects on some browsers,
  // so try it first and fall back to an element decode.
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return { image: bitmap, url: '' };
    } catch { /* fall through */ }
  }
  return loadImageElement(file);
}

export async function resizeImage(file, maxSide = 1400, quality = 0.84) {
  const label = String((file && file.name) || 'That photograph');
  if (!file) throw new Error('Choose a photograph.');
  const type = String(file.type || '').toLowerCase();
  if (type && !/^image\//.test(type)) throw new Error(label + ' is not a photograph. Choose a JPEG, PNG or WebP image.');
  if (file.size > 25 * 1024 * 1024) throw new Error('That photograph is larger than 25MB. Please choose a smaller one.');

  let decoded;
  try {
    decoded = await decodeImage(file);
  } catch {
    throw new Error('"' + label + '" could not be read. Save it as a JPEG photograph (or take the picture again) and try once more.');
  }
  const source = decoded.image;
  const width = source.width || source.naturalWidth || 0;
  const height = source.height || source.naturalHeight || 0;
  if (!width || !height) {
    if (decoded.url) URL.revokeObjectURL(decoded.url);
    throw new Error('"' + label + '" could not be read. Save it as a JPEG photograph and try once more.');
  }
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser could not prepare the photograph. Try a different browser.');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  try {
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
  } catch {
    throw new Error('"' + label + '" could not be read. Save it as a JPEG photograph and try once more.');
  } finally {
    if (decoded.url) URL.revokeObjectURL(decoded.url);
    if (typeof source.close === 'function') source.close();
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw new Error('"' + label + '" could not be prepared. Save it as a JPEG photograph and try once more.');
  return blob;
}
