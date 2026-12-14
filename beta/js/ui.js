// kassawmar 2.0 — the four tabs, call log, contacts, profile, sheets, and startup.
"use strict";
const TAB_TITLES = { chats: "הודעות", calls: "שיחות", contacts: "אנשי קשר", me: "הפרופיל שלי" };
const FAB = { chats: ["plus", "הודעה חדשה"], calls: ["keypad", "חיוג"], contacts: ["plus", "איש קשר חדש"] };

function setTab(t){
  curTab = t;
  for (const b of $("mainTabs").querySelectorAll("button")) { const on = b.dataset.tab === t; b.classList.toggle("on", on); b.setAttribute("aria-current", on ? "page" : "false"); }
  for (const k in TAB_TITLES) $("pane-" + k).hidden = k !== t;
  $("tabTitle").textContent = TAB_TITLES[t];
  const f = FAB[t]; $("fab").hidden = !f;
  if (f) { $("fabIcon").setAttribute("href", "#i-" + f[0]); $("fab").setAttribute("aria-label", f[1]); }
  if (t === "calls" && missedUnseen) { missedUnseen = 0; saveLog(); }
  paintBadges();
}
function paintBadges(){ $("missedBadge").hidden = !missedUnseen; $("missedBadge").textContent = missedUnseen; }
$("mainTabs").addEventListener("click", e => { const b = e.target.closest("button"); if (b) setTab(b.dataset.tab); });
$("fab").onclick = () => { if (curTab === "chats") newChatSheet(); else if (curTab === "calls") dialSheet(""); else if (curTab === "contacts") addContactSheet(""); };

// ---------- everything you can do with one number ----------
function personSheet(n){
  const c = contacts.find(c => c.n === n), isBlocked = blocked.includes(n);
  const item = (ic, text, fn, cls) => h("button", { class: cls || "", onclick: () => { closeSheet(); fn(); } }, icon(ic), text);
  openSheet(label(n), [
    h("div", { class: "row mid" }, avatar(n), h("div", { class: "grow" }, h("b", {}, nameOf(n) || "מספר לא שמור"), h("div", { class: "note num" }, fmt(n)))),
    h("div", { class: "menu" },
      item("phone", "שיחה קולית", () => placeCall(n, false)),
      item("video", "שיחת וידאו", () => placeCall(n, true)),
      item("chat", "שלח הודעה", () => startChatByNum(n)),
      item("edit", c ? "שנה שם" : "שמור באנשי הקשר", () => addContactSheet(n, c ? c.name : "")),
      item("flag", "דווח", () => reportSheet(n), "danger"),
      isBlocked ? item("check", "בטל חסימה", () => { blocked = blocked.filter(x => x !== n); savePrivate(); renderContacts(); toast("החסימה בוטלה") })
                : item("block", "חסום", () => confirmSheet("לחסום את " + label(n) + "?", "הוא לא יוכל להתקשר אליך או לכתוב לך. אפשר לבטל את החסימה בכל רגע.", "חסום", () => { blockNum(n); toast("המספר נחסם"); }, true), "danger"),
      c ? item("trash", "מחק מאנשי הקשר", () => confirmSheet("למחוק את " + c.name + "?", "השיחות וההודעות איתו נשארות.", "מחק", () => { contacts = contacts.filter(x => x.n !== n); savePrivate(); renderContacts(); renderChats(); renderLog(); }, true), "danger") : null)
  ]);
}

