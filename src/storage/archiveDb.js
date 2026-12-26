/**
 * Offline IndexedDB Archive for ScaleShot Carp-Care + ScaleID.
 * Uses IndexedDB on real browsers/PWA and gracefully falls back to in-memory storage
 * if running inside a restricted/sandboxed iframe where IndexedDB is blocked.
 */

const DB_NAME = 'scaleshot_carp_db';
const DB_VERSION = 1;
const STORE_CARPS = 'carps';

let memoryFallback = null;

function getMemoryStore() {
  if (!memoryFallback) memoryFallback = new Map();
  return memoryFallback;
}

function openDb() {
  return new Promise((resolve, reject) => {
    try {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CARPS)) {
          const store = db.createObjectStore(STORE_CARPS, { keyPath: 'id' });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
    } catch (err) {
      reject(err);
    }
  });
}

export async function getAllCarps() {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CARPS, 'readonly');
      const req = tx.objectStore(STORE_CARPS).getAll();
      req.onsuccess = () => {
        const list = req.result || [];
        list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    const list = Array.from(getMemoryStore().values());
    list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return list;
  }
}

export async function saveCarp(carp) {
  const record = {
    ...carp,
    updatedAt: Date.now(),
  };
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CARPS, 'readwrite');
      tx.objectStore(STORE_CARPS).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    getMemoryStore().set(record.id, record);
    return record;
  }
}

export async function deleteCarp(id) {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CARPS, 'readwrite');
      tx.objectStore(STORE_CARPS).delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    getMemoryStore().delete(id);
    return true;
  }
}

export async function clearAllCarps() {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CARPS, 'readwrite');
      tx.objectStore(STORE_CARPS).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    getMemoryStore().clear();
    return true;
  }
}

export async function appendCaptureToCarp(carpId, capture) {
  const all = await getAllCarps();
  const target = all.find((c) => c.id === carpId);
  if (!target) throw new Error('Carpa non trovata in archivio');

  const captures = [...(target.captures || []), capture].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
  );

  const signatures = { ...(target.signatures || {}) };
  if (capture.signature) {
    const side = capture.flank || 'left';
    const existing = signatures[side] || [];
    signatures[side] = [...existing, capture.signature].slice(-3);
  }

  const latestWeight = captures[captures.length - 1]?.weightKg ?? target.latestWeightKg;
  const maxWeight = Math.max(...captures.map((c) => Number(c.weightKg) || 0), 0);

  return saveCarp({
    ...target,
    captures,
    signatures,
    latestWeightKg: latestWeight,
    maxWeightKg: maxWeight,
    coverPhotoUrl: capture.photoUrl || target.coverPhotoUrl,
  });
}

export async function createCarpFromCapture({ name, type = 'specchi', lake = '', notes = '' }, capture) {
  const side = capture.flank || 'left';
  const id = `carp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const carp = {
    id,
    name: name.trim() || `Esemplare #${Math.floor(100 + Math.random() * 900)}`,
    type,
    lake: lake.trim(),
    notes: notes.trim(),
    coverPhotoUrl: capture.photoUrl,
    latestWeightKg: Number(capture.weightKg) || 0,
    maxWeightKg: Number(capture.weightKg) || 0,
    signatures: {
      left: side === 'left' && capture.signature ? [capture.signature] : [],
      right: side === 'right' && capture.signature ? [capture.signature] : [],
    },
    captures: [capture],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  return saveCarp(carp);
}

export async function exportArchiveJson() {
  const carps = await getAllCarps();
  return JSON.stringify(
    {
      app: 'ScaleShot',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      carps,
    },
    null,
    2
  );
}

export async function importArchiveJson(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || !Array.isArray(parsed.carps)) {
    throw new Error('Formato backup non valido');
  }
  for (const carp of parsed.carps) {
    if (carp && carp.id) {
      await saveCarp(carp);
    }
  }
  return parsed.carps.length;
}
