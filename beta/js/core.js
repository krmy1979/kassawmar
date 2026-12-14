// kassawmar 2.0 — core: settings, small helpers, Firebase sign-in, the 099 number, contacts, public cards.
"use strict";
const PREFIX = "kassawmar-u-";
const FB_VER = "12.4.0";
const firebaseConfig = {
  apiKey: "AIzaSyAtwTXbJipJtCtPWNUfVe-Q-SZtyDo_Wtc",
  authDomain: "kassawmar-608e3.firebaseapp.com",
  projectId: "kassawmar-608e3",
  storageBucket: "kassawmar-608e3.firebasestorage.app",
  messagingSenderId: "617139312976",
  appId: "1:617139312976:web:edfe0f624e5c251060b455"
};
// Relay (TURN) for networks that block direct calls. Empty = direct calls only.
// Filled in after opening a free Open Relay account: the account's domain and API key.
const RELAY = { domain: "", apiKey: "" };
const STUN = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];
let iceServers = STUN;

const $ = id => document.getElementById(id);
let peer, localStream, currentCall, pendingCall, timerInt, muted = false;
let fb = null, user = null, myNum = null, lastPeer = null;
let contacts = [], blocked = [];
let uiMode = "login";                       // login | idle | incoming | call
let myCard = { name: "", devs: {}, user: "" };        // my public card: nickname + this account's device keys
let rulesV2 = false;                        // true once the new Firebase security rules are published
const nickByNum = {};                       // number -> nickname the other side chose

// ---------- helpers ----------
function store(k, v){ try{ if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); }catch(e){ return null; } }
function jget(k, d){ try{ const v = JSON.parse(store(k)); return v == null ? d : v; }catch(e){ return d; } }
function jset(k, v){ store(k, JSON.stringify(v)); }
function randNum(){ return String(Math.floor(1000000 + Math.random()*9000000)); }
function randTag(){ const a = new Uint8Array(6); crypto.getRandomValues(a); return [...a].map(x=>x.toString(16).padStart(2,"0")).join(""); }
const fmt = n => "099-" + n;
// accepts 1234567, 0991234567, 099-1234567 → "1234567"
function normNum(v){ v = String(v||"").replace(/\D/g,""); if (v.length === 10 && v.startsWith("099")) v = v.slice(3); return /^\d{7}$/.test(v) ? v : null; }
function setStatus(t, on){ $("statusText").textContent = t; $("dot").classList.toggle("on", !!on); }

// build an element: h("button", { class:"btn", onclick: fn }, "text", childNode)
function h(tag, props, ...kids){
  const el = document.createElement(tag);
  for (const k in (props || {})) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el[k] = v;
    else if (k === "hidden" || k === "disabled") el[k] = !!v;
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
}
function icon(name){
  const ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), u = document.createElementNS(ns, "use");
  s.setAttribute("class", "ic"); s.setAttribute("aria-hidden", "true"); u.setAttribute("href", "#i-" + name); s.append(u); return s;
}
function hueOf(s){ let x = 7; for (const c of String(s)) x = (x * 31 + c.charCodeAt(0)) % 360; return x; }
function nameOf(n){ const c = contacts.find(c => c.n === n); return c ? c.name : (nickByNum[n] || ""); }
function label(n){ return nameOf(n) || fmt(n); }
// fill an avatar circle: first letter of the name, or the last two digits of the number
function paintAvatar(el, n, name){
  const nm = name === undefined ? nameOf(n) : name;
  el.style.setProperty("--h", hueOf(n || nm || "0"));
  el.textContent = nm ? [...nm.trim()][0] || "?" : String(n || "").slice(-2);
}
function avatar(n, cls){ const el = h("div", { class: "avatar" + (cls ? " " + cls : "") }); paintAvatar(el, n); return el; }

let toastTimer;
function toast(t){
  const el = $("toast"); clearTimeout(toastTimer);
  if (!t) { el.hidden = true; return; }
  el.textContent = t; el.hidden = false;
  toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
}

