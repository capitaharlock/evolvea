// Gap recovery — detecta huecos en la lectura GPS y reconstruye el tramo
// usando OSRM (routing real por caminos, no en línea recta).
//
// Diseño: funciones puras, reutilizables en tiempo real (durante una ruta activa)
// y en post-producción (para rutas ya cerradas). Sin side effects de UI: cada
// función toma input claro y devuelve output sin tocar estado de la app.
//
// Flujo típico:
//   1. detectGap(prev, curr)          → boolean
//   2. reconstructGap({from, to})     → { route, virtual_trackpoints }
//   3. caller persiste virtual_trackpoints donde toque (IDB local / backend)

import { haversineKm } from '/js/cycling.js';

const OSRM_BASE = 'https://router.project-osrm.org/route/v1';
export const GAP_THRESHOLD_SEC = 30;  // huecos > 30s se consideran blackout
export const SAMPLE_EVERY_SEC = 5;    // densidad de trackpoints virtuales

// ── Helpers de tiempo ──
export function tsMs(iso) {
  const s = String(iso || '');
  return new Date(s + (s.endsWith('Z') ? '' : 'Z')).getTime();
}

export function gapSec(prevTs, currTs) {
  return Math.max(0, Math.round((tsMs(currTs) - tsMs(prevTs)) / 1000));
}

export function detectGap(prev, curr, thresholdSec = GAP_THRESHOLD_SEC) {
  if (!prev || !curr) return false;
  return gapSec(prev.ts, curr.ts) > thresholdSec;
}

// ── Detección de gaps en una secuencia completa (post-producción) ──
export function findGaps(trackpoints, thresholdSec = GAP_THRESHOLD_SEC) {
  const out = [];
  for (let i = 1; i < trackpoints.length; i++) {
    const g = gapSec(trackpoints[i - 1].ts, trackpoints[i].ts);
    if (g > thresholdSec) {
      out.push({ prev: trackpoints[i - 1], curr: trackpoints[i], gap_sec: g, idx: i });
    }
  }
  return out;
}

// ── OSRM: routing por caminos reales ──
// `profile` = cycling | foot | car (público OSRM)
export async function fetchRoute({ from, to, profile = 'cycling', timeoutMs = 8000 }) {
  const url = `${OSRM_BASE}/${profile}/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson&steps=false`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`OSRM ${r.status}`);
    const j = await r.json();
    const route = j.routes?.[0];
    if (!route) throw new Error('OSRM sin ruta');
    return {
      distance_m: route.distance,
      duration_sec: route.duration,
      coordinates: route.geometry?.coordinates || [],
    };
  } finally {
    clearTimeout(t);
  }
}

// ── Interpolación de trackpoints virtuales ──
// Genera puntos espaciados every_sec segundos a lo largo del polyline OSRM,
// con timestamps proporcionales al tiempo real transcurrido (prevTs→currTs).
// La velocidad asignada es la media del tramo (no tenemos lecturas individuales).
export function interpolateTrackpoints({ prev, curr, route, every_sec = SAMPLE_EVERY_SEC }) {
  const coords = route.coordinates;
  if (!coords || coords.length < 2) return [];
  const prevMs = tsMs(prev.ts);
  const currMs = tsMs(curr.ts);
  const totalMs = currMs - prevMs;
  if (totalMs <= 0) return [];

  // Distancia acumulada por vértice (m)
  const cum = [0];
  for (let i = 1; i < coords.length; i++) {
    cum.push(cum[i - 1] +
      haversineKm(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]) * 1000);
  }
  const totalM = cum[cum.length - 1];
  if (totalM <= 0) return [];

  const avgSpeedKmh = (totalM / 1000) / (totalMs / 3600000);
  const numSamples = Math.max(2, Math.floor(totalMs / 1000 / every_sec));

  const out = [];
  for (let i = 1; i <= numSamples; i++) {
    const fraction = i / (numSamples + 1);  // strictly between prev y curr (exclusive)
    const targetM = fraction * totalM;
    // Localiza segmento del polyline
    let segIdx = 0;
    while (segIdx < cum.length - 2 && cum[segIdx + 1] < targetM) segIdx++;
    const segStart = cum[segIdx];
    const segEnd = cum[segIdx + 1];
    const segFrac = segEnd > segStart ? (targetM - segStart) / (segEnd - segStart) : 0;
    const lat = coords[segIdx][1] + (coords[segIdx + 1][1] - coords[segIdx][1]) * segFrac;
    const lng = coords[segIdx][0] + (coords[segIdx + 1][0] - coords[segIdx][0]) * segFrac;
    out.push({
      ts: new Date(prevMs + fraction * totalMs).toISOString(),
      lat, lng,
      speed_kmh: Math.round(avgSpeedKmh * 10) / 10,
      source: 'reconstructed',
    });
  }
  return out;
}

// ── Reconstrucción completa de un gap (composición) ──
// Input:  { from: { lat, lng, ts }, to: { lat, lng, ts }, profile, every_sec }
// Output: { route, virtual_trackpoints }
export async function reconstructGap({ from, to, profile = 'cycling', every_sec = SAMPLE_EVERY_SEC }) {
  const route = await fetchRoute({ from, to, profile });
  const virtual_trackpoints = interpolateTrackpoints({ prev: from, curr: to, route, every_sec });
  return { route, virtual_trackpoints };
}

// ── Reconstrucción de TODOS los gaps de una sesión (post-producción cliente) ──
// Input: trackpoints completos de una sesión + persistencia callbacks
// Output: { gaps_filled, trackpoints_inserted, distance_added_m, failures }
export async function reconstructSessionGaps(trackpoints, {
  profile = 'cycling',
  every_sec = SAMPLE_EVERY_SEC,
  threshold_sec = GAP_THRESHOLD_SEC,
  onProgress = null,    // (i, total, gap) => void
  persistBatch = null,  // async (virtual_trackpoints) => void
} = {}) {
  const gaps = findGaps(trackpoints, threshold_sec);
  let inserted = 0;
  let distanceM = 0;
  const failures = [];
  for (let i = 0; i < gaps.length; i++) {
    if (onProgress) onProgress(i, gaps.length, gaps[i]);
    try {
      const { route, virtual_trackpoints } = await reconstructGap({
        from: gaps[i].prev,
        to: gaps[i].curr,
        profile, every_sec,
      });
      if (persistBatch && virtual_trackpoints.length) {
        await persistBatch(virtual_trackpoints);
      }
      inserted += virtual_trackpoints.length;
      distanceM += route.distance_m;
    } catch (e) {
      failures.push({ gap: gaps[i], error: e.message });
    }
  }
  return {
    gaps_found: gaps.length,
    gaps_filled: gaps.length - failures.length,
    trackpoints_inserted: inserted,
    distance_added_m: Math.round(distanceM),
    failures,
  };
}
