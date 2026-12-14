// kassawmar 2.0 — messages: conversations list, one conversation, photos, voice, reply, reactions, delete.
// chats/{uidA_uidB}: { members:[a,b] sorted, nums:{uid:num}, last:{from,text,photo,audio,at,e?}, read:{uid:ts}, typing:{uid:ts}, createdAt, updatedAt }
// chats/{id}/messages/{msgId}, two shapes:
//   encrypted: { from, at, text: fixed notice, enc: bytes (text + reply), encm: bytes (photo / voice), ek: { device: wrapped key }, spk, sd, rx }
//   plain (the other side has not opened version 2 yet): { from, at, text, photo, audio, re, rx }
"use strict";
let curTab = "chats", openChat = null, unsubChats = null, unsubMsgs = null, chats = [], chatPhoto = null, chatsLoaded = false;
const MEDIA_TTL = 7 * 24 * 3600e3;            // photos and voice messages disappear after 7 days
const E2E_NOTICE = "🔒 הודעה מוצפנת. כדי לקרוא אותה פתח את הגרסה החדשה של kassawmar.";
const lastSeenAt = {};                         // chat id -> time of the last message we already beeped for
let curMsgs = [], curViews = new Map(), renderSeq = 0, replyTo = null, chatE2E = false, findQ = "";
const expiring = new Set();
const decCache = new Map();                    // message id -> decrypted content
const prevCache = new Map();                   // chat id -> { c, text } decrypted preview of the last message
const prevBusy = new Set();
const chatIdFor = (a, b) => [a, b].sort().join("_");
const tsOf = t => t && t.toMillis ? t.toMillis() : Date.now();
const otherOf = c => c.members.find(m => m !== user.uid);
const chatNum = c => (c.nums && c.nums[otherOf(c)]) || "";
const chatLabel = c => chatNum(c) ? label(chatNum(c)) : "משתמש";
const msgRef = id => fb.F.doc(fb.db, "chats", openChat, "messages", id);
function isUnread(c){
  const l = c.last; if (!l || l.from === user.uid) return false;
  const r = c.read && c.read[user.uid];
  return !r || tsOf(r) < tsOf(l.at);
}
const dateOf = t => t && t.toDate ? t.toDate() : new Date(t || Date.now());
function hhmm(t){ return dateOf(t).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" }); }
function dayName(t){
  const d = dateOf(t), now = new Date(), y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return "היום";
  if (d.toDateString() === y.toDateString()) return "אתמול";
  return d.toLocaleDateString("he-IL", { day: "numeric", month: "long", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
function dayOrTime(t){
  const d = dateOf(t);
  return d.toDateString() === new Date().toDateString() ? hhmm(t) : d.toLocaleDateString("he-IL", { day: "numeric", month: "numeric" });
}

function stopMessaging(){
  if (rec) cancelRec();
  if (unsubChats) { unsubChats(); unsubChats = null; }
  if (unsubMsgs) { unsubMsgs(); unsubMsgs = null; }
  chats = []; openChat = null; chatsLoaded = false; curMsgs = []; curViews = new Map(); decCache.clear(); prevCache.clear();
}

// ---------- the list of conversations ----------
function watchChats(){
  const { F, db } = fb;
  $("chatList").replaceChildren(h("div", { class: "skel" }), h("div", { class: "skel" }), h("div", { class: "skel" }));
  unsubChats = F.onSnapshot(F.query(F.collection(db, "chats"), F.where("members", "array-contains", user.uid)), snap => {
    chats = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }))
      .sort((a, b) => tsOf(b.updatedAt) - tsOf(a.updatedAt));
    for (const c of chats) {
      const at = c.last && c.last.at ? tsOf(c.last.at) : 0;
      if (chatsLoaded && at > (lastSeenAt[c.id] || 0) && isUnread(c) && !(openChat === c.id && uiMode === "idle")) {
        msgBeep(); toast("הודעה חדשה מ־" + chatLabel(c));
      }
      lastSeenAt[c.id] = Math.max(lastSeenAt[c.id] || 0, at);
      warmNick(c);
    }
    chatsLoaded = true;
    renderChats();
    if (openChat) { updateTicks(); updateTyping(); markRead(); }
  }, () => { chatsLoaded = true; $("chatList").replaceChildren(); $("noChats").hidden = false; $("noChats").querySelector("b").textContent = "לא הצלחתי לטעון את ההודעות"; $("noChats").querySelector("p").textContent = "בדוק את החיבור לאינטרנט ורענן את הדף."; });
}
// learn the nickname the other side chose (shown when they are not in my contacts)
function warmNick(c){
  const other = otherOf(c), num = chatNum(c);
  if (!rulesV2 || !num) return;
  getCard(other).then(card => {
    const nm = card && card.name ? String(card.name).slice(0, 30) : "";
    if ((nickByNum[num] || "") !== nm) { nickByNum[num] = nm; renderChats(); renderLog(); }
  });
}
async function decryptPreview(c){
  const e = c.last && c.last.e; if (!e || prevBusy.has(c.id)) return;
  prevBusy.add(c.id);
  let text = "🔒 הודעה מוצפנת";
  try { const K = await e2eKey(e); if (K) text = utf8d(await unseal(K, b64ToBytes(e.c))); } catch(err){}
  prevCache.set(c.id, { c: e.c, text }); prevBusy.delete(c.id);
  renderChats();
}
function lastText(c){
  const l = c.last; if (!l) return "שיחה חדשה";
  if (chatTtl(c) && Date.now() - tsOf(l.at) > chatTtl(c) * 1000) return "הודעות נעלמות פעילות";
  let t = l.text;
  if (l.e) {
    const p = prevCache.get(c.id);
    if (p && p.c === l.e.c) t = p.text; else { decryptPreview(c); t = "🔒 הודעה מוצפנת"; }
  }
  t = t || (l.photo ? "תמונה" : l.audio ? "הודעה קולית" : "");
  return (l.from === user.uid ? "אתה: " : "") + t;
}

function renderChats(){
  if (!chatsLoaded) return;
  const q = $("chatSearch").value.trim().toLowerCase();
  const rows = []; let unread = 0;
  for (const c of chats) {
    const u = isUnread(c); if (u) unread++;
    const name = chatLabel(c), prev = lastText(c);
    if (q && !(name.toLowerCase().includes(q) || fmt(chatNum(c)).includes(q) || chatNum(c).includes(q) || prev.toLowerCase().includes(q))) continue;
    rows.push(h("button", { class: "rowitem" + (u ? " unread" : ""), onclick: () => openChatWith(c.id) },
      avatar(chatNum(c)),
      h("span", { class: "mid" }, h("span", { class: "nm" + (nameOf(chatNum(c)) ? "" : " num") }, name),
        h("span", { class: "lm" }, c.last && c.last.photo ? icon("image") : c.last && c.last.audio ? icon("mic") : null, prev)),
      h("span", { class: "end" }, c.last ? dayOrTime(c.last.at) : "", u ? h("span", { class: "pill" }, "חדש") : null)));
  }
  $("chatList").replaceChildren(...rows);
  $("noChats").hidden = rows.length > 0;
  if (!rows.length) {
    $("noChats").querySelector("b").textContent = q ? "לא נמצאו שיחות" : "עוד אין כאן שיחות";
    $("noChats").querySelector("p").textContent = q ? "נסה שם אחר או מספר אחר." : "לחץ על הכפתור למטה, הקלד מספר 099 ושלח הודעה ראשונה.";
  }
  $("unreadBadge").hidden = !unread; $("unreadBadge").textContent = unread;
  document.title = (unread ? "(" + unread + ") " : "") + "kassawmar";
  if (openChat) paintChatHead();
}
$("chatSearch").addEventListener("input", renderChats);

// find (or create) the conversation with a 099 number. Returns its id, or throws a message to show.
async function ensureChat(num){
  if (!num) throw "המספר צריך להיות 099 ועוד 7 ספרות.";
  if (num === myNum) throw "זה המספר שלך.";
  const { F, db } = fb;
  let ns;
  try { ns = await F.getDoc(F.doc(db, "numbers", num)); } catch(e){ throw "לא הצלחתי לבדוק את המספר. בדוק חיבור לאינטרנט."; }
  if (!ns.exists()) throw "המספר " + fmt(num) + " לא קיים.";
  const other = ns.data().uid, id = chatIdFor(user.uid, other), cref = F.doc(db, "chats", id);
  try {
    const cs = await F.getDoc(cref);
    if (!cs.exists()) {
      await F.setDoc(cref, { members: [user.uid, other].sort(), nums: { [user.uid]: myNum, [other]: num },
        last: null, read: {}, createdAt: F.serverTimestamp(), updatedAt: F.serverTimestamp() });
    }
  } catch(e){ throw "לא הצלחתי לפתוח שיחה. בדוק חיבור לאינטרנט."; }
  return id;
}
async function startChatByNum(num){
  try { const id = await ensureChat(num); if (!$("sheet").hidden) closeSheet(); openChatWith(id); return true; }
  catch(e){ toast(typeof e === "string" ? e : "לא הצלחתי לפתוח שיחה."); return false; }
}
// the callee was offline or did not answer: leave a line in the conversation so they see it next time
async function leaveMissedNote(num, video){
  try { const id = await ensureChat(num); await sendToChat(id, { text: video ? "📹 ניסיתי להתקשר אליך בשיחת וידאו" : "📞 ניסיתי להתקשר אליך" }, true); } catch(e){}
}

// ---------- one conversation ----------
function paintChatHead(){
  const c = chats.find(x => x.id === openChat); if (!c) return;
  $("chatTitle").textContent = chatLabel(c);
  $("chatTitle").classList.toggle("num", !nameOf(chatNum(c)));
  paintAvatar($("chatAvatar"), chatNum(c));
}
// every device that should be able to read a message in this conversation, or null if the other side has no keys yet
async function e2eDevs(other, maxAge){
  if (!rulesV2 || !E2E.ok) return null;
  const card = await getCard(other, maxAge);
  const theirs = card && card.devs ? Object.entries(card.devs) : [];
  if (!theirs.length) return null;
  return [...theirs, ...Object.entries(myCard.devs || {})].map(([id, v]) => ({ id, k: v && v.k })).filter(d => d.k);
}
function openChatWith(id){
  if (rec) cancelRec();
  openChat = id; clearPhoto(); clearReply(); $("chatErr").textContent = ""; $("chatSub").textContent = ""; curMsgs = []; curViews = new Map();
  findQ = ""; $("chatFindInput").value = ""; $("chatFindBar").hidden = true; chatE2E = false;
  paintChatHead();
  $("msgs").replaceChildren(h("div", { class: "skel" }), h("div", { class: "skel" }));
  show(uiMode);
  const { F, db } = fb;
  if (unsubMsgs) unsubMsgs();
  const c = chats.find(x => x.id === id), other = c ? otherOf(c) : id.split("_").find(u => u !== user.uid);
  e2eDevs(other, 0).then(d => { if (openChat === id) { chatE2E = !!d; renderMsgs(); } });
  unsubMsgs = F.onSnapshot(F.query(F.collection(db, "chats", id, "messages"), F.orderBy("at"), F.limitToLast(150)), snap => {
    onMsgs(snap.docs.map(d => ({ id: d.id, pending: d.metadata.hasPendingWrites, ...d.data({ serverTimestamps: "estimate" }) })));
    markRead();
  }, () => { $("msgs").replaceChildren(); $("chatErr").textContent = "לא הצלחתי לטעון את ההודעות. בדוק חיבור לאינטרנט."; });
  updateComposer();
  if (!(navigator.maxTouchPoints > 0)) setTimeout(() => $("msgInput").focus(), 50);
}
function closeChat(){
  if (rec) cancelRec();
  if (unsubMsgs) { unsubMsgs(); unsubMsgs = null; }
  openChat = null; curMsgs = []; curViews = new Map(); show(uiMode);
}
$("chatBack").onclick = closeChat;
function callFromChat(video){
  const c = chats.find(x => x.id === openChat); if (!c) return;
  placeCall(chatNum(c), video);
}
$("chatCall").onclick = () => callFromChat(false);
$("chatVideo").onclick = () => callFromChat(true);
$("chatFind").onclick = () => {
  const bar = $("chatFindBar"); bar.hidden = !bar.hidden;
  if (bar.hidden) { findQ = ""; $("chatFindInput").value = ""; renderMsgs(); } else $("chatFindInput").focus();
};
$("chatFindInput").addEventListener("input", e => { findQ = e.target.value.trim().toLowerCase(); renderMsgs(); });

const isPhoto = v => typeof v === "string" && /^data:image\/jpeg;base64,/.test(v);
const isAudio = v => typeof v === "string" && /^data:audio\/(webm|ogg|mp4|mpeg|aac|x-m4a)[;,]/.test(v);
function daysLeft(m){ return Math.max(1, Math.ceil((tsOf(m.at) + MEDIA_TTL - Date.now()) / 864e5)); }

// what to show for a message: { text, photo, audio, re, gone, state }
async function viewOf(m){
  if (m.deleted) return { state: "deleted" };
  if (m.enc) {
    let d = decCache.get(m.id);
    if (!d) {
      try {
        const K = await e2eKey(m); if (!K) return { state: "locked" };
        const p = JSON.parse(utf8d(await unseal(K, m.enc.toUint8Array())));
        d = { text: String(p.t || ""), re: p.r || null, mk: p.mk, mt: String(p.mt || ""), K };
        decCache.set(m.id, d);
      } catch(e){ return { state: "locked" }; }
    }
    const v = { text: d.text, re: d.re, enc: true };
    if (d.mk) {
      if (m.encm && !d.url) { try { d.url = "data:" + d.mt + ";base64," + bytesToB64(await unseal(d.K, m.encm.toUint8Array())); } catch(e){} }
      if (m.encm && d.mk === "p" && isPhoto(d.url)) v.photo = d.url;
      else if (m.encm && d.mk === "a" && isAudio(d.url)) v.audio = d.url;
      else v.gone = "expired";
      v.kind = d.mk === "a" ? "audio" : "photo";
    }
    return v;
  }
  const v = { text: m.text || "", re: m.re && typeof m.re === "object" ? m.re : null };
  if (isPhoto(m.photo)) { v.photo = m.photo; v.kind = "photo"; }
  else if (isAudio(m.audio)) { v.audio = m.audio; v.kind = "audio"; }
  else if (m.photoDeleted || m.audioDeleted) { v.gone = "deleted"; v.kind = m.audioDeleted ? "audio" : "photo"; }
  else if (m.mediaExpired) v.gone = "expired";
  return v;
}
async function onMsgs(list){
  curMsgs = list; const seq = ++renderSeq;
  const views = new Map();
  await Promise.all(list.map(async m => views.set(m.id, await viewOf(m))));
  if (seq !== renderSeq) return;
  curViews = views; renderMsgs();
}

function renderMsgs(){
  const box = $("msgs"), list = curMsgs, atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  // keep a voice message playing: if only ticks/typing changed we don't rebuild (see updateTicks)
  const playing = [...box.querySelectorAll("audio")].some(a => !a.paused);
  if (playing && box.querySelectorAll(".mrow").length === list.length) { updateTicks(); return; }
  const out = [];
  out.push(h("div", { class: "sysnote" }, icon("lock"), chatE2E
    ? "ההודעות בשיחה הזו מוצפנות מקצה לקצה. רק שניכם יכולים לקרוא אותן."
    : "השיחה מוגנת, אבל עדיין לא מוצפנת מקצה לקצה. ההצפנה תופעל כשהצד השני יפתח את הגרסה החדשה."));
  const ttl = chatTtl(chats.find(x => x.id === openChat));
  if (ttl) out.push(h("div", { class: "sysnote" }, "הודעות בשיחה הזו נעלמות אחרי " + ttlName(ttl) + "."));
  let prevDay = "", prevFrom = "", shown = 0;
  for (const m of list) {
    if (isVanished(m, ttl)) { purgeMsg(m); continue; }
    const v = curViews.get(m.id) || { text: m.enc ? "" : (m.text || "") };
    if (findQ && !(v.text || "").toLowerCase().includes(findQ)) continue;
    shown++;
    const mine = m.from === user.uid, day = dateOf(m.at).toDateString();
    if (day !== prevDay) { out.push(h("div", { class: "daysep" }, dayName(m.at))); prevDay = day; prevFrom = ""; }
    const row = h("div", { class: "mrow" + (mine ? " me" : "") + (prevFrom === m.from ? " same" : "") }); row.dataset.id = m.id;
    prevFrom = m.from;
    const b = h("div", { class: "bub" });
    const old = Date.now() - tsOf(m.at) > MEDIA_TTL;
    if (v.state === "deleted") b.append(h("div", { class: "gone" }, mine ? "מחקת את ההודעה הזו" : "ההודעה נמחקה"));
    else if (v.state === "locked") b.append(h("div", { class: "gone" }, "🔒 ההודעה נשלחה לפני שהמכשיר הזה הצטרף, ואי אפשר לפענח אותה כאן."));
    else {
      if (v.re) b.append(h("button", { class: "quote", onclick: () => jumpTo(v.re.id) },
        h("b", {}, v.re.f === user.uid ? "אתה" : chatLabelOpen()), String(v.re.s || "")));
      if ((v.photo || v.audio) && old) { expireMedia(m); b.append(h("div", { class: "gone" }, (v.audio ? "ההודעה הקולית" : "התמונה") + " נמחקה אוטומטית אחרי 7 ימים")); }
      else if (v.photo) {
        b.append(h("img", { src: v.photo, alt: "תמונה", loading: "lazy", onclick: () => { $("lightboxImg").src = v.photo; $("lightbox").hidden = false; } }));
        b.append(h("div", { class: "exp" }, "תימחק בעוד " + daysLeft(m) + " ימים"));
      } else if (v.audio) {
        b.append(h("audio", { controls: "", preload: "metadata", src: v.audio }));
        b.append(h("div", { class: "exp" }, "הודעה קולית · תימחק בעוד " + daysLeft(m) + " ימים"));
      } else if (v.gone) {
        const what = v.kind === "audio" ? "ההודעה הקולית" : "התמונה";
        b.append(h("div", { class: "gone" }, v.gone === "deleted" ? (mine ? "מחקת את " + what : what + " נמחקה על ידי השולח") : what + " נמחקה אוטומטית אחרי 7 ימים"));
      }
      if (v.text) b.append(h("div", { dir: "auto" }, v.text));
    }
    const meta = h("div", { class: "meta" }, hhmm(m.at));
    if (mine) { const k = h("span", { class: "ticks" }); k.dataset.id = m.id; meta.append(k); }
    b.append(meta);
    row.append(b);
    if (v.state !== "deleted") {
      attachPress(b, () => openMsgActions(m, v));
      row.append(h("button", { class: "iconbtn morebtn", "aria-label": "פעולות על ההודעה", onclick: () => openMsgActions(m, v) }, icon("more")));
    }
    const rx = m.rx && typeof m.rx === "object" ? Object.entries(m.rx).filter(([, e]) => typeof e === "string" && e) : [];
    if (rx.length && v.state !== "deleted") {
      row.append(h("div", { class: "rx" }, rx.map(([uid, e]) => h("button", { class: uid === user.uid ? "mine" : "",
        title: uid === user.uid ? "לחץ כדי להסיר" : "", onclick: () => { if (uid === user.uid) reactTo(m, e); } }, e))));
    }
    out.push(row);
  }
  if (!shown) out.push(h("div", { class: "daysep" }, findQ ? "לא נמצאו הודעות עם הטקסט הזה" : "אין עדיין הודעות. כתוב משהו!"));
  box.replaceChildren(...out);
  updateTicks();
  if (atBottom || list.length && list[list.length - 1].from === user.uid) box.scrollTop = box.scrollHeight;
}
function chatLabelOpen(){ const c = chats.find(x => x.id === openChat); return c ? chatLabel(c) : ""; }
function jumpTo(id){
  const row = [...$("msgs").querySelectorAll(".mrow")].find(r => r.dataset.id === id); if (!row) return;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  const b = row.querySelector(".bub"); b.classList.add("hit"); setTimeout(() => b.classList.remove("hit"), 1200);
}
// long press (touch) or right click (mouse) on a bubble
function attachPress(el, fn){
  let t = null, x = 0, y = 0;
  const cancel = () => { clearTimeout(t); t = null; };
  el.addEventListener("pointerdown", e => { if (e.pointerType === "mouse" || e.target.closest("img,audio,button")) return; x = e.clientX; y = e.clientY; cancel(); t = setTimeout(() => { t = null; fn(); }, 450); });
  el.addEventListener("pointermove", e => { if (t && (Math.abs(e.clientX - x) > 10 || Math.abs(e.clientY - y) > 10)) cancel(); });
  el.addEventListener("pointerup", cancel); el.addEventListener("pointercancel", cancel); el.addEventListener("pointerleave", cancel);
  el.addEventListener("contextmenu", e => { e.preventDefault(); cancel(); fn(); });
}

// ✓ sent, ✓✓ read (blue) — based on when the other side last opened the chat
function updateTicks(){
  const c = chats.find(x => x.id === openChat); if (!c) return;
  const r = c.read && c.read[otherOf(c)], readAt = r ? tsOf(r) : 0;
  for (const k of $("msgs").querySelectorAll(".ticks")) {
    const m = curMsgs.find(x => x.id === k.dataset.id); if (!m) continue;
    if (m.pending) { k.textContent = "🕓"; k.className = "ticks"; k.title = "נשלח…"; }
    else if (readAt && readAt >= tsOf(m.at)) { k.textContent = "✓✓"; k.className = "ticks read"; k.title = "נקרא"; }
    else { k.textContent = "✓"; k.className = "ticks"; k.title = "נשלח"; }
  }
}

// remove photos / voice older than 7 days from the database (either side may do it, the rules check the age)
function expireMedia(m){
  if (expiring.has(m.id) || !openChat) return;
  expiring.add(m.id);
  const upd = m.enc ? { encm: fb.F.deleteField(), mediaExpired: true } : { photo: "", audio: "", mediaExpired: true };
  fb.F.updateDoc(msgRef(m.id), upd).catch(() => {});
}

// ---------- actions on one message ----------
const EMOJIS = ["❤️", "😂", "👍", "😮", "😢", "🙏"];
function openMsgActions(m, v){
  if (m.pending) return;
  const mine = m.from === user.uid, items = [];
  const legacyMedia = !m.enc && (isPhoto(m.photo) || isAudio(m.audio));
  if (rulesV2 && v.state !== "locked") {
    const cur = m.rx && m.rx[user.uid];
    items.push(h("div", { class: "emojis" }, EMOJIS.map(e => h("button", { "aria-label": "הגב " + e, "aria-pressed": cur === e ? "true" : "false",
      onclick: () => { closeSheet(); reactTo(m, e); } }, e))));
  }
  const menu = h("div", { class: "menu" });
  if (rulesV2 && v.state !== "locked") menu.append(h("button", { onclick: () => { closeSheet(); setReply(m, v); } }, icon("reply"), "השב"));
  if (v.text) menu.append(h("button", { onclick: async () => { closeSheet(); try { await navigator.clipboard.writeText(v.text); toast("הטקסט הועתק"); } catch(e){ toast("לא הצלחתי להעתיק"); } } }, icon("copy"), "העתק טקסט"));
  if (mine && (rulesV2 || legacyMedia)) menu.append(h("button", { class: "danger", onclick: () => { closeSheet(); deleteMsg(m); } }, icon("trash"), "מחק אצל שניכם"));
  if (!menu.children.length && !items.length) return;
  items.push(menu);
  openSheet("הודעה", items);
}
async function reactTo(m, emoji){
  const cur = m.rx && m.rx[user.uid];
  try { await fb.F.updateDoc(msgRef(m.id), { ["rx." + user.uid]: cur === emoji ? fb.F.deleteField() : emoji }); }
  catch(e){ $("chatErr").textContent = "לא הצלחתי להוסיף תגובה. בדוק חיבור לאינטרנט."; }
}
async function deleteMsg(m){
  const { F, db } = fb, chatId = openChat;
  $("chatErr").textContent = "";
  let upd;
  if (rulesV2) {
    upd = { text: "", photo: "", audio: "", deleted: true };
    for (const k of ["enc", "encm", "ek", "spk", "sd", "re"]) if (m[k] !== undefined) upd[k] = F.deleteField();
  } else upd = isAudio(m.audio) ? { audio: "", audioDeleted: true } : { photo: "", photoDeleted: true };
  try {
    await F.updateDoc(msgRef(m.id), upd);
    decCache.delete(m.id);
    const latest = curMsgs[curMsgs.length - 1], c = chats.find(x => x.id === chatId);
    if (latest && latest.id === m.id && c && c.last && c.last.from === user.uid)
      F.updateDoc(F.doc(db, "chats", chatId), { last: { from: user.uid, text: "ההודעה נמחקה", photo: false, audio: false, at: c.last.at } }).catch(() => {});
  } catch(e){ $("chatErr").textContent = "לא הצלחתי למחוק. בדוק חיבור לאינטרנט ונסה שוב."; }
}
function setReply(m, v){
  const s = (v.text || (v.kind === "audio" ? "הודעה קולית" : v.kind === "photo" ? "תמונה" : "")).replace(/\s+/g, " ").slice(0, 80);
  replyTo = { id: m.id, s, f: m.from };
  $("replyWho").textContent = m.from === user.uid ? "אתה" : chatLabelOpen();
  $("replyText").textContent = s; $("replyBar").hidden = false; $("msgInput").focus();
}
function clearReply(){ replyTo = null; $("replyBar").hidden = true; }
$("replyClear").onclick = clearReply;

// ---- "מקליד…" (typing): we note the time we typed, at most once every 4 seconds
let typingSentAt = 0;
function sendTyping(){
  if (!openChat || Date.now() - typingSentAt < 4000) return;
  typingSentAt = Date.now();
  fb.F.updateDoc(fb.F.doc(fb.db, "chats", openChat), { ["typing." + user.uid]: fb.F.serverTimestamp() }).catch(() => {});
}
const typingSeen = {};   // chat id -> { v: server value, at: local time we noticed it }
function updateTyping(){
  const c = chats.find(x => x.id === openChat);
  const t = c && c.typing && c.typing[otherOf(c)];
  const lastFromOther = c && c.last && c.last.from !== user.uid ? tsOf(c.last.at) : 0;
  if (t && (!typingSeen[c.id] || typingSeen[c.id].v !== tsOf(t))) typingSeen[c.id] = { v: tsOf(t), at: Date.now() };
  const seen = c && typingSeen[c.id];
  const on = t && seen && Date.now() - seen.at < 7000 && tsOf(t) > lastFromOther;
  $("chatSub").textContent = on ? "מקליד…" : (c && nameOf(chatNum(c)) ? fmt(chatNum(c)) : "");
  $("chatSub").classList.toggle("num", !on);
}
setInterval(() => { if (openChat) updateTyping(); }, 1500);

$("lightbox").onclick = () => { $("lightbox").hidden = true; $("lightboxImg").src = ""; };

function markRead(){
  if (!openChat || uiMode !== "idle" || document.hidden) return;
  const c = chats.find(x => x.id === openChat);
  if (!c || !isUnread(c)) return;
  fb.F.updateDoc(fb.F.doc(fb.db, "chats", c.id), { ["read." + user.uid]: fb.F.serverTimestamp() }).catch(() => {});
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && openChat) markRead(); });

