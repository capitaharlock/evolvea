// Autenticación multiusuario: hash de password (PBKDF2/WebCrypto) + tokens de sesión.
// Sin dependencias externas — todo con crypto.subtle (disponible en Workers).

const PBKDF2_ITERS = 100_000;

function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Comparación en tiempo constante para evitar timing attacks al verificar el hash.
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function pbkdf2(password, saltBytes, iters) {
  const baseKey = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), { name: 'PBKDF2' }, false, ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: iters, hash: 'SHA-256' },
    baseKey, 256,
  );
  return new Uint8Array(bits);
}

// Formato almacenado: pbkdf2$<iters>$<saltB64>$<hashB64>
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERS);
  return `pbkdf2$${PBKDF2_ITERS}$${bytesToB64(salt)}$${bytesToB64(hash)}`;
}

export async function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iters = parseInt(parts[1], 10);
  if (!Number.isFinite(iters) || iters < 1) return false;
  const salt = b64ToBytes(parts[2]);
  const hash = await pbkdf2(password, salt, iters);
  return timingSafeEqual(bytesToB64(hash), parts[3]);
}

// Token de sesión opaco (32 bytes → base64url). No es un JWT: es revocable (vive en D1).
export function newSessionToken() {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return bytesToB64(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function isValidEmail(email) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
}
