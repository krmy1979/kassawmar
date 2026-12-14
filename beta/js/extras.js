// kassawmar 2.0 — stage 2: usernames, one-time invite links, reports, disappearing messages.
"use strict";

// ---------- usernames: names/{username} -> { uid }. A username can be given instead of the 099 number ----------
const USER_RE = /^[a-z0-9_]{3,20}$/;
const NEED_RULES = "ודא שכללי האבטחה המעודכנים פורסמו ב־Firebase, ונסה שוב.";
async function claimUser(name){
  name = String(name || "").trim().replace(/^@/, "").toLowerCase();
  if (name && !USER_RE.test(name)) throw "שם משתמש: 3 עד 20 תווים, רק אותיות באנגלית, ספרות וקו תחתון.";
  const old = myCard.user || "";
  if (name === old) return;
  if (!rulesV2) throw "אי אפשר לבחור שם משתמש עד שיעודכנו כללי האבטחה ב־Firebase.";
  const F = fb.F, b = F.writeBatch(fb.db);
  if (name) {
    let s;
    try { s = await F.getDoc(ref("names", name)); } catch(e){ throw "לא הצלחתי לבדוק את השם. " + NEED_RULES; }
    if (s.exists() && s.data().uid !== user.uid) throw "השם @" + name + " תפוס. נסה שם אחר.";
    if (!s.exists()) b.set(ref("names", name), { uid: user.uid, created: F.serverTimestamp() });
  }
  if (old) b.delete(ref("names", old));
  const card = { name: myCard.name || "", devs: myCard.devs || {}, updated: F.serverTimestamp() };
  if (name) card.user = name;
  b.set(ref("cards", user.uid), card);
  try { await b.commit(); } catch(e){ throw "השמירה נכשלה. " + NEED_RULES; }
  myCard.user = name; paintMe();
}
// "099-1234567", "1234567" or "@name" -> the 7-digit number. Throws a message to show.
async function toNum(v){
  const n = normNum(v); if (n) return n;
  const u = String(v || "").trim().replace(/^@/, "").toLowerCase();
  if (!USER_RE.test(u)) throw "הקלד מספר 099 (7 ספרות) או שם משתמש.";
  let uid = null;
  try { const s = await fb.F.getDoc(ref("names", u)); uid = s.exists() ? s.data().uid : null; }
  catch(e){ throw "לא הצלחתי לחפש את שם המשתמש. בדוק חיבור לאינטרנט."; }
  if (!uid) throw "לא נמצא משתמש בשם @" + u + ".";
  try { const p = await fb.F.getDoc(ref("profiles", uid)); if (p.exists() && p.data().num) return p.data().num; } catch(e){}
  throw "המשתמש @" + u + " לא זמין כרגע.";
}
function userSheet(){
  formSheet("שם משתמש", [{ key: "u", label: "שם משתמש (באנגלית)", value: myCard.user || "", max: 21, placeholder: "roni_79",
    hint: "אפשר לתת אותו במקום המספר: מי שמקליד @השם שלך מגיע אליך. השאר ריק כדי לבטל." }], "שמור", v => claimUser(v.u));
}

// ---------- reports: reports/{id}, write-only. The app owner reads them in the Firebase console ----------
function reportSheet(n){
  formSheet("דיווח על " + label(n), [{ key: "why", label: "מה קרה?", max: 300, placeholder: "למשל: הטרדה, ספאם, התחזות",
    hint: "הדיווח נשלח למנהל האפליקציה, והמספר נחסם אצלך." }], "שלח דיווח", async v => {
    if (!v.why) throw "כתוב בקצרה מה קרה.";
    try { await fb.F.setDoc(fb.F.doc(fb.F.collection(fb.db, "reports")), { from: user.uid, fromNum: myNum, about: n, why: v.why.slice(0, 300), at: fb.F.serverTimestamp() }); }
    catch(e){ throw "הדיווח לא נשלח. " + NEED_RULES; }
    blockNum(n); toast("הדיווח נשלח והמספר נחסם.");
  });
}

