// kassawmar 2.0 — calls: PeerJS connection, microphone and camera, the call screens, call log.
"use strict";

// ---------- which layer is on screen ----------
function show(mode){
  uiMode = mode;
  const loggedIn = !!user && !!myNum && mode !== "login";
  $("loginView").hidden = mode !== "login";
  $("mainView").hidden = !loggedIn;
  $("chatView").hidden = !(loggedIn && openChat);
  $("deskEmpty").hidden = !loggedIn;
  $("incomingView").hidden = mode !== "incoming";
  $("callView").hidden = mode !== "call";
  if (mode === "incoming" || mode === "call") { if (!$("sheet").hidden) closeSheet(); $("lightbox").hidden = true; }
}
function paintCallee(prefix, num){
  const nm = nameOf(num);
  $(prefix + "Who").textContent = nm || fmt(num);
  $(prefix + "Who").classList.toggle("num", !nm);
  $(prefix + "Num").textContent = nm ? fmt(num) : "";
  paintAvatar($(prefix + "Avatar"), num);
}

// ---------- call log (kept on this device) ----------
let callLog = [], logCur = null, missedUnseen = 0;
const logKey = () => "kw-log-" + user.uid;
function loadLog(){ callLog = jget(logKey(), []); missedUnseen = Number(store(logKey() + "-m")) || 0; }
function saveLog(){ jset(logKey(), callLog); store(logKey() + "-m", String(missedUnseen)); }
function logStart(n, dir, video){ logCur = { n, dir, video: !!video, at: Date.now(), dur: 0, ok: false }; }
function logEnd(){
  const e = logCur; if (!e) return;
  logCur = null;
  if (e.t0) e.dur = Math.round((Date.now() - e.t0) / 1000);
  const missed = e.dir === "in" && !e.ok && !e.rejected;
  const note = e.dir === "out" && !e.ok && (e.unavail || Date.now() - e.at > 8000);
  callLog.unshift({ n: e.n, dir: e.dir, video: e.video, at: e.at, dur: e.dur, ok: e.ok, missed });
  callLog = callLog.slice(0, 80);
  if (missed && curTab !== "calls") missedUnseen++;
  saveLog(); renderLog();
  if (note) leaveMissedNote(e.n, e.video);
}

// ---------- PeerJS ----------
let peerStartedAt = 0;
function startPeer(){
  peerStartedAt = Date.now();
  if (peer) { try{ peer.destroy(); }catch(e){} }
  const pid = PREFIX + user.uid + "-" + randTag();
  setStatus("מתחבר…"); stayAwake();
  peer = new Peer(pid, { config: { iceServers } });
  peer.on("open", async () => {
    try { await fb.F.setDoc(ref("profiles", user.uid), { num: myNum, peer: pid, updated: fb.F.serverTimestamp() }); setStatus("מחובר", true); }
    catch(e){ setStatus("שגיאה ברישום המספר"); }
  });
  peer.on("disconnected", () => { setStatus("מתחבר מחדש…"); setTimeout(()=>{ try{peer.reconnect()}catch(e){} }, 1500); });
  peer.on("error", err => {
    if (err.type === "unavailable-id") { startPeer(); return; }
    if (err.type === "peer-unavailable") {
      if (logCur) logCur.unavail = true;
      const w = lastDial; lastDial = null;
      toast("האפליקציה לא פתוחה כרגע אצל הצד השני. השארתי לו הודעה שניסית להתקשר."); endCall();
      if (w && !w.retry) tryWake(w.num, w.video, w.peer);
      return;
    }
    if (err.type === "network" || err.type === "server-error") { setStatus("אין חיבור לאינטרנט"); return; }
    toast("שגיאה: " + err.type);
  });
  peer.on("call", call => { handleIncoming(call).catch(() => { try{ call.close(); }catch(e){} }); });
}
// bring the connection back when returning to the app (phones put background tabs to sleep)
function wakePeer(){
  if (!user || !myNum || currentCall || pendingCall || !peer) return;
  if (peer.destroyed) { startPeer(); return; }
  if (peer.disconnected) { try{ peer.reconnect(); }catch(e){ startPeer(); } }
}
// after more than two minutes in the background the connection may be dead without the app knowing: start a fresh one
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  const longAway = hiddenAt && Date.now() - hiddenAt > 120000; hiddenAt = 0;
  if (longAway && user && myNum && peer && !currentCall && !pendingCall) startPeer(); else wakePeer();
});
addEventListener("pageshow", wakePeer); addEventListener("online", wakePeer); document.addEventListener("resume", wakePeer);
// Browsers put background tabs to sleep, and a sleeping tab cannot receive calls. Holding a lock asks the browser
// to keep this tab awake while the app is open (it still sleeps when the phone locks or the browser is closed).
let awakeLock = false;
function stayAwake(){
  if (awakeLock || !navigator.locks) return;
  awakeLock = true;
  navigator.locks.request("kassawmar-awake-" + randTag(), () => new Promise(() => {})).catch(() => { awakeLock = false; });
}