// ---------- call log ----------
function durText(s){ return s >= 60 ? Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") + " דק׳" : s + " שנ׳"; }
function renderLog(){
  if (!user) return;
  const rows = callLog.map(e => {
    const what = e.missed ? "שיחה שלא נענתה" : e.dir === "in" ? (e.ok ? "נכנסת" : "נדחתה") : (e.ok ? "יוצאת" : "יוצאת, לא נענתה");
    return h("div", { class: "rowitem tap" + (e.missed ? " missed" : ""), role: "button", tabindex: "0",
        onclick: ev => { if (!ev.target.closest(".acts")) personSheet(e.n); }, onkeydown: ev => { if (ev.key === "Enter" && ev.target === ev.currentTarget) personSheet(e.n); } },
      avatar(e.n),
      h("span", { class: "mid" }, h("span", { class: "nm" + (nameOf(e.n) ? "" : " num") }, label(e.n)),
        h("span", { class: "lm" }, icon(e.dir === "in" ? "in" : "out"), (e.video ? "וידאו · " : "") + what + (e.ok && e.dur ? " · " + durText(e.dur) : ""))),
      h("span", { class: "end" }, dayOrTime(e.at)),
      h("span", { class: "acts" }, h("button", { class: "iconbtn", "aria-label": "התקשר ל־" + label(e.n), onclick: () => placeCall(e.n, false) }, icon("phone"))));
  });
  $("logList").replaceChildren(...rows);
  $("noLog").hidden = rows.length > 0;
  paintBadges();
}

// ---------- contacts & blocking (saved on your account) ----------
function renderContacts(){
  const rows = contacts.map(c => h("button", { class: "rowitem", onclick: () => personSheet(c.n) },
    avatar(c.n), h("span", { class: "mid" }, h("span", { class: "nm" }, c.name), h("span", { class: "lm num" }, fmt(c.n)))));
  $("contactList").replaceChildren(...rows);
  $("noContacts").hidden = contacts.length > 0;
  $("blockedWrap").hidden = blocked.length === 0;
  idbPut("names", Object.fromEntries(contacts.map(c => [c.n, c.name]))).catch(() => {});   // for notifications
  if (user) syncPush();
  $("blockedList").replaceChildren(...blocked.map(n => h("div", { class: "rowitem" },
    avatar(n), h("span", { class: "mid" }, h("span", { class: "nm" + (nameOf(n) ? "" : " num") }, label(n)), h("span", { class: "lm" }, "לא יכול להתקשר או לכתוב לך")),
    h("button", { class: "btn small", onclick: () => { blocked = blocked.filter(x => x !== n); savePrivate(); renderContacts(); } }, "בטל חסימה"))));
}
function blockNum(n){ if (n && !blocked.includes(n)) { blocked.push(n); savePrivate(); renderContacts(); } }
function addContact(n, name){
  if (!n || !name) return;
  const ex = contacts.find(c => c.n === n);
  if (ex) ex.name = name; else contacts.push({ n, name });
  contacts.sort((a,b) => a.name.localeCompare(b.name, "he")); savePrivate(); renderContacts(); renderChats(); renderLog();
}
function addContactSheet(n, name){
  const fields = [];
  if (!n) fields.push({ key: "n", label: "מספר 099 או @שם משתמש", max: 21, placeholder: "099-0000000" });
  fields.push({ key: "name", label: n ? "שם ל־" + fmt(n) : "שם", value: name || "", max: 40 });
  formSheet(n ? (name ? "שינוי שם" : "שמירת איש קשר") : "איש קשר חדש", fields, "שמור", async v => {
    const num = n || await toNum(v.n);
    if (num === myNum) throw "זה המספר שלך.";
    if (!v.name) throw "כתוב שם לאיש הקשר.";
    addContact(num, v.name.slice(0, 40));
  });
}
function offerSave(n){ setTimeout(() => { if (uiMode === "idle" && $("sheet").hidden) addContactSheet(n, ""); }, 400); }

// ---------- dialing and starting a conversation ----------
function dialSheet(prefill){
  const inp = h("input", { class: "numin", inputmode: "numeric", maxlength: 12, autocomplete: "off", placeholder: "099-0000000", value: prefill || "", "aria-label": "מספר לחיוג" });
  inp.addEventListener("input", () => { inp.value = inp.value.replace(/[^\d-]/g, "").slice(0, 12); });
  const go = video => { const v = inp.value; if (!normNum(v)) { toast("המספר צריך להיות 099 ועוד 7 ספרות."); return; } closeSheet(); placeCall(v, video); };
  inp.addEventListener("keydown", e => { if (e.key === "Enter") go(false); });
  const pad = h("div", { class: "pad" }, ["1","2","3","4","5","6","7","8","9","⌫","0","💬"].map(k => h("button", {
    "aria-label": k === "⌫" ? "מחק ספרה" : k === "💬" ? "שלח הודעה למספר" : k,
    onclick: () => {
      if (k === "⌫") inp.value = inp.value.slice(0, -1);
      else if (k === "💬") { const n = normNum(inp.value); if (!n) toast("המספר צריך להיות 099 ועוד 7 ספרות."); else startChatByNum(n); }
      else if (inp.value.replace(/\D/g, "").length < 10) inp.value += k;
    } }, k)));
  openSheet("חיוג", [ h("label", { class: "field" }, inp), pad,
    h("div", { class: "row" }, h("button", { class: "btn grow", onclick: () => go(true) }, icon("video"), "וידאו"),
      h("button", { class: "btn primary grow", onclick: () => go(false) }, icon("phone"), "התקשר")) ]);
  if (navigator.maxTouchPoints > 0) inp.blur();
}
function newChatSheet(){
  const f = formSheet("הודעה חדשה", [{ key: "n", label: "למי? מספר 099 או @שם משתמש", max: 21, placeholder: "099-0000000" }], "פתח שיחה", async v => {
    const id = await ensureChat(await toNum(v.n));
    setTimeout(() => openChatWith(id), 0);
  });
  if (contacts.length) $("sheetBody").append(h("h2", { class: "sec" }, "או בחר איש קשר"),
    h("div", { class: "list" }, contacts.map(c => h("button", { class: "rowitem", onclick: () => startChatByNum(c.n) },
      avatar(c.n), h("span", { class: "mid" }, h("span", { class: "nm" }, c.name), h("span", { class: "lm num" }, fmt(c.n)))))));
  return f;
}

// ---------- profile tab ----------
function paintMe(){
  $("myId").textContent = myNum || "-------";
  $("meName").textContent = [myCard.name, myCard.user ? "@" + myCard.user : ""].filter(Boolean).join(" · ");
  $("userVal").textContent = myCard.user ? "@" + myCard.user : "לא נבחר";
  $("nickVal").textContent = myCard.name || "לא נבחר";
  paintAvatar($("meAvatar"), myNum, myCard.name || "");
  $("whoami").textContent = user ? "מחובר כ־" + (user.displayName || user.email || "") : "";
  paintPush();
  $("e2eTitle").textContent = rulesV2 && E2E.ok ? "ההודעות מוצפנות מקצה לקצה" : "השיחות מוצפנות מקצה לקצה";
  $("e2eNote").textContent = rulesV2 && E2E.ok
    ? "שיחות קול ווידאו מוצפנות תמיד. הודעות חדשות מוצפנות כך שרק שני הצדדים קוראים אותן. המפתח שמור רק במכשיר הזה, ולכן הודעות ישנות לא ייפתחו במכשיר חדש או אחרי מחיקת נתוני הדפדפן."
    : !rulesV2 ? "שיחות קול ווידאו מוצפנות תמיד. הצפנת ההודעות מקצה לקצה תופעל אחרי עדכון כללי האבטחה ב־Firebase. עד אז ההודעות מוגנות כמו בגרסה הקודמת."
    : "שיחות קול ווידאו מוצפנות תמיד. הדפדפן הזה לא מאפשר לשמור מפתח הצפנה (למשל בגלישה פרטית), ולכן ההודעות כאן מוגנות אבל לא מוצפנות מקצה לקצה.";
}
$("copyBtn").onclick = async () => {
  try{ await navigator.clipboard.writeText(fmt(myNum)); toast("המספר הועתק"); }
  catch(e){ toast("המספר שלך: " + fmt(myNum)); }
};
$("shareBtn").onclick = async () => {
  const link = location.origin + location.pathname + "?call=099" + myNum;
  try {
    if (navigator.share && navigator.maxTouchPoints > 0) { await navigator.share({ title: "kassawmar", text: "אפשר להתקשר אליי כאן, בלי מספר טלפון:", url: link }); return; }
    await navigator.clipboard.writeText(link); toast("הקישור הועתק. מי שלוחץ עליו יכול להתקשר אליך.");
  } catch(e){ if (e && e.name !== "AbortError") toast(link); }
};
$("nickBtn").onclick = () => formSheet("כינוי", [{ key: "name", label: "איך יראו אותך?", value: myCard.name, max: 30,
    hint: "הכינוי מופיע אצל מי שאתה מתקשר או כותב לו. אפשר להשאיר ריק, ואז יראו רק את המספר." }], "שמור", async v => {
  if (!rulesV2) throw "אי אפשר לשמור כינוי עד שיעודכנו כללי האבטחה ב־Firebase.";
  const old = myCard.name; myCard.name = v.name.slice(0, 30);
  try { await saveCard(); } catch(e){ myCard.name = old; throw "השמירה נכשלה. בדוק חיבור לאינטרנט."; }
  paintMe();
});
$("userBtn").onclick = userSheet;
$("onceBtn").onclick = makeOnceLink;
// choose a number
$("newIdBtn").onclick = () => {
  const f = formSheet("החלפת מספר", [{ key: "n", label: "7 ספרות אחרי 099", num: true, max: 7, placeholder: "1234567",
      hint: "המספר הנוכחי ישתחרר. מי ששמר אותו לא יוכל להשיג אותך בו." }], "שמור מספר", async v => {
    const n = normNum(v.n);
    if (!n) throw "צריך בדיוק 7 ספרות.";
    if (n === myNum) return;
    if (currentCall || pendingCall) throw "אי אפשר להחליף מספר באמצע שיחה.";
    try {
      if ((await fb.F.getDoc(ref("numbers", n))).exists()) throw "taken";
      await claimNumber(n);
      if (peer && peer.open) await fb.F.setDoc(ref("profiles", user.uid), { num: myNum, peer: peer.id, updated: fb.F.serverTimestamp() });
    } catch(e){ throw "המספר " + fmt(n) + " תפוס או שיש בעיית חיבור. נסה מספר אחר."; }
    paintMe(); toast("המספר החדש שלך: " + fmt(myNum));
  });
  f.inputs.n.addEventListener("input", e => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 7); });
  $("sheetBody").insertBefore(h("button", { class: "btn wide", onclick: async () => {
    for (let i = 0; i < 8; i++) {
      const n = randNum();
      try { if (!(await fb.F.getDoc(ref("numbers", n))).exists()) { f.inputs.n.value = n; f.err.textContent = ""; return; } } catch(e){ break; }
    }
    f.inputs.n.value = randNum();
  } }, "הצע לי מספר פנוי"), f.err);
};