// ---------- sending ----------
// photo: shrink to ~180KB so it fits in the free plan without file storage
async function compressImage(file, maxBytes = 180000){
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    let side = 1280, q = 0.75, out = "";
    for (let i = 0; i < 9; i++) {
      const s = Math.min(1, side / Math.max(img.width, img.height));
      const cv = document.createElement("canvas"); cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
      cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
      out = cv.toDataURL("image/jpeg", q);
      if (out.length * 0.75 <= maxBytes) return out;
      if (q > 0.5) q -= 0.1; else side = Math.round(side * 0.8);
    }
    return null;
  } finally { URL.revokeObjectURL(url); }
}
function clearPhoto(){ chatPhoto = null; $("photoInput").value = ""; $("photoPrevWrap").hidden = true; $("photoPrev").src = ""; updateComposer(); }
$("photoBtn").onclick = () => $("photoInput").click();
$("photoInput").onchange = async () => {
  const f = $("photoInput").files[0]; if (!f) return;
  $("chatErr").textContent = "";
  try {
    chatPhoto = await compressImage(f);
    if (!chatPhoto) { $("chatErr").textContent = "התמונה גדולה מדי. נסה תמונה אחרת."; return; }
    $("photoPrev").src = chatPhoto; $("photoPrevWrap").hidden = false; updateComposer();
  } catch(e){ $("chatErr").textContent = "לא הצלחתי לקרוא את התמונה."; }
};
$("photoClear").onclick = clearPhoto;