// ---------- bottom sheet ----------
let sheetOnClose = null;
function openSheet(title, body, onClose){
  $("sheetTitle").textContent = title;
  $("sheetBody").replaceChildren(...[body].flat());
  $("backdrop").hidden = false; $("sheet").hidden = false;
  sheetOnClose = onClose || null;
  const f = $("sheetBody").querySelector("input,textarea"); if (f) setTimeout(() => f.focus(), 60);
}
function closeSheet(){
  $("backdrop").hidden = true; $("sheet").hidden = true; $("sheetBody").replaceChildren();
  const f = sheetOnClose; sheetOnClose = null; if (f) f();
}
$("backdrop").onclick = closeSheet; $("sheetClose").onclick = closeSheet;
addEventListener("keydown", e => { if (e.key === "Escape" && !$("sheet").hidden) closeSheet(); });

// a small form in a sheet; fields: [{ key, label, value, num, max, placeholder }]; onOk(values) may throw a message string
function formSheet(title, fields, okText, onOk){
  const err = h("p", { class: "err", role: "status" });
  const inputs = {};
  const ok = h("button", { class: "btn primary wide" }, okText);
  const submit = async () => {
    const vals = {}; for (const f of fields) vals[f.key] = inputs[f.key].value.trim();
    err.textContent = ""; ok.disabled = true;
    try { await onOk(vals); closeSheet(); }
    catch(e){ err.textContent = typeof e === "string" ? e : "משהו השתבש. בדוק חיבור לאינטרנט ונסה שוב."; ok.disabled = false; }
  };
  ok.onclick = submit;
  const body = fields.map(f => {
    const inp = inputs[f.key] = h("input", { class: f.num ? "numin" : "", value: f.value || "", maxlength: f.max || 40,
      placeholder: f.placeholder || "", inputmode: f.num ? "numeric" : null, autocomplete: "off",
      onkeydown: e => { if (e.key === "Enter") submit(); } });
    return h("label", { class: "field" }, f.label, inp, f.hint ? h("span", { class: "fine" }, f.hint) : null);
  });
  openSheet(title, [...body, err, ok]);
  return { inputs, err };
}
function confirmSheet(title, text, okText, onOk, danger){
  openSheet(title, [ h("p", { class: "note" }, text),
    h("div", { class: "row" }, h("button", { class: "btn grow", onclick: closeSheet }, "ביטול"),
      h("button", { class: "btn grow " + (danger ? "danger" : "primary"), onclick: () => { closeSheet(); onOk(); } }, okText)) ]);
}

// ---------- Firebase ----------
async function loadFirebase(){
  const base = "https://www.gstatic.com/firebasejs/" + FB_VER + "/";
  const [appM, authM, fsM] = await Promise.all([
    import(base + "firebase-app.js"), import(base + "firebase-auth.js"), import(base + "firebase-firestore.js")
  ]);
  const app = appM.initializeApp(firebaseConfig);
  fb = { auth: authM.getAuth(app), db: fsM.getFirestore(app), A: authM, F: fsM };
}
const ref = (...p) => fb.F.doc(fb.db, ...p);

async function signIn(){
  $("loginMsg").textContent = "";
  const provider = new fb.A.GoogleAuthProvider();
  try { await fb.A.signInWithPopup(fb.auth, provider); }
  catch(e){
    if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment") {
      try { await fb.A.signInWithRedirect(fb.auth, provider); } catch(e2){ $("loginMsg").textContent = "ההתחברות נכשלה: " + (e2.code||e2.message); }
    } else if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") {
      $("loginMsg").textContent = "ההתחברות נכשלה: " + (e.code||e.message);
    }
  }
}

// claim a number: create numbers/{n} (fails if taken), point profile at it, release the old one
async function claimNumber(n){
  const b = fb.F.writeBatch(fb.db);
  b.set(ref("numbers", n), { uid: user.uid, created: fb.F.serverTimestamp() });
  b.set(ref("profiles", user.uid), { num: n, updated: fb.F.serverTimestamp() }, { merge: true });
  if (myNum && myNum !== n) b.delete(ref("numbers", myNum));
  await b.commit();
  myNum = n;
}
async function claimRandom(){
  for (let i = 0; i < 8; i++) {
    const n = randNum();
    try { const snap = await fb.F.getDoc(ref("numbers", n)); if (snap.exists()) continue; await claimNumber(n); return; }
    catch(e){ if (i === 7) throw e; }
  }
  throw new Error("no free number");
}
async function loadPrivate(){
  try {
    const snap = await fb.F.getDoc(ref("private", user.uid));
    const d = snap.exists() ? snap.data() : {};
    contacts = Array.isArray(d.contacts) ? d.contacts.filter(c => c && normNum(c.n) && c.name) : [];
    blocked = Array.isArray(d.blocked) ? d.blocked.filter(normNum) : [];
  } catch(e){ contacts = []; blocked = []; }
  renderContacts();
}
function savePrivate(){
  return fb.F.setDoc(ref("private", user.uid), { contacts, blocked }).catch(() => toast("שמירת אנשי הקשר נכשלה, בדוק חיבור."));
}

