"use strict";
// "Remember on this device": the register's data key kept for a while in this browser, so that the page
// opens again without the data password after it was closed (in the ChainIntegrate Account app, Android
// may close it in the background). Chosen by the owner each time, off by default.
//
// The data key is encrypted (AES-GCM) with a key made here and kept non-extractable in IndexedDB: the
// page can use it, nobody can read it out of the browser's storage. Whoever uses this browser, unlocked,
// before the time is up opens the data: that is the trade-off the owner accepts by ticking the box.
// Erased at the time's end, by "Sign out", and when the data key is replaced.

const DB = "gastrace";
const STORE = "remember";
const REMEMBER_MS = 60 * 60 * 1000; // one hour

function db() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const d = await db();
  try {
    return await new Promise((resolve, reject) => {
      const tx = d.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    d.close();
  }
}

/** The entry's name: one per register and account. */
const id = (registry, account) => `${String(registry).toLowerCase()}|${String(account).toLowerCase()}`;

/** Keeps the data key for an hour. Returns the time it ends (ms), or null when the browser cannot. */
async function save(registry, account, dek) {
  try {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const until = Date.now() + REMEMBER_MS;
    const ad = new TextEncoder().encode(`${id(registry, account)}|${until}`);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: ad }, key, dek));
    await run("readwrite", (s) => s.put({ key, iv, ct, until }, id(registry, account)));
    return until;
  } catch {
    return null;
  }
}

/** The kept data key and when it ends, or null (none, expired: then erased, or unreadable). */
async function load(registry, account) {
  try {
    const e = await run("readonly", (s) => s.get(id(registry, account)));
    if (!e) return null;
    if (!(e.until > Date.now())) {
      await clear(registry, account);
      return null;
    }
    const ad = new TextEncoder().encode(`${id(registry, account)}|${e.until}`);
    const dek = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: e.iv, additionalData: ad }, e.key, e.ct));
    return { dek, until: e.until };
  } catch {
    await clear(registry, account);
    return null;
  }
}

/** When the kept key ends (ms), without opening it; null when there is none. */
async function until(registry, account) {
  try {
    const e = await run("readonly", (s) => s.get(id(registry, account)));
    return e && e.until > Date.now() ? e.until : null;
  } catch {
    return null;
  }
}

async function clear(registry, account) {
  try {
    await run("readwrite", (s) => s.delete(id(registry, account)));
  } catch {
    /* nothing kept, or no storage */
  }
}

module.exports = { REMEMBER_MS, save, load, until, clear };