// write one message (encrypted when the other side has keys) and update the conversation's last line
async function sendToChat(chatId, { text = "", photo = "", audio = "", re = null }, quiet){
  const { F, db } = fb;
  const c = chats.find(x => x.id === chatId), other = c ? otherOf(c) : chatId.split("_").find(u => u !== user.uid);
  const devs = await e2eDevs(other, 60000);
  const last = { from: user.uid, text: text.slice(0, 80), photo: !!photo, audio: !!audio, at: F.serverTimestamp() };
  let msg;
  if (devs) {
    const payload = { t: text }; if (re) payload.r = re;
    let media = null; const url = photo || audio;
    if (url) { const i = url.indexOf(","); payload.mk = photo ? "p" : "a"; payload.mt = url.slice(5, i).replace(/;base64$/, ""); media = b64ToBytes(url.slice(i + 1)); }
    const s = await e2eEncrypt(devs, payload, media, text.slice(0, 80));
    msg = { from: user.uid, text: E2E_NOTICE, at: F.serverTimestamp(), enc: F.Bytes.fromUint8Array(s.enc), ek: s.ek, spk: s.spk, sd: s.sd };
    if (s.encm) msg.encm = F.Bytes.fromUint8Array(s.encm);
    last.text = ""; last.e = { c: s.pv, ek: s.ek, spk: s.spk };
  } else {
    msg = { from: user.uid, text, photo, at: F.serverTimestamp() };
    if (audio) msg.audio = audio;
    if (re && rulesV2) msg.re = re;
  }
  const b = F.writeBatch(db);
  b.set(F.doc(F.collection(db, "chats", chatId, "messages")), msg);
  b.update(F.doc(db, "chats", chatId), { last, updatedAt: F.serverTimestamp(), ["read." + user.uid]: F.serverTimestamp() });
  await b.commit();
  if (!quiet) pushNotify(other, "msg");          // wake the other side if their app is closed (the service limits repeats)
}

