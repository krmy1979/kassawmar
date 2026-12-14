// kassawmar 2.0 service worker: shows "someone is calling you" / "new message" notifications when the app is closed.
// It does not cache anything. The notification carries only the kind and the sender's 099 number.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

// contact names are kept on this device by the app (IndexedDB), so the notification can show a name
function idbGet(key){
  return new Promise(res => {
    try {
      const r = indexedDB.open("kassawmar", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onerror = () => res(null);
      r.onsuccess = () => { try { const q = r.result.transaction("kv").objectStore("kv").get(key); q.onsuccess = () => res(q.result); q.onerror = () => res(null); } catch(e){ res(null); } };
    } catch(e){ res(null); }
  });
}
const IOS = /iPhone|iPad|iPod/i.test(self.navigator.userAgent || "");

self.addEventListener("push", e => e.waitUntil((async () => {
  let d = {}; try { d = e.data.json(); } catch(err){}
  const num = /^\d{7}$/.test(d.n || "") ? d.n : "";
  const call = d.k === "call" || d.k === "video";
  // a message while the app is on screen: the app itself already beeps (iPhone requires a notification every time)
  if (!call && !IOS) {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (wins.some(w => w.visibilityState === "visible" && w.url.startsWith(self.registration.scope))) return;
  }
  const names = (await idbGet("names")) || {};
  const who = names[num] || (num ? "099-" + num : "מישהו");
  await self.registration.showNotification(
    call ? (d.k === "video" ? "📹 " : "📞 ") + who + " מתקשר אליך" : "💬 הודעה חדשה מ־" + who,
    { body: call ? "גע כאן כדי לפתוח את kassawmar. השיחה תתחבר כשהאפליקציה תיפתח." : "גע כאן כדי לקרוא",
      tag: (call ? "c" : "m") + num, renotify: true, requireInteraction: call,
      vibrate: call ? [500, 250, 500, 250, 500, 250, 500] : [200], dir: "rtl", lang: "he",
      icon: "../icons/icon-192.png", badge: "../icons/icon-192.png", data: { num, call },
      actions: call ? [{ action: "answer", title: "פתח את האפליקציה" }] : [] });
})()));

self.addEventListener("notificationclick", e => {
  e.notification.close();
  const num = (e.notification.data || {}).num || "", call = !!(e.notification.data || {}).call;
  e.waitUntil((async () => {
    const scope = self.registration.scope;
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const w = wins.find(w => w.url.startsWith(scope));
    // an open app window: bring it to the front. If that is not possible, open a new one.
    if (w) { try { const f = await w.focus(); (f || w).postMessage({ openNum: num, call, answer: e.action === "answer" }); return; } catch(err){} }
    await self.clients.openWindow(scope + (num ? "?from=099" + num + (call ? "&k=call" : "") : ""));
  })());
});
