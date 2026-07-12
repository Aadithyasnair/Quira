/* ============================================================
   db.js — Lightweight IndexedDB wrapper for Quira
   ─────────────────────────────────────────────────────────────
   Storage comparison:
     localStorage  →  ~5-10 MB hard limit
     IndexedDB     →  browser-managed quota (usually 50%+ of disk)
                       same data format, effectively unlimited for chat

   Storage layout (key-value store named 'kv'):
     'conversations'  →  array of conversation objects
     'settings'       →  settings object

   File text is NEVER persisted — only display text is saved.
   This is the single biggest storage win (saves 80–95% on PDF chats).
   ============================================================ */

const DB_NAME    = 'quira_db';
const DB_VERSION = 1;
const KV_STORE   = 'kv';

let _db = null;

/** Open (or reuse) the database connection */
async function dbOpen() {
  if (_db) return _db;
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = e => {
      // Create a simple key-value object store
      e.target.result.createObjectStore(KV_STORE);
    };
    req.onsuccess = e => { _db = e.target.result; resolve(_db); };
    req.onerror   = ()  => reject(req.error);
  });
}

/** Read a value by key */
async function dbGet(key) {
  const db = await dbOpen();
  return new Promise((resolve, reject) => {
    const req = db.transaction(KV_STORE, 'readonly')
                  .objectStore(KV_STORE).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror   = () => reject(req.error);
  });
}

/** Write a value by key */
async function dbSet(key, value) {
  const db = await dbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KV_STORE, 'readwrite');
    tx.objectStore(KV_STORE).put(value, key);
    tx.oncomplete = resolve;
    tx.onerror    = () => reject(tx.error);
  });
}

/** Delete a key */
async function dbDelete(key) {
  const db = await dbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KV_STORE, 'readwrite');
    tx.objectStore(KV_STORE).delete(key);
    tx.oncomplete = resolve;
    tx.onerror    = () => reject(tx.error);
  });
}

/** Estimate storage used by this app (returns {usedMB, quotaMB} or null) */
async function dbEstimateStorage() {
  if (!navigator.storage?.estimate) return null;
  try {
    const { usage, quota } = await navigator.storage.estimate();
    return {
      usedMB:  (usage  / 1024 / 1024).toFixed(2),
      quotaMB: (quota  / 1024 / 1024).toFixed(0),
      usedBytes: usage,
      quotaBytes: quota,
      pct: quota ? ((usage / quota) * 100).toFixed(1) : '?',
    };
  } catch {
    return null;
  }
}

/** Wipe all data by deleting the database from disk */
async function dbClearAll() {
  if (_db) {
    _db.close();
    _db = null;
  }
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
    req.onblocked = () => {
      // Force reload if database is blocked by other tabs/connections
      resolve();
    };
  });
}