function updateComposer(){
  const has = !!$("msgInput").value.trim() || !!chatPhoto;
  $("sendBtn").hidden = !has; $("micRecBtn").hidden = has;
}
async function sendMsg(){
  const text = $("msgInput").value.trim().slice(0, 2000), photo = chatPhoto || "", re = replyTo, chatId = openChat;
  if ((!text && !photo) || !chatId) return;
  $("chatErr").textContent = "";
  $("msgInput").value = ""; clearPhoto(); clearReply(); autoGrow(); updateComposer(); typingSentAt = 0;
  try { await sendToChat(chatId, { text, photo, re }); }
  catch(e){
    $("chatErr").textContent = e && e.code === "permission-denied" ? "ההודעה לא נשלחה. ייתכן שהנמען חסם אותך." : "ההודעה לא נשלחה. בדוק חיבור לאינטרנט ונסה שוב.";
    if (openChat === chatId && !$("msgInput").value) { $("msgInput").value = text; autoGrow(); updateComposer(); }
  }
}
$("sendBtn").onclick = () => { sendMsg(); $("msgInput").focus(); };
$("msgInput").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !/Android|iPhone|iPad/i.test(navigator.userAgent)) { e.preventDefault(); sendMsg(); } });
function autoGrow(){ const t = $("msgInput"); t.style.height = "auto"; t.style.height = Math.min(120, t.scrollHeight) + "px"; }
$("msgInput").addEventListener("input", () => { autoGrow(); updateComposer(); if ($("msgInput").value.trim()) sendTyping(); });