// ---------- public cards: cards/{uid} = { name, devs: { deviceId: { k: public key, t: added } }, updated } ----------
const cardCache = new Map();      // uid -> { at, card }
async function getCard(uid, maxAge = 300000){
  if (!rulesV2 || !uid) return null;
  const hit = cardCache.get(uid);
  if (hit && Date.now() - hit.at < maxAge) return hit.card;
  try {
    const s = await fb.F.getDoc(ref("cards", uid));
    const card = s.exists() ? s.data() : null;
    cardCache.set(uid, { at: Date.now(), card });
    return card;
  } catch(e){ return hit ? hit.card : null; }
}
function saveCard(){
  const card = { name: myCard.name || "", devs: myCard.devs || {}, updated: fb.F.serverTimestamp() };
  if (myCard.user) card.user = myCard.user;
  return fb.F.setDoc(ref("cards", user.uid), card);
}
// load my card, add this device's key to it. If the cards collection is refused, the old rules are still in force.
async function initCard(){
  rulesV2 = false; myCard = { name: "", devs: {}, user: "" }; cardCache.clear();
  let exists = false;
  try {
    const s = await fb.F.getDoc(ref("cards", user.uid));
    exists = s.exists();
    if (exists) { const d = s.data(); myCard = { name: String(d.name || "").slice(0, 30), devs: d.devs && typeof d.devs === "object" ? d.devs : {}, user: typeof d.user === "string" ? d.user : "" }; }
  } catch(e){ return; }
  let dirty = !exists;
  if (E2E.ok && (!myCard.devs[E2E.devId] || myCard.devs[E2E.devId].k !== E2E.pub)) {
    myCard.devs[E2E.devId] = { k: E2E.pub, t: Date.now() };
    const ids = Object.keys(myCard.devs).sort((a, b) => (myCard.devs[b].t || 0) - (myCard.devs[a].t || 0));
    for (const id of ids.slice(5)) delete myCard.devs[id];          // keep the five newest devices
    dirty = true;
  }
  if (!dirty) { rulesV2 = true; return; }
  try { await saveCard(); rulesV2 = true; } catch(e){ rulesV2 = false; }
}

async function loadRelay(){
  if (!RELAY.domain || !RELAY.apiKey) return;
  try {
    const r = await fetch("https://" + RELAY.domain + "/api/v1/turn/credentials?apiKey=" + encodeURIComponent(RELAY.apiKey));
    if (!r.ok) return;
    const list = await r.json();
    if (Array.isArray(list) && list.length) iceServers = list;
  } catch(e){}
}

// Verify the caller's Firebase ID token (RS256) so caller ID can't be faked
let jwks = null, jwksAt = 0;
const b64u = s => Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(s.length/4)*4,"=")), c => c.charCodeAt(0));
async function verifyToken(tok){
  const [hd, p, sig] = String(tok||"").split(".");
  if (!sig) return null;
  const head = JSON.parse(new TextDecoder().decode(b64u(hd)));
  const body = JSON.parse(new TextDecoder().decode(b64u(p)));
  if (!jwks || Date.now() - jwksAt > 3600e3) {
    jwks = (await (await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")).json()).keys;
    jwksAt = Date.now();
  }
  const jwk = jwks.find(k => k.kid === head.kid);
  if (!jwk || head.alg !== "RS256") return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(sig), new TextEncoder().encode(hd + "." + p));
  const now = Date.now()/1000;
  if (!ok || body.aud !== firebaseConfig.projectId || body.iss !== "https://securetoken.google.com/" + firebaseConfig.projectId || body.exp < now - 60 || !body.sub) return null;
  return body.sub;
}