async function handleIncoming(call){
  if (currentCall || pendingCall) { call.close(); return; }
  const md = call.metadata || {};
  const uid = await verifyToken(md.token);
  if (!uid || !call.peer.startsWith(PREFIX + uid + "-")) { call.close(); return; }      // unverified caller
  const prof = await fb.F.getDoc(ref("profiles", uid));
  const num = prof.exists() ? prof.data().num : null;
  if (!num || blocked.includes(num)) { call.close(); return; }                          // blocked
  if (currentCall || pendingCall) { call.close(); return; }
  pendingCall = call; call._num = num; call._video = !!md.video;
  paintCallee("incoming", num);
  getCard(uid).then(c => { if (c && c.name) { nickByNum[num] = String(c.name).slice(0, 30); if (pendingCall === call) paintCallee("incoming", num); } });
  $("incomingLabel").textContent = call._video ? "שיחת וידאו נכנסת" : "שיחה נכנסת";
  $("answerAudioBtn").hidden = !call._video;
  logStart(num, "in", call._video);
  show("incoming");
  ring(true);
  incomingNote(true, num, call._video);
  call.on("close", () => { if (pendingCall === call) { pendingCall = null; ring(false); logEnd(); if (!currentCall) show("idle"); } });
}

const UA = navigator.userAgent || "";
const inApp = /FBAN|FBAV|Instagram|WhatsApp|Line\/|Telegram|; wv\)/i.test(UA);

function micErrorText(e){
  if (inApp) return "נראה שהקישור נפתח בתוך וואטסאפ או אפליקציה אחרת, ושם אין גישה למיקרופון. לחץ על שלוש הנקודות למעלה ובחר \"פתח ב־Chrome\" (או ב־Safari באייפון).";
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
    return "הדפדפן הזה לא מאפשר מיקרופון. פתח את הקישור ב־Chrome (אנדרואיד) או ב־Safari (אייפון).";
  const n = e && e.name;
  if (n === "NotAllowedError" || n === "SecurityError")
    return "הגישה למיקרופון חסומה. לחץ על סמל המנעול או ההגדרות ליד הכתובת למעלה, ובחר במיקרופון ← אפשר. אחר כך רענן את הדף. אם זה לא עוזר: הגדרות הטלפון ← אפליקציות ← Chrome ← הרשאות ← מיקרופון ← אפשר.";
  if (n === "NotFoundError" || n === "OverconstrainedError") return "לא נמצא מיקרופון במכשיר. אם זה מחשב, חבר אוזניות עם מיקרופון.";
  if (n === "NotReadableError" || n === "AbortError") return "המיקרופון תפוס על ידי אפליקציה אחרת (שיחה, זום, הקלטה). סגור אותה ונסה שוב.";
  return "לא הצלחתי לפתוח את המיקרופון (" + (n || "שגיאה") + "). נסה לרענן את הדף.";
}

const AUDIO_C = { echoCancellation:true, noiseSuppression:true, autoGainControl:true };
let camNote = false;
let facing = "user";
const videoC = () => ({ facingMode: facing, width: { ideal: 960 }, height: { ideal: 720 } });
async function getMic(){ return getMedia(false); }
// withVideo: also open the camera. If the camera is refused, the call continues with sound only.
async function getMedia(withVideo){
  const live = t => t.readyState === "live" && !t.muted;
  if (localStream && localStream.getAudioTracks().some(live) && (!withVideo || localStream.getVideoTracks().some(live))) return localStream;
  if (inApp || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw { name: "Unsupported" };
  if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
  if (withVideo) {
    try { localStream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_C, video: videoC() }); }
    catch(e){
      if (e && (e.name === "NotFoundError" || e.name === "NotAllowedError" || e.name === "NotReadableError" || e.name === "OverconstrainedError")) {
        localStream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_C, video: false });
        camNote = true;
      } else throw e;
    }
  } else {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_C, video: false });
  }
  startMeter(localStream);
  $("micState").textContent = "עובד ✓";
  $("micHelp").textContent = "";
  return localStream;
}