// ---- voice messages: tap the microphone, talk (up to 60 seconds), then "שלח הקלטה"
const REC_MAX = 60, REC_MAX_CHARS = 380000;
let rec = null, recStarting = false;
function recMime(){
  if (typeof MediaRecorder === "undefined") return null;
  for (const t of ["audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"]) if (MediaRecorder.isTypeSupported(t)) return t;
  return "";
}
function showRec(on){ $("recBar").hidden = !on; $("composer").hidden = on; }
function cancelRec(){
  if (!rec) return;
  const r = rec; rec = null; r.cancelled = true;
  clearInterval(r.timer);
  try { if (r.mr.state !== "inactive") r.mr.stop(); } catch(e){}
  r.stream.getTracks().forEach(t => t.stop());
  showRec(false);
}
$("micRecBtn").onclick = async () => {
  if (rec || recStarting) return;
  $("chatErr").textContent = "";
  const mime = recMime();
  if (mime === null) { $("chatErr").textContent = "הדפדפן הזה לא תומך בהקלטה. נסה Chrome או Safari מעודכן."; return; }
  if (currentCall) { $("chatErr").textContent = "אי אפשר להקליט באמצע שיחה."; return; }
  let stream;
  recStarting = true;
  try {
    if (inApp || !navigator.mediaDevices) throw { name: "Unsupported" };
    if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }   // avoid a stale mic on iOS
    stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_C });
  } catch(e){ recStarting = false; $("chatErr").textContent = micErrorText(e); return; }
  recStarting = false;
  if (!openChat || currentCall) { stream.getTracks().forEach(t => t.stop()); return; }
  const opts = { audioBitsPerSecond: 24000 }; if (mime) opts.mimeType = mime;
  let mr; try { mr = new MediaRecorder(stream, opts); } catch(e){ mr = new MediaRecorder(stream); }
  const r = rec = { mr, stream, chunks: [], t0: Date.now(), cancelled: false, send: false, chat: openChat, bytes: 0 };
  mr.ondataavailable = e => {
    if (!e.data || !e.data.size) return;
    r.chunks.push(e.data); r.bytes += e.data.size;
    if (r.bytes * 4 / 3 > REC_MAX_CHARS * 0.9 && mr.state === "recording") { r.send = true; try { mr.stop(); } catch(err){} }
  };
  mr.onstop = async () => {
    stream.getTracks().forEach(t => t.stop());
    clearInterval(r.timer);
    if (rec === r) rec = null;
    showRec(false);
    if (r.cancelled || !r.send) return;
    const blob = new Blob(r.chunks, { type: (mr.mimeType || mime || "audio/webm").split(";")[0] });
    if (blob.size < 800) { $("chatErr").textContent = "ההקלטה קצרה מדי."; return; }
    const url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
    if (url.length > REC_MAX_CHARS) { $("chatErr").textContent = "ההקלטה ארוכה מדי. נסה הקלטה קצרה יותר."; return; }
    if (!isAudio(url)) { $("chatErr").textContent = "סוג ההקלטה לא נתמך בדפדפן הזה."; return; }
    try { await sendToChat(r.chat, { audio: url }); }
    catch(e){ $("chatErr").textContent = e && e.code === "permission-denied" ? "ההקלטה לא נשלחה. ייתכן שהנמען חסם אותך." : "ההקלטה לא נשלחה. בדוק חיבור לאינטרנט."; }
  };
  mr.start(1000);
  showRec(true);
  $("recTime").textContent = "0:00";
  r.timer = setInterval(() => {
    const sec = Math.floor((Date.now() - r.t0) / 1000);
    $("recTime").textContent = Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0") + " / 1:00";
    if (sec >= REC_MAX) { r.send = true; try { mr.stop(); } catch(e){} }
  }, 250);
};
$("recCancel").onclick = cancelRec;
$("recSend").onclick = () => { if (!rec) return; rec.send = true; try { rec.mr.stop(); } catch(e){} };

let beepCtx;
function msgBeep(){
  try {
    beepCtx = beepCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = beepCtx.createOscillator(), g = beepCtx.createGain();
    o.frequency.value = 880; g.gain.value = .05; o.connect(g).connect(beepCtx.destination);
    o.start(); o.stop(beepCtx.currentTime + .15);
  } catch(e){}
}
