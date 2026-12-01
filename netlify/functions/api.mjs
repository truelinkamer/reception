import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

// Reception dashboard password. Set RECEPTION_PASSWORD in Netlify (Site configuration > Environment variables).
// If it is not set, the dashboard is open to anyone who knows the link, so always set it.
const PW = process.env.RECEPTION_PASSWORD || "";
const TOKEN_HOURS = 4;            // how long a customer can re-open their token
const QUEUE_KEEP = 24 * 3600e3;   // queue records are deleted after 24 hours
// Saved customers (name + email per mobile number, used for auto-fill) are kept permanently. Only the daily queue is cleared.
const MAX_WAITING = 5;

// ---- History: every request is also written to a permanent log, so reports can look back by date ----
const UAE_OFFSET = 4 * 3600e3;          // UAE time is UTC+4 all year; reports are by UAE date
const MAX_REPORT_DAYS = 62;              // longest date range one report can cover
const MAX_REPORT_ROWS = 5000;
const uaeDay = (iso) => new Date(Date.parse(iso) + UAE_OFFSET).toISOString().slice(0, 10);
const hkey = (it) => uaeDay(it.createdAt) + "/" + it.createdAt.replace(/\D/g, "") + "-" + it.id; // e.g. 2026-12-02/20261202093205123-ABCD...

