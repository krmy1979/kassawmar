// kassawmar 2.0 — end-to-end encryption for messages.
// Every device makes its own key pair (ECDH P-256). The private key never leaves the device (kept in the browser's
// IndexedDB, not exportable). The public key is published on the user's card. Each message is encrypted with a fresh
// AES-256-GCM key, and that key is wrapped separately for every device of both sides. The server stores only ciphertext.
"use strict";
const E2E = { ok: false, devId: null, priv: null, pub: null };
const wrapKeys = new Map();       // other side's public key -> shared AES key

const utf8 = s => new TextEncoder().encode(s);
const utf8d = b => new TextDecoder().decode(b);
function bytesToB64(u8){ let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function b64ToBytes(s){ const bin = atob(s), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; }

function idb(){
  return new Promise((res, rej) => {
    const r = indexedDB.open("kassawmar", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbGet(k){ const db = await idb(); return new Promise((res, rej) => { const q = db.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
async function idbPut(k, v){ const db = await idb(); return new Promise((res, rej) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }

async function e2eInit(uid){
  E2E.ok = false; E2E.devId = E2E.priv = E2E.pub = null; wrapKeys.clear();
  if (!window.indexedDB || !window.crypto || !crypto.subtle) return;
  try {
    let rec = await idbGet("dev:" + uid);
    if (!rec || !rec.priv) {
      const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
      const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
      rec = { devId: randTag(), priv: kp.privateKey, pub: bytesToB64(raw) };
      await idbPut("dev:" + uid, rec);
    }
    E2E.devId = rec.devId; E2E.priv = rec.priv; E2E.pub = rec.pub; E2E.ok = true;
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});   // ask the browser not to evict the key
  } catch(e){}
}

async function wrapKeyFor(pubB64){
  let k = wrapKeys.get(pubB64); if (k) return k;
  const pub = await crypto.subtle.importKey("raw", b64ToBytes(pubB64), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, E2E.priv, 256);
  const hk = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  k = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: utf8("kassawmar-e2e-v1") },
    hk, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  wrapKeys.set(pubB64, k); return k;
}
// seal: 12 random bytes (iv) followed by the AES-GCM ciphertext
async function seal(key, bytes){
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
}
async function unseal(key, bytes){
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12) }, key, bytes.subarray(12)));
}

// devs: [{ id, k }] — every device that should be able to read. Returns the fields to store.
async function e2eEncrypt(devs, payload, media, preview){
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const K = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const out = { enc: await seal(K, utf8(JSON.stringify(payload))), ek: {}, spk: E2E.pub, sd: E2E.devId };
  if (media) out.encm = await seal(K, media);
  out.pv = bytesToB64(await seal(K, utf8(preview || "")));
  for (const d of devs) { try { out.ek[d.id] = bytesToB64(await seal(await wrapKeyFor(d.k), raw)); } catch(e){} }
  return out;
}
// the message key, if this device is one of the devices it was wrapped for
async function e2eKey(m){
  const w = E2E.ok && m && m.ek && m.ek[E2E.devId];
  if (!w || !m.spk) return null;
  const raw = await unseal(await wrapKeyFor(m.spk), b64ToBytes(w));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
}