// light / dark
function applyTheme(t){
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  for (const b of $("themeSeg").querySelectorAll("button")) b.classList.toggle("on", b.dataset.theme === (t || "auto"));
}
$("themeSeg").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; store("kw-theme", b.dataset.theme); applyTheme(b.dataset.theme); });
applyTheme(store("kw-theme") || "auto");

// install as an app (only where the page has a manifest)
const isWeb = location.protocol.startsWith("http");
let installEvt = null;
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
if (document.querySelector('link[rel="manifest"]')) {
  if ("serviceWorker" in navigator && isWeb) navigator.serviceWorker.register("sw.js").catch(() => {});
  addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; if (!standalone()) $("installBtn").hidden = false; });
  addEventListener("appinstalled", () => { installEvt = null; $("installBtn").hidden = true; toast("kassawmar הותקנה במסך הבית ✓"); });
  $("installBtn").onclick = async () => {
    if (!installEvt) return;
    installEvt.prompt();
    try { await installEvt.userChoice; } catch(e){}
    installEvt = null; $("installBtn").hidden = true;
  };
  if (/iPhone|iPad|iPod/i.test(UA) && !standalone() && !inApp) $("iosHint").hidden = false;
}

$("loginBtn").onclick = signIn;
$("logoutBtn").onclick = () => confirmSheet("להתנתק?", "המספר נשאר שלך, ותקבל אותו שוב כשתתחבר.", "התנתק", async () => {
  try{ if (peer) peer.destroy(); }catch(e){}
  await forgetPush();
  await fb.A.signOut(fb.auth);
});

