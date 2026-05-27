// IndexedDB caché offline + backup de trackpoints cycling.
// Si la red cae mientras grabas la ruta, los trackpoints quedan aquí
// y se sincronizan al reanudar conexión.

const DB_NAME = 'rjj-trainer';
const DB_VERSION = 3;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('cyc_trackpoints')) {
        const s = db.createObjectStore('cyc_trackpoints', { keyPath: 'id', autoIncrement: true });
        s.createIndex('session', 'session_id');
        s.createIndex('synced', 'synced');
      }
      for (const old of ['meals','workouts','daily']) {
        if (db.objectStoreNames.contains(old)) db.deleteObjectStore(old);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r?.result ?? r);
    t.onerror = () => reject(t.error);
  });
}

function plainify(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch { return value; }
}

export const cache = {
  async set(key, value) {
    return tx('kv', 'readwrite', (s) => s.put({ id: key, value: plainify(value) }));
  },
  async get(key) {
    return tx('kv', 'readonly', (s) => {
      const r = s.get(key);
      return new Promise((resolve) => { r.onsuccess = () => resolve(r.result?.value); });
    });
  },
};

// Trackpoints cycling: persistencia local primero, sync al backend cuando hay red
export const cycLocalDB = {
  async addTrackpoint(point) {
    return tx('cyc_trackpoints', 'readwrite', (s) => s.add(plainify({ ...point, synced: 0 })));
  },
  async pendingForSession(sessionId) {
    return tx('cyc_trackpoints', 'readonly', (s) => {
      const idx = s.index('session');
      const r = idx.getAll(sessionId);
      return new Promise((resolve) => { r.onsuccess = () => resolve(r.result || []); });
    });
  },
  async pendingAll() {
    return tx('cyc_trackpoints', 'readonly', (s) => {
      const idx = s.index('synced');
      const r = idx.getAll(0);
      return new Promise((resolve) => { r.onsuccess = () => resolve(r.result || []); });
    });
  },
  async markSynced(ids) {
    if (!ids?.length) return;
    return tx('cyc_trackpoints', 'readwrite', (store) => {
      ids.forEach((id) => {
        const r = store.get(id);
        r.onsuccess = () => {
          const row = r.result;
          if (row) { row.synced = 1; store.put(row); }
        };
      });
    });
  },
  async clearSyncedOlderThan(days = 7) {
    const cutoff = Date.now() - days * 86400000;
    return tx('cyc_trackpoints', 'readwrite', (s) => {
      const cur = s.openCursor();
      cur.onsuccess = (ev) => {
        const c = ev.target.result;
        if (!c) return;
        const v = c.value;
        if (v.synced === 1 && new Date(v.ts).getTime() < cutoff) c.delete();
        c.continue();
      };
    });
  },
};
