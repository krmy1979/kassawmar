// kassawmar 2.0 — wake-up notifications. When the other side's app is closed, a small service on Cloudflare
// (push-worker/worker.js) sends their device a notification: "someone is calling you" or "new message".
// The service receives only who notifies whom and the kind — never message text or call content.
"use strict";
const PUSH_URL = "https://push.kassawmar.workers.dev";
const PUSH_KEY = "BFIuMW6teN-Dzj9iHu1cbPFH58pLcyq22OjuZBplaNHuUAUICoQkjxI0-e0ijol3EmZiKi0YKO7FvTUrnF-ieq0";   // the service's public key
const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && !!document.querySelector('link[rel="manifest"]');
function pushDev(){ let d = store("kw-dev"); if (!d) { d = randTag(); store("kw-dev", d); } return d; }

async function pushCall(path, body){
  if (!PUSH_URL || !user) return null;
  try {
    const r = await fetch(PUSH_URL + path, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + await user.getIdToken() }, body: JSON.stringify(body) });
    return r.ok ? await r.json() : null;
  } catch(e){ return null; }
}
// ask the service to notify another user. kind: "call" | "video" | "msg". Returns how many devices were reached.
async function pushNotify(uid, kind){ const r = await pushCall("/notify", { to: uid, kind }); return r && r.sent ? r.sent : 0; }

function paintPush(){
  const on = pushSupported() && Notification.permission === "granted" && !!store("kw-push-sig");
  $("pushState").textContent = on ? "פעיל ✓" : !pushSupported() ? "" : Notification.permission === "denied" ? "חסום בדפדפן" : "כבוי";
  $("pushBtn").hidden = on;
  $("pushHint").hidden = !(IS_IOS && !pushSupported() || IS_IOS && !standalone());
}
// register this device with the service (only when something changed), including my blocked numbers
async function syncPush(force){
  try {
    if (!pushSupported() || Notification.permission !== "granted" || !user) { paintPush(); return false; }
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, rej) => setTimeout(rej, 8000))]);
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(PUSH_KEY) });
    // registered again once a day, so a registration the service dropped heals by itself
    const sig = JSON.stringify([user.uid, sub.endpoint, blocked, new Date().toDateString()]);
    if (!force && store("kw-push-sig") === sig) { paintPush(); return true; }
    const r = await pushCall("/subscribe", { dev: pushDev(), sub: sub.toJSON(), blocked });
    if (r && r.ok) store("kw-push-sig", sig);
    paintPush(); return !!(r && r.ok);
  } catch(e){ paintPush(); return false; }
}
async function enablePush(){
  if (!pushSupported()) { toast(IS_IOS ? "באייפון צריך קודם להוסיף את kassawmar למסך הבית (כפתור השיתוף ← הוסף למסך הבית), לפתוח אותה משם, ואז להפעיל התראות." : "הדפדפן הזה לא תומך בהתראות."); return; }
  let perm = Notification.permission;
  if (perm === "default") { try { perm = await Notification.requestPermission(); } catch(e){} }
  if (perm !== "granted") { toast("ההתראות חסומות בדפדפן. אפשר לאפשר אותן בהגדרות האתר, דרך סמל המנעול ליד הכתובת."); paintPush(); return; }
  toast(await syncPush(true) ? "ההתראות פעילות. תקבל התראה כשמתקשרים או כותבים לך, גם כשהאפליקציה סגורה." : "לא הצלחתי להפעיל התראות. בדוק חיבור לאינטרנט ונסה שוב.");
}
async function forgetPush(){ if (store("kw-push-sig")) { await pushCall("/subscribe", { dev: pushDev() }); store("kw-push-sig", ""); } }
$("pushBtn").onclick = enablePush;

// The callee's app is closed: notify them, then wait up to a minute for their app to come online and dial again.
let waking = null;
async function tryWake(num, video, stalePeer){
  if (!PUSH_URL || waking) return;
  let uid = null;
  try { const s = await fb.F.getDoc(ref("numbers", num)); uid = s.exists() ? s.data().uid : null; } catch(e){}
  if (!uid) return;
  let basePeer = null, baseAt = 0;                       // how their profile looks now, while the app is closed
  try { const p = await fb.F.getDoc(ref("profiles", uid)); if (p.exists()) { basePeer = p.data().peer || null; baseAt = p.data().updated ? p.data().updated.toMillis() : 0; } } catch(e){}
  const sent = await pushNotify(uid, video ? "video" : "call");
  if (!sent) return;                                   // they have not turned notifications on: the "tried to call" note is all we can do
  toast("שלחתי ל" + (nameOf(num) ? "־" + nameOf(num) : "צד השני") + " התראה. אם האפליקציה תיפתח אצלו בדקה הקרובה, השיחה תתחיל לבד.");
  const me = waking = {}, t0 = Date.now();
  let turn = 0;
  while (Date.now() - t0 < 60000 && waking === me) {
    await new Promise(r => setTimeout(r, 3000));
    if (uiMode !== "idle" || currentCall || pendingCall) break;
    // keep their phone "ringing": the notification sounds again every six seconds, for about 45 seconds
    if (++turn % 2 === 0 && turn <= 14) pushNotify(uid, video ? "video" : "call");
    try {
      const p = await fb.F.getDoc(ref("profiles", uid)), d = p.exists() ? p.data() : null;
      // back online = a new connection id, or the same id registered again (a newer "updated" time)
      if (d && d.num === num && d.peer && (d.peer !== basePeer || (d.updated && d.updated.toMillis() > baseAt))) {
        waking = null; await new Promise(r => setTimeout(r, 1200)); placeCall(num, video, true); return;
      }
    } catch(e){}
  }
  if (waking === me) waking = null;
}

// A notification was tapped. For a call: connect afresh so the caller's app can ring us, and offer to call back
// in case it does not. For a message: open the conversation.
function openFromPush(num, call){
  num = normNum(num);
  if (!num || !user || !myNum || num === myNum || uiMode !== "idle") return;
  if (!call) { startChatByNum(num); return; }
  if (!currentCall && !pendingCall && Date.now() - peerStartedAt > 8000) startPeer();   // unless a fresh connection was just made
  const item = (ic, text, fn) => h("button", { onclick: () => { closeSheet(); fn(); } }, icon(ic), text);
  openSheet(label(num) + " התקשר אליך", [
    h("p", { class: "note" }, "אם הוא עדיין מחכה על הקו, השיחה תצלצל כאן בעוד כמה שניות. אם לא, אפשר לחזור אליו:"),
    h("div", { class: "menu" }, item("phone", "התקשר חזרה", () => placeCall(num, false)), item("video", "חזור בשיחת וידאו", () => placeCall(num, true)), item("chat", "שלח הודעה", () => startChatByNum(num))) ]);
}
if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", e => {
  if (!e.data || !e.data.openNum) return;
  if (pendingCall && uiMode === "incoming") { if (e.data.answer) answerCall(true); return; }   // the call is ringing here: the answer screen is already up
  openFromPush(e.data.openNum, !!e.data.call);
});
