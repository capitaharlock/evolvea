// Módulo Cycling — todo lo relativo a sesiones de bici.
// Aislado de gym. Solo se carga cuando entras en la vista Sport > Bici.

// Cliente API cycling — wrap del fetch global con bearer.
import { getToken } from '/js/api.js';

const API_BASE = window.__API_BASE__ || 'https://evolvea-api.rjj.workers.dev';

async function call(path, opts = {}) {
  const token = getToken();
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API_BASE + path, { ...opts, headers });
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) throw new Error(typeof body === 'string' ? body : (body?.error || res.statusText));
  return body;
}

export const cyclingApi = {
  active: () => call('/api/cycling/active'),
  start: (data) => call('/api/cycling/start', { method: 'POST', body: JSON.stringify(data || {}) }),
  end: (id, summary) => call('/api/cycling/end', { method: 'POST', body: JSON.stringify({ id, summary }) }),
  trackpoint: (session_id, point) => call('/api/cycling/trackpoint', { method: 'POST', body: JSON.stringify({ session_id, point }) }),
  trackpointsBatch: (session_id, points) => call('/api/cycling/trackpoints/batch', { method: 'POST', body: JSON.stringify({ session_id, points }) }),
  sessions: (limit = 30) => call(`/api/cycling/sessions?limit=${limit}`),
  session: (id) => call(`/api/cycling/session/${id}`),
  sessionTrackpoints: (id) => call(`/api/cycling/session/${id}/trackpoints`),
  deleteSession: (id) => call(`/api/cycling/session/${id}`, { method: 'DELETE' }),
  segments: () => call('/api/cycling/segments'),
  createSegment: (data) => call('/api/cycling/segments', { method: 'POST', body: JSON.stringify(data) }),
  deleteSegment: (id) => call(`/api/cycling/segments/${id}`, { method: 'DELETE' }),
  segmentAttempts: (id) => call(`/api/cycling/segments/${id}/attempts`),
  segmentGhost: (id) => call(`/api/cycling/segments/${id}/ghost`),
  readiness: ({ lat, lng } = {}) => call('/api/cycling/readiness', { method: 'POST', body: JSON.stringify({ lat, lng }) }),
  sessionAttempts: (id) => call(`/api/cycling/session/${id}/attempts`),
  sessionStats: (id) => call(`/api/cycling/session/${id}/stats`),
  sessionSplits: (id, every = 1) => call(`/api/cycling/session/${id}/splits?every=${every}`),
  backfillSegment: (id) => call(`/api/cycling/segments/${id}/backfill`, { method: 'POST' }),
  processSession: (id) => call(`/api/cycling/session/${id}/process`, { method: 'POST' }),
  updateSegmentName: (id, name) => call(`/api/cycling/segments/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  updateSegmentGeometry: (id, data) => call(`/api/cycling/segments/${id}/geometry`, { method: 'PATCH', body: JSON.stringify(data) }),
  updateSessionName: (id, name) => call(`/api/cycling/session/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
};

// --- Cálculos cycling ---

const R_KM = 6371;
export function haversineKm(lat1, lng1, lat2, lng2) {
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.sqrt(a));
}

// HR zone target indicator: -1 (debajo) / 0 (en zona) / +1 (encima)
// Devuelve un valor -1..+1 para la posición de la barra
export function hrZonePosition(bpm, zoneMin, zoneMax) {
  if (!bpm || !zoneMin || !zoneMax) return 0;
  const mid = (zoneMin + zoneMax) / 2;
  const halfRange = (zoneMax - zoneMin) / 2;
  // 0 si en centro, ±1 si en límite, fuera mantiene >1 / <-1 capped
  const delta = bpm - mid;
  const norm = halfRange ? delta / halfRange : 0;
  return Math.max(-2, Math.min(2, norm));
}

export function hrZoneStatus(bpm, zoneMin, zoneMax) {
  if (!bpm) return 'idle';
  if (!zoneMin || !zoneMax) return 'idle';
  if (bpm < zoneMin) return 'below';
  if (bpm > zoneMax) return 'above';
  return 'in';
}

// Zonas FC default basadas en HR max (220 - edad)
export function defaultHrZones(age) {
  const max = 220 - (age || 30);
  return {
    z1: { min: 0, max: Math.round(max * 0.6), name: 'Recovery' },
    z2: { min: Math.round(max * 0.6), max: Math.round(max * 0.7), name: 'Endurance' }, // FONDO
    z3: { min: Math.round(max * 0.7), max: Math.round(max * 0.8), name: 'Tempo' },
    z4: { min: Math.round(max * 0.8), max: Math.round(max * 0.9), name: 'Threshold' },
    z5: { min: Math.round(max * 0.9), max, name: 'VO2 Max' },
    hr_max: max,
  };
}