let meterCtx, meterRaf;
function startMeter(stream){
  try{
    cancelAnimationFrame(meterRaf);
    meterCtx = meterCtx || new (window.AudioContext||window.webkitAudioContext)();
    if (meterCtx.state === "suspended") meterCtx.resume();
    const an = meterCtx.createAnalyser(); an.fftSize = 512;
    meterCtx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      $("meterBar").style.width = Math.min(100, peak * 1.6) + "%";
      meterRaf = requestAnimationFrame(tick);
    };
    tick();
  }catch(e){}
}
function micFail(e){
  $("micState").textContent = "אין גישה";
  $("micHelp").textContent = micErrorText(e);
}
// the mic test in the profile tab: listens for ten seconds and then lets go of the microphone
let micTestTimer;
$("micBtn").onclick = async () => {
  try{
    await getMic();
    clearTimeout(micTestTimer);
    micTestTimer = setTimeout(() => {
      if (currentCall || pendingCall || !localStream) return;
      localStream.getTracks().forEach(t => t.stop()); localStream = null;
      cancelAnimationFrame(meterRaf); $("meterBar").style.width = "0";
    }, 10000);
  }catch(e){ micFail(e); }
};
if (inApp) micFail({ name: "InApp" });

// ---------- ringing ----------
let ringCtx, ringInt, backInt;
// one tone made of several frequencies, starting `at` seconds from now and lasting `len` seconds
function tone(freqs, at, len, vol){
  ringCtx = ringCtx || new (window.AudioContext||window.webkitAudioContext)();
  if (ringCtx.state === "suspended") ringCtx.resume();
  const t = ringCtx.currentTime + at;
  for (const f of freqs) {
    const o = ringCtx.createOscillator(), g = ringCtx.createGain();
    o.type = "sine"; o.frequency.value = f;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .02);
    g.gain.setValueAtTime(vol, t + len - .03); g.gain.linearRampToValueAtTime(0, t + len);
    o.connect(g).connect(ringCtx.destination); o.start(t); o.stop(t + len + .02);
  }
}
// incoming call: a telephone ring ("ring-ring", pause) that repeats until the call is answered, rejected or given up
function ring(on){
  clearInterval(ringInt);
  if (!on) incomingNote(false);
  try { if (navigator.vibrate) navigator.vibrate(on ? [400, 200, 400] : 0); } catch(e){}
  if (!on) return;
  const burst = () => {
    try { tone([440, 480], 0, .4, .45); tone([440, 480], .6, .4, .45); } catch(e){}
    try { if (navigator.vibrate) navigator.vibrate([400, 200, 400]); } catch(e){}
  };
  burst(); ringInt = setInterval(burst, 3000);
}
// A call arrived while the app is in the background (another app or tab is on screen, or the screen is off):
// the ring alone is easy to miss, so show a notification with an answer button, again every five seconds.
let noteInt;
async function incomingNote(on, num, video){
  clearInterval(noteInt);
  try {
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (!reg) return;
    if (!on) { for (const n of await reg.getNotifications()) if (n.tag && n.tag[0] === "c") n.close(); return; }
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const show = () => {
      if (!pendingCall) { clearInterval(noteInt); return; }
      if (document.hidden) reg.showNotification((video ? "📹 " : "📞 ") + label(num) + " מתקשר אליך", {
        body: "גע כאן כדי לענות", tag: "c" + num, renotify: true, requireInteraction: true, dir: "rtl", lang: "he",
        vibrate: [500, 250, 500, 250, 500, 250, 500], icon: "../icons/icon-192.png", badge: "../icons/icon-192.png",
        actions: [{ action: "answer", title: "ענה" }], data: { num, call: true } }).catch(() => {});
    };
    show(); noteInt = setInterval(show, 5000);
  } catch(e){}
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && pendingCall) incomingNote(false).then(() => { if (pendingCall) incomingNote(true, pendingCall._num, pendingCall._video); }); });