// ---------- one-time invite: invites/{token} -> { uid, used, exp }. Works for one person, once, within 24 hours ----------
async function makeOnceLink(){
  if (!rulesV2) { toast("קישור חד־פעמי יופעל אחרי עדכון כללי האבטחה ב־Firebase."); return; }
  const token = randTag() + randTag(), F = fb.F;
  try { await F.setDoc(ref("invites", token), { uid: user.uid, used: false, exp: F.Timestamp.fromMillis(Date.now() + 86400e3), created: F.serverTimestamp() }); }
  catch(e){ toast("לא הצלחתי ליצור קישור. " + NEED_RULES); return; }
  const link = location.origin + location.pathname + "?once=" + token;
  try {
    if (navigator.share && navigator.maxTouchPoints > 0) { await navigator.share({ title: "kassawmar", text: "קישור חד־פעמי לשיחה איתי, בתוקף ל־24 שעות:", url: link }); return; }
    await navigator.clipboard.writeText(link); toast("קישור חד־פעמי הועתק. הוא עובד לאדם אחד, פעם אחת, במשך 24 שעות.");
  } catch(e){ if (!e || e.name !== "AbortError") openSheet("קישור חד־פעמי", [h("p", { class: "note" }, "העתק את הקישור ושלח אותו:"), h("p", { class: "num", style: "overflow-wrap:anywhere" }, link)]); }
}
async function openOnce(token){
  try { history.replaceState(null, "", location.pathname); } catch(e){}
  if (!/^[0-9a-f]{24}$/.test(token)) return;
  const F = fb.F, dead = () => toast("הקישור הזה כבר נוצל או שפג תוקפו. בקש קישור חדש.");
  let d;
  try { const s = await F.getDoc(ref("invites", token)); d = s.exists() ? s.data() : null; } catch(e){ toast("לא הצלחתי לפתוח את הקישור. בדוק חיבור לאינטרנט."); return; }
  if (!d || d.used || tsOf(d.exp) < Date.now()) { dead(); return; }
  if (d.uid === user.uid) { toast("זה הקישור שלך. שלח אותו למי שאתה רוצה שיפנה אליך."); return; }
  const use = async act => {
    closeSheet();
    try { await F.updateDoc(ref("invites", token), { used: true, by: user.uid }); } catch(e){ dead(); return; }
    let num = null;
    try { const p = await F.getDoc(ref("profiles", d.uid)); num = p.exists() ? p.data().num : null; } catch(e){}
    if (!num) { toast("המזמין לא זמין כרגע."); return; }
    if (act === "chat") startChatByNum(num); else placeCall(num, act === "video");
  };
  openSheet("הוזמנת לשיחה", [ h("p", { class: "note" }, "זה קישור חד־פעמי. אחרי שתבחר איך לפנות, הוא יפסיק לעבוד."),
    h("div", { class: "menu" },
      h("button", { onclick: () => use("call") }, icon("phone"), "שיחה קולית"),
      h("button", { onclick: () => use("video") }, icon("video"), "שיחת וידאו"),
      h("button", { onclick: () => use("chat") }, icon("chat"), "שלח הודעה")) ]);
}

// ---------- disappearing messages: the conversation's ttl (seconds). 0 = off ----------
const TTLS = [[0, "כבוי"], [86400, "24 שעות"], [604800, "7 ימים"]];
const ttlName = s => (TTLS.find(t => t[0] === s) || ["", ""])[1];
const purging = new Set();
const chatTtl = c => (c && TTLS.some(t => t[0] === c.ttl) ? c.ttl : 0);
function isVanished(m, ttl){ return ttl > 0 && Date.now() - tsOf(m.at) > ttl * 1000 && !m.pending; }
// remove a vanished message from the database (either side's app may do it once the time has passed)
function purgeMsg(m){
  if (purging.has(m.id) || !openChat) return;
  purging.add(m.id);
  fb.F.deleteDoc(msgRef(m.id)).catch(() => {});
}
async function setTtl(sec){
  const c = chats.find(x => x.id === openChat); if (!c) return;
  if (!rulesV2) { toast("הודעות נעלמות יופעלו אחרי עדכון כללי האבטחה ב־Firebase."); return; }
  try { await fb.F.updateDoc(fb.F.doc(fb.db, "chats", c.id), { ttl: sec }); toast(sec ? "הודעות בשיחה הזו ייעלמו אחרי " + ttlName(sec) + "." : "הודעות נעלמות כובו."); }
  catch(e){ toast("לא הצלחתי לשנות. " + NEED_RULES); }
}
function chatInfoSheet(){
  const c = chats.find(x => x.id === openChat); if (!c) return;
  const n = chatNum(c), cur = chatTtl(c);
  openSheet(chatLabel(c), [
    h("div", { class: "row mid" }, avatar(n), h("div", { class: "grow" }, h("b", {}, nameOf(n) || "מספר לא שמור"), h("div", { class: "note num" }, fmt(n)))),
    h("h2", { class: "sec" }, "הודעות נעלמות"),
    h("div", { class: "seg wide", role: "group", "aria-label": "הודעות נעלמות" }, TTLS.map(([s, t]) =>
      h("button", { class: s === cur ? "on" : "", onclick: () => { closeSheet(); if (s !== cur) setTtl(s); } }, t))),
    h("p", { class: "fine" }, "כשזה פעיל, הודעות ישנות יותר מהזמן שבחרת נמחקות אצל שניכם. המחיקה מתבצעת כשאחד מכם פותח את השיחה."),
    h("button", { class: "btn wide", onclick: () => { closeSheet(); personSheet(n); } }, "עוד פעולות") ]);
}
{ const t = $("chatTitle").parentElement; t.setAttribute("role", "button"); t.setAttribute("tabindex", "0"); t.style.cursor = "pointer";
  t.onclick = chatInfoSheet; t.onkeydown = e => { if (e.key === "Enter") chatInfoSheet(); }; }