// ---- Customisable sounds (reception screen + customer phones) ----
const SOUND_SLOTS = ["incoming", "sent", "customer"];
const PRESET_IDS = ["alert", "chime", "bell", "ding", "fanfare", "pop", "ring"];
const MAX_SOUND = 500 * 1024; // uploaded audio files: 500 KB
const vdef = (text, textAr, ding) => ({ text, textAr, lang: "en", rate: 1, pitch: 1, ding });
const SOUND_DEFAULTS = {
  incoming: { mode: "voice", preset: "ding", volume: 1, voice: vdef("Token requested", "تم طلب رقم دور", true) },
  sent: { mode: "off", preset: "pop", volume: 0.8, voice: vdef("Token sent", "تم إرسال رقم الدور", false) },
  customer: { mode: "voice", preset: "chime", volume: 1, voice: vdef("Token arrived", "وصل رقم الدور", true) },
};
// Identify an audio file by its first bytes, so only real audio is stored and it is always served with the right type.
const sniff = (b) => {
  const s = (o, n) => b.subarray(o, o + n).toString("latin1");
  if (s(0, 4) === "RIFF" && s(8, 4) === "WAVE") return "audio/wav";
  if (s(0, 4) === "OggS") return "audio/ogg";
  if (s(0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return "audio/mpeg";
  if (s(4, 4) === "ftyp") return "audio/mp4";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "audio/webm";
  return null;
};
const cleanText = (v) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 80);            // one customer (mobile number) can have at most this many requests waiting at once

const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const sign = (e) => crypto.createHmac("sha256", PW).update(String(e)).digest("hex");
const eq = (a, b) => { a = Buffer.from(a); b = Buffer.from(b); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const authed = (req) => {
  if (!PW) return true;
  const [e, s] = (req.headers.get("authorization") || "").replace("Bearer ", "").split(".");
  return !!(e && s && +e > Date.now() && eq(s, sign(e)));
};
const clip = (v, n) => String(v || "").trim().slice(0, n);
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const AL = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const digits = (v) => String(v || "").replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/\D/g, "");
// a***@gmail.com : the public lookup never reveals a full email address
const maskEmail = (e) => { const [l, d] = String(e).split("@"); return l && d ? l[0] + "***@" + d : ""; };
const rid = () => Array.from(crypto.randomBytes(16), (b) => AL[b % 32]).join("");

export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\//, "");
  const POST = req.method === "POST";
  const body = POST ? await req.json().catch(() => ({})) : {};
  const queue = getStore({ name: "queue", consistency: "strong" });
  const customers = getStore({ name: "customers", consistency: "strong" });
  const sstore = getStore({ name: "sounds", consistency: "strong" });
  const history = getStore({ name: "history", consistency: "strong" });
  const soundCfg = async () => {
    const saved = (await sstore.get("settings", { type: "json" })) || {};
    const out = {};
    for (const k of SOUND_SLOTS) {
      const sv = (saved.slots && saved.slots[k]) || {};
      out[k] = { ...SOUND_DEFAULTS[k], ...sv, voice: { ...SOUND_DEFAULTS[k].voice, ...(sv.voice || {}) } };
    }
    return out;
  }; // returning-customer directory, keyed by mobile number

  // ---- Customer side (opened from the QR code) ----
  // Sound settings are public (customer phones need them); the audio files are served with a fixed type.
  if (path === "sounds/config") return J({ slots: await soundCfg(), presets: PRESET_IDS });
  if (path === "sounds/file") {
    const slot = url.searchParams.get("slot");
    const f = SOUND_SLOTS.includes(slot) ? await sstore.get("file-" + slot, { type: "json" }) : null;
    if (!f) return J({ error: "notfound" }, 404);
    return new Response(Buffer.from(f.data, "base64"), { headers: { "Content-Type": f.type, "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=86400" } });
  }

  // Returning customer: mobile number -> saved name + masked email, so the form can fill itself in.
  if (path === "queue/lookup") {
    const phone = digits(url.searchParams.get("phone"));
    if (!/^05\d{8}$/.test(phone)) return J({ found: false });
    const c = await customers.get(phone, { type: "json" });
    if (!c) return J({ found: false });
    return J({ found: true, name: c.name, emailMasked: maskEmail(c.email) });
  }

  if (path === "queue/join" && POST) {
    if (body.bot) return J({ ok: true }); // honeypot
    // Customer entries are stored in capital letters. Mobile must be 05XXXXXXXX (10 digits).
    const name = clip(body.name, 80).toUpperCase();
    const phone = digits(body.phone);
    if (!name) return J({ error: "invalid", field: "name" }, 400);
    if (!/^05\d{8}$/.test(phone)) return J({ error: "invalid", field: "phone" }, 400);
    // Email is stored in small letters. A returning customer who did not change the saved (masked) email sends useSaved.
    const saved = await customers.get(phone, { type: "json" });
    let email = clip(body.email, 120).toLowerCase();
    if (body.useSaved && saved) email = saved.email;
    if (!EMAIL.test(email)) return J({ error: "invalid", field: "email" }, 400);
    // The same customer may take more than one token; only stop obvious spamming.
    const { blobs } = await queue.list();
    const all = (await Promise.all(blobs.map((b) => queue.get(b.key, { type: "json" })))).filter(Boolean);
    if (all.filter((i) => i.phone === phone && i.status === "waiting").length >= MAX_WAITING) return J({ error: "toomany" }, 429);
    const id = rid(); // unguessable: it is the customer's only key to their token
    const item = {
      id, name, phone, email, language: body.language === "ar" ? "ar" : "en",
      createdAt: new Date().toISOString(), status: "waiting", token: "", issuedAt: null,
    };
    await queue.setJSON(id, item);
    await history.setJSON(hkey(item), item);
    await customers.setJSON(phone, { phone, name, email, updatedAt: new Date().toISOString(), visits: ((saved && saved.visits) || 0) + 1 });
    return J({ id });
  }

  if (path === "queue/status") {
    const id = (url.searchParams.get("id") || "").trim().toUpperCase();
    const it = /^[A-Z0-9]{16}$/.test(id) ? await queue.get(id, { type: "json" }) : null;
    if (!it) return J({ error: "notfound" }, 404);
    const t = it.issuedAt ? new Date(it.issuedAt).getTime() : 0;
    return J({
      status: it.status, token: it.token, name: it.name, issuedAt: it.issuedAt,
      visibleUntil: t ? new Date(t + TOKEN_HOURS * 3600e3).toISOString() : null,
      now: new Date().toISOString(),
    });
  }

  // ---- Reception side ----
  if (path === "reception/login" && POST) {
    if (!PW) return J({ token: "open" });
    if (eq(String(body.password || ""), PW)) {
      const e = Date.now() + 12 * 3600e3;
      return J({ token: e + "." + sign(e) });
    }
    return J({ error: "bad" }, 401);
  }
  if (path.startsWith("reception/")) {
    if (!authed(req)) return J({ error: "auth" }, 401);
    if (path === "reception/list") {
      const { blobs } = await queue.list();
      const all = (await Promise.all(blobs.map((b) => queue.get(b.key, { type: "json" })))).filter(Boolean);
      const old = all.filter((i) => Date.now() - new Date(i.createdAt).getTime() > QUEUE_KEEP);
      await Promise.all(old.map((i) => queue.delete(i.id)));
      const items = all.filter((i) => !old.includes(i)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return J({ items });
    }
    if (path === "reception/issue" && POST) {
      const it = await queue.get(String(body.id), { type: "json" });
      if (!it) return J({ error: "notfound" }, 404);
      const token = clip(body.token, 20).toUpperCase(); // always stored and shown in capitals
      if (!/^[A-Z0-9][A-Z0-9\- ]{0,19}$/.test(token)) return J({ error: "badtoken" }, 400);
      it.token = token; it.status = "issued"; it.issuedAt = new Date().toISOString();
      await queue.setJSON(it.id, it);
      await history.setJSON(hkey(it), it);
      return J({ item: it });
    }
    if (path === "reception/sounds" && POST) {
      const cur = await soundCfg(), next = { ...cur }, bad = (e) => J({ error: e }, 400);
      for (const [k, i] of Object.entries(body.slots || {})) {
        if (!SOUND_SLOTS.includes(k) || !i) return bad("badslot");
        const sl = { ...cur[k], voice: { ...cur[k].voice } };
        if (!["voice", "preset", "custom", "off"].includes(i.mode)) return bad("badmode");
        sl.mode = i.mode;
        if (i.preset !== undefined) { if (!PRESET_IDS.includes(i.preset)) return bad("badpreset"); sl.preset = i.preset; }
        if (i.volume !== undefined) { const v = Number(i.volume); if (!(v >= 0 && v <= 1)) return bad("badvolume"); sl.volume = Math.round(v * 100) / 100; }
        if (i.voice) {
          const v = i.voice;
          if (v.text !== undefined) sl.voice.text = cleanText(v.text);
          if (v.textAr !== undefined) sl.voice.textAr = cleanText(v.textAr);
          if (v.lang !== undefined) { if (!["en", "ar"].includes(v.lang)) return bad("badlang"); sl.voice.lang = v.lang; }
          if (v.rate !== undefined) { const r = Number(v.rate); if (!(r >= 0.6 && r <= 1.4)) return bad("badrate"); sl.voice.rate = r; }
          if (v.pitch !== undefined) { const r = Number(v.pitch); if (!(r >= 0.5 && r <= 1.5)) return bad("badrate"); sl.voice.pitch = r; }
          if (v.ding !== undefined) sl.voice.ding = !!v.ding;
        }
        if (sl.mode === "voice" && (!sl.voice.text || !sl.voice.textAr)) return bad("badtext"); // never save a silent announcement
        if (i.file) {
          const data = String(i.file.data || "");
          if (!/^[A-Za-z0-9+/]+=*$/.test(data) || data.length > MAX_SOUND * 1.4) return bad("toolarge");
          const buf = Buffer.from(data, "base64");
          if (buf.length > MAX_SOUND) return bad("toolarge");
          if (!sniff(buf)) return bad("badfile");
          await sstore.setJSON("file-" + k, { type: sniff(buf), data });
          sl.hasFile = true; sl.v = Date.now(); sl.fileName = cleanText(i.fileName || "").slice(0, 60);
        }
        if (sl.mode === "custom" && !sl.hasFile) return bad("nofile");
        next[k] = sl;
      }
      await sstore.setJSON("settings", { slots: next });
      return J({ slots: next });
    }
    if (path === "reception/delete" && POST) {
      const it = await queue.get(String(body.id), { type: "json" });
      if (it) await history.setJSON(hkey(it), { ...it, status: "removed", removedAt: new Date().toISOString() }); // stays in reports, marked Removed
      await queue.delete(String(body.id));
      return J({ ok: true });
    }
    if (path === "reception/report") {
      const re = /^\d{4}-\d{2}-\d{2}$/;
      const from = url.searchParams.get("from") || "", to = url.searchParams.get("to") || from;
      if (!re.test(from) || !re.test(to) || from > to) return J({ error: "baddate" }, 400);
      const days = [];
      for (let t = Date.parse(from + "T00:00:00Z"); t <= Date.parse(to + "T00:00:00Z"); t += 86400e3) days.push(new Date(t).toISOString().slice(0, 10));
      if (days.length > MAX_REPORT_DAYS) return J({ error: "toolong" }, 400);
      // make sure everything currently in the live queue is also in the log (covers requests made before the log existed)
      const { blobs: qb } = await queue.list();
      const live = (await Promise.all(qb.map((b) => queue.get(b.key, { type: "json" })))).filter(Boolean);
      await Promise.all(live.map(async (it) => { const k = hkey(it), h = await history.get(k, { type: "json" }); if (!h || h.status !== it.status || h.token !== it.token) await history.setJSON(k, it); }));
      let keys = [];
      for (const d of days) { const { blobs } = await history.list({ prefix: d + "/" }); keys.push(...blobs.map((b) => b.key)); }
      keys.sort();
      const truncated = keys.length > MAX_REPORT_ROWS; keys = keys.slice(0, MAX_REPORT_ROWS);
      const recs = [];
      for (let i = 0; i < keys.length; i += 40) recs.push(...(await Promise.all(keys.slice(i, i + 40).map((k) => history.get(k, { type: "json" })))).filter(Boolean));
      const now = Date.now();
      const rows = recs.map((it) => {
        const c = Date.parse(it.createdAt), d = it.issuedAt ? Date.parse(it.issuedAt) : null;
        const state = it.status === "removed" ? "removed" : it.status === "issued" ? "issued" : now - c > QUEUE_KEEP ? "notissued" : "waiting";
        return { id: it.id, name: it.name, phone: it.phone, email: it.email, language: it.language, createdAt: it.createdAt, issuedAt: it.issuedAt || null,
          token: it.token || "", state, day: uaeDay(it.createdAt), waitMin: d ? Math.round((d - c) / 6000) / 10 : null };
      }).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const sum = (list) => { const live2 = list.filter((r) => r.state !== "removed"), iss = live2.filter((r) => r.state === "issued"), w = iss.map((r) => r.waitMin);
        return { requests: live2.length, issued: iss.length, notIssued: live2.length - iss.length, removed: list.length - live2.length,
          customers: new Set(live2.map((r) => r.phone)).size, avgWaitMin: w.length ? Math.round(w.reduce((a, b) => a + b, 0) / w.length * 10) / 10 : null }; };
      return J({ from, to, rows, days: days.map((d) => ({ date: d, ...sum(rows.filter((r) => r.day === d)) })), totals: sum(rows), truncated, open: !PW });
    }
  }
  return J({ error: "not found" }, 404);
};

export const config = { path: "/api/*" };