// While an outgoing call rings unanswered, the other side's app may look connected but be asleep in the background
// (phones freeze background pages). So: keep their phone ringing through notifications every six seconds, and if
// their app comes back with a new connection, drop this attempt and dial the new connection.
let superInt;
function superviseOutgoing(call, on){
  clearInterval(superInt);
  const d = lastDial;
  if (!on || !d || !d.uid) return;
  let n = 0;
  const tick = async () => {
    if (currentCall !== call || call._live) { clearInterval(superInt); return; }
    if (n++ % 2 === 0) pushNotify(d.uid, d.video ? "video" : "call");
    if (d.retry) return;
    try {
      const p = await fb.F.getDoc(ref("profiles", d.uid)), pd = p.exists() ? p.data() : null;
      if (pd && pd.num === d.num && pd.peer && pd.peer !== d.peer && currentCall === call && !call._live) {
        clearInterval(superInt);
        logCur = null; lastDial = null;                 // the abandoned attempt is not a call of its own
        endCall();
        setTimeout(() => placeCall(d.num, d.video, true), 800);
      }
    } catch(e){}
  };
  setTimeout(tick, 2500);
  superInt = setInterval(tick, 3000);
}

// outgoing call: the quiet "tuuu… tuuu…" the caller hears while the other side is ringing
function ringback(on){
  clearInterval(backInt);
  if (!on) return;
  const beep = () => { try { tone([425], 0, 1, .05); } catch(e){} };
  beep(); backInt = setInterval(beep, 4000);
}

let wakeLock = null;
async function keepAwake(on){
  try {
    if (on && navigator.wakeLock && !wakeLock) wakeLock = await navigator.wakeLock.request("screen");
    else if (!on && wakeLock) { const w = wakeLock; wakeLock = null; await w.release(); }
  } catch(e){ wakeLock = null; }
}

// ---------- a live call ----------
let noAnswerTimer, qualInt;
function setCallLabel(t){ $("callLabel").textContent = t; }
function setMuteUi(){
  $("muteBtn").classList.toggle("on", muted);
  $("muteBtn").querySelector("use").setAttribute("href", muted ? "#i-micoff" : "#i-mic");
  $("muteBtn").querySelector("em").textContent = muted ? "מושתק" : "השתק";
}
function wireCall(call, label_, num){
  currentCall = call; call._live = false;
  paintCallee("call", num);
  setCallLabel(label_);
  $("timer").textContent = "00:00";
  $("safetyBox").hidden = true; $("safetyBox").open = false; $("qual").hidden = true;
  muted = false; setMuteUi();
  show("call");
  keepAwake(true);
  clearTimeout(noAnswerTimer);
  if (label_ === "מתקשר…") noAnswerTimer = setTimeout(() => {
    if (currentCall === call && !call._live) { toast("אין מענה. השארתי הודעה שניסית להתקשר."); endCall(); }
  }, 45000);
  ringback(label_ === "מתקשר…");
  superviseOutgoing(call, label_ === "מתקשר…");
  showLocalVideo();
  $("callToast").textContent = camNote ? "אין גישה למצלמה, השיחה בקול בלבד." : ""; camNote = false;
  call.on("stream", remote => {
    if (currentCall !== call || call._gotStream) return;
    call._gotStream = true; call._live = true;
    clearTimeout(noAnswerTimer); ringback(false);
    lastPeer = num;
    if (logCur) { logCur.ok = true; logCur.t0 = Date.now(); }
    playRemote(remote);
    showRemoteVideo(remote);
    setCallLabel("בשיחה");
    startTimer();
    showSafety(call);
    startQuality(call);
  });
  const mine = () => { if (currentCall === call) endCall(); };
  call.on("close", mine);
  call.on("error", mine);
  watchConnection(call, mine);
}