// ---------- startup ----------
(async () => {
  if (typeof Peer === "undefined") { show("login"); $("loginBtn").disabled = true; $("loginMsg").textContent = "אין חיבור לאינטרנט. בדוק את החיבור ורענן את הדף."; return; }
  setStatus("טוען…");
  try { await loadFirebase(); } catch(e){ show("login"); $("loginBtn").disabled = true; $("loginMsg").textContent = "אין חיבור לאינטרנט. בדוק את החיבור ורענן את הדף."; return; }
  try { await fb.A.getRedirectResult(fb.auth); } catch(e){}
  fb.A.onAuthStateChanged(fb.auth, async u => {
    stopMessaging();
    if (!$("sheet").hidden) closeSheet();
    user = u; myNum = null;
    if (!u) { setStatus("לא מחובר"); show("login"); return; }
    setStatus("מכין את המספר שלך…");
    try {
      const prof = await fb.F.getDoc(ref("profiles", u.uid));
      const n = prof.exists() ? prof.data().num : null;
      if (n) {
        const own = await fb.F.getDoc(ref("numbers", n));
        if (own.exists() && own.data().uid === u.uid) myNum = n;
      }
      if (!myNum) await claimRandom();
    } catch(e){ setStatus("שגיאה בטעינת המספר"); show("login"); $("loginMsg").textContent = "לא הצלחתי לטעון את המספר שלך. רענן את הדף."; return; }
    await e2eInit(u.uid);
    await Promise.all([loadPrivate(), initCard(), loadRelay()]);
    loadLog();
    setTab("chats"); paintMe(); renderLog(); renderContacts();
    show("idle");
    startPeer();
    watchChats();
    const want = isWeb ? normNum(new URLSearchParams(location.search).get("call")) : null;
    if (want && want !== myNum) dialSheet(fmt(want));
    const once = isWeb ? new URLSearchParams(location.search).get("once") : null;
    if (once) openOnce(once);
    const from = isWeb ? new URLSearchParams(location.search).get("from") : null;
    if (from) { const wasCall = new URLSearchParams(location.search).get("k") === "call"; try { history.replaceState(null, "", location.pathname); } catch(e){} setTimeout(() => openFromPush(from, wasCall), 1500); }
    syncPush();
  });
})();
