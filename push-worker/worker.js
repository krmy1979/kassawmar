// kassawmar push — a small Cloudflare Worker that wakes the other side with a notification
// ("someone is calling you" / "new message") when their app is closed.
// It stores only push subscriptions and each user's blocked numbers, in the KV namespace bound as KV.
// It never sees message text or call content. Its signing keys are created by the Worker itself on first use.
const PROJECT = "kassawmar-608e3";
const ORIGINS = ["https://krmy1979.github.io"];
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const CONTACT = "https://krmy1979.github.io/kassawmar/";

const enc = new TextEncoder();
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), c => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

function cors(req){
  const o = req.headers.get("Origin") || "";
  return { "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0], "Access-Control-Allow-Headers": "authorization,content-type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Max-Age": "86400", "Vary": "Origin" };
}
const reply = (req, status, body) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });

// ---- who is calling: verify the Firebase sign-in token (RS256, Google's public keys) ----
let jwks = null, jwksAt = 0;
async function whoIs(req){
  const tok = (req.headers.get("Authorization") || "").replace(/^Bearer /, "");
  const [h, p, s] = tok.split("."); if (!s) return null;
  let head, body;
  try { head = JSON.parse(new TextDecoder().decode(unb64u(h))); body = JSON.parse(new TextDecoder().decode(unb64u(p))); } catch(e){ return null; }
  if (!jwks || Date.now() - jwksAt > 3600e3) {
    jwks = (await (await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")).json()).keys; jwksAt = Date.now();
  }
  const jwk = jwks.find(k => k.kid === head.kid); if (!jwk || head.alg !== "RS256") return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, unb64u(s), enc.encode(h + "." + p));
  const now = Date.now() / 1000;
  if (!ok || body.aud !== PROJECT || body.iss !== "https://securetoken.google.com/" + PROJECT || body.exp < now - 60 || !body.sub) return null;
  return { uid: body.sub, token: tok };
}

// ---- the Worker's own signing keys (VAPID), created once and kept in KV ----
let vapid = null;
async function getVapid(env){
  if (vapid) return vapid;
  let jwk = await env.KV.get("vapid", "json");
  if (!jwk) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
    await env.KV.put("vapid", JSON.stringify(jwk));
  }
  const priv = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  vapid = { priv, pub: b64u(cat(new Uint8Array([4]), unb64u(jwk.x), unb64u(jwk.y))) };
  return vapid;
}
async function vapidHeader(env, endpoint){
  const v = await getVapid(env);
  const unsigned = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" }))) + "." +
    b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: CONTACT })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.priv, enc.encode(unsigned));
  return "vapid t=" + unsigned + "." + b64u(sig) + ", k=" + v.pub;
}

// ---- Web Push message encryption (RFC 8291, aes128gcm) ----
async function hkdf(salt, ikm, info, len){
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}
export async function encryptPush(sub, plaintext){
  const uaPub = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode("WebPush: info\0"), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(plaintext, new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPub.length]), asPub, ct);
}
async function sendPush(env, sub, data, ttl){
  const body = await encryptPush(sub, enc.encode(JSON.stringify(data)));
  const r = await fetch(sub.endpoint, { method: "POST", body, headers: { "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
    "TTL": String(ttl), "Urgency": "high", "Authorization": await vapidHeader(env, sub.endpoint) } });
  return r.status;
}

const okSub = s => { try { const u = new URL(s.endpoint); return u.protocol === "https:" && PUSH_HOSTS.some(re => re.test(u.hostname)) && typeof s.keys.p256dh === "string" && typeof s.keys.auth === "string"; } catch(e){ return false; } };

export default {
  async fetch(req, env){
    try {
      const url = new URL(req.url);
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
      if (req.method === "GET" && url.pathname === "/vapid") return reply(req, 200, { key: (await getVapid(env)).pub });
      if (req.method !== "POST") return reply(req, 404, { error: "not found" });
      const me = await whoIs(req); if (!me) return reply(req, 401, { error: "sign in" });
      const body = await req.json().catch(() => ({}));

      // remember (or forget) this device's subscription, and my blocked numbers
      if (url.pathname === "/subscribe") {
        const dev = String(body.dev || "").slice(0, 24); if (!dev) return reply(req, 400, { error: "dev" });
        const rec = (await env.KV.get("u:" + me.uid, "json")) || { subs: {}, blocked: [] };
        if (body.sub) { if (!okSub(body.sub)) return reply(req, 400, { error: "sub" }); rec.subs[dev] = { endpoint: body.sub.endpoint, keys: { p256dh: body.sub.keys.p256dh, auth: body.sub.keys.auth }, t: Date.now() }; }
        else delete rec.subs[dev];
        const ids = Object.keys(rec.subs).sort((a, b) => rec.subs[b].t - rec.subs[a].t); for (const id of ids.slice(5)) delete rec.subs[id];
        if (Array.isArray(body.blocked)) rec.blocked = body.blocked.filter(n => /^\d{7}$/.test(n)).slice(0, 500);
        await env.KV.put("u:" + me.uid, JSON.stringify(rec));
        return reply(req, 200, { ok: true, devices: Object.keys(rec.subs).length });
      }

      // wake another user: { to: uid, kind: "call" | "video" | "msg" }
      if (url.pathname === "/notify") {
        const to = String(body.to || ""), kind = ["call", "video", "msg"].includes(body.kind) ? body.kind : "msg";
        if (!/^[A-Za-z0-9]{10,64}$/.test(to) || to === me.uid) return reply(req, 400, { error: "to" });
        // limit repeats per sender, receiver and kind: a call may "ring" again every 4 seconds, a message every 20
        const gate = new Request("https://gate.invalid/" + me.uid + "/" + to + "/" + kind);
        if (await caches.default.match(gate)) return reply(req, 200, { ok: true, sent: 0, why: "recent" });
        await caches.default.put(gate, new Response("1", { headers: { "Cache-Control": "max-age=" + (kind === "msg" ? 20 : 4) } }));
        const rec = await env.KV.get("u:" + to, "json");
        if (!rec || !Object.keys(rec.subs).length) return reply(req, 200, { ok: true, sent: 0, why: "no devices" });
        // the sender's 099 number, read from Firestore with the sender's own token
        let num = "";
        try { const r = await fetch("https://firestore.googleapis.com/v1/projects/" + PROJECT + "/databases/(default)/documents/profiles/" + me.uid, { headers: { Authorization: "Bearer " + me.token } });
          if (r.ok) num = ((await r.json()).fields || {}).num?.stringValue || ""; } catch(e){}
        if (!num) return reply(req, 200, { ok: true, sent: 0, why: "no number" });
        if ((rec.blocked || []).includes(num)) return reply(req, 200, { ok: true, sent: 0 });
        let sent = 0, dirty = false;
        for (const [dev, sub] of Object.entries(rec.subs)) {
          try { const st = await sendPush(env, sub, { k: kind, n: num, t: Date.now() }, kind === "msg" ? 3600 : 60);
            if (st >= 200 && st < 300) sent++; else if (st === 404 || st === 410) { delete rec.subs[dev]; dirty = true; } } catch(e){}
        }
        if (dirty) await env.KV.put("u:" + to, JSON.stringify(rec));
        return reply(req, 200, { ok: true, sent });
      }
      return reply(req, 404, { error: "not found" });
    } catch(e){ return reply(req, 500, { error: "server" }); }
  }
};