// PeerJS doesn't always tell the other side that the call ended.
// Watch the connection itself: a short drop shows "מתחבר מחדש…", a long one ends the call.
function watchConnection(call, onEnd){
  let tries = 0, dropTimer;
  const attach = () => {
    const pc = call.peerConnection;
    if (!pc) { if (tries++ < 20) setTimeout(attach, 250); return; }
    const check = () => {
      if (currentCall !== call) return;
      const st = pc.connectionState || pc.iceConnectionState;
      clearTimeout(dropTimer);
      if (st === "failed" || st === "closed") onEnd();
      else if (st === "disconnected") { if (call._live) setCallLabel("מתחבר מחדש…"); dropTimer = setTimeout(onEnd, 8000); }
      else if ((st === "connected" || st === "completed") && call._live) setCallLabel("בשיחה");
    };
    pc.addEventListener("connectionstatechange", check);
    pc.addEventListener("iceconnectionstatechange", check);
  };
  attach();
}
// three bars from the round-trip time of the live connection
function startQuality(call){
  clearInterval(qualInt);
  qualInt = setInterval(async () => {
    const pc = call.peerConnection; if (!pc || currentCall !== call) return;
    try {
      let rtt = null;
      (await pc.getStats()).forEach(r => { if (r.type === "candidate-pair" && r.state === "succeeded" && r.currentRoundTripTime != null && (r.nominated || r.selected)) rtt = r.currentRoundTripTime; });
      if (rtt == null) return;
      $("qual").dataset.q = rtt < .15 ? 3 : rtt < .4 ? 2 : 1; $("qual").hidden = false;
      $("qual").title = "איכות החיבור: " + (rtt < .15 ? "טובה" : rtt < .4 ? "בינונית" : "חלשה");
    } catch(e){}
  }, 2000);
}

// ---- video on the call screen (sound always plays through the hidden <audio>, so the videos stay muted)
const hasVideo = s => !!s && s.getVideoTracks().some(t => t.readyState === "live");
const canShareScreen = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !(navigator.maxTouchPoints > 0);
let screenTrack = null;
function setVideoMode(on){ $("videoWrap").hidden = !on; $("callView").classList.toggle("hasvideo", on); }
function setCamUi(on){
  $("camBtn").classList.toggle("on", !on);
  $("camBtn").querySelector("use").setAttribute("href", on ? "#i-video" : "#i-videooff");
}
function showLocalVideo(){
  const on = hasVideo(localStream);
  $("localVideo").srcObject = on ? localStream : null;
  $("localVideo").hidden = !on;
  $("camBtn").hidden = !on; setCamUi(true);
  $("flipBtn").hidden = !on || !(navigator.maxTouchPoints > 0);
  $("screenBtn").hidden = !on || !canShareScreen; $("screenBtn").classList.remove("on");
  $("remoteVideoNote").hidden = true;
  setVideoMode(on);
  if (on) $("localVideo").play().catch(() => {});
}
function showRemoteVideo(remote){
  const rv = $("remoteVideo"), on = hasVideo(remote);
  if (on) { rv.srcObject = remote; rv.play().catch(() => {}); }
  $("remoteVideoNote").hidden = on;
  if (on || hasVideo(localStream)) setVideoMode(true);
}
function clearVideo(){
  $("remoteVideo").srcObject = null; $("localVideo").srcObject = null;
  setVideoMode(false); $("camBtn").hidden = $("flipBtn").hidden = $("screenBtn").hidden = true;
}
$("camBtn").onclick = () => {
  const v = localStream && localStream.getVideoTracks()[0]; if (!v) return;
  v.enabled = !v.enabled;
  setCamUi(v.enabled);
  $("localVideo").style.visibility = v.enabled ? "visible" : "hidden";
};
const videoSender = () => currentCall && currentCall.peerConnection && currentCall.peerConnection.getSenders().find(x => x.track && x.track.kind === "video");
$("flipBtn").onclick = async () => {
  const old = localStream && localStream.getVideoTracks()[0]; if (!old || !currentCall) return;
  const was = facing, wasOn = old.enabled;
  const sender = videoSender();
  const grab = async f => (await navigator.mediaDevices.getUserMedia({ audio: false,
    video: { facingMode: { exact: f }, width: { ideal: 960 }, height: { ideal: 720 } } })).getVideoTracks()[0];
  $("flipBtn").disabled = true;
  old.stop(); localStream.removeTrack(old);          // many Android phones can't open two cameras at once
  let nt = null;
  try { facing = was === "user" ? "environment" : "user"; nt = await grab(facing); }
  catch(e){ facing = was; $("callToast").textContent = "לא הצלחתי להחליף מצלמה."; try { nt = await grab(facing); } catch(e2){ nt = null; } }
  if (nt) {
    nt.enabled = wasOn;
    localStream.addTrack(nt);
    try { if (sender) await sender.replaceTrack(nt); } catch(e){}
    $("localVideo").srcObject = localStream;
    $("localVideo").style.transform = facing === "user" ? "scaleX(-1)" : "none";
  }
  $("flipBtn").disabled = false;
};
// share the screen instead of the camera (computers only), and back
async function stopShare(){
  const t = screenTrack; if (!t) return;
  screenTrack = null; t.onended = null; t.stop();
  const cam = localStream && localStream.getVideoTracks()[0], sender = videoSender();
  try { if (sender && cam) await sender.replaceTrack(cam); } catch(e){}
  $("localVideo").srcObject = localStream; $("localVideo").style.transform = "scaleX(-1)";
  $("screenBtn").classList.remove("on"); $("screenBtn").querySelector("em").textContent = "שתף מסך";
}
$("screenBtn").onclick = async () => {
  if (screenTrack) { stopShare(); return; }
  const sender = videoSender(); if (!sender) return;
  try {
    const ds = await navigator.mediaDevices.getDisplayMedia({ video: true });
    screenTrack = ds.getVideoTracks()[0];
    await sender.replaceTrack(screenTrack);
    $("localVideo").srcObject = ds; $("localVideo").style.transform = "none";
    $("screenBtn").classList.add("on"); $("screenBtn").querySelector("em").textContent = "הפסק שיתוף";
    screenTrack.onended = stopShare;
  } catch(e){ if (screenTrack) stopShare(); }
};

