// store.js — 本地存储（IndexedDB），数据全部留在手机本地，不上传
import { baseName } from './naming.js';
const DB_NAME = 'driving-coach';
const DB_VER = 1;
const STORE = 'sessions';

let _db = null;
function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const os = db.createObjectStore(STORE, { keyPath: 'id' });
        os.createIndex('route', 'route', { unique: false });
        os.createIndex('driver', 'driver', { unique: false });
        os.createIndex('startedAt', 'startedAt', { unique: false });
      }
    };
    req.onsuccess = () => { _db = req.result; resolve(_db); };
    req.onerror = () => reject(req.error);
  });
}

function tx(mode, fn) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const os = t.objectStore(STORE);
    const out = fn(os);
    t.oncomplete = () => resolve(out && out._result !== undefined ? out._result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export async function putSession(session) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).put(session);
    t.oncomplete = () => resolve(session.id);
    t.onerror = () => reject(t.error);
  });
}

export async function getSession(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllSessions() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    req.onsuccess = () => resolve((req.result || []).sort((a, b) => b.startedAt - a.startedAt));
    req.onerror = () => reject(req.error);
  });
}

// 列表只需元信息，避免加载大量传感器数据
export async function getAllMeta() {
  const all = await getAllSessions();
  return all.map(s => ({
    id: s.id, driver: s.driver, route: s.route, note: s.note,
    driverBase: baseName(s.driverBase || s.driver) || '司机',
    routeBase: baseName(s.routeBase || s.route) || '线路',
    startedAt: s.startedAt, endedAt: s.endedAt,
    duration: s.meta?.duration, distance: s.meta?.distance,
    overall: s.meta?.overall, confidence: s.meta?.confidence,
    scores: s.meta?.scores, demo: !!s.demo,
    samples: s.motion?.length || 0,
  }));
}

export async function deleteSession(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).delete(id);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function clearAll() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).clear();
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function exportAll() {
  const all = await getAllSessions();
  return JSON.stringify({ app: 'driving-coach', version: 1, exportedAt: Date.now(), sessions: all });
}

export async function importAll(jsonText, { merge = true } = {}) {
  const data = JSON.parse(jsonText);
  if (data.app !== 'driving-coach' || !Array.isArray(data.sessions)) throw new Error('文件格式不正确');
  const db = await openDB();
  let count = 0;
  await new Promise((resolve, reject) => {
    const t = db.transaction(STORE, 'readwrite');
    const os = t.objectStore(STORE);
    if (!merge) os.clear();
    for (const s of data.sessions) {
      if (s && s.id && Array.isArray(s.motion) && Array.isArray(s.gps)) { os.put(s); count++; }
    }
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
  return count;
}

// ---------------- 设置（localStorage） ----------------
const SETTINGS_KEY = 'driving-coach-settings';
export function loadSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; }
}
export function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* 忽略 */ }
}