let remoteRaf;
function playRemote(remote){
  const a = $("remoteAudio");
  a.srcObject = remote; a.muted = false; a.volume = 1;
  const tryPlay = () => a.play().then(() => { $("playBtn").hidden = true; })
    .catch(() => { $("playBtn").hidden = false; });
  tryPlay();
  $("playBtn").onclick = () => { try{ meterCtx && meterCtx.resume(); }catch(e){} tryPlay(); };
  try{
    meterCtx = meterCtx || new (window.AudioContext||window.webkitAudioContext)();
    if (meterCtx.state === "suspended") meterCtx.resume();
    const an = meterCtx.createAnalyser(); an.fftSize = 512;
    meterCtx.createMediaStreamSource(remote).connect(an);
    const buf = new Uint8Array(an.fftSize);
    cancelAnimationFrame(remoteRaf);
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      $("callAvatar").style.setProperty("--lvl", Math.min(1, peak / 60).toFixed(2));   // the ring around the avatar follows the other side's voice
      remoteRaf = requestAnimationFrame(tick);
    };
    tick();
  }catch(e){}
}

async function showSafety(call){
  try{
    const pc = call.peerConnection;
    const fp = sdp => (sdp.match(/a=fingerprint:sha-256 ([0-9A-F:]+)/i)||[])[1] || "";
    const a = fp(pc.localDescription.sdp), b = fp(pc.remoteDescription.sdp);
    if (!a || !b) return;
    const data = new TextEncoder().encode([a,b].sort().join("|"));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    let digits = "";
    for (let i = 0; i < 6; i++) digits += String(((hash[i*2] << 8) | hash[i*2+1]) % 100).padStart(2,"0");
    $("safetyCode").textContent = digits.match(/.{4}/g).join(" ");
    $("safetyBox").hidden = false;
  }catch(e){}
}

function startTimer(){
  const t0 = Date.now(); clearInterval(timerInt);
  timerInt = setInterval(() => {
    const s = Math.floor((Date.now()-t0)/1000);
    $("timer").textContent = String(Math.floor(s/60)).padStart(2,"0") + ":" + String(s%60).padStart(2,"0");
  }, 1000);
}

function endCall(){
  ring(false); ringback(false); clearInterval(superInt);
  clearInterval(timerInt); clearInterval(qualInt);
  clearTimeout(noAnswerTimer);
  keepAwake(false);
  if (screenTrack) { const t = screenTrack; screenTrack = null; t.onended = null; t.stop(); }
  if (currentCall) { const c = currentCall; currentCall = null; try{c.close()}catch(e){} }
  if (pendingCall) { const c = pendingCall; pendingCall = null; try{c.close()}catch(e){} }
  if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
  cancelAnimationFrame(meterRaf); $("meterBar").style.width = "0";
  $("micState").textContent = "לא נבדק"; muted = false;
  if (peer && !peer.destroyed && peer.disconnected) { try{ peer.reconnect(); }catch(e){} }
  $("remoteAudio").srcObject = null;
  cancelAnimationFrame(remoteRaf); $("callAvatar").style.setProperty("--lvl", 0); $("playBtn").hidden = true;
  clearVideo(); facing = "user"; $("localVideo").style.transform = ""; $("localVideo").style.visibility = "visible";
  show("idle");
  logEnd();
  if (openChat) markRead();
  if (lastPeer && !contacts.some(c => c.n === lastPeer)) offerSave(lastPeer);
  lastPeer = null;
}

let lastDial = null;       // the last number dialled, in case its app turns out to be closed
async function placeCall(num, video, retry){
  if (rec) cancelRec();
  const code = normNum(num);
  if (!code) { toast("המספר צריך להיות 099 ועוד 7 ספרות."); return false; }
  if (code === myNum) { toast("זה המספר שלך. הזן את המספר של הצד השני."); return false; }
  if (currentCall || pendingCall) endCall();
  if (peer && !peer.destroyed && peer.disconnected) { try{ peer.reconnect(); }catch(e){} }
  if (!peer || !peer.open) { toast("עדיין לא מחובר לאינטרנט, נסה שוב בעוד רגע."); return false; }
  let target, targetUid = null;
  try {
    const nsnap = await fb.F.getDoc(ref("numbers", code));
    if (!nsnap.exists()) { toast("המספר " + fmt(code) + " לא קיים."); return false; }
    targetUid = nsnap.data().uid;
    const psnap = await fb.F.getDoc(ref("profiles", nsnap.data().uid));
    target = psnap.exists() && psnap.data().num === code ? psnap.data().peer : null;
    if (!target) { toast("האפליקציה לא פתוחה כרגע אצל הצד השני. השארתי לו הודעה שניסית להתקשר."); leaveMissedNote(code, video); if (!retry) tryWake(code, video, null); return false; }
  } catch(e){ toast("לא הצלחתי לבדוק את המספר. בדוק חיבור לאינטרנט."); return false; }
  try{ await getMedia(video); }catch(e){ micFail(e); toast(micErrorText(e)); return false; }
  const token = await user.getIdToken();
  const withVideo = hasVideo(localStream);
  lastDial = { num: code, video: withVideo, peer: target, uid: targetUid, retry: !!retry };
  logStart(code, "out", withVideo);
  wireCall(peer.call(target, localStream, { metadata: { token, video: withVideo } }), "מתקשר…", code);
  return true;
}
$("answerBtn").onclick = () => answerCall(true);
$("answerAudioBtn").onclick = () => answerCall(false);
async function answerCall(allowVideo){
  ring(false);
  if (rec) cancelRec();
  const call = pendingCall; pendingCall = null;
  if (!call) return;
  try{ await getMedia(allowVideo && call._video); }
  catch(e){ if (logCur) logCur.rejected = true; call.close(); show("idle"); logEnd(); micFail(e); toast(micErrorText(e)); return; }
  call.answer(localStream);
  wireCall(call, "מתחבר…", call._num);
}
$("rejectBtn").onclick = () => {
  ring(false);
  if (logCur) logCur.rejected = true;
  if (pendingCall){ const c = pendingCall; pendingCall = null; try{ c.close(); }catch(e){} }
  show("idle"); logEnd();
};
$("blockIncomingBtn").onclick = () => {
  const c = pendingCall; if (!c) return;
  ring(false); pendingCall = null; if (logCur) logCur.rejected = true;
  try{ c.close(); }catch(e){}
  blockNum(c._num); show("idle"); logEnd(); toast("המספר " + fmt(c._num) + " נחסם.");
};
$("hangBtn").onclick = endCall;
$("muteBtn").onclick = () => {
  if (!localStream) return;
  muted = !muted;
  localStream.getAudioTracks().forEach(t => t.enabled = !muted);
  setMuteUi();
};
