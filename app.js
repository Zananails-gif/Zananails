import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, doc, collection, onSnapshot, setDoc, updateDoc, deleteDoc, getDocFromServer,
  writeBatch, query, where, orderBy, limit, getDocs, getDoc, arrayUnion
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
  createUserWithEmailAndPassword, sendEmailVerification, reload
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig } from "./config.js";

/* ================= constants & helpers ================= */
const STEP = 30;
const salonAhead = () => Math.min(366, Math.max(7, Number(SET && SET.bookAhead) || 62));   // how far ahead clients can book (owner setting, default 2 months)
// each master may set her own window (saved with her profile photo record); "any master" = the widest one
const artistAhead = id => { const n = Number(ARTIST_AHEAD[id]); return n >= 7 ? Math.min(366, n) : salonAhead(); };
const daysAhead = (artist = S.artist) => !SET ? 62 : artist && artist !== "any" ? artistAhead(artist) : Math.max(salonAhead(), ...SET.artists.map(a => artistAhead(a.id)));
const inWindow = (id, date) => date <= addDays(todayKey(), artistAhead(id) - 1);
const DOW = ["Вс","Пн","Вт","Ср","Чт","Пт","Сб"];
const DOWL = ["Воскресенье","Понедельник","Вторник","Среда","Четверг","Пятница","Суббота"];
const MONG = ["января","февраля","марта","апреля","мая","июня","июля","августа","сентября","октября","ноября","декабря"];
const MONS = ["янв","фев","мар","апр","мая","июн","июл","авг","сен","окт","ноя","дек"];
const MONN = ["Январь","Февраль","Март","Апрель","Май","Июнь","Июль","Август","Сентябрь","Октябрь","Ноябрь","Декабрь"];
const CATS = [
  { id: "Маникюр", sub: "Классический, гель-лак, укрепление" },
  { id: "Педикюр", sub: "SPA, гель-лак" },
  { id: "Наращивание", sub: "Акрил, гель, коррекция" },
  { id: "Дизайн", sub: "Рисунки, втирка" }
];

const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = n => String(n).padStart(2, "0");
const keyOf = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const dateOf = k => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = dateOf(k); d.setDate(d.getDate() + n); return keyOf(d); };
const todayKey = () => keyOf(new Date());
const hm = m => pad(Math.floor(m / 60)) + ":" + pad(m % 60);
const parseHM = s => { const m = /^(\d{1,2}):(\d{2})/.exec(s || ""); return m ? (+m[1]) * 60 + (+m[2]) : null; };
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const longDate = k => { const d = dateOf(k); return DOWL[d.getDay()] + ", " + d.getDate() + " " + MONG[d.getMonth()]; };
const shortDate = k => { const d = dateOf(k); return DOW[d.getDay()] + ", " + d.getDate() + " " + MONS[d.getMonth()]; };
const rub = n => (n == null || n === "") ? "— ₽" : Math.round(Number(n)).toLocaleString("ru-RU") + " ₽";
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const durTxt = m => m >= 60 ? (Math.floor(m / 60) + " ч" + (m % 60 ? " " + (m % 60) + " мин" : "")) : m + " мин";
const plural = (n, f) => { const a = Math.abs(n) % 100, b = a % 10; return a > 10 && a < 20 ? f[2] : b > 1 && b < 5 ? f[1] : b === 1 ? f[0] : f[2]; };
const clone = o => JSON.parse(JSON.stringify(o));
/* ---------- booking history log: "time|who|what|detail" lines kept on each booking ---------- */
let LOG_ON = true;   // switched off for this session if the database rules don't accept the log yet
const logWho = () => S.mode !== "owner" ? "клиент" : ROLE === "master" ? artistName(MY_ARTIST) : ROLE === "owner" ? "салон" : "салон";
const logLine = (what, detail) => Date.now() + "|" + logWho() + "|" + what + "|" + String(detail || "").replace(/\|/g, "/").slice(0, 80);
const withLog = (obj, what, detail) => LOG_ON ? Object.assign({}, obj, { log: arrayUnion(logLine(what, detail)) }) : obj;
const isDenied = err => /permission/i.test(String(err && (err.code || err.message)));
// run a write; if the rules refuse the log field, retry once without it
async function logged(write) {
  try { await write(); }
  catch (err) { if (!LOG_ON || !isDenied(err)) throw err; LOG_ON = false; await write(); }
}
function parseLog(b) {
  return (Array.isArray(b.log) ? b.log : []).map(x => { const p = String(x).split("|"); return { t: +p[0] || 0, who: p[1] || "", what: p[2] || "", detail: p[3] || "" }; })
    .filter(x => x.t).sort((a, z) => a.t - z.t);
}
// first name + optional surname, stored together as the client's name
const fullName = (n, sn) => (String(n || "").trim() + " " + String(sn || "").trim()).trim().replace(/\s+/g, " ").slice(0, 60);
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

/* ================= which salon is open ================= */
// The main salon («Архитектура ногтей») lives at the top of the database; every other salon lives under salons/<id>.
// A link like  ?s=lana  opens that salon. The installed phone app remembers the last salon it was opened for.
const SID = (() => {
  const q = new URLSearchParams(location.search).get("s");
  const clean = v => String(v || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40);
  if (q !== null) { const v = q === "main" ? "" : clean(q); lsSet("nb-salon", v); return v || null; }
  let standalone = false; try { standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true; } catch (e) {}
  return standalone ? (clean(lsGet("nb-salon", "")) || null) : null;
})();
const lsk = k => SID ? k + "@" + SID : k;
// ?m=<master id> — a master's personal link: the client's booking starts with that master chosen
const PRE_ARTIST = (() => { try { return String(new URLSearchParams(location.search).get("m") || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40); } catch (e) { return ""; } })();
const preArtist = () => PRE_ARTIST && SET && SET.artists.some(a => a.id === PRE_ARTIST) ? PRE_ARTIST : "";   // per-salon phone storage (my bookings, seen alerts)
const salonUrl = (sid, owner) => location.origin + location.pathname + "?s=" + (sid || "main") + (owner ? "#owner" : "");

const ICON = {
  note: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 4h16v12H8l-4 4z"/></svg>',
  cam: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="6" width="18" height="14" rx="2"/><circle cx="12" cy="13" r="3.5"/></svg>',
  lock: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>',
  mail: '<svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>',
  users: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M3 20c.8-3.5 3.2-5.5 6-5.5s5.2 2 6 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21 20c-.5-2.6-1.9-4.4-3.8-5.1"/></svg>',
  sms: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/><path d="M8 10h8M8 13h5"/></svg>',
  back: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  next: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  clock: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  pin: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  phone: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/></svg>',
  home: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/></svg>',
  cal: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  bell: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10 21a2 2 0 0 0 4 0"/></svg>',
  gear: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>',
  plus: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  trash: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  polish: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="11" width="10" height="10" rx="2"/><path d="M9 11V8h6v3M10.5 8V3h3v5"/></svg>',
  eye: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.5-.6 4.9-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  wa: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 20.5l1.3-4A8.5 8.5 0 1 1 8 19.3z"/><path d="M9 8.5c0 3.5 2.5 6.5 6.5 6.5l1-1.5-2-1-1 1c-1.2-.4-2.6-1.8-3-3l1-1-1-2z"/></svg>',
  max: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3z"/><path d="M8 15V9l4 4 4-4v6"/></svg>',
  tg: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 4L3 11l6 2 2 6 3-4 5 4z"/><path d="M9 13l9-7"/></svg>',
  grid: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  chart: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  camera: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" style="flex-shrink:0;margin-top:1px"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>'
};

/* ================= default salon settings ================= */
function defaultSettings() {
  return {
    name: "Название салона", area: "Город, адрес", phone: "", telegram: "", max: "", logo: "",
    open: 9 * 60, close: 19 * 60, closedDays: [0], pediChairs: 1, autoConfirm: true, leadMin: 120,
    artists: [{ id: "a1", name: "Мастер 1" }, { id: "a2", name: "Мастер 2" }],
    services: [
      { id: "s1", cat: "Маникюр", name: "Классический маникюр", dur: 45, price: 1500 },
      { id: "s2", cat: "Маникюр", name: "Маникюр с покрытием гель-лак", dur: 60, price: 2200 },
      { id: "s3", cat: "Маникюр", name: "Укрепление BIAB", dur: 75, price: 2800 },
      { id: "s4", cat: "Маникюр", name: "Снятие гель-лака", dur: 15, price: 500 },
      { id: "s5", cat: "Педикюр", name: "SPA-педикюр", dur: 60, price: 2500 },
      { id: "s6", cat: "Педикюр", name: "Педикюр с покрытием гель-лак", dur: 60, price: 2700 },
      { id: "s7", cat: "Наращивание", name: "Наращивание акрилом", dur: 120, price: 3500 },
      { id: "s8", cat: "Наращивание", name: "Наращивание гелем", dur: 105, price: 3500 },
      { id: "s9", cat: "Наращивание", name: "Коррекция", dur: 75, price: 2500 },
      { id: "s10", cat: "Дизайн", name: "Дизайн (2 ногтя)", dur: 15, price: 300 },
      { id: "s11", cat: "Дизайн", name: "Втирка / «кошачий глаз»", dur: 15, price: 400 }
    ]
  };
}
function normalize(d) {
  const def = defaultSettings();
  const out = Object.assign({}, def, d || {});
  if (!Array.isArray(out.artists) || !out.artists.length) out.artists = def.artists;
  if (!Array.isArray(out.services)) out.services = def.services;
  if (!Array.isArray(out.closedDays)) out.closedDays = def.closedDays;
  if (typeof out.open !== "number") out.open = def.open;
  if (typeof out.close !== "number") out.close = def.close;
  if (!(out.pediChairs >= 1)) out.pediChairs = 1;
  if (!(out.leadMin >= 0)) out.leadMin = 120;
  if (!(out.bookAhead >= 7)) out.bookAhead = 62;
  if (out.autoConfirm !== false) out.autoConfirm = true;
  return out;
}

/* ================= app state ================= */
let SET = null, setLoaded = false, setError = false;
let BUSY = [];
let USER = null, authReady = false, ownerDenied = false;
// salons & subscription
let META = null, metaLoaded = !SID, BILL = null, SALONS = [], OWNERS = {}, MAIN_NAME = "Мой салон";
let hiddenAdmin = false;   // support admin, recognised by a fingerprint of the email (the address itself is not in the app)
const HIDDEN_ADMINS = [];   // removed at the developer's request (17.12.2026)
async function emailPrint(email) {
  const bytes = new TextEncoder().encode(String(email || "").trim().toLowerCase());
  try { if (crypto && crypto.subtle) { const h = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join(""); } } catch (e) {}
  return sha256(bytes);
}
// plain SHA-256 for browsers without crypto.subtle
function sha256(m) {
  const K = [], H = [1779033703, -1150833019, 1013904242, -1521486534, 1359893119, -1694144372, 528734635, 1541459225];
  let n = 2; for (let c = 0; c < 64; n++) { let p = true; for (let d = 2; d * d <= n; d++) if (n % d === 0) { p = false; break; } if (p) K[c++] = (Math.pow(n, 1 / 3) % 1) * 4294967296 | 0; }
  const l = m.length, w = new Uint8Array(((l + 9 + 63) >> 6) << 6); w.set(m); w[l] = 128;
  const dv = new DataView(w.buffer); dv.setUint32(w.length - 4, l * 8);
  const W = new Int32Array(64), r = (x, y) => (x >>> y) | (x << (32 - y));
  for (let i = 0; i < w.length; i += 64) {
    for (let t = 0; t < 16; t++) W[t] = dv.getInt32(i + t * 4);
    for (let t = 16; t < 64; t++) { const a = W[t - 15], b = W[t - 2];
      W[t] = (W[t - 16] + (r(a, 7) ^ r(a, 18) ^ (a >>> 3)) + W[t - 7] + (r(b, 17) ^ r(b, 19) ^ (b >>> 10))) | 0; }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + W[t]) | 0;
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0; H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return H.map(x => (x >>> 0).toString(16).padStart(8, "0")).join("");
}
// owner's switches: masters see every master's bookings / may change them
const shareView = () => !!(SET && SET.shareView);
const shareEdit = () => !!(SET && SET.shareView && SET.shareEdit);
const canEditBooking = b => ROLE === "owner" || (ROLE === "master" && !!b && (b.artist === MY_ARTIST || shareEdit()));
// realOwner: the main owner (by UID) or support; adminAll: administrators she gave «все салоны и оплаты»
let adminAllFlag = false, ADMINS = [];
const isRealOwner = () => !!USER && ((!!OWNER_UID && USER.uid === OWNER_UID) || hiddenAdmin);
const isAdmin = () => isRealOwner() || (!!USER && adminAllFlag);
let JDAY = [], PENDING = [], RECENT = [], BUSY_RAW = [];
let ROLE = null, MY_ARTIST = null, needVerify = false, noStaff = false, roleChecking = false;
let DUAL_ART = "", DUAL_REAL = false;   // set when the signed-in person is both an administrator and a master
let STAFF = {}, MASTER_ALL = [];
let PUB_WORKS = [], ALL_WORKS = [], FULL = {}, REPORT = null, NEWB = [], AVATARS = {}, REVIEWS = [], ARTIST_AHEAD = {};
const NEW_WINDOW = 2 * 24 * 3600 * 1000;
let inboxSeen = lsGet(lsk("nb-inbox-seen"), 0);
const OWNER_UID = firebaseConfig.ownerUid || "";
let pendingLoaded = false;
const MY = {};
const unsubMy = {};
let unsubOwner = [], unsubJday = null, creatingDefaults = false;

// A phone where the salon owner / a master / an administrator has signed in opens straight into the
// salon section (no need to tap «Вход для владельца салона» every time). Clients' links (?m=…) still open the booking page.
const STAFF_KEY = "nb-staff-open";
if (!location.hash && !new URLSearchParams(location.search).get("m") && lsGet(STAFF_KEY, "") === (SID || "main")) {
  try { history.replaceState(null, "", location.pathname + location.search + "#owner"); } catch (e) {}
}
const S = {
  mode: location.hash === "#owner" ? "owner" : "client",
  view: location.hash === "#owner" ? (new URLSearchParams(location.search).get("go") === "remind" ? "remind" : "journal") : "home",
  cat: "Маникюр", sel: [], artist: "any", date: null, time: null,
  gMaster: "all", gCat: "all", photo: null, workDraft: null, wBusy: false, repPeriod: "week", repMaster: null,
  form: lsGet("nb-form", { name: "", phone: "", note: "" }), tried: false, saving: false,
  bookTab: "upcoming", jDate: todayKey(), sheet: null, armed: null, lastBooked: false,
  draft: null, dirty: false, draftErr: "",
  login: { email: "", pw: "", err: "", busy: false, info: "", mode: "login" }, pwShow: {},
  installEvt: null, hideInstall: lsGet("nb-install-hide", false),
  cust: { mode: "reg", name: "", phone: "", email: "", pw: "", agree: false, err: "", info: "", busy: false, tried: false }
};

const svcById = id => (SET ? SET.services.find(s => s.id === id) : null);
// master's name without a leading «Мастер» (names like «Мастер Алена»), so texts never say «мастер Мастер Алена»
const bareName = n => String(n || "").replace(/^\s*мастер\s+/i, "").trim();
const artistName = id => bareName((SET && SET.artists.find(a => a.id === id) || {}).name) || "Мастер";
// master's round photo, or the first letter of the name when there is no photo yet
const avatar = (id, name, px) => { const st = px ? `width:${px}px;height:${px}px;font-size:${Math.round(px * 0.41)}px` : "";
  return AVATARS[id] ? `<div class="thumb avatar av-img" style="${st}"><img src="${esc(AVATARS[id])}" alt=""></div>` : `<div class="thumb avatar" style="${st}">${esc((name || "?").charAt(0))}</div>`; };
const isClosed = k => !SET || SET.closedDays.includes(dateOf(k).getDay());

/* ---- privacy: the public list of busy times must never reveal a booking's number (it is the client's key).
   A busy cell's id is a fingerprint of the booking number: sha256("b:" + id). Its field k = sha256(P), where
   P = sha256("p:" + id) is the client's key to free the time when she cancels. Old cells (id = booking id) are moved by the owner's app. */
async function sha256hex(t) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)); return Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, "0")).join(""); }
const busyKey = id => sha256hex("b:" + id);
const cancelProof = id => sha256hex("p:" + id);
async function busyCell(id) { const H = await busyKey(id), P = await cancelProof(id); return { H, k: await sha256hex(P) }; }
const bz = b => (b && b.bz) || (b && b.id);   // id of a booking's busy cell (old bookings: the booking's own id)
function artistFree(aid, date, start, dur, ignoreId) {
  return !BUSY.some(b => b.id !== ignoreId && b.artist === aid && b.date === date && start < b.start + b.dur && b.start < start + dur);
}
function freeArtists(date, start, dur) {
  return SET.artists.filter(a => artistFree(a.id, date, start, dur)).map(a => a.id);
}
/* ---- «График работы»: a master who works by schedule is bookable only on the days (and hours) she opened ---- */
let SCHED = {}, SCHED_ON = {};
const pad2 = n => String(n).padStart(2, "0");
const fullOff = (aid, date) => BUSY.filter(x => x.brk && x.artist === aid && x.date === date && x.start <= SET.open && x.start + x.dur >= SET.close);
// working hours of a master on a date, or null (day off). Without a schedule: salon hours on the salon's working days.
function workHours(aid, date) {
  if (SCHED_ON[aid]) { const w = SCHED[aid] && SCHED[aid][date]; return w && w[1] > w[0] ? w : null; }
  return isClosed(date) ? null : [SET.open, SET.close];
}
// staff may add a booking by hand outside the master's schedule (within salon hours)
const staffHours = (aid, date) => workHours(aid, date) || (SCHED_ON[aid] ? [SET.open, SET.close] : null);
const canTake = (aid, date, t, dur, staff, ignoreId) => { const w = staff ? staffHours(aid, date) : workHours(aid, date);
  return !!w && t >= w[0] && t + dur <= w[1] && (staff || inWindow(aid, date)) && artistFree(aid, date, t, dur, ignoreId); };
// is anyone (or this master) working that day — for the client's date row
const dayOpen = (date, artist) => !!SET && (artist && artist !== "any" ? !!workHours(artist, date) : SET.artists.some(a => workHours(a.id, date)));
// Pedicure uses the salon's shared pedicure chair(s): it is free only if fewer
// pedicure bookings overlap that time than there are chairs, whichever master does them.
const PEDI_CAT = "Педикюр";
const selNeedsChair = () => S.sel.some(id => (svcById(id) || {}).cat === PEDI_CAT);
function chairFree(date, start, dur, ignoreId) {
  const n = BUSY.filter(b => b.chair && b.id !== ignoreId && b.date === date && start < b.start + b.dur && b.start < start + dur).length;
  return n < ((SET && SET.pediChairs) || 1);
}
/* ---- «Какое время видят клиенты»: каждые 30 минут / оптимальное (отрезками) / фиксированное ----
   SET.slots = { mode: "step"|"opt"|"fixed", len: 0 (авто) | минуты, after: true, fixed: { "1": [600, 720] }, dates: { "2026-12-31": [540] } }
   SET.slotArt = { a1: { mode } } — свой режим у мастера */
function slotCfg(aid) {
  const s = (SET && SET.slots) || {}, o = aid && SET.slotArt && SET.slotArt[aid];
  return o && o.mode ? Object.assign({}, s, { mode: o.mode }) : s;
}
// «Авто»: средняя длительность записей (или услуг), округлённая до 30 минут, от 1 до 3 часов
function autoLen() {
  const d = BUSY.filter(b => !b.brk && b.dur > 0).map(b => b.dur);
  const src = d.length >= 5 ? d : ((SET && SET.services) || []).filter(x => x.dur >= 30).map(x => x.dur);
  if (!src.length) return 120;
  const avg = src.reduce((a, b) => a + b, 0) / src.length;
  return Math.min(180, Math.max(60, Math.round(avg / 30) * 30));
}
const fixedFor = (date, sl = (SET && SET.slots) || {}) => {
  const l = (sl.dates && sl.dates[date]) || (sl.fixed && sl.fixed[dateOf(date).getDay()]);
  return Array.isArray(l) && l.length ? l : null;
};
// start times a client may pick with this master on this day; null = any free time on the 30-minute grid
function clientStarts(aid, date) {
  const c = slotCfg(aid), w = workHours(aid, date);
  if (!w) return [];
  if (c.mode === "fixed") { const f = fixedFor(date); if (f) return f.filter(t => t >= w[0] && t < w[1]); }
  if (c.mode !== "opt" && c.mode !== "fixed") return null;
  const L = Number(c.len) || autoLen(), out = new Set();
  for (let t = w[0]; t < w[1]; t += L) out.add(t);
  if (c.after !== false) BUSY.forEach(b => { if (b.artist === aid && b.date === date) { const e = b.start + b.dur; if (e > w[0] && e < w[1]) out.add(e); } });
  return [...out];
}
function slotsFor(date, artist, dur, needChair = selNeedsChair(), staff = false, ignoreId) {
  if (!SET || !dur) return [];
  const arts = artist === "any" ? SET.artists.map(a => a.id) : [artist];
  const wins = arts.map(a => staff ? staffHours(a, date) : workHours(a, date)).filter(Boolean);
  if (!wins.length) return [];
  const lo = Math.min(...wins.map(w => w[0])), hi = Math.max(...wins.map(w => w[1]));
  const out = [];
  // clients can book from 30 min ahead; staff can also add a client who is already in the chair today
  // clients: no later than SET.leadMin before the visit (owner setting, default 2 hours); staff can add any time today
  let minStart;
  if (staff) minStart = date < todayKey() ? 1e9 : 0;
  else { const e = new Date(Date.now() + ((SET && SET.leadMin) ?? 120) * 60e3), ek = keyOf(e);
    minStart = date < ek ? 1e9 : date === ek ? e.getHours() * 60 + e.getMinutes() : 0; }
  // clients see only the salon's chosen start times (optimal blocks or fixed times); staff see every 30 minutes
  const lists = {}; let grid = staff;
  if (!staff) arts.forEach(a => { lists[a] = clientStarts(a, date); if (lists[a] === null) grid = true; });
  const times = new Set();
  if (grid) for (let t = lo; t + dur <= hi; t += STEP) times.add(t);
  if (!staff) arts.forEach(a => (lists[a] || []).forEach(t => times.add(t)));
  for (const t of [...times].sort((x, y) => x - y)) {
    if (t < minStart || t + dur > hi) continue;
    if (needChair && !chairFree(date, t, dur, ignoreId)) continue;
    const ok = arts.some(a => (staff || !lists[a] || lists[a].includes(t)) && canTake(a, date, t, dur, staff, ignoreId));
    if (ok) out.push(t);
  }
  return out;
}
const selDur = () => S.sel.reduce((n, id) => n + (svcById(id)?.dur || 0), 0);
// a service's price for a master: her own price if the owner set one, else the usual price
function priceFor(svc, aid) {
  if (!svc) return 0;
  const mp = svc.mp || {}, v = aid && aid !== "any" ? Number(mp[aid]) : 0;
  return v > 0 ? v : Number(svc.price || 0);
}
// lowest price among masters (for «от …»)
const minPrice = svc => Math.min(Number(svc.price || 0), ...Object.values(svc.mp || {}).map(Number).filter(x => x > 0));
const hasMasterPrices = svc => Object.values(svc.mp || {}).some(x => Number(x) > 0 && Number(x) !== Number(svc.price));
const sumFor = (ids, aid) => ids.reduce((n, id) => n + priceFor(svcById(id), aid), 0);
const selTotal = (aid = S.artist) => aid && aid !== "any" ? sumFor(S.sel, aid) : S.sel.reduce((n, id) => n + (svcById(id) ? minPrice(svcById(id)) : 0), 0);
const selFrom = () => (!S.artist || S.artist === "any") && S.sel.some(id => hasMasterPrices(svcById(id) || {}));
function firstOpenDay() {
  let k = todayKey();
  for (let i = 0; i < daysAhead(); i++) { if (slotsFor(k, S.artist, selDur() || 15).length) return k; k = addDays(k, 1); }
  return todayKey();
}
function hoursText() {
  if (!SET) return "";
  const order = [1, 2, 3, 4, 5, 6, 0];
  const open = order.filter(d => !SET.closedDays.includes(d));
  if (!open.length) return "Временно закрыто";
  const runs = []; let run = [open[0]];
  for (let i = 1; i < open.length; i++) {
    if (order.indexOf(open[i]) === order.indexOf(run[run.length - 1]) + 1) run.push(open[i]);
    else { runs.push(run); run = [open[i]]; }
  }
  runs.push(run);
  const days = runs.map(r => r.length > 2 ? DOW[r[0]] + "–" + DOW[r[r.length - 1]] : r.map(d => DOW[d]).join(", ")).join(", ");
  return days + ", " + hm(SET.open) + "–" + hm(SET.close);
}

/* ================= WhatsApp / Telegram messages ================= */
// Phone number for wa.me: digits only, with country code (Russian 8XXXXXXXXXX → 7XXXXXXXXXX).
function waNumber(phone) {
  let d = String(phone || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("8")) d = "7" + d.slice(1);
  return d.length >= 8 ? d : "";
}
const tgUser = t => String(t || "").trim().replace(/^https?:\/\/t\.me\//i, "").replace(/^@/, "").replace(/[^A-Za-z0-9_]/g, "");
const appLink = () => SID ? salonUrl(SID) : location.origin + location.pathname;
function waLink(phone, text) { const n = waNumber(phone); return n ? "https://wa.me/" + n + "?text=" + encodeURIComponent(text) : ""; }
// SMS: opens the phone's own Messages app with the text filled in (free; sent from the phone's normal SIM)
function smsLink(phone, text) { const n = waNumber(phone); return n ? "sms:+" + n + "?&body=" + encodeURIComponent(text) : ""; }
function tgLink(user, text) {
  const u = tgUser(user);
  return u ? "https://t.me/" + u + "?text=" + encodeURIComponent(text)
    : "https://t.me/share/url?url=" + encodeURIComponent(appLink()) + "&text=" + encodeURIComponent(text);
}
function copyFallback(t) { try { const a = document.createElement("textarea"); a.value = t; a.style.cssText = "position:fixed;left:-9999px"; document.body.appendChild(a); a.select(); const ok = document.execCommand("copy"); a.remove(); return ok; } catch (e) { return false; } }
// MAX (Russian messenger): no "open chat by phone" link and no ready text, so the button copies the text and opens MAX
const maxUrl = u => { u = String(u || "").trim(); if (!u) return ""; if (!/^https?:\/\//i.test(u)) u = "https://" + u.replace(/^\/+/, "");
  try { const x = new URL(u); return /(^|\.)max\.ru$/i.test(x.hostname) ? "https://max.ru" + x.pathname.replace(/\/+$/, "") + x.search : ""; } catch (e) { return ""; } };
const maxBtn = (url, text, phone) => `<button class="btn sm ghost msg-max" data-act="max" data-u="${esc(url || "https://max.ru/")}" data-v="${esc(text || "")}" data-p="${esc(phone || "")}">${ICON.max}MAX</button>`;
function bookingLine(b) {
  return longDate(b.date).toLowerCase() + " в " + hm(b.start) + ", " + ((b.serviceNames || []).join(", ") || "услуга") + ", мастер " + artistName(b.artist);
}
// Message texts the owner can edit (Настройки → «Тексты сообщений»); {words} are filled in for each booking.
const TPL_DEFAULT = {
  ok: "Здравствуйте, {имя}! Ваша запись в «{салон}» подтверждена: {дата} в {время}, {услуги}, мастер {мастер}. Адрес: {адрес}. Ждём вас!",
  cancel: "Здравствуйте, {имя}! К сожалению, ваша запись в «{салон}» на {дата} в {время} отменена. Выберите другое время: {ссылка}",
  salon: "Здравствуйте! Я записался(-ась) онлайн: {дата} в {время}, {услуги}, мастер {мастер}. Имя: {имя}, телефон: {телефон}.",
  remind: "Здравствуйте, {имя}! Давно вас не было в «{салон}» 💅 Пора обновить маникюр? Выберите удобное время: {ссылка}"
};
const REMIND_APPT = "Здравствуйте, {имя}! Напоминаем о записи в «{салон}»: {дата} в {время}, {услуги}, мастер {мастер}. Адрес: {адрес}. Ждём вас!";
const REVIEW_ASK = "Здравствуйте, {имя}! Спасибо, что были у нас в «{салон}». Нам очень важно ваше мнение — оставьте, пожалуйста, отзыв: {ссылка}";
const TPL_KEYS = ["{имя}", "{дата}", "{время}", "{услуги}", "{мастер}", "{салон}", "{адрес}", "{ссылка}", "{телефон}"];
const tplText = k => { const t = SET && SET.msgTpl && SET.msgTpl[k]; return t && t.trim() ? t : TPL_DEFAULT[k]; };
function fillTpl(t, b) {
  const v = { "{имя}": String(b.name || "").trim().split(/\s+/)[0] || "", "{дата}": longDate(b.date).toLowerCase(), "{время}": hm(b.start), "{услуги}": (b.serviceNames || []).join(", ") || "услуга",
    "{мастер}": artistName(b.artist), "{салон}": (SET && SET.name) || "салон", "{адрес}": (SET && SET.area) || "", "{ссылка}": appLink(), "{телефон}": b.phone || "" };
  return TPL_KEYS.reduce((x, k) => x.split(k).join(v[k]), t).replace(/ Адрес: \.| Адрес: (?=\s|$)/g, "");
}
const msgToSalon = b => fillTpl(tplText("salon"), b);
const msgToClient = b => fillTpl(tplText(b.status === "cancelled" ? "cancel" : "ok"), b);
function vTpl() {
  const k = S.tplTab || "ok", d = S.tplDraft || (S.tplDraft = { ok: tplText("ok"), cancel: tplText("cancel"), salon: tplText("salon"), remind: tplText("remind") });
  const tabs = [["ok", "Подтверждение"], ["cancel", "Отмена"], ["remind", "Пора записаться"], ["salon", "Клиент → салон"]].map(([id, l]) => `<button data-act="tpl-tab" data-v="${id}" aria-pressed="${k === id}">${l}</button>`).join("");
  const sample = { name: "Мария", date: addDays(todayKey(), 2), start: 780, serviceNames: [(SET.services[0] || {}).name || "Маникюр"], artist: (SET.artists[0] || {}).id, phone: "+7 900 555-66-77", status: k === "cancel" ? "cancelled" : "confirmed" };
  const title = { ok: "Запись подтверждена", cancel: "Запись отменена", salon: "Клиент пишет салону", remind: "Пора записаться (клиент давно не был)" }[k];
  return `${header("", "Тексты сообщений", "settings")}
  <p class="small muted" style="margin-top:-8px">Эти тексты открываются в WhatsApp, Telegram, SMS или MAX по кнопкам «Сообщить клиенту». Перед отправкой текст можно поправить.</p>
  <div class="seg" role="group" aria-label="Какое сообщение">${tabs}</div>
  <div class="card stack"><b>${title}</b>
    <textarea id="tplText" rows="6" maxlength="600" aria-label="Текст сообщения">${esc(d[k])}</textarea>
    <span class="tiny muted" style="font-weight:600">Нажмите, чтобы вставить:</span>
    <div class="chips chips-wrap">${TPL_KEYS.filter(x => k === "salon" || x !== "{телефон}").map(x => `<button class="chip" data-act="tpl-ins" data-v="${esc(x)}">${esc(x)}</button>`).join("")}</div>
    <button class="linkbtn" style="align-self:flex-start;padding-left:0" data-act="tpl-reset">Вернуть текст по умолчанию</button></div>
  <div class="stack" style="gap:6px"><span class="tiny muted" style="font-weight:700">КАК УВИДИТ ${k === "salon" ? "САЛОН" : "КЛИЕНТ"}</span>
    <div class="bubble" id="tplPreview">${esc(fillTpl(d[k], sample))}</div></div>
  <button class="btn" data-act="tpl-save" ${S.saving ? "disabled" : ""}>Сохранить</button>`;
}
async function saveTpl() {
  const d = S.tplDraft; if (!d) return;
  const out = {}; ["ok", "cancel", "salon", "remind"].forEach(k => { out[k] = (d[k] || "").trim() === TPL_DEFAULT[k] ? "" : (d[k] || "").trim().slice(0, 600); });
  S.saving = true; render(true);
  try { await updateDoc(settingsRef, { msgTpl: out }); S.draft = null; S.dirty = false; toast("Тексты сохранены"); S.tplDraft = null; S.saving = false; go("settings"); return; }
  catch (err) { toast(errText(err)); }
  S.saving = false; render(true);
}
function msgButtons(label, wa, tg, sms, mx) {
  if (!wa && !tg && !sms && !mx) return "";
  return `<div class="stack" style="gap:6px"><span class="tiny muted" style="font-weight:600">${label}</span><div class="msgbtns">
    ${wa ? `<a class="btn sm ghost msg-wa" href="${esc(wa)}" target="_blank" rel="noopener">${ICON.wa}WhatsApp</a>` : ""}
    ${tg ? `<a class="btn sm ghost msg-tg" href="${esc(tg)}" target="_blank" rel="noopener">${ICON.tg}Telegram</a>` : ""}
    ${sms ? `<a class="btn sm ghost msg-sms" href="${esc(sms)}">${ICON.sms}SMS</a>` : ""}${mx || ""}</div></div>`;
}
const salonMsgButtons = b => msgButtons("Написать салону", waLink(SET.phone, msgToSalon(b)), tgLink(SET.telegram, msgToSalon(b)), smsLink(SET.phone, msgToSalon(b)), maxUrl(SET.max) ? maxBtn(maxUrl(SET.max), msgToSalon(b), "") : "");
const clientMsgButtons = b => b.phone ? msgButtons(b.status === "cancelled" ? "Сообщить клиенту об отмене" : "Сообщить клиенту о записи", waLink(b.phone, msgToClient(b)), tgLink("", msgToClient(b)), smsLink(b.phone, msgToClient(b)), maxBtn("", msgToClient(b), b.phone)) : "";

/* ================= toast ================= */
let toastTimer;
function toast(msg) {
  clearTimeout(toastTimer);
  let t = document.getElementById("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg; t.hidden = false;
  toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
}

/* ================= setup check ================= */
const main = document.getElementById("main"), bar = document.getElementById("bar"),
  overlay = document.getElementById("overlay"), top = document.getElementById("top");

if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("PASTE")) {
  top.innerHTML = `<div class="logo">!</div><div class="name"><b>Нужна настройка</b><span>Firebase ещё не подключён</span></div>`;
  main.innerHTML = `<div class="note">${ICON.info}<span>Откройте файл <b>config.js</b> и вставьте настройки вашего проекта Firebase. Подробные шаги — в файле <b>SETUP-GUIDE.md</b>.</span></div>`;
  throw new Error("Firebase config missing");
}

const fbApp = initializeApp(firebaseConfig);
const db = getFirestore(fbApp, firebaseConfig.databaseId || "(default)");
const auth = getAuth(fbApp);
const PFX = SID ? ["salons", SID] : [];
const SD = (...segs) => doc(db, ...PFX, ...segs);         // a document of the open salon
const SC = name => collection(db, ...PFX, name);          // a collection of the open salon
const settingsRef = SD("settings", "salon");
const staffRef = SD("private", "staff");   // master emails → master id (owner + masters only)

/* ================= realtime data ================= */
if (SID) onSnapshot(doc(db, "salons", SID), snap => { META = snap.exists() ? snap.data() : null; metaLoaded = true; renderSoon(true); },
  () => { metaLoaded = true; renderSoon(true); });
onSnapshot(doc(db, "billing", "config"), snap => { BILL = snap.exists() ? snap.data() : null; renderSoon(true); }, () => {});
onSnapshot(settingsRef, { includeMetadataChanges: true }, snap => {
  // A "not found" answer from the offline cache (weak connection) is not trusted:
  // keep what we have and wait for the server.
  if (!snap.exists() && snap.metadata.fromCache) return;
  const wasShared = shareView();
  SET = snap.exists() ? normalize(snap.data()) : null;
  if (ROLE === "master" && wasShared !== shareView()) watchJday();
  setLoaded = true; setError = false;
  maybeCreateDefaults();
  renderSoon(true);
}, () => { setLoaded = true; setError = true; renderSoon(true); });

onSnapshot(query(SC("busy"), where("date", ">=", addDays(todayKey(), -1))), snap => {
  BUSY_RAW = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
  BUSY = BUSY_RAW.filter(x => !x.off);
  privacyUpkeep();
  renderSoon(true);
}, () => {});

// Photo gallery: customers only get photos that are not hidden.
onSnapshot(SC("reviews"), snap => {
  REVIEWS = snap.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.created || 0) - (a.created || 0)); render(true);
}, () => { REVIEWS = []; });
onSnapshot(SC("sched"), snap => {
  const m = {}; snap.docs.forEach(d => { const x = d.data() || {}; if (!x.artist || !/^\d{4}-\d{2}$/.test(x.ym || "")) return;
    const o = m[x.artist] || (m[x.artist] = {});
    Object.entries(x.days || {}).forEach(([dd, w]) => { if (Array.isArray(w) && w.length === 2 && w[1] > w[0]) o[x.ym + "-" + pad2(Number(dd))] = [Number(w[0]), Number(w[1])]; }); });
  SCHED = m; render(true);
}, () => {});
onSnapshot(SC("avatars"), snap => {
  const m = {}, w = {}; snap.docs.forEach(d => { const x = d.data(); if (x && x.img) m[d.id] = x.img; if (x && x.ahead >= 7) w[d.id] = x.ahead; }); AVATARS = m; ARTIST_AHEAD = w;
  const so = {}; snap.docs.forEach(d => { if ((d.data() || {}).sched === true) so[d.id] = true; }); SCHED_ON = so; render(true);
}, () => {});
onSnapshot(query(SC("works"), where("hidden", "==", false)), snap => {
  PUB_WORKS = snap.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.created || 0) - (a.created || 0));
  renderSoon(true);
}, () => { PUB_WORKS = []; });
function watchAllWorks() {
  unsubOwner.push(onSnapshot(SC("works"), snap => {
    ALL_WORKS = snap.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.created || 0) - (a.created || 0));
    renderSoon(true);
  }, () => { ALL_WORKS = []; }));
}

function watchMine() {
  const ids = lsGet(lsk("nb-my"), []);
  ids.forEach(id => {
    if (unsubMy[id]) return;
    unsubMy[id] = onSnapshot(SD("bookings", id), snap => {
      const before = MY[id];
      MY[id] = snap.exists() ? Object.assign({ id }, snap.data()) : null;
      if (before && MY[id] && (before.status !== MY[id].status || before.artist !== MY[id].artist) && S.mode !== "owner") chime();
      if (MY[id] && !MY[id].cuid && CUST) linkLocal();
      renderSoon(true);
    }, () => { MY[id] = null; });
  });
}
watchMine();

/* ================= customer accounts (email + password, free Firebase Auth) =================
   A customer's bookings carry cuid = her uid, so she can list them from any phone after signing in. */
let CUST = null, custLoaded = false, custFor = "", custUnsub = [];
const CUST_B = new Set(), linking = new Set();
const phoneN = p => String(p || "").replace(/\D/g, "").slice(-10);
// a signed-in customer: not staff of this salon (or a fresh account still waiting for email confirmation)
const isCust = () => !!(USER && !ROLE && (noStaff || needVerify));
const custOk = () => isCust() && USER.emailVerified;
function stopCust() {
  custUnsub.forEach(u => u()); custUnsub = []; CUST = null; custLoaded = false; custFor = "";
  const local = lsGet(lsk("nb-my"), []);
  CUST_B.forEach(id => { if (!local.includes(id)) delete MY[id]; }); CUST_B.clear();
}
function startCust() {
  if (!custOk() || custFor === USER.uid) return;
  stopCust(); custFor = USER.uid; const uid = USER.uid;
  custUnsub.push(onSnapshot(SD("accounts", uid), snap => {
    CUST = snap.exists() ? snap.data() : null; custLoaded = true;
    if (!CUST) { const pd = lsGet("nb-cust-pend", null); if (pd && pd.email === (USER.email || "").toLowerCase()) saveCust(pd.name, pd.phone); }
    else {
      const f = S.form; if (!f.name && !f.phone) { f.name = CUST.name; f.surname = ""; f.phone = CUST.phone; }
      linkLocal();
    }
    renderSoon(true);
  }, () => { custLoaded = true; renderSoon(true); }));
  custUnsub.push(onSnapshot(query(SC("bookings"), where("cuid", "==", uid)), snap => {
    snap.docs.forEach(d => { CUST_B.add(d.id); MY[d.id] = Object.assign({ id: d.id }, d.data()); });
    renderSoon(true);
  }, () => {}));
}
// bookings made earlier from this phone (same phone number) join the account automatically
function linkLocal() {
  if (!custOk() || !CUST || !CUST.phoneN) return;
  lsGet(lsk("nb-my"), []).forEach(id => {
    const b = MY[id];
    if (!b || b.cuid || linking.has(id) || phoneN(b.phone) !== CUST.phoneN) return;
    linking.add(id);
    updateDoc(SD("bookings", id), { cuid: USER.uid }).then(() => { b.cuid = USER.uid; }).catch(() => {});
  });
}
async function saveCust(name, phone) {
  const now = Date.now(), em = (USER.email || "").toLowerCase();
  try {
    await setDoc(SD("accounts", USER.uid), { name: String(name || "").trim().slice(0, 60), phone: String(phone || "").trim().slice(0, 25), phoneN: phoneN(phone), email: em, created: now, updated: now });
    lsSet("nb-cust-pend", null); return true;
  } catch (e) { return false; }
}

onAuthStateChanged(auth, user => {
  USER = user; authReady = true;
  resolveRole(user);
});

function stopWatches() {
  unsubOwner.forEach(u => u()); unsubOwner = [];
  if (unsubJday) { unsubJday(); unsubJday = null; }
  PENDING = []; RECENT = []; JDAY = []; MASTER_ALL = []; STAFF = {}; ALL_WORKS = []; REPORT = null; NEWB = []; pendingLoaded = false;
}
function notifyNew(before) {
  if (pendingLoaded) {
    const fresh = NEWB.filter(b => !before.has(b.id) && b.status !== "cancelled");
    if (fresh.length) { toast("Новая запись: " + fresh[0].name); chime(); }
  }
  pendingLoaded = true;
}
// Who is logged in: the owner (by UID), a master (email added by the owner), or nobody allowed.
async function resolveRole(user) {
  stopWatches();
  ROLE = null; MY_ARTIST = null; needVerify = false; noStaff = false; ownerDenied = false; roleChecking = false; hiddenAdmin = false; adminAllFlag = false; DUAL_ART = "";
  if (!user) { renderSoon(true); return; }
  // an administrator who is also a master can work in either section; the choice is remembered on this phone
  const ownerOrDual = async realOwner => {
    let art = "";
    try { const st = await getDocFromServer(staffRef); art = st.exists() ? ((st.data().map || {})[(user.email || "").toLowerCase()] || "") : ""; } catch (e) {}
    if (art && !(SET && SET.artists && SET.artists.some(a => a.id === art)) && SET) art = "";
    DUAL_ART = art; DUAL_REAL = realOwner;
    const pref = lsGet("nb-mode-" + user.uid, realOwner ? "admin" : "master");
    roleChecking = false;
    if (art && pref === "master") { ROLE = "master"; MY_ARTIST = art; startMasterWatch(); }
    else { ROLE = "owner"; startOwnerWatch(); maybeCreateDefaults(); }
    renderSoon(true);
  };
  if (!OWNER_UID || user.uid === OWNER_UID) {
    if (!OWNER_UID) { ROLE = "owner"; startOwnerWatch(); maybeCreateDefaults(); renderSoon(true); return; }
    await ownerOrDual(true); return;
  }
  if (!user.emailVerified) { needVerify = true; renderSoon(true); return; }
  roleChecking = true; renderSoon(true);
  hiddenAdmin = HIDDEN_ADMINS.includes(await emailPrint(user.email));
  if (hiddenAdmin) { ROLE = "owner"; roleChecking = false; startOwnerWatch(); maybeCreateDefaults(); renderSoon(true); return; }
  // administrators added by the owner
  const em = (user.email || "").toLowerCase();
  for (const [id, all] of [[em + "|*", true], [em + "|" + SALON_KEY, false]]) {
    try { const a = await getDocFromServer(doc(db, "admins", id));
      if (a.exists()) { adminAllFlag = all; await ownerOrDual(false); return; } } catch (e) {}
  }
  if (SID) {
    try {
      const ps = await getDocFromServer(doc(db, "salonsPrivate", SID));
      if (ps.exists() && String(ps.data().ownerEmail || "").toLowerCase() === (user.email || "").toLowerCase()) {
        await ownerOrDual(true); return;
      }
    } catch (e) { /* not this salon's owner */ }
  }
  try {
    const snap = await getDocFromServer(staffRef);
    const map = snap.exists() ? (snap.data().map || {}) : {};
    const id = map[(user.email || "").toLowerCase()];
    if (id) { ROLE = "master"; MY_ARTIST = id; startMasterWatch(); } else noStaff = true;
  } catch (e) { noStaff = true; }
  roleChecking = false;
  renderSoon(true);
}
function watchClientDocs() {
  CL_BOOK = null;
  unsubOwner.push(onSnapshot(SC("clients"), snap => { const m = {}; snap.docs.forEach(d => { m[d.id] = d.data(); }); CLIENT_DOCS = m; renderSoon(true); }, () => {}));
}
function startOwnerWatch() {
  const denied = () => { ownerDenied = true; renderSoon(true); };
  watchClientDocs();
  staffPushRefresh();
  serverBackup();
  if (isRealOwner()) unsubOwner.push(onSnapshot(collection(db, "admins"), snap => { ADMINS = snap.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => (a.added || 0) - (b.added || 0)); renderSoon(true); }, () => {}));
  if (isAdmin()) {
    unsubOwner.push(onSnapshot(collection(db, "salons"), snap => { SALONS = snap.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => (a.created || 0) - (b.created || 0)); renderSoon(true); }, () => {}));
    unsubOwner.push(onSnapshot(collection(db, "salonsPrivate"), snap => { const m = {}; snap.docs.forEach(d => { m[d.id] = d.data().ownerEmail || ""; }); OWNERS = m; renderSoon(true); }, () => {}));
    getDoc(doc(db, "settings", "salon")).then(x => { if (x.exists() && x.data().name) { MAIN_NAME = x.data().name; renderSoon(true); } }).catch(() => {});
  }
  unsubOwner.push(onSnapshot(query(SC("bookings"), where("status", "==", "pending")), snap => {
    PENDING = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    renderSoon(true);
  }, denied));
  // every booking made in the last 2 days (also the automatically confirmed ones)
  unsubOwner.push(onSnapshot(query(SC("bookings"), where("created", ">=", Date.now() - NEW_WINDOW)), snap => {
    const before = new Set(NEWB.map(b => b.id));
    NEWB = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    notifyNew(before);
    renderSoon(true);
  }, denied));
  unsubOwner.push(onSnapshot(query(SC("bookings"), orderBy("updated", "desc"), limit(15)), snap => {
    RECENT = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    renderSoon(true);
  }, denied));
  unsubOwner.push(onSnapshot(staffRef, snap => {
    STAFF = snap.exists() ? (snap.data().map || {}) : {};
    renderSoon(true);
  }, () => {}));
  watchAllWorks();
  watchJday();
}
// A master only ever loads their own bookings.
function startMasterWatch() {
  staffPushRefresh();
  watchClientDocs();
  unsubOwner.push(onSnapshot(query(SC("bookings"), where("artist", "==", MY_ARTIST)), snap => {
    const before = new Set(NEWB.map(b => b.id));
    MASTER_ALL = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    deriveMaster();
    if (S.view === "report") loadReport();
    if (shareView() && !unsubJday) watchJday();
    notifyNew(before);
    renderSoon(true);
  }, () => { noStaff = true; ROLE = null; renderSoon(true); }));
  watchAllWorks();
}
function deriveMaster() {
  const yday = addDays(todayKey(), -1);
  PENDING = MASTER_ALL.filter(b => b.status === "pending" && b.date >= yday);
  NEWB = MASTER_ALL.filter(b => (b.created || 0) >= Date.now() - NEW_WINDOW);
  RECENT = MASTER_ALL.filter(b => b.status !== "pending").sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 15);
  if (!shareView()) JDAY = MASTER_ALL.filter(b => b.date === S.jDate);
}
let jdayShared = false;
/* ---- salon-only extras of a booking (never in the booking itself, which the client can read):
   bookingNotes/{bookingId} = { date, artist, color, pay: { sum, method, at, by }, updated }
   bookingPhotos/{id} = { booking, date, artist, thumb, at, by }, bookingPhotoFull/{same id} = { img }
   The salon's note about the client is the client card's note (clients/{key}.note). ---- */
const BK_COLORS = { green: "#6CC57C", yellow: "#F3CF5C", teal: "#7FDCCF", purple: "#B99AF0", red: "#F48A80", lime: "#C3DB42", blue: "#86B2EE" };
const BK_COLOR_NAMES = { green: "зелёный", yellow: "жёлтый", teal: "бирюзовый", purple: "фиолетовый", red: "красный", lime: "салатовый", blue: "синий" };
const PAY_M = { cash: "наличные", card: "карта", transfer: "перевод" };
let BNOTES = {}, PH_BY_B = {}, unsubBn = null, unsubPh = null;
const bnAsked = new Set(), phAsked = new Set();
function watchExtras() {
  if (unsubBn) { unsubBn(); unsubBn = null; } if (unsubPh) { unsubPh(); unsubPh = null; }
  if (ROLE !== "owner" && ROLE !== "master") return;
  const k = S.jDate;
  unsubBn = onSnapshot(query(SC("bookingNotes"), where("date", "==", k)), snap => { snap.docs.forEach(d => { BNOTES[d.id] = d.data(); }); renderSoon(true); }, () => {});
  unsubPh = onSnapshot(query(SC("bookingPhotos"), where("date", "==", k)), snap => {
    Object.keys(PH_BY_B).forEach(id => { PH_BY_B[id] = PH_BY_B[id].filter(x => x.date !== k); });
    snap.docs.forEach(d => { const x = Object.assign({ id: d.id }, d.data()); (PH_BY_B[x.booking] = PH_BY_B[x.booking] || []).push(x); });
    Object.values(PH_BY_B).forEach(l => l.sort((a, b) => a.at - b.at)); renderSoon(true);
  }, () => {});
}
function loadExtras(id) {
  if (ROLE !== "owner" && ROLE !== "master") return;
  if (!bnAsked.has(id) && !(id in BNOTES)) { bnAsked.add(id); getDoc(SD("bookingNotes", id)).then(d => { if (d.exists()) { BNOTES[id] = d.data(); renderSoon(true); } }).catch(() => {}); }
  if (!phAsked.has(id)) { phAsked.add(id); getDocs(query(SC("bookingPhotos"), where("booking", "==", id))).then(q => { if (q.docs.length || !PH_BY_B[id]) { PH_BY_B[id] = q.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => a.at - b.at); renderSoon(true); } }).catch(() => {}); }
}
async function saveBn(b, patch) {
  const cur = BNOTES[b.id] || {}, data = Object.assign({}, cur, patch, { date: b.date, artist: b.artist, updated: Date.now() });
  Object.keys(data).forEach(k => { if (data[k] === null || data[k] === undefined || data[k] === "") delete data[k]; });
  await setDoc(SD("bookingNotes", b.id), data); BNOTES[b.id] = data;
}
async function addBkPhoto(b, file) {
  S.phBusy = b.id; render(true);
  try {
    const img = await loadImg(file), id = doc(SC("bookingPhotos")).id, now = Date.now();
    const thumb = toJpeg(img, 420, 60000), full = toJpeg(img, 1280, 700000);
    const bt = writeBatch(db);
    bt.set(SD("bookingPhotoFull", id), { img: full });
    bt.set(SD("bookingPhotos", id), { booking: b.id, date: b.date, artist: b.artist, thumb, at: now, by: logWho().slice(0, 60) });
    await bt.commit();
    const l = PH_BY_B[b.id] = PH_BY_B[b.id] || []; if (!l.some(x => x.id === id)) l.push({ id, booking: b.id, date: b.date, artist: b.artist, thumb, at: now });
    toast("Фото добавлено");
  } catch (err) { toast(err && err.message === "bad image" ? "Не удалось открыть фото. Попробуйте другое." : errText(err)); }
  S.phBusy = null; render(true);
}
let upkeepDone = false, upkeepBusy = false;
async function privacyUpkeep() {
  if (upkeepDone || upkeepBusy || S.mode !== "owner" || !USER || (ROLE !== "owner" && ROLE !== "master")) return;
  upkeepBusy = true;
  try {
    const own = ROLE === "owner", tk = addDays(todayKey(), -1);
    if (own) {
      // 1. old busy cells whose id is the booking number → fingerprinted cells; old past cells and released ones are removed
      const all = await getDocs(SC("busy"));
      for (const d of all.docs) {
        const x = d.data();
        if (x.brk) { if (x.date < addDays(todayKey(), -60)) await deleteDoc(d.ref).catch(() => {}); continue; }
        if (x.off || x.date < tk) { await deleteDoc(d.ref).catch(() => {}); continue; }
        if (x.k) continue;
        const bs = await getDoc(SD("bookings", d.id)).catch(() => null);
        if (!bs || !bs.exists()) continue;
        const cell = await busyCell(d.id), bt = writeBatch(db);
        bt.set(SD("busy", cell.H), Object.assign({}, x, { k: cell.k })); bt.delete(d.ref); bt.update(SD("bookings", d.id), { bz: cell.H });
        await bt.commit().catch(() => {});
      }
      // 2. old public reviews stored under the booking number → random id, short name only
      const rv = await getDocs(SC("reviews"));
      for (const d of rv.docs) {
        const bs = await getDoc(SD("bookings", d.id)).catch(() => null);
        if (!bs || !bs.exists()) continue;
        const x = d.data(), nid = doc(SC("reviews")).id, bt = writeBatch(db);
        bt.set(SD("reviews", nid), { artist: x.artist, name: shortName(x.name || ""), rating: x.rating, text: x.text || "", created: x.created || Date.now(), edited: !!x.edited });
        bt.delete(d.ref); bt.update(SD("bookings", d.id), { revPub: nid, review: { rating: x.rating, text: x.text || "", at: x.created || Date.now() } });
        await bt.commit().catch(() => {});
      }
    }
    // 3. new reviews written by clients into their bookings → publish (owner: all, master: her own)
    const q = own ? query(SC("bookings"), where("review.at", ">", 0)) : query(SC("bookings"), where("artist", "==", MY_ARTIST), where("review.at", ">", 0));
    const rq = await getDocs(q).catch(() => ({ docs: [] }));
    for (const d of rq.docs) {
      const b = d.data(); if (b.revPub || !b.review) continue;
      const nid = doc(SC("reviews")).id, bt = writeBatch(db);
      bt.set(SD("reviews", nid), { artist: b.artist, name: shortName(b.name || ""), rating: b.review.rating, text: b.review.text || "", created: b.review.at || Date.now(), edited: false });
      bt.update(d.ref, { revPub: nid });
      await bt.commit().catch(() => {});
    }
    upkeepDone = true;
  } catch (e) {}
  upkeepBusy = false;
}
/* ---- «Напомнить на завтра»: tomorrow's clients, one-tap messages from the master's own phone (free).
   A sent reminder is marked in bookingNotes/{id}.rem = { at, via, by } so the other master sees it too. ---- */
let REM = { date: "", list: [], loading: false };
async function loadRemind() {
  const d = addDays(todayKey(), 1); REM = { date: d, list: REM.date === d ? REM.list : [], loading: true };
  try {
    let l;
    if (ROLE === "master" && !shareView()) l = MASTER_ALL.filter(b => b.date === d);
    else l = (await getDocs(query(SC("bookings"), where("date", "==", d)))).docs.map(x => Object.assign({ id: x.id }, x.data()));
    l = l.filter(b => b.status !== "cancelled" && !b.brk).sort((a, b) => a.start - b.start);
    try { (await getDocs(query(SC("bookingNotes"), where("date", "==", d)))).docs.forEach(x => { BNOTES[x.id] = x.data(); }); } catch (e) {}
    REM = { date: d, list: l, loading: false };
  } catch (e) { REM = { date: d, list: [], loading: false, err: true }; }
  renderSoon(true);
}
const remCount = () => { const d = addDays(todayKey(), 1); return BUSY.filter(x => !x.brk && x.date === d && (ROLE !== "master" || shareView() || x.artist === MY_ARTIST)).length; };
const REM_VIA = { wa: "WhatsApp", tg: "Telegram", sms: "SMS" };
function vRemind() {
  const d = addDays(todayKey(), 1);
  if (REM.date !== d && !REM.loading) { REM.loading = true; setTimeout(loadRemind, 0); }
  const L = REM.date === d ? REM.list : [], sent = L.filter(b => (BNOTES[b.id] || {}).rem).length;
  return `${header("", "Напомнить на завтра", "journal")}
  <p class="small" style="margin:0">${esc(longDate(d))} · ${L.length} ${plural(L.length, ["клиент", "клиента", "клиентов"])}${L.length ? ` · напомнили <b>${sent} из ${L.length}</b>` : ""}</p>
  ${REM.loading && !L.length ? loading() : REM.err ? `<div class="empty">Не удалось загрузить. Проверьте интернет.</div>` : !L.length ? `<div class="empty">На завтра записей нет.</div>` : L.map(b => {
    const r = (BNOTES[b.id] || {}).rem, txt = fillTpl(REMIND_APPT, b), wa = waLink(b.phone, txt);
    return `<div class="card stack rem-card${r ? " done" : ""}" style="gap:10px">
      <div class="row" style="justify-content:space-between;gap:8px"><b style="min-width:0">${esc(b.name)}</b><span class="small muted" style="white-space:nowrap">${hm(b.start)}${SET.artists.length > 1 ? " · " + esc(artistName(b.artist)) : ""}</span></div>
      <span class="tiny muted">${esc((b.serviceNames || []).join(", "))}</span>
      ${r ? `<div class="ok-box">${ICON.check}<span>Напомнили в ${hm(new Date(r.at).getHours() * 60 + new Date(r.at).getMinutes())} · ${esc(REM_VIA[r.via] || "")}${r.by ? " · " + esc(r.by) : ""}</span></div>` : ""}
      ${b.phone ? `<div class="msgbtns">${wa ? `<button class="btn sm ${r ? "ghost" : "wa-btn"}" data-act="rem-send" data-v="${esc(b.id)}|wa">${ICON.wa}WhatsApp</button>` : ""}<button class="btn sm ghost" data-act="rem-send" data-v="${esc(b.id)}|tg">${ICON.tg}Telegram</button><button class="btn sm ghost" data-act="rem-send" data-v="${esc(b.id)}|sms">${ICON.sms}SMS</button></div>`
        : `<span class="small muted">Нет телефона — напомните сами.</span>`}
    </div>`; }).join("")}
  <p class="tiny muted">Нажмите — откроется готовое сообщение, останется только отправить. Сообщения уходят с вашего телефона, это бесплатно. Текст меняется в «Шаблоны сообщений».</p>`;
}
function watchJday() {
  watchExtras(); privacyUpkeep();
  if (ROLE === "master" && !shareView()) { if (unsubJday) { unsubJday(); unsubJday = null; } jdayShared = false; deriveMaster(); return; }
  if (unsubJday) { unsubJday(); unsubJday = null; }
  if (ROLE !== "owner" && ROLE !== "master") return;
  jdayShared = ROLE === "master";
  JDAY = [];
  unsubJday = onSnapshot(query(SC("bookings"), where("date", "==", S.jDate)), snap => {
    JDAY = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    renderSoon(true);
  }, () => { if (ROLE === "master") { JDAY = MASTER_ALL.filter(b => b.date === S.jDate); renderSoon(true); return; } ownerDenied = true; renderSoon(true); });
}

async function maybeCreateDefaults() {
  if (ROLE !== "owner" || !setLoaded || SET || setError || creatingDefaults || ownerDenied) return;
  creatingDefaults = true;
  try {
    // Only create the salon if the server confirms it really doesn't exist yet,
    // so saved settings (name, logo, prices) are never overwritten.
    const check = await getDocFromServer(settingsRef);
    if (check.exists()) { SET = normalize(check.data()); creatingDefaults = false; renderSoon(true); return; }
    await setDoc(settingsRef, defaultSettings()); toast("Салон создан. Заполните настройки."); S.view = "settings"; S.draft = null; }
  catch (e) { if (e && e.code === "permission-denied") ownerDenied = true; }
  creatingDefaults = false;
  renderSoon(true);
}

/* ================= client base (staff) ================= */
// Built from the salon's bookings (visits, money, last visit) plus saved client cards (notes, clients added by hand).
let CLIENT_DOCS = {}, CL_BOOK = null, clLoading = false;
const phoneKey = p => { const d = String(p || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : d; };
const clientKey = (name, phone) => phoneKey(phone) ? "p" + phoneKey(phone) : "n" + String(name || "").trim().toLowerCase().replace(/[^a-zа-яё0-9]+/g, "-").slice(0, 40);
async function loadClientBookings(force) {
  if (clLoading || (CL_BOOK && !force)) return;
  clLoading = true;
  try {
    if (ROLE === "master" && !shareView()) CL_BOOK = MASTER_ALL.slice();
    else { const q = await getDocs(SC("bookings")); CL_BOOK = q.docs.map(d => Object.assign({ id: d.id }, d.data())); }
  } catch (e) { CL_BOOK = ROLE === "master" ? MASTER_ALL.slice() : []; }
  clLoading = false; renderSoon(true);
}
function clientList() {
  const m = {}, now = todayKey();
  const add = (key, name, phone) => (m[key] = m[key] || { key, name: name || "Клиент", phone: phone || "", note: "", visits: 0, spent: 0, cancels: 0, last: "", next: "", artists: {}, list: [], wear: {} });
  (CL_BOOK || []).forEach(b => {
    const c = add(clientKey(b.name, b.phone), b.name, b.phone);
    if ((b.created || 0) >= (c._t || 0)) { c.name = b.name || c.name; if (b.phone) c.phone = b.phone; c._t = b.created || 0; }
    c.list.push(b);
    if (b.status === "cancelled") c.cancels++;
    else if (b.date < now || (b.date === now && b.start + b.dur <= nowMin())) { c.visits++; c.spent += Number(b.total || 0);
      if (b.date > c.last) { c.last = b.date; c.lastSvc = (b.serviceNames || []).join(", "); c.lastArtist = b.artist; } c.artists[b.artist] = (c.artists[b.artist] || 0) + 1; }
    else if (!c.next || b.date < c.next) c.next = b.date;
  });
  Object.keys(CLIENT_DOCS).forEach(k => { const d = CLIENT_DOCS[k], c = add(k, d.name, d.phone); if (d.name) c.name = d.name; if (d.phone) c.phone = d.phone; c.note = d.note || ""; c.saved = true; if (d.dk) c.dk = d.dk; c.wear = d.wear || {}; c.reminded = d.remindedAt || 0; });
  Object.values(m).forEach(c => rebookInfo(c, now));
  return Object.values(m).sort((a, b) => ((b.next || b.last) || "").localeCompare((a.next || a.last) || "") || a.name.localeCompare(b.name));
}
/* ---------- «Пора записаться»: each client's usual gap between visits ---------- */
const REBOOK_DEF = () => Number(SET && SET.rebookDays) || 21;
const daysBetween = (a, b) => Math.round((dateOf(b) - dateOf(a)) / 864e5);
function rebookInfo(c, now) {
  const dates = [...new Set(c.list.filter(b => b.status !== "cancelled" && b.date <= now).map(b => b.date))].sort();
  const gaps = []; for (let i = 1; i < dates.length; i++) { const g = daysBetween(dates[i - 1], dates[i]); if (g >= 5) gaps.push(g); }
  c.dates = dates; c.gaps = gaps;
  c.cycle = gaps.length ? Math.min(60, Math.max(14, Math.round(gaps.reduce((x, y) => x + y, 0) / gaps.length))) : REBOOK_DEF();
  const dkLast = c.dk && c.dk.last && c.dk.last <= now ? c.dk.last : "";
  c.lastAny = c.last > dkLast ? c.last : dkLast;
  c.since = c.lastAny ? daysBetween(c.lastAny, now) : null;
  const futDk = c.dk && c.dk.last && c.dk.last > now;
  c.due = !!c.lastAny && !c.next && !futDk && c.since >= c.cycle && c.since <= 180 && !(c.reminded && Date.now() - c.reminded < 7 * 864e5);
  c.lost = !!c.lastAny && !c.next && !futDk && c.since >= 60;
  const w = Object.values(c.wear || {}).filter(x => x && x.w); c.wearAvg = w.length ? w.reduce((x, y) => x + y.w, 0) / w.length : 0; c.wearN = w.length;
}
const remindMsg = c => fillTpl(tplText("remind"), { name: c.name, phone: c.phone, date: c.lastAny || todayKey(), start: 0, serviceNames: c.lastSvc ? [c.lastSvc] : [], artist: c.lastArtist });
function remindButtons(c) {
  if (!c.phone) return `<span class="tiny muted">Нет телефона — напомнить можно только при встрече.</span>`;
  const t = remindMsg(c);
  return `<div class="msgbtns"><a class="btn sm ghost msg-wa" data-remind="${esc(c.key)}" href="${esc(waLink(c.phone, t))}" target="_blank" rel="noopener">${ICON.wa}WhatsApp</a>
    <a class="btn sm ghost msg-tg" data-remind="${esc(c.key)}" href="${esc(tgLink("", t))}" target="_blank" rel="noopener">${ICON.tg}Telegram</a>
    <a class="btn sm ghost msg-sms" data-remind="${esc(c.key)}" href="${esc(smsLink(c.phone, t))}">${ICON.sms}SMS</a>
    <button class="btn sm ghost msg-max" data-act="max" data-remind="${esc(c.key)}" data-u="https://max.ru/" data-v="${esc(t)}" data-p="${esc(c.phone)}">${ICON.max}MAX</button></div>`;
}
const sinceTxt = n => n + " " + plural(n, ["день", "дня", "дней"]);
// how long the last coating lasted (saved in the client card, per visit)
const WEAR_ISSUES = ["без сколов", "сколы", "отслойка", "трещина", "поломка"];
const wearTxt = x => x && x.w ? "носка " + (x.w >= 5 ? "5+ нед" : x.w + " нед") + (x.i && x.i.length ? " · " + x.i.join(", ") : "") + (x.n ? " · " + x.n : "") : "";
function wearEditor(c, b) {
  const W = S.wearEd && S.wearEd.id === b.id ? S.wearEd : { id: b.id, w: 0, i: [], n: "" };
  return `<div class="card stack wear-ed" style="margin:6px 0 4px;background:var(--soft2)"><b class="small">Как носилось покрытие от ${esc(shortDate(b.date))}?</b>
    <div class="chips chips-wrap" role="group" aria-label="Сколько носилось">${[1, 2, 3, 4, 5].map(n => `<button class="chip" data-act="wear-w" data-v="${n}" aria-pressed="${W.w === n}">${n === 5 ? "5+ нед" : n + " нед"}</button>`).join("")}</div>
    <div class="chips chips-wrap" role="group" aria-label="Что было">${WEAR_ISSUES.map(x => `<button class="chip" data-act="wear-i" data-v="${esc(x)}" aria-pressed="${W.i.includes(x)}">${esc(x)}</button>`).join("")}</div>
    <input id="wearNote" maxlength="80" autocomplete="off" placeholder="Комментарий (необязательно)" value="${esc(W.n || "")}" aria-label="Комментарий о носке">
    <div class="btns"><button class="btn sm" data-act="wear-save" data-v="${esc(c.key)}" ${W.w ? "" : "disabled"}>Сохранить</button><button class="btn sm ghost" data-act="wear-close">Отмена</button></div></div>`;
}
function lastVisitOf(c) {
  const now = todayKey();
  return c.list.filter(b => b.status !== "cancelled" && (b.date < now || (b.date === now && b.start + b.dur <= nowMin()))).sort((a, b) => (b.date + hm(b.start)).localeCompare(a.date + hm(a.start)))[0];
}
// «Повторить прошлый визит»: same services, master and length — only the date and time are left
function repeatBooking(c, date) {
  const lb = lastVisitOf(c); if (!lb) return null;
  const sel = (lb.services || []).filter(svcById);
  const artist = ROLE === "master" ? MY_ARTIST : (SET.artists.some(a => a.id === lb.artist) ? lb.artist : SET.artists.length === 1 ? SET.artists[0].id : null);
  return { artist, sel, date: date || todayKey(), time: null, name: c.name, surname: "", phone: c.phone, note: "", clientKey: c.key, repeatOf: lb.id };
}
function retentionStats(from, to) {
  const all = clientList().filter(c => c.dates && c.dates.length), now = todayKey();
  const ret = all.filter(c => c.dates.length >= 2), gaps = all.flatMap(c => c.gaps);
  const inP = all.filter(c => c.dates.some(d => d >= from && d <= to));
  const fresh = inP.filter(c => c.dates[0] >= from), back = inP.length - fresh.length;
  const lost = clientList().filter(c => c.lost).length, due = clientList().filter(c => c.due).length;
  const wear = all.filter(c => c.wearN), wearAvg = wear.length ? wear.reduce((x, c) => x + c.wearAvg * c.wearN, 0) / wear.reduce((x, c) => x + c.wearN, 0) : 0;
  return { clients: all.length, retPct: all.length ? Math.round(ret.length / all.length * 100) : 0, gap: gaps.length ? Math.round(gaps.reduce((x, y) => x + y, 0) / gaps.length) : 0, fresh: fresh.length, back, lost, due, wearAvg };
}
function vRetention() {
  if (!CL_BOOK) { loadClientBookings(); return `<h2 class="h2">Возвращаемость клиентов</h2>${loading()}`; }
  const [from, to, label] = periodRange(S.repPeriod), R = retentionStats(from, to);
  return `<h2 class="h2">Возвращаемость клиентов</h2>
  <div class="stat3">
    <div class="card"><span class="tiny muted">Вернулись</span><b>${R.retPct}%</b><span class="tiny muted">${R.clients} в базе</span></div>
    <div class="card"><span class="tiny muted">Интервал</span><b>${R.gap ? R.gap + " дн." : "—"}</b><span class="tiny muted">между визитами</span></div>
    <div class="card"><span class="tiny muted">Носка</span><b>${R.wearAvg ? R.wearAvg.toFixed(1).replace(".", ",") + " нед" : "—"}</b><span class="tiny muted">в среднем</span></div>
  </div>
  <div class="card stack" style="gap:6px">
    <div class="sumrow"><span class="muted">${esc(label)}: новые клиенты</span><b>${R.fresh}</b></div>
    <div class="sumrow"><span class="muted">${esc(label)}: постоянные клиенты</span><b>${R.back}</b></div>
    <div class="sumrow"><span class="muted">Давно не были (60+ дней, без записи)</span><b style="color:${R.lost ? "var(--bad)" : "inherit"}">${R.lost}</b></div>
    <button class="btn sm ghost" data-act="cl-due">Пора записаться: ${R.due} ${plural(R.due, ["клиент", "клиента", "клиентов"])} ›</button>
  </div>
  <p class="tiny muted">«Вернулись» — клиенты, у которых 2 и больше визитов. Интервал считается по каждому клиенту.</p>`;
}
function matchClients(q, limit) {
  q = String(q || "").trim().toLowerCase(); const d = q.replace(/\D/g, "");
  if (q.length < 2) return [];
  return clientList().filter(c => c.name.toLowerCase().includes(q) || (d.length >= 3 && phoneKey(c.phone).includes(d))).slice(0, limit || 50);
}
const visitsTxt = n => n + " " + plural(n, ["визит", "визита", "визитов"]);
function vClients() {
  if (!CL_BOOK) loadClientBookings();
  const q = S.clQ || "", all = clientList(), list = q.trim().length >= 2 ? matchClients(q) : all;
  const due = all.filter(c => c.due).sort((a, b) => a.since - b.since);
  const seg = `<div class="seg" role="group" aria-label="Список"><button data-act="cl-tab" data-v="all" aria-pressed="${S.clTab !== "due"}">Все</button><button data-act="cl-tab" data-v="due" aria-pressed="${S.clTab === "due"}">Пора записаться${CL_BOOK ? " (" + due.length + ")" : ""}</button></div>`;
  if (S.clTab === "due") return `<div style="display:flex;justify-content:space-between;align-items:baseline"><h1 class="h1" style="font-size:26px">Клиенты</h1><span class="small muted">${all.length} в базе</span></div>
  ${seg}
  <p class="small muted" style="margin:0">Клиенты, у которых прошёл их обычный интервал между визитами, а новой записи нет. Напишите им — одним нажатием.</p>
  ${ROLE === "owner" ? `<label class="field" for="rebookDays">Если клиент был один раз, напоминать через<select id="rebookDays" data-rebook="1">${[14, 21, 28, 35, 42].map(n => `<option value="${n}" ${REBOOK_DEF() === n ? "selected" : ""}>${n / 7} нед.</option>`).join("")}</select></label>` : ""}
  ${!CL_BOOK ? loading() : due.length ? due.slice(0, 100).map(c => `<div class="card stack due-card" style="gap:8px">
    <button class="cl-row" data-act="cl-open" data-v="${esc(c.key)}" style="border:0;padding:0">
      <span class="biglogo" style="width:40px;height:40px;border-radius:20px;font-size:16px">${esc(c.name.charAt(0).toUpperCase())}</span>
      <span class="stack" style="gap:1px;flex:1;min-width:0;text-align:left"><b>${esc(c.name)}</b><span class="tiny muted">был(а) ${sinceTxt(c.since)} назад · обычно раз в ${sinceTxt(c.cycle)}</span>${c.lastSvc ? `<span class="tiny muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(c.lastSvc)}</span>` : ""}</span>
      <span class="tiny" style="color:var(--accent);font-weight:700">›</span></button>
    ${remindButtons(c)}
    <div class="btns">${lastVisitOf(c) ? `<button class="btn sm" data-act="cl-repeat" data-v="${esc(c.key)}">Повторить прошлый визит</button>` : `<button class="btn sm" data-act="cl-book" data-v="${esc(c.key)}">Записать</button>`}<button class="btn sm ghost" data-act="cl-reminded" data-v="${esc(c.key)}">Уже напомнили</button></div>
  </div>`).join("") : `<div class="empty">Сейчас всем напоминать рано. Здесь появятся клиенты, которым пора на маникюр.</div>`}
  <p class="tiny muted">После напоминания клиент пропадает из списка на неделю. Текст можно изменить: Настройки → «Тексты сообщений» → «Пора записаться».</p>`;
  return `<div style="display:flex;justify-content:space-between;align-items:baseline"><h1 class="h1" style="font-size:26px">Клиенты</h1><span class="small muted">${all.length} в базе</span></div>
  ${seg}
  <label class="search"><span aria-hidden="true">⌕</span><input id="clQ" type="search" inputmode="search" autocomplete="off" placeholder="Имя или телефон" value="${esc(q)}" aria-label="Поиск клиента"></label>
  <div class="btns"><button class="btn ghost" style="flex:2" data-act="cl-new">${ICON.plus}Новый клиент</button>${ROLE === "owner" ? `<button class="btn ghost" style="flex:1" data-act="imp-open">Импорт из DIKIDI</button>` : ""}</div>
  <div id="clList">${clientRows(list)}</div>
  <p class="tiny muted">Клиент попадает в базу автоматически после записи — онлайн или вручную. ${ROLE === "master" && !shareView() ? "Вы видите своих клиентов." : ""}</p>`;
}
function clientRows(list) {
  if (!CL_BOOK) return loading();
  if (!list.length) return `<div class="empty">Никого не нашли.</div>`;
  return `<div class="card" style="padding:0">${list.slice(0, 200).map((c, i) => `<button class="cl-row" data-act="cl-open" data-v="${esc(c.key)}" style="${i ? "" : "border-top:0"}">
      <span class="biglogo" style="width:40px;height:40px;border-radius:20px;font-size:16px">${esc(c.name.charAt(0).toUpperCase())}</span>
      <span class="stack" style="gap:1px;flex:1;min-width:0;text-align:left"><b>${esc(c.name)}</b><span class="tiny muted">${esc(c.phone || "без телефона")}</span>
        ${c.last ? `<span class="tiny muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">посл.: ${esc(shortDate(c.last))} · ${esc(c.lastSvc || "")}</span>` : c.dk && c.dk.last ? `<span class="tiny muted">DIKIDI: ${c.dk.visits} зап. · посл. ${esc(keyRu(c.dk.last))}</span>` : ""}</span>
      <span class="stack" style="gap:1px;align-items:flex-end"><b class="small">${visitsTxt(c.visits)}</b><span class="tiny muted">${rub(c.spent)}</span>${c.next ? `<span class="tiny" style="color:var(--accent)">запись ${esc(shortDate(c.next))}</span>` : ""}</span></button>`).join("")}</div>`;
}
function vClient() {
  if (!CL_BOOK) loadClientBookings();
  const c = clientList().find(x => x.key === S.clKey);
  if (!c) return `${header("", "Клиент", "clients")}${CL_BOOK ? `<div class="empty">Клиент не найден.</div>` : loading()}`;
  const fav = Object.keys(c.artists).sort((a, b) => c.artists[b] - c.artists[a])[0];
  let hist = c.list.slice().sort((a, b) => (b.date + hm(b.start)).localeCompare(a.date + hm(a.start)));
  const msgB = { name: c.name, phone: c.phone }, lb = lastVisitOf(c);
  return `${header("", c.name, "clients")}
  ${c.due ? `<div class="card stack due-card" style="gap:8px;border:2px solid var(--accent)"><b>Пора записаться</b><span class="small muted">Был(а) ${sinceTxt(c.since)} назад, обычно приходит раз в ${sinceTxt(c.cycle)}. Напомните:</span>${remindButtons(c)}</div>` : ""}
  ${lb && (lb.services || []).some(svcById) ? `<button class="btn" data-act="cl-repeat" data-v="${esc(c.key)}">Повторить прошлый визит<span class="tiny" style="display:block;font-weight:600;opacity:.85">${esc((lb.serviceNames || []).join(", "))} · ${esc(artistName(lb.artist))}</span></button>` : ""}
  ${c.wearN ? `<div class="card stack" style="gap:2px"><span class="tiny muted" style="font-weight:700">НОСКА ПОКРЫТИЯ</span><b>В среднем ${c.wearAvg.toFixed(1).replace(".", ",")} нед</b><span class="small muted">${esc(wearTxt(Object.values(c.wear).filter(x => x && x.w).slice(-1)[0]))} (последняя отметка)</span></div>` : ""}
  <div class="stat3"><div class="card"><span class="tiny muted">Визитов</span><b>${c.visits}</b></div><div class="card"><span class="tiny muted">Потрачено</span><b>${rub(c.spent)}</b></div><div class="card"><span class="tiny muted">Отмены</span><b>${c.cancels}</b></div></div>
  ${c.dk ? `<div class="card stack" style="gap:2px"><span class="tiny muted" style="font-weight:700">ИСТОРИЯ ИЗ DIKIDI</span><b>${c.dk.visits} ${plural(c.dk.visits, ["запись", "записи", "записей"])} · потрачено ${rub(c.dk.spent)}</b><span class="small muted">${c.dk.last ? "последняя запись " + esc(keyRu(c.dk.last)) : ""}${c.dk.bday ? (c.dk.last ? " · " : "") + "день рождения " + esc(c.dk.bday) : ""}</span></div>` : ""}
  ${c.last ? `<div class="card stack" style="gap:2px"><span class="tiny muted" style="font-weight:700">ПОСЛЕДНИЙ ВИЗИТ</span><b>${esc(shortDate(c.last))} · ${esc(c.lastSvc || "")}</b><span class="small muted">мастер ${esc(artistName(c.lastArtist))}${c.next ? " · следующая запись " + esc(shortDate(c.next)) : ""}</span></div>` : ""}
  ${acctBlock(c)}
  <div class="card stack">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><b style="font-size:16px;user-select:all">${esc(c.phone || "Телефон не указан")}</b>${fav ? `<span class="tiny muted">обычно к мастеру ${esc(artistName(fav))}</span>` : ""}</div>
    ${c.phone ? `<div class="msgbtns"><a class="btn sm ghost" href="tel:${esc(c.phone.replace(/[^\d+]/g, ""))}">${ICON.phone}Звонок</a>
      <a class="btn sm ghost msg-wa" href="${esc(waLink(c.phone, ""))}" target="_blank" rel="noopener">${ICON.wa}WhatsApp</a>
      <a class="btn sm ghost msg-sms" href="${esc(smsLink(c.phone, ""))}">${ICON.sms}SMS</a>${maxBtn("", "", c.phone)}</div>` : ""}
  </div>
  ${notesBlock(c.key, c.name, c.phone, true)}
  <details class="card stack"><summary class="small" style="font-weight:700;cursor:pointer">Изменить имя и телефон</summary>
    ${(() => { const parts = c.name.trim().split(/\s+/), fn = parts.shift() || "", sn = parts.join(" ");
      return `<div class="grid2">${fld("clName", "Имя", S.clName != null ? S.clName : fn, 'maxlength="30" autocomplete="off"')}${fld("clSurname", "Фамилия", S.clSurname != null ? S.clSurname : sn, 'maxlength="30" autocomplete="off"')}</div>`; })()}
    ${fld("clPhone", "Телефон", S.clPhone != null ? S.clPhone : c.phone, 'type="tel" inputmode="tel" maxlength="25" autocomplete="off"')}
    <button class="btn sm ghost" data-act="cl-save">Сохранить</button></details>
  <h2 class="h2">История записей</h2>
  ${histTabs(hist)}
  ${(hist = histFilter(hist)).length ? `<div class="card" style="padding:0">${hist.map((b, i) => { const fut = b.status !== "cancelled" && (b.date > todayKey() || (b.date === todayKey() && b.start + b.dur > nowMin()));
    return `<div class="cl-hist" style="${i ? "" : "border-top:0"}"><span class="stack" style="align-items:center;width:46px"><b>${new Date(b.date + "T12:00").getDate()}</b><span class="tiny muted">${MONG[new Date(b.date + "T12:00").getMonth()].slice(0, 3)}</span></span>
      <span class="stack" style="gap:1px;flex:1;min-width:0"><b class="small">${esc((b.serviceNames || []).join(", "))}</b><span class="tiny" style="color:${b.status === "cancelled" ? "var(--bad)" : fut ? "var(--accent)" : "var(--muted)"}">${b.status === "cancelled" ? cancelTxt(b) : (fut ? "Запланирован · " : "") + hm(b.start) + " · " + esc(artistName(b.artist))}</span>${histNotes(b)}
        ${b.status !== "cancelled" && !fut ? (c.wear[b.id] ? `<button class="linkbtn tiny" style="padding:0;text-align:left;color:var(--ok)" data-act="wear-open" data-v="${esc(b.id)}">✓ ${esc(wearTxt(c.wear[b.id]))}</button>` : `<button class="linkbtn tiny" style="padding:0;text-align:left" data-act="wear-open" data-v="${esc(b.id)}">+ Как носилось?</button>`) : ""}</span>
      <b class="small">${rub(b.total)}</b></div>${S.wearEd && S.wearEd.id === b.id ? wearEditor(c, b) : ""}`; }).join("")}</div>` : `<div class="empty">Визитов пока нет.</div>`}
  <button class="btn" data-act="cl-book" data-v="${esc(c.key)}">Записать ${c.visits ? "снова" : "клиента"}</button>`;
}
/* ---------- customer's own account (found by phone number) ---------- */
const CL_ACCT = {};   // phone digits → "load" | null | [accounts]
function acctBlock(c) {
  const n = phoneN(c.phone); if (n.length < 7) return "";
  if (!(n in CL_ACCT)) {
    CL_ACCT[n] = "load";
    getDocs(query(SC("accounts"), where("phoneN", "==", n))).then(q => { CL_ACCT[n] = q.docs.map(d => Object.assign({ uid: d.id }, d.data())).sort((a, b) => (b.created || 0) - (a.created || 0)); renderSoon(true); })
      .catch(() => { CL_ACCT[n] = null; });
    return "";
  }
  const l = CL_ACCT[n]; if (!Array.isArray(l) || !l.length) return "";
  const a = l[0], seen = c.list.filter(b => b.cuid === a.uid).length, add = c.list.filter(b => b.cuid !== a.uid).length;
  const zap = k => plural(k, ["запись", "записи", "записей"]);
  return `<div class="card stack acct-card" style="gap:8px">
    <div style="display:flex;gap:8px;align-items:center"><span class="acct-ok">${ICON.check}</span><b style="min-width:0;overflow:hidden;text-overflow:ellipsis">Есть аккаунт: ${esc(a.email || "")}</b></div>
    <span class="small muted">${add ? `Клиент видит у себя ${seen} ${zap(seen)} из ${c.list.length}. ${add} ${zap(add)} ${add === 1 ? "внесена" : "внесены"} без аккаунта — добавьте в историю клиента.` : "Клиент видит у себя все свои записи."}${l.length > 1 ? ` С этим номером ещё ${l.length - 1} ${plural(l.length - 1, ["аккаунт", "аккаунта", "аккаунтов"])} — проверьте email.` : ""}</span>
    ${add ? `<button class="btn sm" data-act="cl-link" data-v="${esc(c.key)}">Добавить ${add} ${zap(add)} в аккаунт клиента</button>` : ""}
  </div>`;
}
async function clLink(key) {
  const c = clientList().find(x => x.key === key); if (!c) return;
  const l = CL_ACCT[phoneN(c.phone)]; if (!Array.isArray(l) || !l.length) return;
  const uid = l[0].uid, todo = c.list.filter(b => b.cuid !== uid && b.id);
  try {
    for (let i = 0; i < todo.length; i += 400) {
      const bt = writeBatch(db); todo.slice(i, i + 400).forEach(b => bt.update(SD("bookings", b.id), { cuid: uid })); await bt.commit();
    }
    todo.forEach(b => { b.cuid = uid; }); toast("Записи добавлены в аккаунт клиента");
  } catch (e) { toast(errText(e)); }
  render(true);
}
/* ---------- customer history: filters + who did what ---------- */
const isFutB = b => b.status !== "cancelled" && (b.date > todayKey() || (b.date === todayKey() && b.start + b.dur > nowMin()));
function histTabs(all) {
  const n = { all: all.length, done: all.filter(b => b.status !== "cancelled" && !isFutB(b)).length, cancel: all.filter(b => b.status === "cancelled").length, fut: all.filter(isFutB).length };
  if (!S.clHf) S.clHf = "all";
  const t = (v, l) => `<button data-act="cl-hf" data-v="${v}" aria-pressed="${S.clHf === v}">${l} ${n[v]}</button>`;
  return all.length ? `<div class="seg" role="group" aria-label="Показать">${t("all", "Все")}${t("done", "Визиты")}${t("cancel", "Отмены")}${t("fut", "Будущие")}</div>` : "";
}
function histFilter(all) {
  const f = S.clHf || "all";
  return f === "done" ? all.filter(b => b.status !== "cancelled" && !isFutB(b)) : f === "cancel" ? all.filter(b => b.status === "cancelled") : f === "fut" ? all.filter(isFutB) : all;
}
const dtShort = t => { const d = new Date(t); return d.getDate() + " " + MONG[d.getMonth()].slice(0, 3) + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
function cancelTxt(b) {
  const c = parseLog(b).filter(x => x.what === "cancel").pop();
  if (!c) return "Отменена" + (b.updated ? " · " + dtShort(b.updated) : "");
  return (c.who === "клиент" ? "Отменено клиентом" : "Отменено: " + esc(c.who)) + " · " + dtShort(c.t);
}
function histNotes(b) {
  const L = parseLog(b), out = [];
  const nw = L.find(x => x.what === "new");
  if (nw) out.push(nw.detail.indexOf("онлайн") === 0 ? "Онлайн-запись" + (nw.detail.indexOf("перенос") > 0 ? " (перенос)" : "") + " · " + dtShort(nw.t) : "Записал(а) " + esc(nw.who) + " · " + dtShort(nw.t));
  else if (b.created) out.push((b.consent ? "Онлайн-запись" : "Создана") + " · " + dtShort(b.created));
  L.forEach(x => {
    if (x.what === "move") out.push("Перенесено: " + esc(x.detail) + " · " + esc(x.who));
    else if (x.what === "edit") out.push("Изменено: " + esc(x.detail) + " · " + esc(x.who));
    else if (x.what === "master") out.push("Мастер: " + esc(x.detail) + " · " + esc(x.who));
    else if (x.what === "confirm") out.push("Подтвердил(а) " + esc(x.who) + " · " + dtShort(x.t));
    else if (x.what === "cancel" && x.detail) out.push(esc(x.detail));
  });
  return out.length ? `<span class="hist-log">${out.map(x => `<span>${x}</span>`).join("")}</span>` : "";
}
function vClientNew() {
  const N = S.cn || (S.cn = { name: "", surname: "", phone: "", note: "" });
  return `${header("", "Новый клиент", "clients")}
  <div class="card stack">
    ${fld("cnName", "Имя *", N.name, 'maxlength="30" autocomplete="off"')}
    ${fld("cnSurname", "Фамилия (необязательно)", N.surname, 'maxlength="30" autocomplete="off"')}
    ${fld("cnPhone", "Телефон", N.phone, 'type="tel" inputmode="tel" maxlength="25" autocomplete="off" placeholder="+7 900 000-00-00"')}
    <label class="field" for="cnNote">Заметка (необязательно)<textarea id="cnNote" rows="3" maxlength="1000">${esc(N.note)}</textarea></label>
  </div>
  ${S.cnErr ? `<div class="err-box" role="alert">${esc(S.cnErr)}</div>` : ""}
  <button class="btn" data-act="cn-save" ${S.saving ? "disabled" : ""}>Сохранить клиента</button>`;
}
async function saveClientCard(key, data) {
  const id = key.slice(0, 60);
  await setDoc(SD("clients", id), Object.assign({ name: "", phone: "", note: "", updated: Date.now() }, CLIENT_DOCS[id] || {}, data, { updated: Date.now() }));
}
/* ================= import of clients from DIKIDI («Клиенты → Список клиентов → Excel / CSV») ================= */
function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((ok, bad) => { const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
    s.onload = () => window.XLSX ? ok(window.XLSX) : bad(new Error("x")); s.onerror = () => bad(new Error("Не удалось открыть Excel. Проверьте интернет и попробуйте снова.")); document.head.appendChild(s); });
}
const ruDateKey = v => { const m = String(v || "").match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/); return m ? m[3] + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0") : ""; };
const keyRu = k => k ? k.slice(8, 10) + "." + k.slice(5, 7) + "." + k.slice(0, 4) : "";
function normPhone(p) { let d = String(p || "").replace(/\D/g, ""); if (d.length === 11 && d[0] === "8") d = "7" + d.slice(1); if (d.length === 10) d = "7" + d; return d.length >= 7 ? ("+" + d).slice(0, 25) : ""; }
async function readDikidi(file) {
  const X = await loadXlsx();
  const wb = X.read(await file.arrayBuffer(), { type: "array", raw: false });
  if (wb.SheetNames.some(n => /^\d{1,2}\.\d{1,2}\.\d{4}$/.test(n.trim()))) return { kind: "book", list: readDikidiJournal(X, wb) };
  return { kind: "cl", list: readDikidiClients(X, wb) };
}
const normTxt = t => String(t || "").toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
// DIKIDI «Записи → Экспорт»: one sheet per day, first row = masters, cells = "10:00 - 12:00    (2000 RUB)\nИмя\n7900…\nУслуги\nКомментарий"
function readDikidiJournal(X, wb) {
  const out = [];
  wb.SheetNames.forEach(sn => {
    const date = ruDateKey(sn); if (!date) return;
    const rows = X.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: false, defval: "" }); if (!rows.length) return;
    const H = rows[0].map(c => String(c).trim());
    rows.slice(1).forEach(r => r.forEach((cell, i) => {
      if (!i || !String(cell).trim() || !H[i]) return;
      const L = String(cell).split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      const m = (L[0] || "").match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})(?:.*?\((\d[\d\s]*)[^)]*\))?/); if (!m) return;
      const start = +m[1] * 60 + +m[2], end = +m[3] * 60 + +m[4], dur = end - start; if (dur <= 0 || dur > 600) return;
      const rest = L.slice(1), base = { date, start, dur, master: H[i] };
      if (m[5] == null && !rest.some(x => /^\+?\d[\d\s()-]{8,}$/.test(x))) { out.push(Object.assign(base, { brk: true, label: rest.join(" ").slice(0, 40) || "Личное время" })); return; }
      const name = (rest.shift() || "Клиент").slice(0, 60);
      const phone = rest.length && /^\+?\d[\d\s()-]{6,}$/.test(rest[0]) ? normPhone(rest.shift()) : "";
      out.push(Object.assign(base, { name, phone, svcText: rest.shift() || "", note: rest.join(" ").slice(0, 250), total: m[5] != null ? Number(m[5].replace(/\s/g, "")) : 0 }));
    }));
  });
  return out.sort((a, b) => (a.date + hm(a.start)).localeCompare(b.date + hm(b.start)));
}
// "Маникюр с укреплением гель, Педикюр с покрытием, без обработки стопы" -> our services (names may contain commas)
function matchSvcs(text) {
  const parts = String(text || "").split(/,\s*/).filter(Boolean), byName = {};
  (SET ? SET.services : []).forEach(sv => { byName[normTxt(sv.name)] = sv; });
  const ids = [], names = []; let i = 0;
  while (i < parts.length) {
    let hit = 0;
    for (let j = parts.length; j > i; j--) { const sv = byName[normTxt(parts.slice(i, j).join(", "))]; if (sv) { ids.push(sv.id); names.push(sv.name); hit = j; break; } }
    if (hit) i = hit; else { names.push(parts[i]); i++; }
  }
  return { ids, names: names.length ? names.slice(0, 20) : ["Запись из DIKIDI"] };
}
function dkMasterGuess(name) {
  const n = normTxt(name).split(" ")[0];
  const a = (SET ? SET.artists : []).find(x => normTxt(bareName(x.name)).split(" ")[0] === n) || (SET ? SET.artists : []).find(x => normTxt(x.name).includes(n));
  return a ? a.id : "";
}
// what will happen to each row of the bookings file (recomputed on every render: the journal may change meanwhile)
function planBookings(I) {
  const taken = [], today = todayKey(), now = nowMin();
  return I.list.map(r => {
    const artist = I.map[r.master] || "";
    let why = "";
    if (!artist) why = "мастер не выбран";
    else if (r.date < today || (r.date === today && r.start + r.dur <= now)) why = "уже прошла";
    else if (!artistFree(artist, r.date, r.start, r.dur) || taken.some(t => t.artist === artist && t.date === r.date && r.start < t.start + t.dur && t.start < r.start + r.dur)) why = "время уже занято";
    if (!why) taken.push({ artist, date: r.date, start: r.start, dur: r.dur });
    return Object.assign({}, r, { artist, why });
  });
}
function readDikidiClients(X, wb) {
  const rows = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: "" });
  const hi = rows.findIndex(r => r.some(c => /^имя/i.test(String(c).trim())) && r.some(c => /телефон|мобильн/i.test(String(c))));
  if (hi < 0) throw new Error("В файле нет колонок «Имя» и «Мобильный номер». Нужен файл из DIKIDI: Клиенты → Список клиентов → Excel.");
  const H = rows[hi].map(c => String(c).trim().toLowerCase()), col = re => H.findIndex(h => re.test(h));
  const cN = col(/^имя/), cS = col(/^фамилия/), cP = col(/мобильн|телефон/), cC = col(/коммент/), cSp = col(/^потрачено/),
    cV = col(/количество (записей|визитов)/), cL = col(/последний визит/), cB = col(/день рождения/), cBl = col(/(черном|чёрном) списке/);
  const g = (r, i) => i < 0 ? "" : String(r[i] == null ? "" : r[i]).trim(), num = v => { const n = Number(String(v).replace(/\s/g, "").replace(",", ".")); return isFinite(n) ? n : 0; };
  const out = {};
  rows.slice(hi + 1).forEach(r => {
    const name = fullName(g(r, cN), g(r, cS)), phone = normPhone(g(r, cP));
    if (!name && !phone) return;
    const black = /^да$/i.test(g(r, cBl)), com = g(r, cC);
    const note = ((black ? "⚠ В чёрном списке (DIKIDI). " : "") + com).slice(0, 1000);
    const key = clientKey(name || phone, phone);
    const dk = { visits: Math.round(num(g(r, cV))), spent: Math.round(num(g(r, cSp))), last: ruDateKey(g(r, cL)), bday: g(r, cB).slice(0, 20) };
    if (!out[key]) out[key] = { key, name: name || "Клиент", phone, note, dk };
  });
  return Object.values(out);
}
function vClientImport() {
  const I = S.imp || {};
  const top = `${header("", "Импорт из DIKIDI", "clients")}`;
  if (I.busy) return top + `<div class="card stack"><b>${esc(I.busy)}</b>${loading()}</div>`;
  if (I.done) return top + (I.done.book ? `<div class="card stack" role="status"><b style="font-size:17px">Готово ✓</b><span>Перенесено записей: <b>${I.done.book}</b></span>${I.done.brk ? `<span>Перерывов мастеров: <b>${I.done.brk}</b></span>` : ""}${I.done.skip ? `<span class="muted">Пропущено: ${I.done.skip}</span>` : ""}</div>
    <button class="btn" data-act="go" data-v="journal">Открыть журнал</button><button class="btn ghost" data-act="imp-pick">Загрузить ещё файл</button>`
    : `<div class="card stack" role="status"><b style="font-size:17px">Готово ✓</b><span>Добавлено новых клиентов: <b>${I.done.fresh}</b></span><span>Обновлено (уже были в базе): <b>${I.done.exist}</b></span></div>
    <button class="btn" data-act="go" data-v="clients">К списку клиентов</button><button class="btn ghost" data-act="imp-pick">Загрузить ещё файл</button>`);
  if (!I.list) return top + `<div class="card stack"><b>1. Клиенты</b>
    <span class="small">В DIKIDI: <b>Клиенты → Список клиентов → ⋮ → Excel</b> (может только «Создатель» салона).</span>
    <span class="tiny muted">Имя, фамилия, телефон, комментарий, число записей, сумма, последний визит, день рождения. Повторы по телефону не дублируются.</span></div>
    <div class="card stack"><b>2. Записи</b>
    <span class="small">В DIKIDI: <b>Записи → Экспорт</b>, период с сегодняшнего дня (до 31 дня). Если записи есть дальше — второй файл на следующий месяц.</span>
    <span class="tiny muted">Записи попадут в журнал к своим мастерам. Прошедшие и пересекающиеся с уже существующими пропускаются, поэтому файл можно загрузить повторно без дублей.</span></div>
    ${I.err ? `<div class="err-box" role="alert">${esc(I.err)}</div>` : ""}
    <button class="btn" data-act="imp-pick">Выбрать файл (Excel или CSV)</button>`;
  if (I.kind === "book") return top + vBookImport(I);
  const fresh = I.list.filter(r => !CLIENT_DOCS[r.key]).length, exist = I.list.length - fresh;
  return top + `<div class="stat3"><div class="card"><span class="tiny muted">В файле</span><b>${I.list.length}</b></div><div class="card"><span class="tiny muted">Новые</span><b>${fresh}</b></div><div class="card"><span class="tiny muted">Уже в базе</span><b>${exist}</b></div></div>
  <div class="card" style="padding:0">${I.list.slice(0, 8).map((r, i) => `<div class="cl-hist" style="${i ? "" : "border-top:0"}"><span class="stack" style="gap:1px;flex:1;min-width:0"><b class="small">${esc(r.name)}</b><span class="tiny muted">${esc(r.phone || "без телефона")}${r.dk.last ? " · посл. " + esc(keyRu(r.dk.last)) : ""}</span></span><span class="tiny muted">${r.dk.visits} зап.</span></div>`).join("")}
  ${I.list.length > 8 ? `<div class="cl-hist tiny muted">…и ещё ${I.list.length - 8}</div>` : ""}</div>
  <p class="tiny muted">У клиентов, которые уже есть в базе, сохранятся ваши имя, телефон и заметка — добавится только история из DIKIDI.</p>
  <button class="btn" data-act="imp-save">Загрузить ${I.list.length} ${plural(I.list.length, ["клиента", "клиента", "клиентов"])}</button>
  <button class="btn ghost" data-act="imp-pick">Выбрать другой файл</button>`;
}
function vBookImport(I) {
  const plan = planBookings(I), ok = plan.filter(r => !r.why), skip = plan.filter(r => r.why);
  const okB = ok.filter(r => !r.brk), okBr = ok.filter(r => r.brk);
  const masters = [...new Set(I.list.map(r => r.master))];
  const row = (r, i) => `<div class="cl-hist" style="${i ? "" : "border-top:0"}"><span class="stack" style="align-items:center;width:46px"><b>${+r.date.slice(8)}</b><span class="tiny muted">${MONG[+r.date.slice(5, 7) - 1].slice(0, 3)}</span></span>
    <span class="stack" style="gap:1px;flex:1;min-width:0"><b class="small">${r.brk ? "Перерыв · " + esc(r.label) : esc(r.name)}</b><span class="tiny muted">${hm(r.start)}–${hm(r.start + r.dur)} · ${esc(r.master)}${r.brk ? "" : " · " + esc(matchSvcs(r.svcText).names.join(", "))}</span>${r.why ? `<span class="tiny" style="color:var(--bad)">${esc(r.why)}</span>` : ""}</span>
    ${r.brk ? "" : `<b class="small">${rub(r.total)}</b>`}</div>`;
  return `<div class="stat3"><div class="card"><span class="tiny muted">В файле</span><b>${I.list.length}</b></div><div class="card"><span class="tiny muted">Перенесём</span><b>${ok.length}</b></div><div class="card"><span class="tiny muted">Пропустим</span><b>${skip.length}</b></div></div>
  <div class="card stack"><b>Мастера</b><span class="tiny muted">Кто есть кто: мастер в DIKIDI → мастер здесь</span>
    ${masters.map((m, k) => `<label class="field" for="impM${k}">${esc(m)}<select id="impM${k}" data-imp-master="${esc(m)}"><option value="">— не переносить —</option>${SET.artists.map(a => `<option value="${esc(a.id)}" ${I.map[m] === a.id ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>`).join("")}</div>
  ${ok.length ? `<h2 class="h2">Будут перенесены</h2><div class="card" style="padding:0">${ok.slice(0, 12).map(row).join("")}${ok.length > 12 ? `<div class="cl-hist tiny muted">…и ещё ${ok.length - 12}</div>` : ""}</div>` : ""}
  ${skip.length ? `<h2 class="h2">Пропустим</h2><div class="card" style="padding:0">${skip.slice(0, 20).map(row).join("")}${skip.length > 20 ? `<div class="cl-hist tiny muted">…и ещё ${skip.length - 20}</div>` : ""}</div>` : ""}
  <p class="tiny muted">Клиентам ничего не отправляется. Клиенты из записей сами появятся в базе клиентов.</p>
  ${ok.length ? `<button class="btn" data-act="imp-save">Перенести ${okB.length} ${plural(okB.length, ["запись", "записи", "записей"])}${okBr.length ? " и " + okBr.length + " " + plural(okBr.length, ["перерыв", "перерыва", "перерывов"]) : ""}</button>` : ""}
  <button class="btn ghost" data-act="imp-pick">Выбрать другой файл</button>`;
}
async function saveBookImport() {
  const plan = planBookings(S.imp).filter(r => !r.why), skip = S.imp.list.length - plan.length; let nb = 0, nr = 0;
  for (let i = 0; i < plan.length; i += 200) {
    S.imp.busy = `Переносим… ${Math.min(i + 200, plan.length)} из ${plan.length}`; render(true);
    const batch = writeBatch(db), now = Date.now();
    for (const r of plan.slice(i, i + 200)) {
      const id = doc(SC("bookings")).id;
      if (r.brk) { nr++; batch.set(SD("busy", id), { date: r.date, start: r.start, dur: r.dur, artist: r.artist, brk: true, label: r.label }); continue; }
      const cell = await busyCell(id);
      const sv = matchSvcs(r.svcText), chair = sv.ids.some(x => (svcById(x) || {}).cat === PEDI_CAT) || /педикюр/i.test(r.svcText);
      batch.set(SD("bookings", id), { date: r.date, start: r.start, dur: r.dur, artist: r.artist, anyArtist: false, services: sv.ids, serviceNames: sv.names,
        total: Math.round(r.total || 0), name: r.name, phone: r.phone, note: r.note, status: "confirmed", created: now, updated: now, ...(chair ? { chair: true } : {}), bz: cell.H });
      batch.set(SD("busy", cell.H), { date: r.date, start: r.start, dur: r.dur, artist: r.artist, ...(chair ? { chair: true } : {}), k: cell.k });
      nb++;
    }
    await batch.commit();
  }
  S.imp = { done: { book: nb, brk: nr, skip } }; CL_BOOK = null;
}
/* ================= «Скачать копию»: the whole salon as one Excel file ================= */
const ST_RU = { confirmed: "Подтверждена", pending: "Ожидает", cancelled: "Отменена" };
async function exportExcel() {
  const X = await loadXlsx();
  const [bq, uq] = await Promise.all([getDocs(SC("bookings")), getDocs(SC("busy"))]);
  const books = bq.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => (a.date + hm(a.start)).localeCompare(b.date + hm(b.start)));
  CL_BOOK = books;
  const rows1 = books.map(b => ({ "Дата": keyRu(b.date), "Начало": hm(b.start), "Конец": hm(b.start + b.dur), "Мастер": artistName(b.artist), "Клиент": b.name || "", "Телефон": b.phone || "",
    "Услуги": (b.serviceNames || []).join(", "), "Сумма, ₽": Number(b.total || 0), "Статус": ST_RU[b.status] || b.status || "", "Комментарий": b.note || "",
    "Создана": b.created ? new Date(b.created).toLocaleString("ru-RU") : "", "Номер записи": b.id }));
  const rows2 = clientList().map(c => ({ "Имя": c.name, "Телефон": c.phone || "", "Визитов": c.visits, "Потрачено, ₽": c.spent, "Отмены": c.cancels, "Последний визит": keyRu(c.last), "Следующая запись": keyRu(c.next),
    "Заметка": c.note || "", "DIKIDI: записей": c.dk ? c.dk.visits : "", "DIKIDI: потрачено, ₽": c.dk ? c.dk.spent : "", "День рождения": c.dk ? c.dk.bday || "" : "" }));
  const rows3 = uq.docs.map(d => d.data()).filter(x => x.brk).sort((a, b) => (a.date + hm(a.start)).localeCompare(b.date + hm(b.start)))
    .map(x => ({ "Дата": keyRu(x.date), "С": hm(x.start), "До": hm(Math.min(x.start + x.dur, 1440)), "Мастер": artistName(x.artist), "Подпись": x.label || "" }));
  const wb = X.utils.book_new(), add = (rows, name, w) => { const ws = X.utils.json_to_sheet(rows.length ? rows : [{ "": "Пусто" }]); ws["!cols"] = w.map(n => ({ wch: n })); X.utils.book_append_sheet(wb, ws, name); };
  add(rows1, "Записи", [11, 7, 7, 14, 24, 15, 40, 9, 13, 30, 18, 22]);
  add(rows2, "Клиенты", [26, 15, 8, 12, 8, 14, 15, 40, 10, 12, 12]);
  add(rows3, "Перерывы", [11, 7, 7, 14, 30]);
  const name = ((SET && SET.name) || "Салон").replace(/[\\/:*?"<>|]+/g, " ").trim() + " — копия " + keyRu(todayKey()) + ".xlsx";
  X.writeFile(wb, name);
  return books.length;
}
async function saveImport() {
  const list = S.imp.list; let fresh = 0, exist = 0;
  for (let i = 0; i < list.length; i += 400) {
    S.imp.busy = `Загружаем… ${Math.min(i + 400, list.length)} из ${list.length}`; render(true);
    const batch = writeBatch(db);
    list.slice(i, i + 400).forEach(r => { const id = r.key.slice(0, 60), old = CLIENT_DOCS[id];
      if (old) exist++; else fresh++;
      batch.set(SD("clients", id), Object.assign({ created: Date.now() }, old || {}, { name: (old && old.name) || r.name, phone: (old && old.phone) || r.phone, note: (old && old.note) || r.note, dk: r.dk, updated: Date.now() })); });
    await batch.commit();
  }
  S.imp = { done: { fresh, exist } };
}
let filePicker = null, fileTarget = null;
function pickFile(accept, onFile) {
  fileTarget = onFile;
  if (!filePicker) {
    filePicker = document.createElement("input"); filePicker.type = "file"; filePicker.id = "impFile";
    filePicker.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0"; document.body.appendChild(filePicker);
    filePicker.addEventListener("change", () => { const f = filePicker.files && filePicker.files[0]; if (f && fileTarget) fileTarget(f); filePicker.value = ""; });
  }
  filePicker.accept = accept; filePicker.click();
}
// suggestions under the name / phone fields of «Записать клиента»
function mbSuggest() {
  const M = S.mb; if (!M || M.clientKey) return "";
  const q = (M.phone || "").replace(/\D/g, "").length >= 3 ? M.phone : M.name;
  const list = matchClients(q, 5);
  if (!list.length) return "";
  return `<div class="sugg"><span class="tiny muted" style="padding:8px 12px 0;display:block;font-weight:600">Из базы клиентов:</span>${list.map(c => `<button class="sugg-row" data-act="mb-pick" data-v="${esc(c.key)}"><span class="stack" style="gap:1px;text-align:left"><b class="small">${esc(c.name)}</b><span class="tiny muted">${esc(c.phone || "без телефона")} · ${visitsTxt(c.visits)}</span></span><b class="small" style="color:var(--accent)">Выбрать</b></button>`).join("")}</div>`;
}
function refreshMbSuggest() { const e = document.getElementById("mbSugg"); if (e) e.innerHTML = mbSuggest(); }

/* ================= administrators (only the main owner manages them) ================= */
function vAdmins() {
  const A = S.adm || (S.adm = { email: "", scope: "salon" });
  const here = SALON_KEY, hereName = SET ? SET.name : "этот салон";
  const scopeTxt = a => a.scope === "all" ? "все салоны и оплаты" : "салон «" + (a.salonName || a.salon) + "»";
  const rows = ADMINS.map(a => `<div class="cl-row" style="cursor:default"><span class="biglogo" style="width:40px;height:40px;border-radius:20px;font-size:16px;background:#E9E3F1;color:#4B2F66">${esc((a.email || "?").charAt(0).toUpperCase())}</span>
      <span class="stack" style="gap:1px;flex:1;min-width:0"><b class="small" style="word-break:break-all">${esc(a.email)}</b><span class="tiny muted">Администратор · ${esc(scopeTxt(a))}</span></span>
      ${S.armed === "adm:" + a.id ? `<button class="btn sm solid-danger" data-act="adm-del" data-v="${esc(a.id)}">Убрать</button>` : `<button class="icon-btn" data-act="adm-arm" data-v="${esc(a.id)}" aria-label="Убрать администратора ${esc(a.email)}" style="color:var(--bad)">${ICON.trash}</button>`}</div>`).join("");
  return `${header("", "Администраторы", "settings")}
  <p class="small muted" style="margin-top:-8px">Администратор может то же, что и владелец: все записи, клиенты, отчёт, настройки, мастера.</p>
  <div class="card" style="padding:0">
    <div class="cl-row" style="cursor:default;border-top:0"><span class="biglogo" style="width:40px;height:40px;border-radius:20px;font-size:16px">${esc((USER.email || "?").charAt(0).toUpperCase())}</span>
      <span class="stack" style="gap:1px;flex:1;min-width:0"><b class="small" style="word-break:break-all">${esc(USER.email || "")}</b><span class="tiny muted">Вы</span></span><span class="pill p-free">Владелец</span></div>
    ${rows}</div>
  <div class="card stack"><b>Добавить администратора</b>
    ${fld("admEmail", "Email", A.email, 'type="email" inputmode="email" maxlength="80" autocomplete="off" placeholder="email@mail.ru"')}
    <div class="seg" role="group" aria-label="Права"><button data-act="adm-scope" data-v="salon" aria-pressed="${A.scope === "salon"}">Этот салон</button><button data-act="adm-scope" data-v="all" aria-pressed="${A.scope === "all"}">Все салоны и оплаты</button></div>
    <span class="tiny muted">${A.scope === "salon" ? "Записи, клиенты, отчёт и настройки «" + esc(hereName) + "»." : "Как у вас: ещё «Мои салоны», добавление салонов, подтверждение оплат, цена подписки."}</span>
    ${S.admErr ? `<div class="err-box" role="alert">${esc(S.admErr)}</div>` : ""}
    <button class="btn" data-act="adm-add" ${S.saving ? "disabled" : ""}>Дать права администратора</button></div>
  <p class="tiny muted">Администратор открывает ссылку кабинета${here !== "main" ? " этого салона" : ""}: <b style="user-select:all;word-break:break-all">${esc(SID ? salonUrl(SID, true) : location.origin + location.pathname + "#owner")}</b> → «Регистрация» с этим email и подтверждает почту. Добавлять и убирать администраторов можете только вы.</p>`;
}
async function addAdmin() {
  const A = S.adm, em = (A.email || "").trim().toLowerCase(); S.admErr = "";
  if (!/^[^@\s|]+@[^@\s|]+\.[^@\s|]+$/.test(em)) { S.admErr = "Проверьте email"; render(true); return; }
  const id = em + "|" + (A.scope === "all" ? "*" : SALON_KEY);
  S.saving = true; render(true);
  try { await setDoc(doc(db, "admins", id), { email: em, scope: A.scope, salon: A.scope === "all" ? "*" : SALON_KEY, salonName: A.scope === "all" ? "" : (SET ? SET.name : ""), added: Date.now() });
    toast("Права выданы: " + em); S.adm = null; }
  catch (err) { S.admErr = errText(err); }
  S.saving = false; render(true);
}

/* ================= notifications: push (app closed) + chime (app open) ================= */
const PUSH_URL = "https://nailbook-push.gienkidzas.workers.dev";
const VAPID_PUBLIC = "BLWFGbpnQc4v8oqU6RKmRtGnij9GSw62RHgJKYH6yMMHJECykAyPYM7IWxydXAMAnvnasGh7tU-eGFNAsdsQvoc";
const SALON_KEY = SID || "main";
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const notifPrefs = () => { const p = Object.assign({ nb: true, cn: true, am: true, snd: true, mine: !DUAL_REAL }, lsGet("nb-notif-prefs", {})); p.mine = !!DUAL_ART && !!p.mine; return p; };
let pushSub = null, pushReady = false;
let BACKUP_AT = 0;
function pushPost(path, body) {
  return fetch(PUSH_URL + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ salon: SALON_KEY }, body)), keepalive: true })
    .then(r => r.json().catch(() => ({ net: r.status >= 500 }))).catch(() => ({ net: true }));
}
function b64uToBytes(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
async function getPushSub(create) {
  if (!pushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub && create) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(VAPID_PUBLIC) });
    return sub ? JSON.parse(JSON.stringify(sub)) : null;
  } catch (e) { return null; }
}
// staff: register this phone (with the sign-in token, so only real staff get booking details)
async function staffPushOn(ask) {
  if (!pushSupported() || !USER) return false;
  if (ask && Notification.permission !== "granted") { const p = await Notification.requestPermission(); if (p !== "granted") { toast("Уведомления запрещены в настройках телефона"); render(true); return false; } }
  if (Notification.permission !== "granted") return false;
  const sub = await getPushSub(true); if (!sub) { toast("Не удалось включить уведомления на этом телефоне"); return false; }
  const token = await USER.getIdToken().catch(() => "");
  let r = await pushPost("/sub/staff", { token, sub, prefs: notifPrefs() });
  if (r.net) { await new Promise(ok => setTimeout(ok, 2500)); r = await pushPost("/sub/staff", { token, sub, prefs: notifPrefs() }); }
  pushSub = sub;
  // no connection (weak internet / VPN off): keep it switched on, this phone re-registers quietly next time the app opens
  if (r.net) { pushReady = true; lsSet(lsk("nb-push-on"), true); lsSet(lsk("nb-push-retry"), true); render(true); return true; }
  pushReady = !!r.ok; lsSet(lsk("nb-push-on"), pushReady); lsSet(lsk("nb-push-retry"), false); render(true);
  return pushReady;
}
async function staffPushOff() {
  const sub = pushSub || await getPushSub(false);
  if (sub) await pushPost("/sub/staff/off", { endpoint: sub.endpoint });
  pushReady = false; lsSet(lsk("nb-push-on"), false); render(true);
}
// owner / admin: each time the app opens the server keeps a full copy of the salon (at most every 3 hours, one copy per day for 30 days)
async function serverBackup() {
  if (!USER || typeof USER.getIdToken !== "function") return;
  const token = await USER.getIdToken().catch(() => ""); if (!token) return;
  const r = await pushPost("/backup", { token });
  if (r && r.at) { BACKUP_AT = r.at; renderSoon(true); }
}
// staff: quietly refresh on each start (the phone may renew its subscription)
async function staffPushRefresh() {
  if (!pushSupported() || Notification.permission !== "granted") return;
  if (!lsGet(lsk("nb-push-on"), false) && !(await getPushSub(false))) return;
  await staffPushOn(false);
}
// client: remind me about this booking
async function clientRemind(id, ask) {
  if (!pushSupported()) return false;
  if (ask && Notification.permission !== "granted") { const p = await Notification.requestPermission(); if (p !== "granted") { lsSet(lsk("nb-remind-no"), true); render(true); return false; } }
  if (Notification.permission !== "granted") return false;
  const sub = await getPushSub(true); if (!sub) return false;
  const r = await pushPost("/sub/client", { id, sub });
  if (r.ok) { const ids = lsGet(lsk("nb-remind"), []); if (!ids.includes(id)) ids.push(id); lsSet(lsk("nb-remind"), ids.slice(-30)); }
  render(true); return !!r.ok;
}
const pushEvent = (id, type, by, extra) => pushPost("/event", Object.assign({ id, type, by }, extra || {}));
// short chime for the open app (phones allow sound only after the first tap)
let audioCtx = null;
document.addEventListener("pointerdown", () => { try { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === "suspended") audioCtx.resume(); } catch (e) {} }, { passive: true });
function chime() {
  if (!notifPrefs().snd || !audioCtx) return;
  try {
    const t = audioCtx.currentTime;
    [[880, 0], [1320, 0.16]].forEach(([f, d]) => { const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "sine"; o.frequency.value = f; g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.25, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.35);
      o.connect(g); g.connect(audioCtx.destination); o.start(t + d); o.stop(t + d + 0.4); });
  } catch (e) {}
  try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch (e) {}
}
function notifCard() {
  if (!pushSupported() || pushReady || lsGet(lsk("nb-push-on"), false) || Notification.permission === "denied") return "";
  if (lsGet("nb-push-later", 0) > Date.now()) return "";
  return `<div class="card stack notif-card"><div class="row" style="gap:12px">${'<div class="notif-ico">' + ICON.bell + '</div>'}
      <div class="stack" style="gap:2px"><b>Не пропускайте записи</b><span class="small muted">Уведомление со звуком, даже когда приложение закрыто</span></div></div>
    <div class="btns"><button class="btn sm ghost" data-act="push-later">Позже</button><button class="btn sm" data-act="push-on">Включить</button></div></div>`;
}
function vNotif() {
  const P = notifPrefs(), sup = pushSupported(), denied = sup && Notification.permission === "denied", on = pushReady || lsGet(lsk("nb-push-on"), false);
  const row = (k, t, sub) => `<button class="sw-row" role="switch" aria-checked="${!!P[k]}" data-act="np" data-v="${k}"><span class="stack" style="gap:2px;text-align:left"><b>${t}</b><span class="tiny muted">${sub}</span></span><span class="sw"><i></i></span></button>`;
  return `${header("", "Уведомления", "settings")}
  ${!sup ? `<div class="note">${ICON.info}<span>${isIOS() ? "На iPhone уведомления работают, когда приложение добавлено на экран «Домой»: Safari → «Поделиться» → «На экран Домой». Затем откройте приложение с экрана и включите здесь." : "Этот браузер не поддерживает уведомления. Откройте приложение в Chrome."}</span></div>`
    : denied ? `<div class="note">${ICON.info}<span>Уведомления запрещены в настройках телефона. Откройте настройки телефона → Приложения → Chrome (или это приложение) → Уведомления → Разрешить.</span></div>`
    : on ? `<div class="card row notif-on">${ICON.check}<b>Включены на этом телефоне</b></div>`
    : `<button class="btn" data-act="push-on">${ICON.bell}Включить уведомления на этом телефоне</button>`}
  <div class="card stack" style="padding:0;gap:0">
    ${row("nb", "Новые записи", ROLE === "master" ? "Клиент записался к вам онлайн" : "Клиент записался онлайн")}
    ${row("cn", "Отмены и переносы", "Клиент отменил запись или перенёс на другой день или время")}
    ${row("am", "Утро: записи на сегодня", "В 8:00 — сколько клиентов сегодня")}
    ${row("snd", "Звук в открытом приложении", "Сигнал и вибрация, когда приложение на экране")}
    ${DUAL_ART ? row("mine", "Только мои записи", "Новые записи, отмены и утро — только ваши клиенты, даже в режиме администратора") : ""}
  </div>
  ${on && sup ? `<button class="btn ghost" data-act="push-test">Проверить — отправить тестовое уведомление</button>
    <button class="linkbtn" style="align-self:center;color:var(--bad)" data-act="push-off">Выключить уведомления на этом телефоне</button>` : ""}
  <p class="tiny muted">Уведомления приходят на каждый телефон, где вы вошли и нажали «Включить». ${ROLE === "master" ? "Вы получаете уведомления только о своих записях." : "Владелец получает уведомления обо всех записях."}</p>`;
}
function remindCard() {
  if (!pushSupported() || lsGet(lsk("nb-remind-no"), false) || Notification.permission === "denied") return "";
  const ids = lsGet(lsk("nb-remind"), []);
  const next = Object.values(MY).filter(b => b && b.status !== "cancelled" && b.date >= todayKey() && !ids.includes(b.id)).sort((a, b) => (a.date + hm(a.start)).localeCompare(b.date + hm(b.start)))[0];
  if (!next) return "";
  if (Notification.permission === "granted") { clientRemind(next.id, false); return ""; }   // already allowed: remind automatically
  return `<div class="card stack notif-card"><div class="row" style="gap:12px"><div class="notif-ico">${ICON.bell}</div>
      <div class="stack" style="gap:2px"><b>Напомнить о записи?</b><span class="small muted">Уведомление накануне визита и если салон изменит запись</span></div></div>
    <div class="btns"><button class="btn sm ghost" data-act="remind-no">Не нужно</button><button class="btn sm" data-act="remind-yes" data-v="${esc(next.id)}">Да, напомнить</button></div></div>`;
}

/* ================= salons & subscription ================= */
const DAY = 864e5, GRACE = 3 * DAY;
const billing = () => Object.assign({ price: 990, trialDays: 7, phone: "", bank: "", recipient: "", qr: "" }, BILL || {});
function addMonths(t, n) { const d = new Date(t); d.setMonth(d.getMonth() + n); return d.getTime(); }
const dmy = t => { const d = new Date(t); return d.getDate() + " " + MONG[d.getMonth()]; };
function subState(m) {
  if (!m) return { active: true, free: true };
  if (m.free) return { active: true, free: true };
  const now = Date.now(), until = m.until || 0;
  return { active: !m.paused && now < until + GRACE, paused: !!m.paused, until, days: Math.ceil((until - now) / DAY), trial: !m.paidOnce,
    grace: now >= until && now < until + GRACE, claim: m.payClaim || null, rejected: !!m.rejected, price: Number(m.price) || Number(billing().price) || 0 };
}
const SUB = () => SID ? subState(META) : { active: true, free: true };
function subPill(m) {
  const x = subState(m);
  if (x.free) return ["Бесплатно", "p-free"];
  if (x.paused) return ["Приостановлен", "p-bad"];
  if (x.claim) return ["Проверить оплату", "p-check"];
  if (!x.active) return ["Закрыт", "p-bad"];
  if (x.grace) return ["Просрочен", "p-bad"];
  if (x.trial) return ["Пробный · " + Math.max(0, x.days) + " дн.", "p-trial"];
  return ["Оплачено до " + dmy(x.until), "p-ok"];
}
const translit = t => String(t || "").toLowerCase().replace(/[а-яё]/g, ch => ({ а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya" })[ch] ?? "")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30);
const fld = (id, label, val, extra) => `<label class="field" for="${id}">${label}<input id="${id}" value="${esc(val == null ? "" : val)}" ${extra || ""}></label>`;

/* clients: salon link that doesn't exist, or a salon whose subscription is closed */
function vSalonMissing() {
  return `<div class="note">${ICON.info}<span>Салон по этой ссылке не найден. Проверьте ссылку у салона.</span></div>`;
}
function vClientPaused() {
  return `<h1 class="h1">${esc(SET ? SET.name : "Салон")}</h1>
  <div class="note">${ICON.info}<span>Онлайн-запись временно недоступна. Пожалуйста, свяжитесь с салоном напрямую.</span></div>
  ${SET && SET.phone ? `<a class="btn" href="tel:${esc(SET.phone.replace(/[^+\d]/g, ""))}">${ICON.phone || ""}Позвонить в салон</a>` : ""}
  <button class="btn ghost" data-act="go" data-v="bookings">Мои записи</button>`;
}

/* salon owner: subscription page (P1) and closed cabinet (P2) */
function subStatusCard() {
  const x = SUB(), b = billing();
  if (x.free) return `<div class="card stack"><b>Подписка</b><span class="small muted">Для этого салона приложение бесплатно.</span></div>`;
  const title = x.claim ? "Оплата отправлена" : x.paused ? "Салон приостановлен" : !x.active ? "Срок подписки закончился" : x.trial ? "Пробный период" : "Подписка оплачена";
  const pill = x.claim ? "Ждёт проверки" : x.paused || !x.active ? "Закрыт" : x.grace ? "Просрочен" : (x.days <= 0 ? "сегодня" : "осталось " + x.days + " " + plural(x.days, ["день", "дня", "дней"]));
  const text = x.claim ? "Как только администратор увидит перевод, подписка продлится. Обычно в течение дня."
    : x.rejected ? "Перевод не найден. Проверьте перевод или свяжитесь с администратором."
    : x.paused ? "Свяжитесь с администратором приложения."
    : !x.active ? "Кабинет закрыт, пока подписка не будет продлена. Записи и данные сохранены."
    : x.grace ? "Срок закончился " + dmy(x.until) + ". Осталось несколько дней, чтобы оплатить."
    : (x.trial ? "Бесплатный период до " : "Оплачено до ") + dmy(x.until) + ".";
  const total = x.trial ? (b.trialDays || 7) * DAY : 30 * DAY;
  const pct = x.claim ? 100 : Math.max(4, Math.min(100, Math.round((x.until - Date.now()) / total * 100)));
  return `<div class="card stack sub-card ${x.active && !x.grace && !x.rejected ? "" : "sub-warn"}" style="gap:6px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><b>${title}</b><span class="pill p-trial">${esc(pill)}</span></div>
    <span class="small">${esc(text)}</span>
    <div class="bar8"><i style="width:${pct}%;background:#C98A2B"></i></div></div>`;
}
function vSub() {
  const x = SUB(), b = billing(), n = S.subN || 1, total = x.price * n;
  const seg = [1, 3, 6].map(v => `<button data-act="sub-n" data-v="${v}" aria-pressed="${n === v}">${v} ${plural(v, ["месяц", "месяца", "месяцев"])}</button>`).join("");
  return `${header("", "Подписка", "settings")}
  ${subStatusCard()}
  ${x.free ? "" : `
  <div class="card stack">
    <div style="display:flex;justify-content:space-between;align-items:baseline"><b>Оплата за</b><span class="small muted">${rub(x.price)} в месяц</span></div>
    <div class="seg" role="group" aria-label="Срок">${seg}</div>
    <div style="display:flex;justify-content:space-between;align-items:center"><span>К оплате</span><b style="font-size:22px">${rub(total)}</b></div>
  </div>
  <div class="card row" style="gap:14px;align-items:center">
    ${b.qr ? `<img src="${esc(b.qr)}" alt="QR-код для оплаты по СБП" style="width:110px;height:110px;border-radius:10px;object-fit:contain;background:#fff;flex-shrink:0">` : ""}
    <div class="stack" style="gap:3px;min-width:0"><b>Перевод по СБП</b>
      ${b.bank ? `<span class="small">${esc(b.bank)}</span>` : ""}
      ${b.phone ? `<b style="font-size:16px;user-select:all">${esc(b.phone)}</b>` : `<span class="small muted">Реквизиты ещё не указаны администратором.</span>`}
      ${b.recipient ? `<span class="tiny muted">Получатель: ${esc(b.recipient)}</span>` : ""}
      <span class="tiny muted">Комментарий: «${esc(SET ? SET.name : SID)}»</span></div>
  </div>
  ${x.claim ? `<button class="btn" disabled>Отправлено — ждём проверки</button>`
    : `<button class="btn" data-act="sub-claim" ${S.saving ? "disabled" : ""}>Я оплатил(а) ${rub(total)}</button>
       <p class="tiny muted" style="text-align:center">Сначала переведите деньги в приложении своего банка, потом нажмите кнопку.</p>`}`}`;
}
function vLocked() {
  const x = SUB();
  if (ROLE !== "owner") return `<h1 class="h1">Кабинет закрыт</h1><div class="note">${ICON.info}<span>Подписка салона закончилась. Владелец салона может продлить её в своём кабинете. Записи и данные сохранены.</span></div><button class="btn ghost" data-act="logout">Выйти</button>`;
  return `<h1 class="h1" style="font-size:26px">${x.paused ? "Салон приостановлен" : "Срок подписки закончился"}</h1>
  <p class="small muted" style="margin-top:-8px">${x.paused ? "Свяжитесь с администратором приложения." : "Кабинет салона закрыт, пока подписка не будет продлена."}</p>
  <div class="card stack"><b>Что сохранено</b>
    <div class="small">✓ Все записи клиентов и журнал</div><div class="small">✓ Мастера, услуги, фото и отзывы</div>
    <div class="small" style="color:var(--bad)">✕ Новые онлайн-записи временно отключены</div></div>
  ${x.paused ? "" : `<button class="btn" data-act="go" data-v="sub">${x.claim ? "Оплата на проверке — открыть" : "Продлить подписку · " + rub(x.price)}</button>`}
  <p class="tiny muted" style="text-align:center">Напоминание появляется за 3 дня до конца срока, после окончания есть ещё 3 дня на оплату.</p>
  <button class="btn ghost" data-act="logout">Выйти</button>`;
}
// small reminder in the journal for salon owners (trial, last 3 days, waiting check, not found)
function subBanner() {
  if (!SID || ROLE !== "owner" || isAdmin()) return "";
  const x = SUB(); if (x.free) return "";
  if (!(x.trial || x.days <= 3 || x.claim || x.rejected || x.grace)) return "";
  const t = x.claim ? "Оплата на проверке" : x.rejected ? "Перевод не найден — проверьте оплату" : x.grace ? "Подписка просрочена — оплатите" : x.trial ? "Пробный период: осталось " + Math.max(0, x.days) + " " + plural(Math.max(0, x.days), ["день", "дня", "дней"]) : "Подписка заканчивается через " + x.days + " " + plural(x.days, ["день", "дня", "дней"]);
  return `<button class="card sub-banner" data-act="go" data-v="sub"><span>${esc(t)}</span><b>Подписка ›</b></button>`;
}

/* administrator (zakorchemnaiazanna@mail.ru): all salons, payments, access, price */
function vSalons() {
  const now = new Date(), monthKey = now.getFullYear() + "-" + now.getMonth();
  let month = 0; SALONS.forEach(m => (m.paidLog || []).forEach(p => { const d = new Date(p.at); if (d.getFullYear() + "-" + d.getMonth() === monthKey) month += Number(p.amount || 0); }));
  const checks = SALONS.filter(m => m.payClaim).length, paid = SALONS.filter(m => !m.free && m.paidOnce && subState(m).active).length;
  const card = (sid, name, line, pill, cls, extra, hl) => `<div class="card stack salon-card ${hl ? "hl" : ""}">
      <div style="display:flex;gap:10px;align-items:center"><div style="flex:1;min-width:0"><b style="font-size:15px">${esc(name)}</b><div class="tiny muted">${esc(line)}</div></div><span class="pill ${cls}">${esc(pill)}</span></div>
      ${extra || ""}
      <div class="btns">${(SID || "") === (sid || "") ? `<span class="small muted" style="flex:1;align-self:center">Сейчас открыт</span>` : `<button class="btn sm" data-act="sal-open" data-v="${esc(sid || "main")}">Открыть</button>`}
        ${sid ? `<button class="btn sm ghost" data-act="sal-acc" data-v="${esc(sid)}">Доступ и оплата</button>` : ""}</div></div>`;
  return `<div style="display:flex;justify-content:space-between;align-items:center"><h1 class="h1" style="font-size:26px">Мои салоны</h1>
    <button class="linkbtn" data-act="go" data-v="billing">Цена и реквизиты ›</button></div>
  <div class="stat3"><div class="card"><span class="tiny muted">За месяц</span><b>${rub(month)}</b></div><div class="card"><span class="tiny muted">Оплачено</span><b>${paid}</b></div><div class="card"><span class="tiny muted">Проверить</span><b style="color:var(--accent)">${checks}</b></div></div>
  ${card("", MAIN_NAME, "Ваш салон", "Бесплатно навсегда", "p-free")}
  ${SALONS.map(m => { const [pl, cls] = subPill(m), c = m.payClaim;
    const line = c ? "Сообщил(а) об оплате " + dmy(c.at) + " · " + rub(c.amount) + " за " + c.months + " " + plural(c.months, ["месяц", "месяца", "месяцев"]) : (m.city || "") + (OWNERS[m.id] ? " · " + OWNERS[m.id] : "");
    const extra = c ? `<div class="btns"><button class="btn sm" data-act="sal-ok" data-v="${esc(m.id)}">Деньги пришли</button><button class="btn sm ghost" style="color:var(--bad)" data-act="sal-no" data-v="${esc(m.id)}">Не пришли</button></div>` : "";
    return card(m.id, m.name || m.id, line, pl, cls, extra, !!c); }).join("")}
  <button class="btn" data-act="go" data-v="salonNew">${ICON.plus}Добавить салон</button>
  <p class="tiny muted">У каждого салона своя ссылка, свои мастера, услуги и записи. Клиенты одного салона не видят другие салоны. Проверьте перевод в своём банке, затем нажмите «Деньги пришли» — салон продлится на оплаченный срок.</p>`;
}
function vSalonNew() {
  const N = S.ns || (S.ns = { name: "", city: "", phone: "", email: "", slug: "", slugTouched: false, copy: true });
  return `${header("", "Новый салон", "salons")}
  <div class="card stack">
    ${fld("nsName", "Название салона *", N.name, 'maxlength="60" autocomplete="off"')}
    ${fld("nsCity", "Город, адрес", N.city, 'maxlength="80" autocomplete="off"')}
    ${fld("nsPhone", "Телефон салона", N.phone, 'type="tel" inputmode="tel" maxlength="25" autocomplete="off"')}
    ${fld("nsSlug", "Адрес ссылки (латиницей) *", N.slug, 'maxlength="30" autocomplete="off" autocapitalize="off" placeholder="например: lana"')}
    <span class="tiny muted" style="margin-top:-6px;word-break:break-all">Ссылка для клиентов: ${esc(salonUrl(N.slug || "…"))}</span>
  </div>
  <div class="card stack"><b>Кто будет управлять</b>
    ${fld("nsEmail", "Email владельца этого салона *", N.email, 'type="email" inputmode="email" maxlength="80" autocomplete="off"')}
    <span class="tiny muted">Он зарегистрируется с этим email и сам придумает пароль. Своих мастеров, цены и записи он настроит сам.</span></div>
  <button class="card row check-row" data-act="ns-copy" aria-pressed="${N.copy}"><span class="cbox">${N.copy ? ICON.check : ""}</span>
    <span class="stack" style="gap:2px;text-align:left"><b>Скопировать услуги и цены</b><span class="tiny muted">из «${esc(SET ? SET.name : MAIN_NAME)}» — потом можно изменить</span></span></button>
  ${S.nsErr ? `<div class="err-box" role="alert">${esc(S.nsErr)}</div>` : ""}
  <button class="btn" data-act="ns-save" ${S.saving ? "disabled" : ""}>${S.saving ? "Создаём…" : "Создать салон · " + (billing().trialDays || 7) + " дней бесплатно"}</button>`;
}
function vSalonAccess() {
  const m = SALONS.find(x => x.id === S.accSid);
  if (!m) return `${header("", "Салон", "salons")}${loading()}`;
  const A = S.acc && S.acc.id === m.id ? S.acc : (S.acc = { id: m.id, email: OWNERS[m.id] || "", price: m.price || "" });
  const [pl, cls] = subPill(m), cl = salonUrl(m.id), ol = salonUrl(m.id, true);
  const share = (label, url) => `<div class="stack" style="gap:6px"><b>${label}</b><div class="linkbox">${esc(url)}</div>
    <div class="msgbtns"><button class="btn sm ghost" data-act="copy" data-v="${esc(url)}">Копировать</button><a class="btn sm ghost" href="${esc("https://wa.me/?text=" + encodeURIComponent(url))}" target="_blank" rel="noopener">${ICON.wa}WhatsApp</a></div></div>`;
  return `${header("", m.name || m.id, "salons")}
  <div style="display:flex;gap:8px;align-items:center;margin-top:-10px"><span class="pill ${cls}">${esc(pl)}</span><span class="tiny muted">${esc(m.city || "")}</span></div>
  <div class="card stack">${share("Ссылка для клиентов", cl)}${share("Ссылка для входа владельца и мастеров", ol)}</div>
  <div class="card stack"><b>Владелец салона</b>
    ${fld("acEmail", "Email владельца", A.email, 'type="email" inputmode="email" maxlength="80" autocomplete="off"')}
    <span class="tiny muted" style="margin-top:-4px">Владелец сам добавляет своих мастеров: «Настройки → Мастера».</span>
    <button class="btn sm ghost" data-act="ac-email">Сохранить email</button></div>
  <div class="card stack"><b>Оплата</b>
    <div class="small">${m.free ? "Бесплатно, без ограничений" : (m.paidOnce ? "Оплачено до " : "Пробный период до ") + dmy(m.until || 0)}</div>
    ${fld("acPrice", "Своя цена в месяц, ₽ (пусто = обычная " + rub(billing().price) + ")", A.price, 'inputmode="numeric" maxlength="7" autocomplete="off"')}
    <div class="btns"><button class="btn sm ghost" data-act="ac-price">Сохранить цену</button><button class="btn sm ghost" data-act="ac-month">+1 месяц бесплатно</button></div>
    <button class="btn sm ghost" data-act="ac-free">${m.free ? "Сделать платным" : "Сделать бесплатным навсегда"}</button>
    ${(m.paidLog || []).length ? `<div class="tiny muted">Оплаты: ${(m.paidLog || []).slice(-5).reverse().map(p => dmy(p.at) + " — " + rub(p.amount)).join(" · ")}</div>` : ""}
  </div>
  <button class="btn ${m.paused ? "" : "danger"}" data-act="ac-pause">${m.paused ? "Возобновить салон" : "Приостановить салон"}</button>`;
}
function vBilling() {
  const B = S.bill || (S.bill = Object.assign({}, billing()));
  return `${header("", "Цена и реквизиты", "salons")}
  <div class="card stack"><b>Подписка для салонов</b>
    <div class="grid2">${fld("biPrice", "Цена в месяц, ₽", B.price, 'inputmode="numeric" maxlength="7"')}${fld("biTrial", "Бесплатно, дней", B.trialDays, 'inputmode="numeric" maxlength="3"')}</div>
    <span class="tiny muted">Салоны увидят: ${rub(B.price)} за месяц, ${rub(B.price * 3)} за 3 месяца, ${rub(B.price * 6)} за 6 месяцев. Новая цена — со следующей оплаты. Ваш салон всегда бесплатный.</span></div>
  <div class="card stack"><b>Куда переводить (СБП)</b>
    ${fld("biPhone", "Номер телефона", B.phone, 'type="tel" inputmode="tel" maxlength="25"')}
    <div class="grid2">${fld("biBank", "Банк", B.bank, 'maxlength="40"')}${fld("biRecip", "Получатель", B.recipient, 'maxlength="40" placeholder="Имя Ф."')}</div>
    ${B.qr ? `<img src="${esc(B.qr)}" alt="QR-код" style="width:140px;height:140px;object-fit:contain;background:#fff;border-radius:10px;align-self:center">` : ""}
    <button class="btn sm ghost" data-act="bi-qr">${B.qr ? "Заменить QR-код" : "Загрузить QR-код из банка"}</button>
    <span class="tiny muted">QR-код для перевода можно сделать в приложении вашего банка (СБП → «QR-код для получения») и сохранить картинку.</span></div>
  <button class="btn" data-act="bi-save" ${S.saving ? "disabled" : ""}>Сохранить</button>`;
}

/* ================= install prompt ================= */
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); S.installEvt = e; renderSoon(true); });
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function installBlock() {
  if (S.hideInstall || isStandalone()) return "";
  if (S.installEvt) return `<div class="note info">${ICON.info}<div class="stack" style="gap:8px;flex:1"><span>Установите приложение на телефон, чтобы записываться в одно касание.</span>
    <div class="btns"><button class="btn sm" data-act="install">Установить</button><button class="btn sm ghost" data-act="hide-install">Не сейчас</button></div></div></div>`;
  if (isIOS()) return `<div class="note info">${ICON.info}<div class="stack" style="gap:6px;flex:1"><span>Чтобы установить приложение на iPhone: нажмите <b>«Поделиться»</b> внизу Safari, затем <b>«На экран Домой»</b>.</span>
    <button class="linkbtn" style="align-self:flex-start;padding:0;min-height:32px" data-act="hide-install">Понятно</button></div></div>`;
  return "";
}

/* ================= shared view bits ================= */
function logoHTML(cls) {
  if (SET && SET.logo) return `<img class="${cls}" src="${esc(SET.logo)}" alt="">`;
  const n = SET ? SET.name : "";
  return `<div class="${cls}" aria-hidden="true">${esc((n || "N").trim().charAt(0).toUpperCase())}</div>`;
}
function topBar() {
  const sub = S.mode === "owner" ? (ROLE === "master" ? "Кабинет мастера" + (DUAL_ART ? " · " + artistName(MY_ARTIST) : "") : DUAL_ART ? "Администратор · " + artistName(DUAL_ART) : "Кабинет салона") : "Онлайн-запись";
  const sw = S.mode === "owner" && isAdmin() && ROLE === "owner";
  const checks = sw ? SALONS.filter(m => m.payClaim).length : 0;
  top.innerHTML = `${logoHTML("logo")}${sw ? `<button class="name name-btn" data-act="go" data-v="salons" aria-label="Мои салоны"><b>${esc(SET ? SET.name : "Онлайн-запись")} ▾</b><span>${sub}${checks ? " · оплат к проверке: " + checks : ""}</span></button>` : `<div class="name"><b>${esc(SET ? SET.name : "Онлайн-запись")}</b><span>${sub}</span></div>`}${S.mode === "owner" && DUAL_ART && ROLE ? `<button class="role-pill${ROLE === "master" ? "" : " on"}" data-act="role-switch">${ROLE === "master" ? "Администратор" : "Мастер"}</button>` : ""}`;
}
function header(step, title, backTo) {
  return `<div class="head"><button class="back" data-act="go" data-v="${backTo}" aria-label="Назад">${ICON.back}</button>
    <div>${step ? `<div class="step">${step}</div>` : ""}${title ? `<h1 class="h1">${esc(title)}</h1>` : ""}</div></div>`;
}
const loading = () => `<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Загрузка…</div>`;

/* ================= client views ================= */
// Line under each category: the salon's own services in it (first 3), so it always matches what they offer.
function catSub(cat) {
  const names = SET.services.filter(s => s.cat === cat).map(s => s.name);
  return names.slice(0, 3).join(", ") + (names.length > 3 ? " и ещё " + (names.length - 3) : "");
}
// nearest free start for a master in the next 2 weeks, for a usual visit length
function nearestFree(aid) {
  const durs = SET.services.map(x => +x.dur || 0).filter(x => x >= 30).sort((a, b) => a - b), dur = durs[Math.floor(durs.length / 2)] || 60;
  for (let i = 0; i < 14; i++) { const d = addDays(todayKey(), i); if (isClosed(d)) continue;
    let t; try { t = slotsFor(d, aid, dur, false, false)[0]; } catch (e) { return null; }
    if (t != null) return { d, t, i }; }
  return null;
}
const freeTxt = f => !f ? "Запись по телефону" : "Свободно " + (f.i === 0 ? "сегодня" : f.i === 1 ? "завтра" : shortDate(f.d).toLowerCase()) + " в " + hm(f.t);
function homeServices() {
  return CATS.filter(c => SET.services.some(x => x.cat === c.id)).map(c => { const l = SET.services.filter(x => x.cat === c.id), top = l.slice(0, 4);
    return `<div class="stack" style="gap:6px"><span class="tiny muted svc-cat">${esc(c.id)}</span>
      <div class="card svc-list">${top.map(x => `<button class="svc-row" data-act="home-svc" data-v="${esc(x.id)}"><span class="svc-n">${esc(x.name)}</span><span class="small muted svc-p">${esc(durTxt(x.dur))} · <b>${rub(priceFor(x))}</b></span></button>`).join("")}
      ${l.length > top.length ? `<button class="svc-row more" data-act="cat" data-v="${esc(c.id)}">Все услуги — ${l.length} ›</button>` : ""}</div></div>`; }).join("");
}
function vHome() {
  const phoneDigits = (SET.phone || "").replace(/[^\d+]/g, "");
  const cov = coverImg();
  return `
  ${cov ? `<div class="home-cover" style="background-image:url('${esc(cov)}')" role="img" aria-label="Фото салона"></div>` : ""}
  <div class="card salon${cov ? " on-cover" : ""}">
    <div class="row">${logoHTML("biglogo")}
      <div style="min-width:0"><h1 class="h1" style="font-size:22px">${esc(SET.name)}</h1><div class="small muted">Ногтевая студия</div></div></div>
    <div class="meta"><span>${ICON.clock}${esc(hoursText())}</span>${SET.area ? `<span>${ICON.pin}${esc(SET.area)}</span>` : ""}</div>
    ${SET.phone ? `<div class="stack" style="gap:6px"><a class="call" href="tel:${esc(phoneDigits)}">${ICON.phone}Позвонить</a><span class="tiny muted" style="text-align:center;user-select:all">${esc(SET.phone)}</span></div>` : ""}
  </div>
  ${preArtist() ? `<button class="mrow card" data-act="master" data-v="${esc(preArtist())}">${avatar(preArtist(), artistName(preArtist()), 44)}<span class="stack" style="flex:1;gap:2px;text-align:left"><b>Запись к мастеру ${esc(artistName(preArtist()))}</b><span class="tiny muted">Услуги, работы, отзывы и свободное время</span></span><span class="mchev">${ICON.next}</span></button>` : ""}
  ${worksStrip()}
  <section class="stack">
    <h2 class="h2">Мастера</h2>
    <div class="list">${SET.artists.map(a => { const f = nearestFree(a.id); return `<div class="mrow home-m"><button class="home-m-main" data-act="master" data-v="${esc(a.id)}">${avatar(a.id, a.name, 48)}<span class="stack" style="flex:1;min-width:0;gap:2px;text-align:left"><b>${esc(a.name)}</b>${revOf(a.id).length ? `<span class="tiny rev-y">${revLine(a.id)}</span>` : ""}<span class="tiny ${f && f.i < 2 ? "free-now" : "muted"}">${esc(freeTxt(f))}</span></span></button><button class="btn sm home-m-book" data-act="master" data-v="${esc(a.id)}">Записаться</button></div>`; }).join("")}</div>
  </section>
  <section class="stack">
    <h2 class="h2">Услуги и цены</h2>
    ${homeServices()}
  </section>
  ${installBlock()}
  ${pdLinks()}
  <a class="linkbtn" href="#owner" style="align-self:center;text-decoration:none">Вход для владельца салона</a>`;
}
function barHome() {
  const first = (CATS.find(c => SET.services.some(s => s.cat === c.id)) || CATS[0]).id;
  return `<div class="wrap" style="padding-block:10px;background:var(--bg)"><button class="btn" data-act="cat" data-v="${esc(first)}">Записаться онлайн</button></div>`;
}

/* ================= 152-ФЗ: политика обработки ПДн и отдельное согласие клиента ================= */
const PD_VER = "v1";
function pdOperator() {
  const nm = (SET.opName || "").trim() || SET.name || "Салон";
  return { name: nm, inn: (SET.opInn || "").trim(), addr: (SET.area || "").trim(), phone: (SET.phone || "").trim(), email: (SET.opEmail || "").trim(), salon: SET.name || "Салон" };
}
const pdContacts = o => [o.phone ? "телефон " + o.phone : "", o.email ? "e-mail " + o.email : ""].filter(Boolean).join(", ") || "контакты, указанные на странице онлайн-записи";
const pdOpLine = o => esc(o.name) + (o.inn ? ", ИНН " + esc(o.inn) : "") + (o.addr ? ", адрес: " + esc(o.addr) : "");
function vConsent() {
  const o = pdOperator();
  return `${header("", "Согласие на обработку персональных данных", S.pdBack || "home")}
  <article class="card stack legal">
    <p>Я, субъект персональных данных, свободно, своей волей и в своём интересе даю согласие оператору — <b>${pdOpLine(o)}</b> (салон «${esc(o.salon)}», далее — Оператор) на обработку моих персональных данных на следующих условиях.</p>
    <p><b>1. Цели обработки:</b> запись на услуги салона; подтверждение, перенос и отмена записи; напоминание о визите; связь со мной по вопросам оказания услуг; ведение истории посещений.</p>
    <p><b>2. Перечень данных:</b> имя, фамилия (если указана), номер телефона, комментарий к записи, сведения о записях и оказанных услугах (дата, время, услуги, мастер, стоимость).</p>
    <p><b>3. Действия с данными:</b> сбор, запись, систематизация, накопление, хранение, уточнение (обновление, изменение), извлечение, использование, блокирование, удаление, уничтожение. Обработка ведётся с использованием средств автоматизации и без них. Данные не распространяются неограниченному кругу лиц.</p>
    <p><b>4. Срок действия:</b> согласие действует до достижения целей обработки, но не более 3 (трёх) лет с даты последней записи, либо до его отзыва.</p>
    <p><b>5. Отзыв согласия:</b> я могу отозвать согласие, направив Оператору обращение (${esc(pdContacts(o))}). После отзыва Оператор прекращает обработку и уничтожает данные в срок не более 30 дней, если иное не предусмотрено законом.</p>
    <p class="tiny muted">Согласие даётся при онлайн-записи отметкой в отдельном поле «Я даю согласие на обработку персональных данных». Версия ${PD_VER}.</p>
  </article>`;
}
function vPrivacy() {
  const o = pdOperator();
  return `${header("", "Политика обработки персональных данных", S.pdBack || "home")}
  <article class="card stack legal">
    <p><b>1. Общие положения.</b> Политика определяет порядок обработки и защиты персональных данных клиентов салона «${esc(o.salon)}» в соответствии с Федеральным законом от 27.07.2006 № 152-ФЗ «О персональных данных». Оператор: <b>${pdOpLine(o)}</b>. Контакты для обращений: ${esc(pdContacts(o))}.</p>
    <p><b>2. Какие данные обрабатываются:</b> имя, фамилия (по желанию), номер телефона, комментарий к записи, история записей (дата, время, услуги, мастер, стоимость), отзывы, которые клиент публикует сам.</p>
    <p><b>3. Цели:</b> запись на услуги, подтверждение, перенос и отмена записи, напоминания о визите, связь с клиентом, учёт оказанных услуг, улучшение качества обслуживания.</p>
    <p><b>4. Правовое основание:</b> согласие субъекта персональных данных (ст. 6 и 9 152-ФЗ), которое даётся отдельной отметкой при онлайн-записи, а также исполнение договора оказания услуг.</p>
    <p><b>5. Порядок и сроки.</b> Данные хранятся не дольше, чем этого требуют цели обработки, но не более 3 лет с даты последней записи, после чего уничтожаются. Данные не передаются третьим лицам, кроме случаев, предусмотренных законом. Сообщения клиенту отправляются только по поводу его записи.</p>
    <p><b>6. Защита данных.</b> Доступ к данным имеют только владелец салона, администраторы и мастера по персональным учётным записям с паролем. Передача данных защищена шифрованием (HTTPS). Ведётся резервное копирование.</p>
    <p><b>7. Права клиента:</b> получить сведения об обработке своих данных, потребовать их уточнения, блокирования или уничтожения, отозвать согласие, обжаловать действия Оператора в Роскомнадзоре или в суде. Обращения направляются Оператору (${esc(pdContacts(o))}); ответ — в течение 10 рабочих дней.</p>
    <p><b>8. Изменения.</b> Оператор может обновлять Политику; актуальная редакция всегда доступна по ссылке на странице онлайн-записи.</p>
    <p class="tiny muted">Редакция ${PD_VER}.</p>
  </article>`;
}
const pdLinks = () => `<p class="tiny muted legal-inline" style="text-align:center;margin:0;line-height:1.8"><button class="linkbtn tiny" data-act="pd-open" data-v="privacy">Политика обработки персональных данных</button> · <button class="linkbtn tiny" data-act="pd-open" data-v="consent">Согласие на обработку ПДн</button></p>`;


/* ================= DIKIDI-style: master page, month calendar, success ================= */
function vMaster() {
  const a = SET.artists.find(x => x.id === S.mPage);
  if (!a) return `${header("", "Мастер", "home")}<div class="empty">Мастер не найден.</div>`;
  const revs = revOf(a.id), works = PUB_WORKS.filter(w => w.artist === a.id);
  const tabs = [["svc", "Услуги"]].concat(works.length ? [["works", "Работы"]] : [], revs.length ? [["rev", "Отзывы"]] : []);
  if (!tabs.some(t => t[0] === S.mTab)) S.mTab = "svc";
  let body = "";
  if (S.mTab === "works") body = `<div class="wgrid">${works.map(w => `<button class="wtile" data-act="photo" data-v="${esc(w.id)}" aria-label="${esc(w.title || "Работа")}"><img src="${esc(w.thumb)}" alt="" loading="lazy"></button>`).join("")}</div>`;
  else if (S.mTab === "rev") body = `<div class="list">${revs.slice().sort((x, y) => (y.created || 0) - (x.created || 0)).map(r => reviewCard(r)).join("")}</div>`;
  else {
    const cats = CATS.filter(c => SET.services.some(s => s.cat === c.id));
    body = `${works.length ? `<div class="stack" style="gap:8px"><div style="display:flex;justify-content:space-between;align-items:baseline"><h2 class="h2">Примеры работ</h2><button class="linkbtn" data-act="m-tab" data-v="works" style="padding:0;min-height:32px">Все ${works.length} ›</button></div>
      <div class="mworks">${works.slice(0, 4).map(w => `<button class="wtile" data-act="photo" data-v="${esc(w.id)}" aria-label="${esc(w.title || "Работа")}"><img src="${esc(w.thumb)}" alt="" loading="lazy"></button>`).join("")}</div></div>` : ""}
    <h2 class="h2">Выберите услугу</h2>
    ${cats.map(c => `<div class="stack" style="gap:8px">${cats.length > 1 ? `<span class="small muted" style="font-weight:700">${esc(c.id)}</span>` : ""}
      ${SET.services.filter(s => s.cat === c.id).map(s => `<div class="msvc"><span class="stack" style="flex:1;min-width:0;gap:3px"><b class="small">${esc(s.name)}</b><span class="tiny muted">${durTxt(s.dur)} · ${rub(priceFor(s, a.id))}</span></span><button class="btn sm soft" data-act="m-book" data-v="${esc(s.id)}">Записаться</button></div>`).join("")}</div>`).join("")}`;
  }
  return `${header("", "", "home")}
  <div class="mhead">${avatar(a.id, a.name, 76)}<div class="stack" style="gap:4px;min-width:0"><h1 class="h1 mname">${esc(a.name)}</h1><span class="small muted">Мастер ногтевого сервиса · ${esc(SET.name)}</span>${revs.length ? `<button class="linkbtn rev-y" data-act="m-tab" data-v="rev" style="padding:0;min-height:28px;justify-content:flex-start">${revLine(a.id)}</button>` : ""}</div></div>
  ${tabs.length > 1 ? `<div class="mtabs" role="group" aria-label="Раздел">${tabs.map(([id, l]) => `<button data-act="m-tab" data-v="${id}" aria-pressed="${S.mTab === id}">${l}</button>`).join("")}</div>` : ""}
  ${body}`;
}
const barMaster = () => clientTabs();
// month calendar for the time step: pink = free time, grey = full, faint = outside the booking window
function monthCal(dur) {
  const t0 = todayKey(), last = addDays(t0, daysAhead() - 1);
  if (!S.calM) S.calM = S.date.slice(0, 7);
  const [y, m] = S.calM.split("-").map(Number);
  const first = new Date(y, m - 1, 1), nDays = new Date(y, m, 0).getDate(), lead = (first.getDay() + 6) % 7;
  const key = d => y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  let cells = "";
  for (let i = 0; i < lead; i++) cells += `<span></span>`;
  for (let d = 1; d <= nDays; d++) {
    const k = key(d), out = k < t0 || k > last;
    const free = !out && dayOpen(k, S.artist) && slotsFor(k, S.artist, dur).length > 0;
    const cls = out ? "cd out" : free ? "cd free" : "cd full";
    cells += `<button class="${cls}" data-act="date" data-v="${k}" aria-pressed="${k === S.date}" ${free ? "" : "disabled"} aria-label="${esc(longDate(k))}${free ? "" : out ? "" : ", нет свободного времени"}">${d}</button>`;
  }
  const prevOk = S.calM > t0.slice(0, 7), nextOk = S.calM < last.slice(0, 7);
  return `<div class="card mcal">
    <div class="mcal-h"><button class="iconbtn" data-act="cal-m" data-v="-1" aria-label="Прошлый месяц" ${prevOk ? "" : "disabled"}>${ICON.back}</button><b>${MONN[m - 1]} ${y}</b><button class="iconbtn" data-act="cal-m" data-v="1" aria-label="Следующий месяц" ${nextOk ? "" : "disabled"}>${ICON.next}</button></div>
    <div class="mcal-g mcal-w" aria-hidden="true"><span>Пн</span><span>Вт</span><span>Ср</span><span>Чт</span><span>Пт</span><span>Сб</span><span>Вс</span></div>
    <div class="mcal-g">${cells}</div>
    <div class="mcal-l"><span><i class="lg-free"></i>Есть время</span><span><i class="lg-full"></i>Нет мест</span></div></div>`;
}
function bookingIcs(b) {
  const p = n => String(n).padStart(2, "0"), d = b.date.replace(/-/g, "");
  const tm = t => d + "T" + p(Math.floor(t / 60)) + p(t % 60) + "00";
  const end = b.start + b.dur, x = s => String(s || "").replace(/[\\,;]/g, m => "\\" + m).replace(/\n/g, " ");
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//nailbook//RU", "BEGIN:VEVENT", "UID:" + b.id + "@nailbook",
    "DTSTAMP:" + new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z",
    "DTSTART:" + tm(b.start), "DTEND:" + (end >= 1440 ? tm(1439) : tm(end)),
    "SUMMARY:" + x(SET.name + ": " + (b.serviceNames || []).join(", ")),
    "DESCRIPTION:" + x("Мастер " + artistName(b.artist) + (SET.phone ? ". Телефон салона " + SET.phone : "")),
    ...(SET.area ? ["LOCATION:" + x(SET.area)] : []),
    "BEGIN:VALARM", "TRIGGER:-PT2H", "ACTION:DISPLAY", "DESCRIPTION:" + x("Запись в " + SET.name), "END:VALARM",
    "END:VEVENT", "END:VCALENDAR"].join("\r\n");
}
function addToCalendar(id) {
  const b = MY[id]; if (!b) return;
  const txt = bookingIcs(b);
  if (isIOS()) { location.href = "data:text/calendar;charset=utf-8," + encodeURIComponent(txt); return; }
  const url = URL.createObjectURL(new Blob([txt], { type: "text/calendar;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = "zapis-" + b.date + ".ics";
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
  toast("Откройте скачанный файл — запись добавится в календарь");
}
const mapsUrl = () => "https://yandex.ru/maps/?text=" + encodeURIComponent((SET.area || "") + (SET.name ? ", " + SET.name : ""));
function vDone() {
  const b = MY[S.done];
  if (!b) return vBookings();
  const pend = b.status === "pending";
  const ids = lsGet(lsk("nb-remind"), []);
  const canRemind = pushSupported() && Notification.permission !== "denied" && !lsGet(lsk("nb-remind-no"), false);
  const row = (k, v) => `<div class="drow"><span class="muted">${k}</span><b>${v}</b></div>`;
  return `<div class="done-top"><div class="done-ico${pend ? " wait" : ""}">${pend ? ICON.clock : ICON.check}</div>
    <h1 class="h1 mname" style="text-align:center">${pend ? "Запись отправлена!" : "Вы записаны!"}</h1>
    <p class="small muted" style="margin:0;text-align:center">${pend ? "Салон скоро подтвердит запись — статус будет в «Мои записи»." : "Мастер получил уведомление. Ждём вас!"}</p></div>
  <div class="card stack" style="gap:10px">
    ${row("Когда", esc(shortDate(b.date)) + " · " + hm(b.start) + "–" + hm(b.start + b.dur))}
    ${row("Мастер", esc(artistName(b.artist)))}
    ${row("Услуги", esc((b.serviceNames || []).join(", ")))}
    ${row("Цена", rub(b.total || 0))}
    ${SET.area ? row("Адрес", esc(SET.area)) : ""}
  </div>
  <div class="stack" style="gap:10px">
    <button class="btn ghost" data-act="ics" data-v="${esc(b.id)}">${ICON.cal}Добавить в календарь</button>
    ${SET.area ? `<a class="btn ghost" href="${esc(mapsUrl())}" target="_blank" rel="noopener" style="text-decoration:none">${ICON.pin}Как добраться</a>` : ""}
    ${canRemind ? (ids.includes(b.id) && Notification.permission === "granted" ? `<div class="card row notif-on" style="justify-content:center">${ICON.check}<b class="small">Напомним накануне визита</b></div>` : `<button class="btn ghost" data-act="remind-yes" data-v="${esc(b.id)}">${ICON.bell}Напомнить о визите</button>`) : ""}
  </div>`;
}
const barDone = () => `<div class="cta wrap" style="flex-direction:column;align-items:stretch;gap:4px"><button class="btn" data-act="go" data-v="bookings">Мои записи</button><button class="linkbtn" data-act="go" data-v="home" style="align-self:center">Записаться ещё</button></div>`;
// «Перенести» / «Повторить» from «Мои записи»
function rebookFrom(id, move) {
  const b = MY[id]; if (!b) return;
  const sel = (b.services || []).filter(svcById);
  if (!sel.length) { toast("Этих услуг больше нет — выберите заново"); go("home"); return; }
  const aOk = SET.artists.some(a => a.id === b.artist);
  Object.assign(S, { sel, artist: aOk ? b.artist : "any", date: null, time: null, calM: null, tried: false, addSvc: false, flowFrom: "bookings", moveFrom: move ? id : null });
  go("time");
}

function vServices() {
  const cats = CATS.filter(c => SET.services.some(s => s.cat === c.id));
  const items = SET.services.filter(s => s.cat === S.cat);
  return `${header(S.addSvc ? "" : "Шаг 1 из 4", S.addSvc ? "Добавьте услугу" : "Выберите услуги", S.addSvc ? "details" : "home")}
  <div class="chips" role="group" aria-label="Категория">${cats.map(c => `<button class="chip" data-act="tab-cat" data-v="${esc(c.id)}" aria-pressed="${c.id === S.cat}">${esc(c.id)}</button>`).join("")}</div>
  <div class="list">${items.map(s => {
    const on = S.sel.includes(s.id);
    return `<button class="opt" data-act="svc" data-v="${esc(s.id)}" aria-pressed="${on}">
    <div class="thumb">${ICON.polish}</div>
    <div class="optbody"><b>${esc(s.name)}</b><span class="tiny muted">${durTxt(s.dur)}</span><span class="price">${hasMasterPrices(s) ? "от " + rub(minPrice(s)) : rub(s.price)}</span></div>
    <div class="check">${on ? ICON.check : ""}</div></button>`;
  }).join("") || `<div class="empty">В этой категории пока нет услуг.</div>`}</div>
  <p class="small muted">Можно выбрать услуги из разных категорий.</p>`;
}
function barServices() {
  const n = S.sel.length;
  return `<div class="cta wrap"><div class="total"><span class="tiny muted">${n} ${plural(n, ["услуга", "услуги", "услуг"])} · ${durTxt(selDur() || 0)}</span><b>${selFrom() ? "от " : ""}${rub(selTotal())}</b></div>
  <button class="btn" data-act="go" data-v="${S.addSvc ? "time" : "artist"}" ${n ? "" : "disabled"}>${S.addSvc ? "Готово" : "Далее"}</button></div>`;
}

function vArtist() {
  const dur = selDur();
  const opts = [{ id: "any", name: "Любой свободный мастер", role: "Самый быстрый способ записаться" }]
    .concat(SET.artists.map(a => ({ id: a.id, name: a.name, role: revLine(a.id) || "Мастер ногтевого сервиса" })));
  return `${header("Шаг 2 из 4", "Выберите мастера", "services")}
  <div class="list">${opts.map(o => {
    let next = "Нет свободных окон на 3 недели"; let k = todayKey();
    for (let i = 0; i < daysAhead(o.id); i++) { if (slotsFor(k, o.id, dur).length) { next = "Ближайшее окно: " + (i === 0 ? "сегодня" : i === 1 ? "завтра" : shortDate(k)); break; } k = addDays(k, 1); }
    const on = S.artist === o.id;
    return `<button class="opt" data-act="artist" data-v="${esc(o.id)}" aria-pressed="${on}">
      ${o.id === "any" ? `<div class="thumb avatar">✱</div>` : avatar(o.id, o.name)}
      <div class="optbody"><b>${esc(o.name)}</b><span class="tiny muted">${o.role}</span><span class="tiny green">${next}</span></div>
      ${S.sel.length ? `<b class="price" style="white-space:nowrap">${o.id === "any" ? (S.sel.some(id => hasMasterPrices(svcById(id) || {})) ? "от " : "") + rub(selTotal("any")) : rub(sumFor(S.sel, o.id))}</b>` : ""}
      <div class="check">${on ? ICON.check : ""}</div></button>`;
  }).join("")}</div>`;
}
const barArtist = () => `<div class="cta wrap"><button class="btn" data-act="go" data-v="time">Выбрать время</button></div>`;

function vTime() {
  const dur = selDur();
  if (!S.date) { S.date = firstOpenDay(); S.calM = null; }
  const slots = slotsFor(S.date, S.artist, dur);
  if (S.time != null && !slots.includes(S.time)) S.time = null;
  const groups = [["Утро", 0, 720], ["День", 720, 1020], ["Вечер", 1020, 1440]].map(([lab, a, b]) => {
    const ts = slots.filter(t => t >= a && t < b);
    if (!ts.length) return "";
    return `<div class="tgrp"><span class="small muted">${lab}</span>
      <div class="tchips">${ts.map(t => `<button class="slot" data-act="time" data-v="${t}" aria-pressed="${S.time === t}">${hm(t)}</button>`).join("")}</div></div>`;
  }).join("");
  const who = S.artist === "any" ? "Любой мастер" : artistName(S.artist);
  const names = S.sel.map(id => (svcById(id) || {}).name).filter(Boolean).join(", ");
  const back = S.addSvc ? "details" : S.flowFrom === "master" ? "master" : S.flowFrom === "bookings" ? "bookings" : "artist";
  return `${header(S.moveFrom ? "Перенос записи" : S.flowFrom === "master" || S.flowFrom === "bookings" ? "" : "Шаг 3 из 4", "Дата и время", back)}
  <div class="card row" style="gap:10px;padding:10px 12px">${S.artist === "any" ? `<div class="thumb avatar" style="width:40px;height:40px">✱</div>` : avatar(S.artist, who, 40)}
    <div class="stack" style="gap:2px;min-width:0;flex:1"><b class="small">${esc(names)}</b><span class="tiny muted">${esc(who)} · ${durTxt(dur)} · ${selFrom() ? "от " : ""}${rub(selTotal())}</span></div></div>
  ${monthCal(dur)}
  <h2 class="h2" style="font-size:17px">${esc(longDate(S.date))}</h2>
  ${groups || `<div class="empty">На этот день свободного времени нет. Выберите другой день${S.artist !== "any" ? " или «Любой свободный мастер»" : ""}.</div>`}`;
}
function barTime() {
  const t = S.time;
  return `<div class="cta wrap"><div class="total"><span class="tiny muted">${t != null ? esc(shortDate(S.date)) : "Время не выбрано"}</span><b>${t != null ? hm(t) + "–" + hm(t + selDur()) : "—"}</b></div>
  <button class="btn" data-act="go" data-v="details" ${t != null ? "" : "disabled"}>Далее</button></div>`;
}

function vDetails() {
  const f = S.form, nameErr = S.tried && !f.name.trim(), phoneErr = S.tried && f.phone.replace(/\D/g, "").length < 7;
  const d = dateOf(S.date);
  return `${header(S.moveFrom ? "Перенос записи" : "", "Проверьте запись", "time")}
  <div class="card sum">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><div class="stack" style="gap:2px"><b class="mname" style="font-size:20px">${d.getDate()} ${MONG[d.getMonth()]}, ${DOW[d.getDay()].toLowerCase()}</b><span class="small muted">${hm(S.time)} – ${hm(S.time + selDur())} · ${durTxt(selDur())}</span></div>
      <button class="linkbtn" data-act="go" data-v="time" style="padding:0;min-height:32px">Изменить</button></div>
    <div class="hr"></div>
    ${S.sel.map(id => { const s = svcById(id); return s ? `<div class="sumrow"><span>${esc(s.name)}</span><span class="price">${selFrom() ? "от " + rub(minPrice(s)) : rub(priceFor(s, S.artist))}</span></div>` : ""; }).join("")}
    <div class="sumrow"><span class="muted">Мастер</span><span style="font-weight:600">${esc(S.artist === "any" ? "Любой свободный" : artistName(S.artist))}</span></div>
    ${S.moveFrom ? "" : `<button class="btn addsvc" data-act="add-svc">${ICON.plus}Добавить ещё услугу</button>`}
    <div class="hr"></div>
    <div class="sumrow" style="font-size:16px;font-weight:700"><span>Итого</span><span class="price">${selFrom() ? "от " : ""}${rub(selTotal())}</span></div>
  </div>
  <form id="detailsForm" class="stack" novalidate>
    <h2 class="h2">Ваши данные</h2>
    <label class="field" for="fName">Имя ${nameErr ? '<span class="err">Введите ваше имя</span>' : ""}
      <input id="fName" name="given-name" autocomplete="given-name" maxlength="30" value="${esc(f.name)}" placeholder="Имя"></label>
    <label class="field" for="fSurname">Фамилия (необязательно)
      <input id="fSurname" name="family-name" autocomplete="family-name" maxlength="30" value="${esc(f.surname || "")}" placeholder="Фамилия"></label>
    <label class="field" for="fPhone">Телефон ${phoneErr ? '<span class="err">Введите корректный номер телефона</span>' : ""}
      <input id="fPhone" name="phone" type="tel" autocomplete="tel" maxlength="25" value="${esc(f.phone)}" placeholder="+7 900 000-00-00"></label>
    <p class="tiny muted" style="margin-top:-6px">С кодом страны — на этот номер салон пришлёт подтверждение в WhatsApp.</p>
    <label class="field" for="fNote">Комментарий для мастера (необязательно)
      <input id="fNote" name="note" maxlength="250" value="${esc(f.note)}" placeholder="Идея дизайна, пожелания…"></label>
    <label class="consent-row${S.tried && !f.agree ? " bad" : ""}" for="fAgree"><input type="checkbox" id="fAgree" ${f.agree ? "checked" : ""}>
      <span>Я даю <button type="button" class="linkbtn" data-act="pd-open" data-v="consent">согласие на обработку персональных данных</button></span></label>
    ${S.tried && !f.agree ? '<span class="pd-err" role="alert" style="margin-top:-6px">Без согласия на обработку данных записаться онлайн нельзя</span>' : ""}
    <p class="tiny muted legal-inline" style="margin-top:-6px">Как салон хранит и защищает данные — в <button type="button" class="linkbtn tiny" data-act="pd-open" data-v="privacy">Политике обработки персональных данных</button>.</p>
  </form>`;
}
const barDetails = () => `<div class="cta wrap" style="flex-direction:column;align-items:stretch;gap:6px"><button class="btn" data-act="book" ${S.saving ? "disabled" : ""}>${S.saving ? "Сохраняем…" : "Записаться"}</button><span class="tiny muted" style="text-align:center">Бесплатная отмена не позднее чем за 24 часа</span></div>`;

function statusPill(b) {
  return b.status === "cancelled" ? '<span class="pill p-off">Отменена</span>'
    : b.status === "pending" ? '<span class="pill p-wait">Ждёт подтверждения</span>'
    : '<span class="pill p-ok">Подтверждена</span>';
}
function bookingCard(b) {
  const svcs = (b.serviceNames || []).join(", ") || "Услуга";
  const canCancel = b.status !== "cancelled" && b.date >= todayKey();
  return `<div class="card stack">
    <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
      <div class="stack" style="gap:4px;min-width:0"><span class="when">${esc(shortDate(b.date))} · ${hm(b.start)}</span>
        <b style="font-size:16px">${esc(svcs)}</b><span class="small muted">${esc(SET.name)} · ${esc(artistName(b.artist))}${b.total ? " · " + rub(b.total) : ""}</span></div>
      ${statusPill(b)}</div>
    ${canCancel ? salonMsgButtons(b) : ""}
    ${isDone(b) ? (b.review || REVIEWS.some(r => r.id === b.id)
      ? `<div class="small muted">Ваш отзыв: ${starsHtml((b.review || REVIEWS.find(r => r.id === b.id) || {}).rating || 0)}</div>`
      : `<button class="btn sm ghost" data-act="rev-new" data-v="${esc(b.id)}">★ Оставить отзыв</button>`) : ""}
    ${canCancel ? `<button class="btn sm ghost" data-act="c-move" data-v="${esc(b.id)}">Перенести на другое время</button>` : ""}
    ${!canCancel && (b.services || []).some(svcById) ? `<button class="btn sm soft" data-act="c-again" data-v="${esc(b.id)}">Повторить запись</button>` : ""}
    ${canCancel ? (S.armed === b.id
      ? `<div class="btns"><button class="btn sm solid-danger" data-act="cancel" data-v="${esc(b.id)}">Да, отменить</button><button class="btn sm ghost" data-act="disarm">Оставить запись</button></div>`
      : `<button class="btn danger" data-act="arm" data-v="${esc(b.id)}">Отменить запись</button>`) : ""}
  </div>`;
}
function vBookings() {
  const mine = Object.values(MY).filter(Boolean);
  const tk = todayKey();
  const sortKey = b => b.date + hm(b.start);
  const up = mine.filter(b => b.date >= tk && b.status !== "cancelled").sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const past = mine.filter(b => b.date < tk || b.status === "cancelled").sort((a, b) => sortKey(b).localeCompare(sortKey(a)));
  const list = S.bookTab === "upcoming" ? up : past;
  const first = (CATS.find(c => SET.services.some(s => s.cat === c.id)) || CATS[0]).id;
  const acc = custOk() && CUST;
  return `${acc ? custHead(mine, tk) : `<h1 class="h1" style="font-size:26px">Мои записи</h1>`}
  ${custBox()}
  ${S.lastBooked ? `<div class="notice" role="status"><div class="dot">${ICON.check}</div><div><b>Вы записаны!</b><div class="small">${S.lastBooked === "pending" ? "Салон скоро подтвердит запись. Статус обновится здесь." : "Запись подтверждена. Ждём вас!"} Можно также отправить запись салону в WhatsApp, Telegram или по SMS — кнопки ниже.</div></div></div>` : ""}
  ${remindCard()}
  <div class="seg" role="group" aria-label="Показать"><button data-act="btab" data-v="upcoming" aria-pressed="${S.bookTab === "upcoming"}">Предстоящие</button><button data-act="btab" data-v="past" aria-pressed="${S.bookTab === "past"}">Прошедшие и отменённые</button></div>
  <div class="list">${list.length ? list.map(bookingCard).join("") : `<div class="empty">${S.bookTab === "upcoming" ? "Предстоящих записей пока нет." : "Здесь пока ничего нет."}</div>`}</div>
  ${acc ? `<p class="tiny muted" style="margin:0">Аккаунт: <b>${esc(USER.email || "")}</b> — вся история видна на любом телефоне после входа. <button class="linkbtn tiny" data-act="cu-logout">Выйти</button></p>`
    : `<p class="tiny muted">Записи сохраняются на этом телефоне. Если вы записывались с другого телефона, они будут видны там.</p>`}
  <button class="btn ghost" data-act="cat" data-v="${esc(first)}">${ICON.plus}${acc ? "Записаться снова" : "Новая запись"}</button>`;
}
function custHead(mine, tk) {
  const done = mine.filter(b => b.status !== "cancelled" && b.date < tk).sort((a, b) => (b.date + hm(b.start)).localeCompare(a.date + hm(a.start)));
  const cnt = {}; done.forEach(b => { cnt[b.artist] = (cnt[b.artist] || 0) + 1; });
  const fav = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
  const first = String(CUST.name || "").trim().split(/\s+/)[0];
  return `<h1 class="h1" style="font-size:26px">Здравствуйте${first ? ", " + esc(first) : ""}!</h1>
  <div class="stat3"><div class="card"><b>${done.length}</b><span class="tiny muted">${plural(done.length, ["визит", "визита", "визитов"])}</span></div>
    <div class="card"><b>${done[0] ? (d => d.getDate() + " " + MONG[d.getMonth()].slice(0, 3))(new Date(done[0].date + "T12:00")) : "—"}</b><span class="tiny muted">последний</span></div>
    <div class="card"><b>${fav ? esc(artistName(fav)) : "—"}</b><span class="tiny muted">ваш мастер</span></div></div>`;
}
// «Мои записи»: offer an account / ask to confirm the email / finish the profile
function custBox() {
  if (USER && !isCust()) return "";   // staff phone — nothing to offer
  if (!USER) return `<div class="cust-box"><b>Вся история на любом телефоне</b>
    <span class="small">Создайте аккаунт по email — все ваши записи, визиты и цены сохранятся, даже если смените телефон.</span>
    <button class="btn" data-act="cu-mode" data-v="reg">Создать аккаунт</button>
    <span class="small" style="text-align:center">Уже есть аккаунт? <button class="linkbtn" data-act="cu-mode" data-v="login">Войти</button></span></div>`;
  if (!USER.emailVerified) return `<div class="cust-box"><b>Подтвердите email</b>
    <span class="small">Мы отправили ссылку на <b>${esc(USER.email || "")}</b>. Нажмите на неё — и аккаунт заработает.</span>
    <button class="btn" data-act="cu-mode" data-v="verify">Я подтвердил(а)</button></div>`;
  if (!custLoaded) return "";
  if (!CUST) { const C = S.cust;
    return `<div class="cust-box"><b>Последний шаг: ваше имя и телефон</b>
    <span class="small">По номеру телефона салон найдёт ваши записи.</span>
    ${fld("cuName", "Имя и фамилия", C.name || S.form.name || "", 'maxlength="60" autocomplete="name"')}
    ${fld("cuPhone", "Телефон", C.phone || S.form.phone || "", 'type="tel" inputmode="tel" maxlength="25" autocomplete="tel"')}
    ${C.err ? `<div class="err-box" role="alert">${esc(C.err)}</div>` : ""}
    <button class="btn" data-act="cu-prof">Сохранить</button></div>`; }
  return "";
}
function vAcct() {
  const C = S.cust, m = C.mode;
  if (m === "verify") return `${header("", "", "bookings")}
  <div class="stack" style="align-items:center;text-align:center;gap:12px;padding-top:20px">
    <div class="cust-ico">${ICON.mail || "✉"}</div>
    <h1 class="h1" style="font-size:26px;margin:0">Проверьте почту</h1>
    <p class="small muted" style="margin:0">Мы отправили ссылку на <b>${esc(USER ? USER.email : C.email)}</b>.<br>Откройте письмо и нажмите на ссылку — аккаунт заработает.</p>
    <p class="tiny muted" style="margin:0">Нет письма? Загляните в «Спам».</p></div>
  ${C.err ? `<div class="err-box" role="alert">${esc(C.err)}</div>` : ""}
  ${C.info ? `<div class="small" role="status" style="color:var(--ok);text-align:center">${esc(C.info)}</div>` : ""}
  <button class="btn" data-act="cu-verified" ${C.busy ? "disabled" : ""}>Я подтвердил(а)</button>
  <button class="linkbtn" data-act="cu-resend" style="align-self:center">Отправить письмо ещё раз</button>
  <button class="linkbtn tiny" data-act="cu-logout" style="align-self:center">Выйти</button>`;
  const reg = m === "reg";
  const bad = (ok) => C.tried && !ok ? " bad" : "";
  return `${header("", "", "bookings")}
  <h1 class="h1" style="font-size:26px;margin:0">${reg ? "Создать аккаунт" : "Войти"}</h1>
  <p class="small muted" style="margin:0">${reg ? "Бесплатно. Нужен только email." : "Ваша история записей — на любом телефоне."}</p>
  <form id="custForm" class="stack" novalidate>
    ${reg ? fld("cuName", "Имя и фамилия", C.name, 'maxlength="60" autocomplete="name"') + fld("cuPhone", "Телефон", C.phone, 'type="tel" inputmode="tel" maxlength="25" autocomplete="tel"') : ""}
    ${fld("cuEmail", "Email", C.email, 'type="email" inputmode="email" autocomplete="username"')}
    ${pwField("cuPw", reg ? "Пароль (не короче 6 символов)" : "Пароль", C.pw, reg ? "new-password" : "current-password")}
    ${reg ? `<label class="consent-row${bad(C.agree)}" for="cuAgree"><input type="checkbox" id="cuAgree" ${C.agree ? "checked" : ""}>
      <span>Я даю <button type="button" class="linkbtn" data-act="pd-open" data-v="consent">согласие на обработку персональных данных</button></span></label>` : ""}
    ${C.err ? `<div class="err-box" role="alert">${esc(C.err)}</div>` : ""}
    ${C.info ? `<div class="small" role="status" style="color:var(--ok)">${esc(C.info)}</div>` : ""}
    <button class="btn" type="submit" ${C.busy ? "disabled" : ""}>${C.busy ? "Подождите…" : reg ? "Создать аккаунт" : "Войти"}</button>
  </form>
  <span class="small muted" style="text-align:center">${reg ? `Уже есть аккаунт? <button class="linkbtn" data-act="cu-mode" data-v="login">Войти</button>`
    : `Нет аккаунта? <button class="linkbtn" data-act="cu-mode" data-v="reg">Создать</button> · <button class="linkbtn" data-act="cu-forgot">Забыли пароль?</button>`}</span>`;
}
/* ---------- reviews ---------- */
const revOf = id => REVIEWS.filter(r => r.artist === id);
const revAvg = l => l.length ? Math.round(l.reduce((n, r) => n + Number(r.rating || 0), 0) / l.length * 10) / 10 : 0;
const starsHtml = (n, px) => `<span class="stars" aria-label="Оценка ${n} из 5" style="${px ? "font-size:" + px + "px" : ""}">${[1, 2, 3, 4, 5].map(i => `<i class="${i <= Math.round(n) ? "on" : ""}">★</i>`).join("")}</span>`;
const revLine = id => { const l = revOf(id); return l.length ? `★ ${revAvg(l).toLocaleString("ru-RU")} · ${l.length} ${plural(l.length, ["отзыв", "отзыва", "отзывов"])}` : ""; };
// public name: "Мария" or "Мария К." — never the full surname or phone
const shortName = n => { const p = String(n || "Клиент").trim().split(/\s+/); return p[0] + (p[1] ? " " + p[1].charAt(0).toUpperCase() + "." : ""); };
const revDate = r => { const d = new Date(r.created || Date.now()); return d.getDate() + " " + MONG[d.getMonth()] + " " + d.getFullYear(); };
function reviewCard(r, ctl) {
  return `<div class="card stack" style="gap:6px">
    <div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b>${esc(shortName(r.name))}</b>${starsHtml(r.rating)}</div>
    <div class="tiny muted">${esc(revDate(r))}${ctl ? " · мастер " + esc(artistName(r.artist)) : ""}${r.edited ? " · изменён салоном" : ""}</div>
    ${r.text ? `<p class="small" style="margin:0;white-space:pre-wrap">${esc(r.text)}</p>` : ""}
    ${ctl || ""}
  </div>`;
}
function vReviews() {
  const id = S.revMaster, l = revOf(id), name = artistName(id);
  return `${header("", "Отзывы", "home")}
  <div class="card row">${avatar(id, name, 56)}<div style="min-width:0"><b style="font-size:17px">Мастер ${esc(name)}</b>
    <div class="small muted">${l.length ? starsHtml(revAvg(l), 15) + " " + revAvg(l).toLocaleString("ru-RU") + " · " + l.length + " " + plural(l.length, ["отзыв", "отзыва", "отзывов"]) : "Отзывов пока нет"}</div></div></div>
  <div class="list">${l.map(r => reviewCard(r)).join("") || `<div class="empty">Отзывов пока нет. Оставить отзыв можно после визита — в «Мои записи».</div>`}</div>`;
}
const barReviews = () => `<div class="cta wrap"><button class="btn" style="flex:1" data-act="book-master" data-v="${esc(S.revMaster)}">Записаться к мастеру ${esc(artistName(S.revMaster))}</button></div>`;
function vReviewForm() {
  const b = MY[S.revBooking]; if (!b) return vBookings();
  const R = S.revDraft;
  return `${header("", "Ваш отзыв", "bookings")}
  <div class="card row">${avatar(b.artist, artistName(b.artist), 48)}<div style="min-width:0"><b>Мастер ${esc(artistName(b.artist))}</b><div class="small muted">${esc(shortDate(b.date))} · ${esc((b.serviceNames || []).join(", "))}</div></div></div>
  <div class="card stack">
    <b>Как вам визит?</b>
    <div class="starpick" role="group" aria-label="Оценка">${[1, 2, 3, 4, 5].map(i => `<button data-act="rev-star" data-v="${i}" aria-label="${i} из 5" aria-pressed="${i <= R.rating}">★</button>`).join("")}</div>
    <label class="field" for="revText">Отзыв (необязательно)<textarea id="revText" maxlength="500" rows="4" placeholder="Что понравилось? Будем рады вашим словам">${esc(R.text)}</textarea></label>
    ${S.tried && !R.rating ? `<div class="err">Поставьте оценку — нажмите на звёзды</div>` : ""}
    <p class="tiny muted">Отзыв увидят другие клиенты. Будет показано только ваше имя: «${esc(shortName(b.name))}».</p>
  </div>`;
}
const barReviewForm = () => `<div class="cta wrap"><button class="btn" style="flex:1" data-act="rev-send" ${S.saving ? "disabled" : ""}>${S.saving ? "Отправляем…" : "Отправить отзыв"}</button></div>`;
async function sendReview() {
  const b = MY[S.revBooking], R = S.revDraft;
  S.tried = true;
  if (!b || !R.rating) { render(true); return; }
  S.saving = true; render(true);
  try {
    const review = { rating: R.rating, text: (R.text || "").trim().slice(0, 500), at: Date.now() };
    await updateDoc(SD("bookings", b.id), { review }); b.review = review;
    toast("Спасибо за отзыв!"); S.saving = false; S.tried = false; S.revDraft = null; go("bookings"); return;
  } catch (err) { toast(errText(err)); }
  S.saving = false; render(true);
}
/* owner / master: reviews list inside the «Работы» tab */
function vReviewsAdmin() {
  const own = ROLE === "master", isOwn = ROLE === "owner";
  let l = own ? revOf(MY_ARTIST) : REVIEWS;
  if (!own && S.gMaster !== "all") l = l.filter(r => r.artist === S.gMaster);
  const E = S.revEdit;
  const card = r => {
    if (!isOwn) return reviewCard(r);
    if (E && E.id === r.id) return `<div class="card stack" style="gap:8px"><b>${esc(shortName(r.name))} · мастер ${esc(artistName(r.artist))}</b>
      <div class="starpick" role="group" aria-label="Оценка">${[1, 2, 3, 4, 5].map(i => `<button data-act="rev-estar" data-v="${i}" aria-label="${i} из 5" aria-pressed="${i <= E.rating}">★</button>`).join("")}</div>
      <label class="field" for="revEditText">Текст отзыва<textarea id="revEditText" maxlength="500" rows="4">${esc(E.text)}</textarea></label>
      <p class="tiny muted">После изменения у отзыва будет пометка «изменён салоном».</p>
      <div class="btns"><button class="btn sm ghost" data-act="rev-ecancel">Отмена</button><button class="btn sm" data-act="rev-esave">Сохранить</button></div></div>`;
    const armed = S.armed === "r:" + r.id;
    return reviewCard(r, `<div class="btns">${armed
      ? `<button class="btn sm solid-danger" data-act="rev-del" data-v="${esc(r.id)}">Да, удалить</button><button class="btn sm ghost" data-act="disarm">Оставить</button>`
      : `<button class="btn sm ghost" data-act="rev-edit" data-v="${esc(r.id)}">Изменить</button><button class="btn sm danger" data-act="rev-arm" data-v="${esc(r.id)}">Удалить</button>`}</div>`);
  };
  const avgTxt = l.length ? `${revAvg(l).toLocaleString("ru-RU")} ★ · ${l.length} ${plural(l.length, ["отзыв", "отзыва", "отзывов"])}` : "Отзывов пока нет";
  return `<p class="small muted" style="margin-top:-6px">${avgTxt}</p>
  ${!own && SET.artists.length > 1 ? chips("g-master", [["all", "Все мастера"]].concat(SET.artists.map(a => [a.id, a.name])), S.gMaster, "Мастер") : ""}
  <div class="list">${l.map(card).join("") || `<div class="empty">Клиенты могут оставить отзыв после визита в разделе «Мои записи».</div>`}</div>
  ${isOwn ? `<p class="tiny muted">Удалять и изменять отзывы может только владелец салона.</p>` : ""}`;
}
async function saveReviewEdit() {
  const E = S.revEdit; if (!E) return;
  if (!E.rating) { toast("Поставьте оценку"); return; }
  try { await updateDoc(SD("reviews", E.id), { rating: E.rating, text: (E.text || "").trim().slice(0, 500), edited: true, updated: Date.now() }); S.revEdit = null; toast("Отзыв изменён"); }
  catch (err) { toast(errText(err)); }
  render(true);
}
async function deleteReview(id) {
  try { await deleteDoc(SD("reviews", id)); toast("Отзыв удалён"); } catch (err) { toast(errText(err)); }
  S.armed = null; render(true);
}
/* ---------- photo gallery (customers) ---------- */
const worksOf = id => PUB_WORKS.filter(w => w.artist === id).length;
const chips = (act, items, cur, label) => `<div class="chips" role="group" aria-label="${label}">${items.map(([id, l]) => `<button class="chip" data-act="${act}" data-v="${esc(id)}" aria-pressed="${cur === id}">${esc(l)}</button>`).join("")}</div>`;
function galleryList(src) {
  return src.filter(w => (S.gMaster === "all" || w.artist === S.gMaster) && (S.gCat === "all" || w.cat === S.gCat));
}
const workDate = w => { const d = new Date(w.created || Date.now()); return d.getDate() + " " + MONG[d.getMonth()]; };
function worksStrip() {
  if (!PUB_WORKS.length) return "";
  return `<section class="stack" style="gap:10px">
    <div style="display:flex;justify-content:space-between;align-items:baseline"><h2 class="h2">Наши работы</h2>
      <button class="linkbtn" data-act="gallery-master" data-v="all" style="padding:0;min-height:32px">Смотреть все · ${PUB_WORKS.length}</button></div>
    <div class="wstrip">${PUB_WORKS.slice(0, 10).map(w => `<button class="wcard" data-act="photo" data-v="${esc(w.id)}" aria-label="${esc((w.title || "Работа") + ", мастер " + artistName(w.artist))}">
      <span class="ph"><img src="${esc(w.thumb)}" alt="" loading="lazy"></span>
      <b class="tiny">${esc(w.title || w.cat)}</b><span class="tiny muted" style="margin-top:-3px">${esc(artistName(w.artist))}</span></button>`).join("")}</div>
  </section>`;
}
function vGallery() {
  const ws = PUB_WORKS;
  const mids = SET.artists.filter(a => ws.some(w => w.artist === a.id));
  const cats = CATS.filter(c => ws.some(w => w.cat === c.id));
  const list = galleryList(ws);
  const who = S.gMaster !== "all" ? artistName(S.gMaster) : "";
  return `${header("", "Наши работы", "home")}
  <div class="small muted" style="margin-top:-10px">${list.length} фото${who ? " · мастер " + esc(who) : ""}</div>
  ${mids.length > 1 ? chips("g-master", [["all", "Все мастера"]].concat(mids.map(a => [a.id, a.name])), S.gMaster, "Мастер") : ""}
  ${cats.length > 1 ? chips("g-cat", [["all", "Все"]].concat(cats.map(c => [c.id, c.id])), S.gCat, "Услуга") : ""}
  ${list.length ? `<div class="wgrid">${list.map(w => `<button class="wtile" data-act="photo" data-v="${esc(w.id)}" aria-label="${esc((w.title || "Работа") + ", мастер " + artistName(w.artist))}"><img src="${esc(w.thumb)}" alt="" loading="lazy"><span class="wtag">${esc(artistName(w.artist))}</span></button>`).join("")}</div>`
    : `<div class="empty">${ws.length ? "Нет фото с такими фильтрами." : "Фото работ скоро появятся."}</div>`}`;
}
function barGallery() {
  const who = S.gMaster !== "all" && SET.artists.some(a => a.id === S.gMaster);
  return `<div class="cta wrap"><button class="btn" style="flex:1" data-act="${who ? "book-master" : "cat"}" data-v="${esc(who ? S.gMaster : firstCatId())}">${who ? "Записаться к мастеру " + esc(artistName(S.gMaster)) : "Записаться онлайн"}</button></div>` + clientTabs();
}
function vPhoto() {
  const w = PUB_WORKS.find(x => x.id === S.photo);
  if (!w) return `${header("", "Фото", "gallery")}<div class="empty">Фото не найдено.</div>`;
  const list = galleryList(PUB_WORKS), i = list.findIndex(x => x.id === w.id);
  const name = artistName(w.artist);
  return `${header(i >= 0 ? (i + 1) + " из " + list.length : "", w.title || "Работа мастера", "gallery")}
  <div class="photo-full"><img src="${esc(FULL[w.id] || w.thumb)}" alt="${esc(w.title || "Работа мастера " + name)}"></div>
  ${list.length > 1 ? `<div class="btns"><button class="btn sm ghost" data-act="photo-nav" data-v="-1">${ICON.back}Предыдущее</button><button class="btn sm ghost" data-act="photo-nav" data-v="1">Следующее${ICON.next}</button></div>` : ""}
  <div class="card row">${avatar(w.artist, name, 48)}
    <div style="min-width:0"><b>Мастер ${esc(name)}</b><div class="small muted">${esc(w.cat || "")} · ${esc(workDate(w))}</div></div></div>`;
}
const barPhoto = () => { const w = PUB_WORKS.find(x => x.id === S.photo); return w && SET.artists.some(a => a.id === w.artist) ? `<div class="cta wrap"><button class="btn" style="flex:1" data-act="book-master" data-v="${esc(w.artist)}">Записаться к мастеру ${esc(artistName(w.artist))}</button></div>` : clientTabs(); };
async function loadFull(id) {
  if (FULL[id]) return;
  try { const s = await getDoc(SD("workImages", id)); if (s.exists() && s.data().img) { FULL[id] = s.data().img; renderSoon(true); } } catch (e) {}
}
const firstCatId = () => (CATS.find(c => SET.services.some(s => s.cat === c.id)) || CATS[0]).id;

function clientTabs() {
  const cur = S.view === "bookings" ? "bookings" : (S.view === "gallery" || S.view === "photo") ? "gallery" : "home";
  return `<nav class="tabs" aria-label="Меню">
    <button class="tab" data-act="go" data-v="home" ${cur === "home" ? 'aria-current="page"' : ""}>${ICON.home}Главная</button>
    ${PUB_WORKS.length ? `<button class="tab" data-act="gallery-master" data-v="all" ${cur === "gallery" ? 'aria-current="page"' : ""}>${ICON.grid}Работы</button>` : ""}
    <button class="tab" data-act="go" data-v="bookings" ${cur === "bookings" ? 'aria-current="page"' : ""}>${ICON.cal}Мои записи</button></nav>`;
}

/* ================= owner views ================= */
function pwField(id, label, val, auto) {
  const show = !!S.pwShow[id];
  return `<label class="field" for="${id}">${label}<span class="pw-wrap"><input id="${id}" type="${show ? "text" : "password"}" autocomplete="${auto}" value="${esc(val)}"><button type="button" class="pw-eye" data-act="pw-eye" data-v="${id}" aria-label="${show ? "Скрыть пароль" : "Показать пароль"}" aria-pressed="${show}">${show ? ICON.eyeOff : ICON.eye}</button></span></label>`;
}
function vLogin() {
  const L = S.login, reg = L.mode === "register";
  return `<h1 class="h1" style="font-size:26px">${reg ? "Регистрация" : "Вход для салона"}</h1>
  <p class="small muted">${reg ? "Укажите email, который вам дал владелец салона или администратор, и придумайте пароль (не меньше 6 символов)." : "Войдите с email и паролем владельца или мастера."}</p>
  <form id="loginForm" class="stack" novalidate>
    <label class="field" for="lEmail">Email<input id="lEmail" type="email" inputmode="email" autocomplete="username" value="${esc(L.email)}"></label>
    ${pwField("lPw", reg ? "Придумайте пароль" : "Пароль", L.pw, reg ? "new-password" : "current-password")}
    ${L.err ? `<div class="err-box" role="alert">${esc(L.err)}</div>` : ""}
    ${L.info ? `<div class="small" role="status" style="color:var(--ok)">${esc(L.info)}</div>` : ""}
    <button class="btn" type="submit" ${L.busy ? "disabled" : ""}>${L.busy ? (reg ? "Создаём…" : "Входим…") : (reg ? "Зарегистрироваться" : "Войти")}</button>
    ${reg ? "" : `<button class="linkbtn" type="button" data-act="forgot" style="align-self:center">Забыли пароль?</button>`}
  </form>
  <button class="btn ghost" data-act="login-mode">${reg ? "У меня уже есть аккаунт — войти" : "Я мастер или новый владелец — регистрация"}</button>
  <a class="linkbtn" href="#" style="align-self:center;text-decoration:none">Открыть приложение для клиентов</a>`;
}
function vVerify() {
  const L = S.login;
  return `<h1 class="h1" style="font-size:26px">Подтвердите email</h1>
  <div class="note info">${ICON.info}<span>Мы отправили письмо на <b>${esc(USER.email || "")}</b>. Откройте его и нажмите на ссылку. Если письма нет, проверьте папку «Спам».</span></div>
  ${L.err ? `<div class="err-box" role="alert">${esc(L.err)}</div>` : ""}
  ${L.info ? `<div class="small" role="status" style="color:var(--ok)">${esc(L.info)}</div>` : ""}
  <button class="btn" data-act="verified">Я подтвердил email</button>
  <button class="btn ghost" data-act="resend">Отправить письмо ещё раз</button>
  <button class="btn danger" data-act="logout">Выйти</button>`;
}
function vNoStaff() {
  return `<h1 class="h1">Нет доступа</h1>
  <div class="note">${ICON.info}<span>Email <b>${esc(USER.email || "")}</b> ещё не добавлен владельцем салона. Попросите владельца добавить его: мастера — в «Настройки → Мастера» (email у вашего имени → «Сохранить»), администратора — в «Настройки → Администраторы». Затем нажмите «Проверить снова».</span></div>
  <button class="btn" data-act="recheck">Проверить снова</button>
  <button class="btn ghost" data-act="logout">Выйти</button>`;
}
const AHEAD_OPTS = [[14, "2 недели"], [21, "3 недели"], [31, "1 месяц"], [62, "2 месяца"], [92, "3 месяца"], [183, "полгода"], [366, "год"]];
const aheadLabel = n => (AHEAD_OPTS.find(x => x[0] === n) || [0, n + " дн."])[1];
function aheadSelect(id, forOwner) {
  const own = Number(ARTIST_AHEAD[id]) || 0;
  return `<label class="field" for="ahead-${esc(id)}">Онлайн-запись ко мне открыта на
    <select id="ahead-${esc(id)}" data-ahead="${esc(id)}" ${S.aheadBusy ? "disabled" : ""}><option value="0" ${own ? "" : "selected"}>как в салоне (${aheadLabel(salonAhead())})</option>${AHEAD_OPTS.map(([n, l]) => `<option value="${n}" ${own === n ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    ${forOwner ? "" : `<span class="tiny muted" style="margin-top:-6px">Клиенты смогут записаться к вам онлайн не дальше этого срока. Сами вы можете записать клиента на любую дату.</span>`}`;
}
function vMasterAccount() {
  return `<h1 class="h1" style="font-size:26px">Аккаунт</h1>
  ${dualCard()}
  <button class="linkbtn" data-act="client-view" style="align-self:center">Открыть страницу записи, как видят клиенты</button>
  <button class="card row sub-banner neutral" data-act="go" data-v="notif"><span><b>Уведомления</b><br><span class="tiny muted">${lsGet(lsk("nb-push-on"), false) ? "Включены на этом телефоне" : "Новые записи со звуком"}</span></span><b>›</b></button>
  <div class="card stack">
    <div class="row" style="gap:14px">${avatar(MY_ARTIST, artistName(MY_ARTIST), 72)}
      <div style="min-width:0"><p class="small" style="margin:0">Вы вошли как мастер <b>${esc(artistName(MY_ARTIST))}</b></p>
      <button class="linkbtn" style="padding-left:0" data-act="av-pick" data-v="${esc(MY_ARTIST)}" ${S.avBusy ? "disabled" : ""}>${S.avBusy ? "Загружаем фото…" : AVATARS[MY_ARTIST] ? "Сменить фото профиля" : "Добавить фото профиля"}</button></div></div>
    <p class="tiny muted" style="margin-top:-4px">Клиенты видят это фото, когда выбирают мастера.</p>
    ${aheadSelect(MY_ARTIST)}
    <p class="small muted">${esc(USER.email || "")}</p>
    <p class="tiny muted">Вы видите только свои записи. Название салона, цены и список мастеров меняет владелец.</p>
    <a class="btn sm ghost" href="#">Открыть приложение для клиентов</a>
    <button class="btn danger" data-act="logout">Выйти</button>
  </div>
  ${installBlock()}`;
}
function vDenied() {
  return `<h1 class="h1">Нет доступа</h1>
  <div class="note">${ICON.info}<span>Аккаунт <b>${esc(USER.email || "")}</b> не имеет доступа к кабинету салона. Проверьте, что UID этого аккаунта указан в правилах Firestore (см. SETUP-GUIDE.md, step 5).<br><br>UID: <b style="user-select:all;word-break:break-all">${esc(USER.uid)}</b></span></div>
  <button class="btn ghost" data-act="logout">Выйти</button>`;
}
// sliding row of days (like DIKIDI): tap a day, or swipe the schedule left / right
function jDayStrip(k) {
  const t = todayKey(), mine = ROLE === "master" && !shareView() ? MY_ARTIST : null;
  let from = addDays(t, -30), to = addDays(t, 120);
  if (k < from) from = addDays(k, -14); if (k > to) to = addDays(k, 30);
  const cnt = {}; BUSY.forEach(x => { if (!x.brk && (!mine || x.artist === mine)) cnt[x.date] = (cnt[x.date] || 0) + 1; });
  let h = "";
  for (let d = from, i = 0; d <= to && i < 400; d = addDays(d, 1), i++) {
    const D = dateOf(d), n = cnt[d] || 0, closed = isClosed(d);
    if (d === from || D.getDate() === 1) h += `<span class="day-mon" aria-hidden="true">${MON_N[D.getMonth()]}</span>`;
    h += `<button class="day jday${d === t ? " today" : ""}${closed ? " closed" : ""}" data-act="jset" data-v="${d}" aria-pressed="${d === k}" aria-label="${esc(longDate(d))}${n ? ", " + n + " " + plural(n, ["запись", "записи", "записей"]) : ""}${closed ? ", выходной" : ""}">
      <small>${d === t ? "Сегодня" : DOW[D.getDay()]}</small><b>${D.getDate()}</b><i class="jdot">${n ? n : ""}</i></button>`;
  }
  return `<div class="days jdays" role="group" aria-label="Выбор дня">${h}</div>`;
}
function vJournal() {
  const k = S.jDate, H = 88;
  const day = JDAY.filter(b => b.status !== "cancelled");
  const dayBrk = BUSY.filter(x => x.brk && x.date === k);
  let OPEN = SET.open, CLOSE = SET.close;
  day.concat(dayBrk).forEach(b => { OPEN = Math.min(OPEN, Math.floor(b.start / 60) * 60); CLOSE = Math.max(CLOSE, Math.ceil((b.start + b.dur) / 60) * 60); });
  CLOSE = Math.min(CLOSE, 1440);
  const revenue = day.reduce((n, b) => n + Number(b.total || 0), 0);
  const ARTS = ROLE === "master" && !shareView() ? SET.artists.filter(x => x.id === MY_ARTIST) : SET.artists;
  const cols = Math.max(1, ARTS.length);
  const colW = `((100% - 44px) / ${cols})`;
  let hours = "";
  for (let h = Math.floor(OPEN / 60); h <= Math.ceil(CLOSE / 60); h++) hours += `<div class="hour" style="top:${(h * 60 - OPEN) / 60 * H}px"><span>${h}:00</span></div>`;
  const vlines = ARTS.map((a, i) => `<div class="vline" style="left:calc(44px + ${i} * ${colW})"></div>`).join("");
  const blocks = day.map(b => {
    const i = Math.max(0, ARTS.findIndex(a => a.id === b.artist));
    const cls = b.status === "pending" ? "a-pending" : "a-confirmed";
    const svcs = (b.serviceNames || []).join(", ");
    const w = workHours(b.artist, k), off = !w || b.start < w[0] || b.start + b.dur > w[1];
    const bn = BNOTES[b.id] || {}, col = BK_COLORS[bn.color], ph = (PH_BY_B[b.id] || []).length;
    const cn = clientNoteText(CLIENT_DOCS[clientKey(b.name, b.phone).slice(0, 60)] || {});
    const noshow = bn.att === "noshow";
    const tint = noshow ? ";background:var(--soft2);box-shadow:none;color:var(--muted);opacity:.85" : col ? `;background:${col}33;box-shadow:inset 4px 0 0 ${col};color:var(--fg)` : "";
    const icons = (cn ? `<i class="ji" aria-label="Есть заметка">${ICON.note}</i>` : "") + (ph ? `<i class="ji" aria-label="Есть фото">${ICON.cam}</i>` : "") + (bn.pay ? `<i class="ji paid">оплачено</i>` : "");
    return `<button class="appt ${cls}" data-act="open" data-v="${esc(b.id)}" style="top:${(b.start - OPEN) / 60 * H + 2}px;height:${Math.max(40, b.dur / 60 * H - 4)}px;left:calc(44px + ${i} * ${colW} + 3px);width:calc(${colW} - 6px)${tint}" aria-label="${esc(b.name)}, ${hm(b.start)}, ${esc(svcs)}">
      <span style="font-weight:700;opacity:.85">${hm(b.start)}–${hm(b.start + b.dur)}${noshow ? " · НЕ ПРИШЛА" : bn.att === "came" ? " · пришла" : ""}${off ? " · вне графика" : ""}${icons ? `<span class="jicons">${icons}</span>` : ""}</span><b${noshow ? ' style="text-decoration:line-through"' : ""}>${esc(b.name)}</b><span>${esc(svcs)}</span>${cn ? `<span class="jnote">${esc(cn.slice(0, 60))}</span>` : ""}</button>`;
  }).join("");
  // master breaks / time off (grey blocks); tap to remove
  const brks = BUSY.filter(x => x.brk && x.date === k && ARTS.some(a => a.id === x.artist)).map(x => {
    const i = ARTS.findIndex(a => a.id === x.artist), mine = ROLE === "owner" || x.artist === MY_ARTIST, armed = S.armed === "brk:" + x.id;
    return `<button class="appt a-break" ${mine ? `data-act="${armed ? "brk-del" : "brk-arm"}" data-v="${esc(x.id)}"` : "disabled"} style="top:${(x.start - OPEN) / 60 * H + 2}px;height:${Math.max(22, x.dur / 60 * H - 4)}px;left:calc(44px + ${i} * ${colW} + 3px);width:calc(${colW} - 6px)" aria-label="Перерыв ${hm(x.start)}–${hm(x.start + x.dur)}">
      <span style="font-weight:700;opacity:.85">${hm(x.start)}–${hm(x.start + x.dur)}</span><b>${esc(x.label || "Перерыв")}</b>${armed ? `<span style="color:var(--bad);font-weight:700">Нажмите ещё раз — удалить</span>` : ""}</button>`; }).join("");
  const offs = ARTS.map((a, i) => { if (!SCHED_ON[a.id]) return "";
    const w = workHours(a.id, k), seg = (x, y) => y > x ? `<div class="j-off" style="top:${(x - OPEN) / 60 * H}px;height:${(y - x) / 60 * H}px;left:calc(44px + ${i} * ${colW});width:calc(${colW})"></div>` : "";
    return w ? seg(OPEN, Math.min(CLOSE, w[0])) + seg(Math.max(OPEN, w[1]), CLOSE) : seg(OPEN, CLOSE); }).join("")
    + (OPEN < SET.open ? `<div class="j-off" style="top:0;height:${(SET.open - OPEN) / 60 * H}px;left:44px;right:0"></div>` : "")
    + (CLOSE > SET.close ? `<div class="j-off" style="top:${(SET.close - OPEN) / 60 * H}px;height:${(CLOSE - SET.close) / 60 * H}px;left:44px;right:0"></div>` : "");
  const nm = nowMin();
  const nowLine = (k === todayKey() && nm >= OPEN && nm <= CLOSE) ? `<div class="now" style="top:${(nm - OPEN) / 60 * H}px"></div>` : "";
  return `<div class="jhead"><div><div class="step">Журнал записей</div><h1 class="h1">${esc(k === todayKey() ? "Сегодня, " + shortDate(k) : longDate(k))}</h1></div>
    <div class="btns"><button class="chip" data-act="sc-open" style="height:44px">График</button><button class="back" data-act="cal-open" aria-label="Календарь: месяц и год">${ICON.cal}</button></div></div>
  ${jDayStrip(k)}
  ${subBanner()}
  ${notifCard()}
  <div class="btns"><button class="btn" style="flex:2" data-act="mb-new">${ICON.plus}Записать клиента</button><button class="btn ghost" style="flex:1" data-act="brk-new">Перерыв</button></div>
  ${remCount() ? `<button class="rem-chip" data-act="go" data-v="remind">${ICON.bell}<span style="flex:1;text-align:left">Напомнить на завтра · ${remCount()} ${plural(remCount(), ["клиент", "клиента", "клиентов"])}</span><span aria-hidden="true">›</span></button>` : ""}
  <div class="stats"><span class="stat"><b>${day.length}</b> ${plural(day.length, ["запись", "записи", "записей"])}</span><span class="stat">Выручка: <b>${rub(revenue)}</b></span>${k !== todayKey() ? `<button class="stat" data-act="jtoday" style="font-weight:700;color:var(--accent)">К сегодняшнему дню</button>` : ""}</div>
  ${isClosed(k) && !day.length ? `<div class="empty">Выходной день. Можно записать клиента вне графика — кнопка «Записать клиента».</div>` : `
  ${isClosed(k) ? `<div class="note" style="margin:0">${ICON.info}<span>Выходной день по графику — записи вне графика.</span></div>` : ""}
  <div class="jgrid${S.jSlide ? " slide-" + S.jSlide : ""}" data-swipe="jday">
    <div class="jcols" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">${ARTS.map(a => `<span>${esc(a.name)}</span>`).join("")}</div>
    <div class="jbody" style="height:${(CLOSE - OPEN) / 60 * H + 8}px;margin-top:8px">${hours}${vlines}${offs}${k >= todayKey() && !isClosed(k) ? jSlots(ARTS, OPEN, CLOSE, H, colW, k) : ""}${blocks}${brks}${nowLine}</div>
  </div>`}
  <div class="legend"><span><i style="background:var(--accent-soft);outline:1.5px dashed var(--accent)"></i>Новая, ждёт подтверждения</span><span><i style="background:var(--accent-soft)"></i>Подтверждена</span></div>`;
}
/* ---------- staff: add a booking by hand (phone call / walk-in) ---------- */
/* ---- manual booking: own length (M.dur) and exact time; overlap shown with fixes, or booked anyway (M.force) ---- */
const mbSvcDur = M => M.sel.filter(svcById).reduce((n, id) => n + svcById(id).dur, 0);
const mbDur = M => M.dur || mbSvcDur(M);
const DUR_PRESETS = [60, 90, 120, 180];
function mbCheck(M) {
  const dur = mbDur(M), artist = ROLE === "master" ? MY_ARTIST : M.artist;
  if (!artist || !dur || M.time == null) return null;
  const t = M.time, end = t + dur, chair = M.sel.some(id => svcById(id) && svcById(id).cat === PEDI_CAT);
  const hit = BUSY.filter(b => b.artist === artist && b.date === M.date && t < b.start + b.dur && b.start < end).sort((a, b) => a.start - b.start)[0];
  const chairBad = chair && !chairFree(M.date, t, dur);
  const w = staffHours(artist, M.date), outside = !w || t < w[0] || end > w[1];
  if (!hit && !chairBad) return { ok: true, dur, end, outside, w };
  const res = { ok: false, dur, end, hit, chairBad, outside, w, fixes: [] };
  if (hit) {
    if (hit.start > t && hit.start - t >= 15) res.fixes.push({ act: "mb-fixdur", v: hit.start - t, label: `Сократить до ${durTxt(hit.start - t)} (до ${hm(hit.start)})` });
    const early = hit.start - dur;
    if (early >= (w ? w[0] : SET.open) && early !== t && artistFree(artist, M.date, early, dur) && (!chair || chairFree(M.date, early, dur))) res.fixes.push({ act: "mb-fixtime", v: early, label: `Начать в ${hm(early)}` });
    const late = hit.start + hit.dur;
    if (late + dur <= (w ? w[1] : SET.close) && late !== t && artistFree(artist, M.date, late, dur) && (!chair || chairFree(M.date, late, dur))) res.fixes.push({ act: "mb-fixtime", v: late, label: `Начать в ${hm(late)} (после этой записи)` });
  }
  return res;
}
const busyWho = id => { const l = [].concat(JDAY || [], MASTER_ALL || [], typeof CL_BOOK !== "undefined" && Array.isArray(CL_BOOK) ? CL_BOOK : []); const b = l.find(x => bz(x) === id) || l.find(x => x.id === id); return b && b.name ? b.name : ""; };
function vManual() {
  const M = S.mb, own = ROLE === "master";
  const sel = M.sel.filter(svcById), svcDur = mbSvcDur(M), dur = mbDur(M), total = sumFor(sel, M.artist);
  const chair = sel.some(id => svcById(id).cat === PEDI_CAT);
  const slots = M.artist && dur ? slotsFor(M.date, M.artist, dur, chair, true) : [];
  const cats = CATS.filter(c => SET.services.some(x => x.cat === c.id));
  const picked = M.picked && M.time != null;
  const pickedNote = !picked ? "" : !dur ? `<div class="note" style="margin:0">${ICON.info}<span>Время <b>${hm(M.time)}</b>${own ? "" : ", мастер <b>" + esc(artistName(M.artist)) + "</b>"} — выбрано в журнале. Выберите услуги.</span></div>`
    : "";
  return `${header("", "Запись клиента", "journal")}
  ${pickedNote}
  ${own ? "" : `<div class="card stack"><b>Мастер</b>${chips("mb-artist", SET.artists.map(a => [a.id, a.name]), M.artist, "Мастер")}</div>`}
  <div class="card stack"><b>Услуги</b>
    ${cats.map(c => `<div class="tiny muted" style="font-weight:700;margin-bottom:-4px">${esc(c.id)}</div>
      <div class="list">${SET.services.filter(x => x.cat === c.id).map(x => `<button class="opt" data-act="mb-svc" data-v="${esc(x.id)}" aria-pressed="${M.sel.includes(x.id)}" style="padding:10px 12px">
        <div class="optbody"><b>${esc(x.name)}</b><span class="tiny muted">${esc(durTxt(x.dur))} · ${rub(priceFor(x, M.artist))}</span></div><div class="check">${M.sel.includes(x.id) ? ICON.check : ""}</div></button>`).join("")}</div>`).join("")}
    ${sel.length ? `<div class="small" style="font-weight:600">Итого: ${esc(durTxt(svcDur))} · ${rub(total)}</div>` : ""}
  </div>
  ${sel.length ? `<div class="card stack" id="mbDurCard"><b>Сколько займёт</b>
    <div class="dur-step"><button type="button" class="dur-btn" data-act="mb-dur" data-v="-15" aria-label="Меньше на 15 минут" ${dur <= 15 ? "disabled" : ""}>−</button>
      <span class="stack" style="flex:1;text-align:center;gap:0"><b style="font-size:24px" aria-live="polite">${esc(durTxt(dur))}</b><span class="tiny muted">${M.dur && M.dur !== svcDur ? "по услугам: " + esc(durTxt(svcDur)) : "по услугам"}</span></span>
      <button type="button" class="dur-btn" data-act="mb-dur" data-v="15" aria-label="Больше на 15 минут" ${dur >= 480 ? "disabled" : ""}>+</button></div>
    <div class="chips chips-wrap" role="group" aria-label="Длительность">${[...new Set(DUR_PRESETS.concat(dur))].sort((a, b) => a - b).map(m => `<button type="button" class="chip" data-act="mb-durset" data-v="${m}" aria-pressed="${dur === m}">${esc(durTxt(m))}</button>`).join("")}</div>
    ${M.dur && M.dur !== svcDur ? `<button type="button" class="linkbtn" data-act="mb-durset" data-v="0" style="align-self:flex-start">Вернуть по услугам</button>` : ""}
  </div>` : ""}
  <div class="card stack"><b>Дата и время</b>
    <label class="field" for="mbDate">Дата<input id="mbDate" type="date" value="${esc(M.date)}" min="${todayKey()}"></label>
    ${!M.artist ? `<div class="small muted">Выберите мастера.</div>` : !dur ? `<div class="small muted">Выберите услуги — покажем свободное время.</div>`
      : `${isClosed(M.date) ? `<div class="small muted">Выходной день по графику — укажите точное время.</div>` : ""}${slots.length ? `<span class="small" style="font-weight:600">Свободное время${own ? "" : " · " + esc(artistName(M.artist))}</span><div class="slots">${slots.map(t => `<button class="slot" data-act="mb-time" data-v="${t}" aria-pressed="${M.time === t && !M.exact}">${hm(t)}</button>`).join("")}</div>`
        : isClosed(M.date) ? "" : `<div class="small muted">Свободных получасовых окон нет${chair ? " (или занято педикюрное кресло)" : ""} — укажите точное время.</div>`}
      <label class="field" for="mbExact">Или точное время
        <span class="exact-row"><input id="mbExact" type="time" step="300" value="${M.time != null ? hm(M.time) : ""}"${M.exact ? ' class="on"' : ""}>${M.time != null ? `<span class="small muted">до ${hm(M.time + dur)}</span>` : ""}</span></label>
      ${mbStatus(M)}`}
  </div>
  <div class="card stack"><b>Клиент</b>
    ${M.clientKey ? `<div class="picked"><span class="stack" style="gap:2px"><b>${esc(M.name)}${M.phone ? " · " + esc(M.phone) : ""}</b>${(() => { const c = clientList().find(x => x.key === M.clientKey); return c ? `<span class="tiny">${visitsTxt(c.visits)}${c.note ? " · " + esc(c.note) : ""}</span>` : ""; })()}</span><button class="linkbtn" data-act="mb-unpick">Другой</button></div>
    ${(() => { const c = clientList().find(x => x.key === M.clientKey), lb = c && lastVisitOf(c); return lb && (lb.services || []).some(svcById) && !M.repeatOf ? `<button class="btn sm ghost" data-act="mb-repeat" data-v="${esc(c.key)}">↻ Как в прошлый раз: ${esc((lb.serviceNames || []).join(", "))}</button>` : ""; })()}` : `
    <label class="field" for="mbName">Имя * <span class="tiny muted" style="font-weight:500">— или начните вводить, найдём в базе</span><input id="mbName" maxlength="60" autocomplete="off" value="${esc(M.name)}" placeholder="Имя клиента"></label>
    <div id="mbSugg">${mbSuggest()}</div>`}
    ${S.tried && !M.name.trim() ? `<div class="err">Укажите имя клиента</div>` : ""}
    ${M.clientKey ? "" : `<label class="field" for="mbSurname">Фамилия (необязательно)<input id="mbSurname" maxlength="30" autocomplete="off" value="${esc(M.surname || "")}" placeholder="Фамилия"></label>`}
    ${M.clientKey ? "" : `<label class="field" for="mbPhone">Телефон (необязательно)<input id="mbPhone" type="tel" inputmode="tel" maxlength="25" autocomplete="off" value="${esc(M.phone)}" placeholder="+7 900 000 00 00"></label>`}
    <label class="field" for="mbNote">Комментарий (необязательно)<input id="mbNote" maxlength="250" autocomplete="off" value="${esc(M.note)}" placeholder="Например: записалась по телефону"></label>
  </div>`;
}
// before / after working hours or on a day off: allowed, just said calmly
function outsideNote(M, c) {
  const nm = ROLE === "master" ? "Вы работаете" : esc(artistName(M.artist)) + " работает";
  const when = !c.w ? "Выходной день" : M.time < c.w[0] ? "До начала рабочего дня" : "После рабочего времени";
  return `<div class="info-box" role="status">${ICON.info}<span><b>${when}</b>${c.w ? ` (${nm} ${hm(c.w[0])}–${hm(c.w[1])})` : ""}. Можно записать — клиенты онлайн это время не увидят.</span></div>`;
}
function mbStatus(M) {
  const c = mbCheck(M); if (!c) return "";
  if (c.ok) return c.outside ? outsideNote(M, c) : `<div class="ok-box" role="status">${ICON.check}<span>${hm(M.time)}–${hm(c.end)} свободно</span></div>`;
  const who = c.hit ? busyWho(c.hit.id) : "";
  const head = c.hit ? `Пересекается с ${c.hit.brk ? "перерывом" : "записью"}${who ? ": " + esc(who) : ""}, ${hm(c.hit.start)}–${hm(c.hit.start + c.hit.dur)}`
    : "Занято педикюрное кресло";
  const over = c.hit ? Math.min(c.end, c.hit.start + c.hit.dur) - Math.max(M.time, c.hit.start) : 0;
  return `<div class="warn-box stack" role="alert"><b>${head}</b>
    ${c.hit ? `<span class="small">${hm(M.time)}–${hm(c.end)} заходит на ${esc(durTxt(over))} в ${c.hit.brk ? "перерыв" : "чужую запись"}.</span>` : ""}
    ${c.hit && c.chairBad ? `<span class="small">И педикюрное кресло в это время занято.</span>` : ""}
    ${c.fixes.map(f => `<button type="button" class="btn ghost sm" data-act="${f.act}" data-v="${f.v}">${esc(f.label)}</button>`).join("")}
    <label class="consent-row" for="mbForce" style="margin-top:2px"><input type="checkbox" id="mbForce" ${M.force ? "checked" : ""}><span>Всё равно записать${c.hit ? " (наложение)" : ""}</span></label></div>`;
}
const mbSlotOk = M => { const c = mbCheck(M); return !!c && (c.ok || !!M.force); };
const barManual = () => { const M = S.mb, ok = M && M.artist && M.sel.length && M.time != null && mbSlotOk(M), c = ok && mbCheck(M);
  return `<div class="cta wrap"><button class="btn" style="flex:1" data-act="mb-save" ${!ok || S.saving ? "disabled" : ""}>${S.saving ? "Сохраняем…" : ok ? "Записать на " + hm(M.time) + " · " + durTxt(mbDur(M)) + (c && !c.ok ? " · с наложением" : "") : M && M.sel.length && M.time != null && mbCheck(M) ? "Время пересекается — выберите вариант выше" : "Выберите услуги и время"}</button></div>`; };
async function saveManual() {
  const M = S.mb; S.tried = true;
  if (!M.name.trim()) { render(true); const e = document.getElementById("mbName"); if (e) e.focus(); return; }
  const sel = M.sel.filter(svcById), dur = Math.min(480, Math.max(5, Math.round(mbDur(M))));
  const chair = sel.some(id => svcById(id).cat === PEDI_CAT);
  const artist = ROLE === "master" ? MY_ARTIST : M.artist, c = mbCheck(M);
  if (!artist || !c || (!c.ok && !M.force)) { toast("Это время пересекается с другой записью. Выберите другое или отметьте «Всё равно записать»."); render(true); return; }
  const id = doc(SC("bookings")).id, now = Date.now();
  const data = { date: M.date, start: M.time, dur, artist, anyArtist: false, services: sel, serviceNames: sel.map(x => svcById(x).name),
    total: Math.round(sumFor(sel, artist)), name: fullName(M.name, M.surname), phone: M.phone.trim().slice(0, 25),
    note: M.note.trim().slice(0, 250), status: "confirmed", created: now, updated: now, ...(chair ? { chair: true } : {}) };
  S.saving = true; render(true);
  try {
    const cell = await busyCell(id); data.bz = cell.H;
    await logged(async () => {
      const batch = writeBatch(db);
      batch.set(SD("bookings", id), LOG_ON ? Object.assign({}, data, { log: [logLine("new", "записал(а) в кабинете")] }) : data);
      batch.set(SD("busy", cell.H), { date: data.date, start: data.start, dur, artist, ...(chair ? { chair: true } : {}), k: cell.k });
      await batch.commit();
    });
    toast("Клиент записан: " + data.name + ", " + hm(data.start));
    S.saving = false; S.tried = false; S.mb = null; S.jDate = data.date; watchJday(); go("journal"); return;
  } catch (err) { toast(errText(err)); }
  S.saving = false; render(true);
}
// empty half-hour cells in the journal: tap one to book a client for that master at that time
function jSlots(ARTS, OPEN, CLOSE, H, colW, k) {
  let out = "";
  ARTS.forEach((a, i) => {
    for (let t = OPEN; t < CLOSE; t += STEP) {
      out += `<button class="jslot" data-act="mb-at" data-v="${esc(a.id)}|${t}" style="top:${(t - OPEN) / 60 * H}px;height:${STEP / 60 * H}px;left:calc(44px + ${i} * ${colW});width:${colW}" aria-label="Записать клиента: ${esc(a.name)}, ${hm(t)}"><span>+ ${hm(t)}</span></button>`;
    }
  });
  return out;
}
/* ---------- master breaks / time off ---------- */
function vBreak() {
  const K = S.brk, own = ROLE === "master";
  const times = []; for (let t = SET.open; t < SET.close; t += STEP) times.push(t);
  const durs = []; for (let m = 15; m <= SET.close - SET.open; m += 15) durs.push(m);
  return `${header("", "Перерыв", "journal")}
  <p class="small muted" style="margin-top:-8px">Обед, личные дела, выходной — в это время клиенты не смогут записаться.</p>
  ${own ? "" : `<div class="card stack"><b>Мастер</b>${chips("brk-artist", SET.artists.map(a => [a.id, a.name]), K.artist, "Мастер")}</div>`}
  <div class="card stack">
    <label class="field" for="brkDate">Дата<input id="brkDate" type="date" value="${esc(K.date)}" min="${todayKey()}"></label>
    <div class="chips chips-wrap"><button class="chip" data-act="brk-all" aria-pressed="${K.allDay}">Весь день</button></div>
    ${K.allDay ? "" : `<div class="grid2">
      <label class="field" for="brkStart">С<select id="brkStart">${times.map(t => `<option value="${t}" ${t === K.start ? "selected" : ""}>${hm(t)}</option>`).join("")}</select></label>
      <label class="field" for="brkDur">Сколько<select id="brkDur">${durs.map(m => `<option value="${m}" ${m === K.dur ? "selected" : ""}>${durTxt(m)}</option>`).join("")}</select></label></div>
      <span class="tiny muted" style="margin-top:-4px">До ${hm(Math.min(SET.close, K.start + K.dur))}</span>`}
    <label class="field" for="brkLabel">Название (необязательно)<input id="brkLabel" maxlength="40" autocomplete="off" value="${esc(K.label)}" placeholder="Обед, личное, выходной…"></label>
    <label class="field" for="brkRep">Повторять<select id="brkRep">${[[1, "Только этот день"], [7, "Каждый рабочий день — 1 неделя"], [14, "Каждый рабочий день — 2 недели"], [30, "Каждый рабочий день — месяц"]].map(([n, l]) => `<option value="${n}" ${K.rep === n ? "selected" : ""}>${l}</option>`).join("")}</select></label>
  </div>
  ${S.brkErr ? `<div class="err-box" role="alert">${esc(S.brkErr)}</div>` : ""}
  <button class="btn" data-act="brk-save" ${S.saving ? "disabled" : ""}>${S.saving ? "Сохраняем…" : "Добавить перерыв"}</button>
  <p class="tiny muted">Убрать перерыв: нажмите на серый блок в журнале и ещё раз — для подтверждения.</p>`;
}
async function saveBreak() {
  const K = S.brk, artist = ROLE === "master" ? MY_ARTIST : K.artist; S.brkErr = "";
  if (!artist) { S.brkErr = "Выберите мастера"; render(true); return; }
  const start = K.allDay ? SET.open : K.start, dur = K.allDay ? SET.close - SET.open : Math.min(K.dur, SET.close - K.start);
  if (dur <= 0) { S.brkErr = "Проверьте время"; render(true); return; }
  const days = []; let d = K.date;
  for (let i = 0; days.length < (K.rep === 1 ? 1 : 400) && i < K.rep; i++, d = addDays(d, 1)) { if (K.rep === 1 || !isClosed(d)) days.push(d); }
  const clash = days.filter(day => !artistFree(artist, day, start, dur));
  if (K.rep === 1 && clash.length) { S.brkErr = "На это время уже есть запись или перерыв. Перенесите запись или выберите другое время."; render(true); return; }
  const ok = days.filter(day => !clash.includes(day));
  S.saving = true; render(true);
  try {
    const batch = writeBatch(db);
    ok.forEach(day => batch.set(doc(SC("busy")), { date: day, start, dur, artist, brk: true, label: (K.label || "").trim().slice(0, 40) }));
    await batch.commit();
    toast(ok.length === 1 ? "Перерыв добавлен" : "Добавлено перерывов: " + ok.length + (clash.length ? " (пропущено дней с записями: " + clash.length + ")" : ""));
    S.saving = false; S.brk = null; S.jDate = K.date; watchJday(); go("journal"); return;
  } catch (err) { S.brkErr = errText(err); }
  S.saving = false; render(true);
}
/* ---------- month / year calendar: overview + days off and breaks for many days at once ---------- */
const MON_N = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const ymd = (y, m, d) => y + "-" + String(m + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
function calArtists() { const C = S.cal; return ROLE === "master" ? [MY_ARTIST] : C.artist === "*" ? SET.artists.map(a => a.id) : [C.artist]; }
function dayInfo(k, aids) {
  const its = BUSY.filter(x => x.date === k && aids.includes(x.artist));
  const brk = its.filter(x => x.brk), off = aids.length && aids.every(a => brk.some(x => x.artist === a && x.start <= SET.open && x.start + x.dur >= SET.close));
  return { n: its.filter(x => !x.brk).length, brk: brk.length, off };
}
function monthGrid(y, m, mini) {
  const C = S.cal, aids = calArtists(), first = new Date(y, m, 1), lead = (first.getDay() + 6) % 7, days = new Date(y, m + 1, 0).getDate(), today = todayKey();
  let h = mini ? "" : ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map(d => `<span class="cal-wd">${d}</span>`).join("");
  for (let i = 0; i < lead; i++) h += `<span></span>`;
  for (let d = 1; d <= days; d++) {
    const k = ymd(y, m, d), past = k < today, closed = isClosed(k), I = dayInfo(k, aids), sel = C.sel.includes(k);
    const cls = "cal-d" + (past ? " past" : "") + (closed ? " closed" : "") + (I.off ? " off" : I.brk ? " brk" : "") + (k === today ? " today" : "") + (sel ? " sel" : "");
    if (mini) { h += `<span class="${cls}">${d}</span>`; continue; }
    const sub = I.off ? "выходной" : closed ? "закрыто" : [I.n ? I.n + " зап." : "", I.brk ? "перерыв" : ""].filter(Boolean).join(" · ");
    h += past ? `<span class="${cls}"><b>${d}</b></span>`
      : `<button class="${cls}" data-act="cal-day" data-v="${k}" aria-pressed="${sel}" aria-label="${d} ${MONG[m]}${sub ? ", " + sub : ""}"><b>${d}</b><i>${esc(sub)}</i></button>`;
  }
  return `<div class="${mini ? "cal-mini" : "cal-grid"}">${h}</div>`;
}
function vCal() {
  const C = S.cal, [y, m] = C.ym.split("-").map(Number), own = ROLE === "master";
  const artChips = own ? "" : `<div class="card stack" style="padding:12px 14px"><b class="small">Мастер</b>${chips("cal-artist", [["*", SET.artists.length > 1 ? "Все мастера" : "Салон"]].concat(SET.artists.length > 1 ? SET.artists.map(a => [a.id, a.name]) : []), C.artist, "Мастер")}</div>`;
  const nav = C.mode === "year"
    ? `<div class="jhead"><h2 class="h2" style="margin:0">${y} год</h2><div class="btns"><button class="back" data-act="cal-y" data-v="-1" aria-label="Предыдущий год">${ICON.back}</button><button class="back" data-act="cal-y" data-v="1" aria-label="Следующий год">${ICON.next}</button></div></div>`
    : `<div class="jhead"><h2 class="h2" style="margin:0">${MON_N[m - 1]} ${y}</h2><div class="btns"><button class="back" data-act="cal-m" data-v="-1" aria-label="Предыдущий месяц">${ICON.back}</button><button class="back" data-act="cal-m" data-v="1" aria-label="Следующий месяц">${ICON.next}</button></div></div>`;
  const body = C.mode === "year"
    ? `<div class="cal-year">${MON_N.map((nm, i) => `<button class="card cal-ym" data-act="cal-goto" data-v="${y}-${String(i + 1).padStart(2, "0")}"><b class="small">${nm}</b>${monthGrid(y, i, true)}</button>`).join("")}</div>
       <p class="tiny muted">Нажмите на месяц, чтобы открыть его и выбрать дни.</p>`
    : `${monthGrid(y, m - 1, false)}
       <div class="chips chips-wrap"><button class="chip" data-act="cal-range" aria-pressed="${!!C.range}">${C.range && C.rangeFrom ? "Период: выберите последний день" : "Выбрать период"}</button><button class="chip" data-act="cal-allwork">Все рабочие дни месяца</button>${C.sel.length ? `<button class="chip" data-act="cal-clear">Снять выбор</button>` : ""}</div>`;
  const n = C.sel.length, aids = calArtists();
  const hasBrk = C.sel.some(k => dayInfo(k, aids).brk);
  const times = []; for (let t = SET.open; t < SET.close; t += STEP) times.push(t);
  const durs = []; for (let mm = 15; mm <= SET.close - SET.open; mm += 15) durs.push(mm);
  const panel = !n ? `<p class="tiny muted">Нажимайте на дни, чтобы выбрать их (можно в разных месяцах), затем добавьте выходной или перерыв сразу на все.</p>` : `
  <div class="card stack cal-panel">
    <b>Выбрано: ${n} ${plural(n, ["день", "дня", "дней"])}</b><span class="tiny muted">${esc(C.sel.slice().sort().slice(0, 6).map(k => +k.slice(8) + " " + MONG[+k.slice(5, 7) - 1].slice(0, 3)).join(", "))}${n > 6 ? " …" : ""}${own ? "" : " · " + esc(C.artist === "*" ? (SET.artists.length > 1 ? "все мастера" : "салон") : artistName(C.artist))}</span>
    <div class="chips chips-wrap"><button class="chip" data-act="cal-kind" data-v="off" aria-pressed="${C.kind === "off"}">Выходной (весь день)</button><button class="chip" data-act="cal-kind" data-v="brk" aria-pressed="${C.kind === "brk"}">Перерыв</button></div>
    ${C.kind === "brk" ? `<div class="grid2"><label class="field" for="calStart">С<select id="calStart">${times.map(t => `<option value="${t}" ${t === C.start ? "selected" : ""}>${hm(t)}</option>`).join("")}</select></label>
      <label class="field" for="calDur">Сколько<select id="calDur">${durs.map(mm => `<option value="${mm}" ${mm === C.dur ? "selected" : ""}>${durTxt(mm)}</option>`).join("")}</select></label></div>` : ""}
    <label class="field" for="calLabel">Название (необязательно)<input id="calLabel" maxlength="40" autocomplete="off" value="${esc(C.label || "")}" placeholder="${C.kind === "off" ? "Отпуск, праздник…" : "Обед…"}"></label>
    ${S.calErr ? `<div class="err-box" role="alert">${esc(S.calErr)}</div>` : ""}
    <button class="btn" data-act="cal-save" ${S.saving ? "disabled" : ""}>${S.saving ? "Сохраняем…" : (C.kind === "off" ? "Сделать выходными" : "Добавить перерыв") + " — " + n + " " + plural(n, ["день", "дня", "дней"])}</button>
    ${hasBrk ? `<button class="btn ghost" data-act="${S.armed === "cal-del" ? "cal-del" : "cal-arm"}" ${S.saving ? "disabled" : ""} style="color:var(--bad)">${S.armed === "cal-del" ? "Нажмите ещё раз — убрать перерывы и выходные" : "Убрать перерывы и выходные в эти дни"}</button>` : ""}
    <span class="tiny muted">Дни, где у мастера уже есть клиенты в это время, пропускаются — записи не теряются.</span>
  </div>`;
  return `${header("", "Календарь", "journal")}
  <div class="chips" role="group" aria-label="Вид"><button class="chip" data-act="cal-mode" data-v="month" aria-pressed="${C.mode !== "year"}">Месяц</button><button class="chip" data-act="cal-mode" data-v="year" aria-pressed="${C.mode === "year"}">Год</button></div>
  ${artChips}${nav}${body}
  <div class="legend"><span><i class="cal-lg off"></i>Выходной</span><span><i class="cal-lg brk"></i>Перерыв</span><span><i class="cal-lg sel"></i>Выбрано</span></div>
  ${panel}`;
}
function calReadForm() {
  const C = S.cal; if (!C) return;
  const a = document.getElementById("calStart"), b = document.getElementById("calDur"), l = document.getElementById("calLabel");
  if (a) C.start = Number(a.value); if (b) C.dur = Number(b.value); if (l) C.label = l.value;
}
async function saveCalBulk() {
  calReadForm(); const C = S.cal; S.calErr = "";
  const aids = calArtists().filter(Boolean); if (!aids.length) { S.calErr = "Выберите мастера"; render(true); return; }
  const start = C.kind === "off" ? SET.open : C.start, dur = C.kind === "off" ? SET.close - SET.open : Math.min(C.dur, SET.close - C.start);
  if (dur <= 0) { S.calErr = "Проверьте время"; render(true); return; }
  const label = (C.label || "").trim().slice(0, 40) || (C.kind === "off" ? "Выходной" : "");
  const add = [], clash = [], dup = [];
  C.sel.slice().sort().forEach(k => aids.forEach(a => {
    const same = BUSY.some(x => x.brk && x.artist === a && x.date === k && x.start <= start && x.start + x.dur >= start + dur);
    if (same) dup.push(k); else if (!artistFree(a, k, start, dur)) clash.push(k); else add.push({ date: k, start, dur, artist: a, brk: true, label });
  }));
  if (!add.length) { S.calErr = clash.length ? "Во все выбранные дни у мастера уже есть клиенты в это время — ничего не добавлено." : "Эти дни уже отмечены."; render(true); return; }
  S.saving = true; render(true);
  try {
    for (let i = 0; i < add.length; i += 400) { const batch = writeBatch(db); add.slice(i, i + 400).forEach(x => batch.set(doc(SC("busy")), x)); await batch.commit(); }
    const skipped = [...new Set(clash)].length;
    toast((C.kind === "off" ? "Выходных добавлено: " : "Перерывов добавлено: ") + add.length + (skipped ? " · пропущено дней с клиентами: " + skipped : ""));
    C.sel = []; C.label = "";
  } catch (err) { S.calErr = errText(err); }
  S.saving = false; render(true);
}
async function delCalBulk() {
  const C = S.cal, aids = calArtists(); S.armed = null;
  const del = BUSY.filter(x => x.brk && C.sel.includes(x.date) && aids.includes(x.artist) && (ROLE === "owner" || x.artist === MY_ARTIST));
  if (!del.length) { render(true); return; }
  S.saving = true; render(true);
  try {
    for (let i = 0; i < del.length; i += 400) { const batch = writeBatch(db); del.slice(i, i + 400).forEach(x => batch.delete(SD("busy", x.id))); await batch.commit(); }
    toast("Убрано перерывов и выходных: " + del.length); C.sel = [];
  } catch (err) { S.calErr = errText(err); }
  S.saving = false; render(true);
}
/* ================= «Ссылка для клиентов»: share the booking link, QR code, poster, masters' own links ================= */
const clientLink = aid => { const u = appLink().split("#")[0]; return aid ? u + (u.includes("?") ? "&" : "?") + "m=" + encodeURIComponent(aid) : u; };
const shareText = () => (S.shareTxt != null ? S.shareTxt : "Записывайтесь онлайн в «" + ((SET && SET.name) || "салон") + "» 💅 Выбирайте мастера и удобное время: " + clientLink());
let QRLIB = null;
function loadQr() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  return QRLIB || (QRLIB = new Promise((ok, bad) => { const sc = document.createElement("script"); sc.src = "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js";
    sc.onload = () => window.qrcode ? ok(window.qrcode) : bad(new Error("qr")); sc.onerror = () => { QRLIB = null; bad(new Error("Не удалось сделать QR-код. Проверьте интернет.")); }; document.head.appendChild(sc); }));
}
function qrMatrix(text) { const q = window.qrcode(0, "M"); q.addData(text); q.make(); const n = q.getModuleCount(), m = []; for (let r = 0; r < n; r++) { m.push([]); for (let c = 0; c < n; c++) m[r].push(q.isDark(r, c)); } return m; }
function qrSvg(text) {
  if (!window.qrcode) { loadQr().then(() => renderSoon(true)).catch(() => {}); return `<div class="qr-ph" aria-hidden="true"></div>`; }
  const m = qrMatrix(text), n = m.length; let d = "";
  m.forEach((row, r) => row.forEach((on, c) => { if (on) d += `M${c + 2} ${r + 2}h1v1h-1z`; }));
  return `<svg class="qr" viewBox="0 0 ${n + 4} ${n + 4}" role="img" aria-label="QR-код ссылки на онлайн-запись" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#1F1A1C"/></svg>`;
}
const shareBtns = (url, text) => `<div class="msgbtns">
    <a class="btn sm ghost msg-wa" href="${esc("https://wa.me/?text=" + encodeURIComponent(text))}" target="_blank" rel="noopener">${ICON.wa}WhatsApp</a>
    <a class="btn sm ghost msg-tg" href="${esc("https://t.me/share/url?url=" + encodeURIComponent(url) + "&text=" + encodeURIComponent(text.replace(url, "").trim()))}" target="_blank" rel="noopener">${ICON.tg}Telegram</a>
    ${maxBtn("", text, "")}
    <a class="btn sm ghost msg-vk" href="${esc("https://vk.com/share.php?url=" + encodeURIComponent(url))}" target="_blank" rel="noopener"><b class="vk-ic" aria-hidden="true">VK</b>ВКонтакте</a></div>`;
function vShare() {
  const url = clientLink(), txt = shareText();
  return `${header("", "Ссылка для клиентов", "settings")}
  <div class="card stack">
    <div class="linkbox" style="user-select:all">${esc(url)}</div>
    <div class="btns"><button class="btn sm ghost" data-act="copy" data-v="${esc(url)}">Копировать</button><button class="btn sm" data-act="share-native" data-v="${esc(url)}">Поделиться</button></div>
    ${shareBtns(url, txt)}
  </div>
  <div class="card row" style="gap:14px;align-items:center">
    <div class="qr-box">${qrSvg(url)}</div>
    <div class="stack" style="gap:6px;flex:1"><b>QR-код для салона</b><span class="tiny muted">На кассу, зеркало, визитки. Клиент наводит камеру, и открывается запись.</span>
      <button class="btn sm ghost" data-act="qr-poster" ${S.saving ? "disabled" : ""}>${S.saving ? "Готовим…" : "Скачать для печати"}</button></div>
  </div>
  <div class="card stack"><b class="small">Готовый текст для соцсетей и рассылки</b>
    <textarea id="shareTxt" rows="3" maxlength="400" aria-label="Текст со ссылкой">${esc(txt)}</textarea>
    <button class="btn sm ghost" data-act="share-copytxt">Копировать текст</button></div>
  ${SET.artists.length > 1 ? `<div class="card stack" style="gap:10px"><b class="small">Личные ссылки мастеров</b><span class="tiny muted" style="margin-top:-6px">Клиент сразу попадает в запись к этому мастеру. Мастер может отправить её своим клиентам.</span>
    ${SET.artists.map(a => { const u = clientLink(a.id); return `<div class="row" style="gap:10px">${avatar(a.id, a.name, 36)}<b style="flex:1;min-width:0">${esc(a.name)}</b>
      <button class="btn sm ghost mlink" data-act="copy" data-v="${esc(u)}">Копировать</button>
      <button class="btn sm ghost mlink" data-act="share-native" data-v="${esc(u)}" data-t="${esc("Запись к мастеру " + bareName(a.name) + " в «" + SET.name + "»: " + u)}">Отправить</button></div>`; }).join("")}</div>` : ""}`;
}
// printable A5 poster (1240×1748 px at 150 dpi): logo, name, address, QR, «Записаться онлайн»
async function qrPoster() {
  await loadQr();
  const W = 1240, H = 1748, cv = document.createElement("canvas"); cv.width = W; cv.height = H; const g = cv.getContext("2d");
  const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, "#FBF7F4"); grd.addColorStop(1, "#F4E6EB"); g.fillStyle = grd; g.fillRect(0, 0, W, H);
  g.textAlign = "center"; g.fillStyle = "#1F1A1C";
  let logoIm = null;
  if (SET.logo) { try { logoIm = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = SET.logo; }); } catch (e) {} }
  const contentH = (logoIm ? 280 : 0) + 130 + (SET.area ? 70 : 0) + 20 + 720 + 190;
  let y = Math.max(90, Math.round((H - contentH) / 2) - 40);
  if (logoIm) { try { const im = logoIm, sz = 220, r = Math.min(sz / im.width, sz / im.height);
    g.drawImage(im, (W - im.width * r) / 2, y + (sz - im.height * r) / 2, im.width * r, im.height * r); y += sz + 60; } catch (e) { y += 20; } }
  const fit = (t, size, weight, fam, maxW) => { let f = size; do { g.font = `${weight} ${f}px ${fam}`; f -= 4; } while (g.measureText(t).width > maxW && f > 30); };
  g.fillStyle = "#1F1A1C"; fit(SET.name || "Салон", 92, 600, "Lora, Georgia, serif", W - 160); g.fillText(SET.name || "Салон", W / 2, y + 70); y += 130;
  if (SET.area) { g.fillStyle = "#5E5357"; fit(SET.area, 40, 500, "Manrope, Arial, sans-serif", W - 160); g.fillText(SET.area, W / 2, y); y += 70; }
  const m = qrMatrix(clientLink()), n = m.length, box = 720, cell = Math.floor((box - 80) / n), qs = cell * n, bx = (W - box) / 2, by = y + 20;
  g.fillStyle = "#fff"; g.shadowColor = "rgba(138,31,75,.18)"; g.shadowBlur = 40; g.beginPath(); if (g.roundRect) g.roundRect(bx, by, box, box, 48); else g.rect(bx, by, box, box); g.fill(); g.shadowBlur = 0;
  g.fillStyle = "#1F1A1C"; const ox = (W - qs) / 2, oy = by + (box - qs) / 2;
  m.forEach((row, r) => row.forEach((on, c) => { if (on) g.fillRect(ox + c * cell, oy + r * cell, cell, cell); }));
  y = by + box + 120; g.fillStyle = "#8A1F4B"; g.font = "700 64px Manrope, Arial, sans-serif"; g.fillText("Записаться онлайн", W / 2, y);
  g.fillStyle = "#5E5357"; g.font = "500 38px Manrope, Arial, sans-serif"; g.fillText("Наведите камеру телефона на код", W / 2, y + 70);
  const blob = await new Promise(ok => cv.toBlob(ok, "image/png")), name = "QR-" + ((SET.name || "salon").replace(/[\\/:*?"<>|]+/g, " ").trim()) + ".png";
  window.__lastPoster = blob;
  let file = null; try { file = new File([blob], name, { type: "image/png" }); } catch (e) {}
  if (file && navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad/i.test(navigator.userAgent)) { try { await navigator.share({ files: [file], title: name }); return "shared"; } catch (e) { if (e && e.name === "AbortError") return "cancel"; } }
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  return "saved";
}
/* ---------- «График работы»: open days and hours for online booking (like DIKIDI) ---------- */
function vSched() {
  const C = S.sc, aid = C.artist, [y, m] = C.ym.split("-").map(Number), own = ROLE === "master";
  const first = new Date(y, m - 1, 1), lead = (first.getDay() + 6) % 7, nd = new Date(y, m, 0).getDate(), today = todayKey(), on = !!SCHED_ON[aid];
  let g = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map(d => `<span class="cal-wd">${d}</span>`).join("");
  for (let i = 0; i < lead; i++) g += "<span></span>";
  for (let d = 1; d <= nd; d++) {
    const k = ymd(y, m - 1, d), w = (SCHED[aid] || {})[k], past = k < today, sel = C.sel.includes(k), off = !past && fullOff(aid, k).length;
    const sub = off ? "выходной" : w ? hm(w[0]).replace(":00", "") + "–" + hm(w[1]).replace(":00", "") : "";
    g += past ? `<span class="cal-d past${w ? " sc-on" : ""}"><b>${d}</b><i>${sub}</i></span>`
      : `<button class="cal-d${w ? " sc-on" : ""}${off ? " sc-off" : ""}${sel ? " sel" : ""}${k === today ? " today" : ""}" data-act="sc-day" data-v="${k}" aria-pressed="${sel}" aria-label="${d} ${MONG[m - 1]}${w ? ", работаю " + hm(w[0]) + "–" + hm(w[1]) : ", не работаю"}"><b>${d}</b><i>${sub}</i></button>`;
  }
  const times = []; for (let t = 6 * 60; t <= 23 * 60; t += 30) times.push(t);
  const n = C.sel.length, anyOpen = C.sel.some(k => (SCHED[aid] || {})[k]);
  const opened = Object.keys(SCHED[aid] || {}).filter(k => k >= today).length;
  const blocked = Object.keys(SCHED[aid] || {}).filter(k => k >= today && fullOff(aid, k).length).sort();
  return `${header("", "График работы", "journal")}
  ${own ? "" : `<div class="card stack" style="padding:12px 14px"><b class="small">Мастер</b>${chips("sc-artist", SET.artists.map(a => [a.id, a.name]), aid, "Мастер")}</div>`}
  <div class="card stack" style="gap:8px"><b class="small">Онлайн-запись ${own ? "ко мне" : "к мастеру"}</b>
    <div class="seg" role="group" aria-label="Когда можно записаться"><button data-act="sc-mode" data-v="0" aria-pressed="${!on}">Все рабочие дни салона</button><button data-act="sc-mode" data-v="1" aria-pressed="${on}">Только по графику</button></div>
    <span class="tiny muted">${on ? (opened ? "Клиенты видят только открытые дни и часы." : "⚠ Нет открытых дней — клиенты сейчас не могут записаться. Выберите дни ниже и нажмите «Открыть».") : "Сейчас клиенты видят все рабочие дни салона. Включите «Только по графику», чтобы открывать дни самостоятельно."}</span></div>
  ${blocked.length ? `<div class="card stack" role="alert" style="gap:8px;border:2px solid var(--bad)"><b>На ${blocked.length} ${plural(blocked.length, ["открытом дне", "открытых днях", "открытых днях"])} стоит «Выходной»</b>
    <span class="small muted">Поэтому клиенты не могут записаться в эти дни (${esc(blocked.slice(0, 5).map(k => +k.slice(8) + " " + MONG[+k.slice(5, 7) - 1].slice(0, 3)).join(", "))}${blocked.length > 5 ? "…" : ""}). Уберите выходные, если в эти дни ${own ? "вы работаете" : "мастер работает"}.</span>
    <button class="btn" data-act="sc-unblock" ${S.saving ? "disabled" : ""}>Убрать «Выходной» в открытые дни</button></div>` : ""}
  <div class="jhead"><h2 class="h2" style="margin:0">${MON_N[m - 1]} ${y}</h2><div class="btns"><button class="back" data-act="sc-m" data-v="-1" aria-label="Предыдущий месяц">${ICON.back}</button><button class="back" data-act="sc-m" data-v="1" aria-label="Следующий месяц">${ICON.next}</button></div></div>
  <div class="cal-grid sc-grid">${g}</div>
  <div class="chips chips-wrap"><button class="chip" data-act="sc-pick" data-v="wd">Будни месяца</button><button class="chip" data-act="sc-pick" data-v="all">Все дни месяца</button>${n ? `<button class="chip" data-act="sc-pick" data-v="none">Снять выбор</button>` : ""}</div>
  ${n ? `<div class="card stack cal-panel">
    <b>Выбрано: ${n} ${plural(n, ["день", "дня", "дней"])}</b>
    <div class="grid2"><label class="field" for="scS">С<select id="scS">${times.map(t => `<option value="${t}" ${t === C.s ? "selected" : ""}>${hm(t)}</option>`).join("")}</select></label>
      <label class="field" for="scE">До<select id="scE">${times.map(t => `<option value="${t}" ${t === C.e ? "selected" : ""}>${hm(t)}</option>`).join("")}</select></label></div>
    ${S.scErr ? `<div class="err-box" role="alert">${esc(S.scErr)}</div>` : ""}
    <button class="btn" data-act="sc-save" ${S.saving ? "disabled" : ""}>${S.saving ? "Сохраняем…" : "Открыть для записи"}</button>
    ${anyOpen ? `<button class="btn ghost" data-act="sc-close" ${S.saving ? "disabled" : ""}>Закрыть выбранные дни</button>` : ""}
    <span class="tiny muted">Записи, которые уже есть, не удаляются. Перерывы и выходные внутри дня ставятся кнопкой «Перерыв».</span>
  </div>` : `<p class="tiny muted">Нажмите на дни, чтобы выбрать их (можно сразу несколько), затем укажите часы и нажмите «Открыть для записи».</p>`}
  <div class="legend"><span><i class="cal-lg" style="background:var(--accent-soft);border-color:var(--accent)"></i>Открыт для записи</span><span><i class="cal-lg"></i>Не работает</span></div>`;
}
function scReadForm() { const a = document.getElementById("scS"), b = document.getElementById("scE"); if (a) S.sc.s = Number(a.value); if (b) S.sc.e = Number(b.value); }
async function scWrite(change) {   // change: { "YYYY-MM-DD": [s, e] | null }
  const aid = S.sc.artist, byMonth = {};
  Object.keys(change).forEach(k => { (byMonth[k.slice(0, 7)] = byMonth[k.slice(0, 7)] || {})[k.slice(8)] = change[k]; });
  const batch = writeBatch(db);
  Object.entries(byMonth).forEach(([ym, ch]) => {
    const days = {}; Object.entries(SCHED[aid] || {}).forEach(([k, w]) => { if (k.startsWith(ym + "-")) days[k.slice(8)] = w; });
    Object.entries(ch).forEach(([dd, w]) => { if (w) days[dd] = w; else delete days[dd]; });
    const ref = SD("sched", aid + "~" + ym);
    if (Object.keys(days).length) batch.set(ref, { artist: aid, ym, days, updated: Date.now() }); else batch.delete(ref);
  });
  let removed = 0;
  Object.entries(change).forEach(([k, w]) => { if (w) fullOff(aid, k).forEach(x => { batch.delete(SD("busy", x.id)); removed++; }); });
  await batch.commit();
  S.scRemoved = removed;
  const o = SCHED[aid] || (SCHED[aid] = {}); Object.entries(change).forEach(([k, w]) => { if (w) o[k] = w; else delete o[k]; });
}
/* ---------- reschedule a booking (new date / time) ---------- */
function vResched() {
  const R = S.rs, b = R && findBooking(R.id);
  if (!b) return vJournal();
  const sel = R.sel.filter(svcById), chair = sel.some(id => svcById(id).cat === PEDI_CAT);
  const dur = R.dur || b.dur, total = sumFor(sel, b.artist);
  const slots = slotsFor(R.date, b.artist, dur, chair, true, bz(b));
  const cats = CATS.filter(c => SET.services.some(x => x.cat === c.id));
  return `${header("", "Изменить запись", "journal")}
  <div class="card stack" style="gap:4px"><b>${esc(b.name)}</b><span class="small muted">Сейчас: ${esc(shortDate(b.date))} в ${hm(b.start)}–${hm(b.start + b.dur)} · ${esc((b.serviceNames || []).join(", "))} · ${rub(b.total)} · мастер ${esc(artistName(b.artist))}</span></div>
  <div class="card stack"><b>Услуги</b>
    ${cats.map(c => `<div class="tiny muted" style="font-weight:700;margin-bottom:-4px">${esc(c.id)}</div>
      <div class="list">${SET.services.filter(x => x.cat === c.id).map(x => `<button class="opt" data-act="rs-svc" data-v="${esc(x.id)}" aria-pressed="${R.sel.includes(x.id)}" style="padding:10px 12px">
        <div class="optbody"><b>${esc(x.name)}</b><span class="tiny muted">${esc(durTxt(x.dur))} · ${rub(priceFor(x, b.artist))}</span></div><div class="check">${R.sel.includes(x.id) ? ICON.check : ""}</div></button>`).join("")}</div>`).join("")}
    ${sel.length ? `<div class="small" style="font-weight:600">Итого: ${rub(total)}</div>` : `<div class="err">Выберите хотя бы одну услугу</div>`}
  </div>
  <div class="card stack"><b>Сколько займёт визит</b>
    <label class="field" for="rsDur">Длительность<select id="rsDur">${durOptions(dur)}</select></label>
    <span class="tiny muted" style="margin-top:-4px">Мастер знает клиента лучше: можно сделать визит короче или длиннее.</span></div>
  <div class="card stack"><b>Дата и время</b>
    <label class="field" for="rsDate">Дата<input id="rsDate" type="date" value="${esc(R.date)}" min="${todayKey()}"></label>
    ${isClosed(R.date) ? `<div class="small muted">Выходной день.</div>`
      : slots.length ? `<div class="slots">${slots.map(t => `<button class="slot" data-act="rs-time" data-v="${t}" aria-pressed="${R.time === t}">${hm(t)}</button>`).join("")}</div>`
      : `<div class="small muted">На этот день нет свободного времени у мастера${chair ? " (или занято педикюрное кресло)" : ""}.</div>`}
  </div>
  <p class="tiny muted">Клиент получит уведомление, если включил напоминания. Можно также написать ему в WhatsApp, Telegram или SMS — кнопки появятся после переноса.</p>`;
}
const barResched = () => { const R = S.rs, ok = R && R.time != null && R.sel.filter(svcById).length && !(R.date === R.oldDate && R.time === R.oldTime && R.dur === R.oldDur && R.sel.join() === R.oldSel);
  return `<div class="cta wrap"><button class="btn" style="flex:1" data-act="rs-save" ${!ok || S.saving ? "disabled" : ""}>${S.saving ? "Сохраняем…" : ok ? "Сохранить: " + esc(shortDate(R.date)) + ", " + hm(R.time) + "–" + hm(R.time + R.dur) : "Выберите время"}</button></div>`; };
async function saveResched() {
  const R = S.rs, b = findBooking(R.id); if (!b || R.time == null) return;
  const sel = R.sel.filter(svcById); if (!sel.length) return;
  const chair = sel.some(id => svcById(id).cat === PEDI_CAT);
  if (!artistFree(b.artist, R.date, R.time, R.dur, bz(b)) || (chair && !chairFree(R.date, R.time, R.dur, bz(b)))) { toast("Это время уже занято. Выберите другое."); R.time = null; render(true); return; }
  S.saving = true; render(true);
  try {
    const svcChanged = sel.join() !== R.oldSel;
    const moved = b.date !== R.date || b.start !== R.time;
    const det = (moved ? shortDate(b.date) + " " + hm(b.start) + " → " + shortDate(R.date) + " " + hm(R.time) : "") + (svcChanged ? (moved ? "; " : "") + "услуги: " + sel.map(x => svcById(x).name).join(", ") : "");
    await logged(async () => {
      const batch = writeBatch(db);
      batch.update(SD("bookings", b.id), withLog(Object.assign({ date: R.date, start: R.time, dur: R.dur, updated: Date.now() },
        svcChanged ? { services: sel, serviceNames: sel.map(x => svcById(x).name), total: Math.round(sumFor(sel, b.artist)), chair } : {}), moved ? "move" : "edit", det));
      batch.update(SD("busy", bz(b)), Object.assign({ date: R.date, start: R.time, dur: R.dur }, svcChanged ? { chair } : {}));
      await batch.commit();
    });
    pushEvent(b.id, "move", "staff");
    toast("Запись изменена: " + shortDate(R.date) + ", " + hm(R.time) + "–" + hm(R.time + R.dur));
    S.saving = false; S.rs = null; S.jDate = R.date; watchJday(); S.view = "journal"; S.sheet = b.id; render(false); return;
  } catch (err) { toast(errText(err)); }
  S.saving = false; render(true);
}
function vInbox() {
  const pending = PENDING.slice().sort((a, b) => (b.created || 0) - (a.created || 0));
  const recent = RECENT.filter(b => b.status !== "pending").slice(0, 10);
  const fresh = NEWB.filter(b => b.status === "confirmed").sort((a, b) => (b.created || 0) - (a.created || 0));
  if (S.view === "inbox") { const mx = Math.max(inboxSeen, ...NEWB.map(b => b.created || 0)); if (mx > inboxSeen) { inboxSeen = mx; lsSet(lsk("nb-inbox-seen"), mx); } }
  const ago = t => { if (!t || t < 1577836800000) return ""; const m = Math.round((Date.now() - t) / 60000); if (m < 1) return "только что"; if (m < 60) return m + " мин назад"; if (m < 1440) return Math.round(m / 60) + " ч назад"; const d = Math.round(m / 1440); return d + " " + plural(d, ["день", "дня", "дней"]) + " назад"; };
  return `<h1 class="h1" style="font-size:26px">Новые записи</h1>
  ${pending.length ? pending.map(b => `<div class="card stack" style="border:2px solid var(--accent)">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span class="pill p-new">НОВАЯ</span><span class="tiny muted">${ago(b.created || Date.now())}</span></div>
    <div class="row"><div class="biglogo" style="width:44px;height:44px;border-radius:22px;font-size:18px">${esc((b.name || "?").charAt(0).toUpperCase())}</div>
      <div style="min-width:0"><b style="font-size:16px">${esc(b.name)}</b><div class="small muted" style="user-select:all">${esc(b.phone)}</div></div></div>
    <div class="sum" style="background:var(--bg);border-radius:12px;padding:12px">
      <div class="sumrow"><span class="muted">Когда</span><span style="font-weight:700">${esc(shortDate(b.date))}, ${hm(b.start)}</span></div>
      <div class="sumrow"><span class="muted">Услуги</span><span>${esc((b.serviceNames || []).join(", "))}</span></div>
      <div class="sumrow"><span class="muted">Мастер</span><span>${esc(artistName(b.artist))}${b.anyArtist ? " (назначен автоматически)" : ""}</span></div>
      <div class="sumrow"><span class="muted">Итого</span><span class="price">${rub(b.total)}</span></div>
      ${b.note ? `<div class="sumrow"><span class="muted">Комментарий</span><span>«${esc(b.note)}»</span></div>` : ""}
    </div>
    <div class="btns"><button class="btn sm" data-act="accept" data-v="${esc(b.id)}">Подтвердить</button><button class="btn sm ghost" data-act="open" data-v="${esc(b.id)}">Подробнее</button></div>
    <p class="tiny muted">После подтверждения откроется окно с кнопками WhatsApp и Telegram, чтобы сообщить клиенту.</p>
  </div>`).join("") : ""}
  ${fresh.length ? `${pending.length ? `<h2 class="h2">Подтверждены автоматически</h2>` : ""}${fresh.map(b => `<div class="card stack">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span class="pill p-ok">НОВАЯ · подтверждена</span><span class="tiny muted">${ago(b.created || Date.now())}</span></div>
    <div class="row"><div class="biglogo" style="width:44px;height:44px;border-radius:22px;font-size:18px">${esc((b.name || "?").charAt(0).toUpperCase())}</div>
      <div style="min-width:0"><b style="font-size:16px">${esc(b.name)}</b><div class="small muted" style="user-select:all">${esc(b.phone)}</div></div></div>
    <div class="sum" style="background:var(--bg);border-radius:12px;padding:12px">
      <div class="sumrow"><span class="muted">Когда</span><span style="font-weight:700">${esc(shortDate(b.date))}, ${hm(b.start)}</span></div>
      <div class="sumrow"><span class="muted">Услуги</span><span>${esc((b.serviceNames || []).join(", "))}</span></div>
      <div class="sumrow"><span class="muted">Мастер</span><span>${esc(artistName(b.artist))}</span></div>
      <div class="sumrow"><span class="muted">Итого</span><span class="price">${rub(b.total)}</span></div>
      ${b.note ? `<div class="sumrow"><span class="muted">Комментарий</span><span>«${esc(b.note)}»</span></div>` : ""}
    </div>
    ${clientMsgButtons(b)}
    <button class="btn sm ghost" data-act="open" data-v="${esc(b.id)}">Подробнее</button>
  </div>`).join("")}` : ""}
  ${!pending.length && !fresh.length ? `<div class="empty">Новых записей за 2 дня нет. Когда клиент запишется, запись появится здесь.</div>` : ""}
  ${recent.length ? `<h2 class="h2">Последние действия</h2><div class="card" style="padding:0">${recent.map((b, i) => `<button data-act="open" data-v="${esc(b.id)}" style="display:flex;gap:12px;align-items:center;padding:14px;width:100%;text-align:left;background:transparent;border:0;${i ? "border-top:1px solid var(--line)" : ""}">
    <span style="width:10px;height:10px;border-radius:5px;flex-shrink:0;background:${b.status === "cancelled" ? "var(--bad)" : "var(--ok)"}"></span>
    <span style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px"><b style="font-size:14px">${esc(b.name)}: ${b.status === "cancelled" ? "запись отменена" : "запись подтверждена"}</b><span class="tiny muted">${esc(shortDate(b.date))}, ${hm(b.start)} · ${esc(artistName(b.artist))}</span></span></button>`).join("")}</div>` : ""}`;
}
// Service length picker: 15-minute steps up to 8 hours, shown as hours and minutes.
function durOptions(cur) {
  const vals = []; for (let m = 15; m <= 480; m += 15) vals.push(m);
  if (cur && !vals.includes(cur)) { vals.push(cur); vals.sort((a, b) => a - b); }
  return vals.map(m => `<option value="${m}" ${m === cur ? "selected" : ""}>${durTxt(m)}</option>`).join("");
}
/* ================= «Оформление»: salon colour templates for the client pages ================= */
const TPLS = {
  bordo:  { name: "Бордо" },
  gold:   { name: "Чёрное золото", dark: true, v: { bg: "#111111", surface: "#1C1C1E", soft: "#2A2417", soft2: "#1F1D1A", line: "#2E2E30", line2: "#45423C", fg: "#F3EDE3", muted: "#B3A99A", faint: "#7A7268", accent: "#C9A45C", "accent-ink": "#111111", "accent-soft": "#2E2718", "accent-text": "#E7C98A" } },
  nude:   { name: "Нюд", v: { bg: "#F7F1EA", surface: "#FFFDF9", soft: "#EBDDD0", soft2: "#F2E9DF", line: "#E6D9CC", line2: "#D4C4B5", fg: "#2B2420", muted: "#6E6056", faint: "#A89A8E", accent: "#8A604C", "accent-ink": "#FFFFFF", "accent-soft": "#EBDDD0", "accent-text": "#5E3B2C" }, d: "#D9A48C" },
  lav:    { name: "Лаванда", v: { bg: "#F7F4FC", surface: "#FFFFFF", soft: "#E6DEF5", soft2: "#EFEAF8", line: "#E4DDF0", line2: "#CFC4E3", fg: "#221B2E", muted: "#625973", faint: "#A49CB4", accent: "#6B4FA8", "accent-ink": "#FFFFFF", "accent-soft": "#E6DEF5", "accent-text": "#42307A" }, d: "#A98BE6" },
  emer:   { name: "Изумруд", v: { bg: "#F2F6F4", surface: "#FFFFFF", soft: "#D6E9E2", soft2: "#E6F0EC", line: "#DCE7E2", line2: "#C3D3CC", fg: "#17231F", muted: "#55645F", faint: "#95A39E", accent: "#1E6B57", "accent-ink": "#FFFFFF", "accent-soft": "#D6E9E2", "accent-text": "#124A3C" }, d: "#5DBB9C" },
  marble: { name: "Мрамор", v: { bg: "#FFFFFF", surface: "#F7F5F2", soft: "#EFEAE4", soft2: "#F5F2EE", line: "#E7E2DC", line2: "#D3CDC6", fg: "#1C1C1C", muted: "#615C57", faint: "#A39E98", accent: "#1C1C1C", "accent-ink": "#FFFFFF", "accent-soft": "#EFEAE4", "accent-text": "#3A3530" }, d: "#E8E2DA" }
};
const BASE_L = { bg: "#FBF7F4", surface: "#FFFFFF", soft: "#F1DCE3", soft2: "#F6EEF0", line: "#EADFE2", line2: "#D8CCD0", fg: "#1F1A1C", muted: "#5E5357", faint: "#A99A9F", accent: "#8A1F4B", "accent-ink": "#FFFFFF", "accent-soft": "#F1DCE3", "accent-text": "#5A1431" };
const BASE_D = { bg: "#171214", surface: "#221B1E", soft: "#3A2630", soft2: "#2A2125", line: "#3A2F33", line2: "#4E4247", fg: "#F4ECEF", muted: "#BBAAB1", faint: "#7E6F75", accent: "#D45C8C", "accent-ink": "#1A0C12", "accent-soft": "#4A2233", "accent-text": "#F6C9DA" };
const ACCENTS = ["#8A1F4B", "#D6336C", "#E8590C", "#C9A45C", "#2F9E44", "#1E6B57", "#1971C2", "#6B4FA8", "#1C1C1C"];
const TH_FONTS = { lora: ["'Lora',Georgia,serif", "Классика"], manrope: ["'Manrope',system-ui,sans-serif", "Современный"], play: ["'Playfair Display',Georgia,serif", "Элегантный"] };
const TH_DEF = { tpl: "bordo", accent: "", mode: "auto", font: "lora", shape: "round", cover: 0 };
const hexRgb = h => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const mixHex = (a, b, k) => { const A = hexRgb(a), B = hexRgb(b); return "#" + A.map((x, i) => Math.round(x * (1 - k) + B[i] * k).toString(16).padStart(2, "0")).join(""); };
const lum = h => { const [r, g, b] = hexRgb(h).map(x => { x /= 255; return x <= .03928 ? x / 12.92 : Math.pow((x + .055) / 1.055, 2.4); }); return .2126 * r + .7152 * g + .0722 * b; };
const inkFor = h => lum(h) > .32 ? "#141214" : "#FFFFFF";
// colours for one scheme (light or dark) of a theme
function thPalette(th, dark) {
  const t = TPLS[th.tpl] || TPLS.bordo;
  if (t.dark) dark = true;
  let p;
  if (t.dark) p = Object.assign({}, t.v);
  else if (!dark) p = Object.assign({}, BASE_L, t.v || {});
  else { p = Object.assign({}, BASE_D); if (t.d) { p.accent = t.d; p["accent-ink"] = inkFor(t.d); p["accent-soft"] = mixHex(p.bg, t.d, .25); p["accent-text"] = mixHex(t.d, "#FFFFFF", .45); } }
  if (th.accent && /^#[0-9a-f]{6}$/i.test(th.accent)) {
    const a = dark && lum(th.accent) < .04 ? "#E8E2DA" : th.accent;
    p.accent = a; p["accent-ink"] = inkFor(a);
    p["accent-soft"] = dark ? mixHex(p.bg, a, .25) : mixHex("#FFFFFF", a, .16);
    p["accent-text"] = dark ? mixHex(a, "#FFFFFF", .45) : (lum(a) > .3 ? mixHex(a, "#000000", .55) : a);
    if (!dark) p.soft = p["accent-soft"];
  }
  return p;
}
const isDefaultTheme = th => !th || ((th.tpl || "bordo") === "bordo" && !th.accent && (th.mode || "auto") === "auto" && (th.font || "lora") === "lora" && (th.shape || "round") === "round" && !th.cover);
function themeCss(th) {
  const vars = p => Object.keys(p).map(k => `--${k}:${p[k]}`).join(";");
  const t = TPLS[th.tpl] || TPLS.bordo, mode = t.dark ? "dark" : (th.mode || "auto");
  const L = vars(thPalette(th, false)) + ";color-scheme:light", D = vars(thPalette(th, true)) + ";color-scheme:dark";
  let css = mode === "dark" ? `:root{${D}}` : mode === "light" ? `:root{${L}}` : `:root{${L}}@media (prefers-color-scheme: dark){:root{${D}}}`;
  css += `:root{--display:${(TH_FONTS[th.font] || TH_FONTS.lora)[0]}}`;
  const r = th.shape === "soft" ? "12px" : th.shape === "square" ? "5px" : "";
  if (r) css += `.btn,.chip,.mtabs button,.cd,.tchips .slot,.btn.soft,.btn.sm{border-radius:${r}!important}`;
  return css;
}
let THEME_ON = "";
function applyTheme() {
  const th = S.mode === "client" && SET && !isDefaultTheme(SET.theme) ? Object.assign({}, TH_DEF, SET.theme) : null;
  const css = th ? themeCss(th) : "";
  if (css === THEME_ON) return;
  THEME_ON = css;
  let el = document.getElementById("nbTheme");
  if (!el) { el = document.createElement("style"); el.id = "nbTheme"; document.head.appendChild(el); }
  el.textContent = css;
  if (th && th.font === "play" && !document.getElementById("nbPlayfair")) {
    const l = document.createElement("link"); l.id = "nbPlayfair"; l.rel = "stylesheet";
    l.href = "https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600&display=swap"; document.head.appendChild(l);
  }
  const mt = document.querySelector('meta[name="theme-color"]');
  if (mt) { if (!mt.dataset.orig) mt.dataset.orig = mt.content; mt.content = th ? thPalette(th, !!(TPLS[th.tpl] || {}).dark || th.mode === "dark").bg : mt.dataset.orig; }
}
// salon cover photo (separate document so the settings stay small)
let COVER = null, coverReq = 0;
function coverImg() {
  const th = SET && SET.theme;
  if (!th || !th.cover) return "";
  if (coverReq !== th.cover) { coverReq = th.cover; getDoc(SD("settings", "cover")).then(d => { COVER = d.exists() ? d.data().img || "" : ""; render(true); }).catch(() => { COVER = ""; }); }
  return COVER || "";
}
const ICON_PHOTO = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2"/><path d="M21 17l-5-5-6 6"/></svg>';
function vDesign() {
  if (!S.dz) S.dz = Object.assign({}, TH_DEF, (SET && SET.theme) || {});
  if (!document.getElementById("nbPlayfair")) { const l = document.createElement("link"); l.id = "nbPlayfair"; l.rel = "stylesheet"; l.href = "https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600&display=swap"; document.head.appendChild(l); }
  const z = S.dz, t = TPLS[z.tpl] || TPLS.bordo;
  const p = thPalette(z, !!t.dark || z.mode === "dark"), F = (TH_FONTS[z.font] || TH_FONTS.lora)[0];
  const R = z.shape === "soft" ? "12px" : z.shape === "square" ? "5px" : "999px";
  const cov = S.dzCover !== undefined ? S.dzCover : coverImg();
  const prev = `<div class="dz-prev" style="background:${p.bg};border-color:${p.line}">
    ${cov ? `<div class="dz-cover" style="background-image:url('${esc(cov)}')"></div>` : ""}
    <div class="dz-ph" style="background:${p.surface};border-color:${p.line}">${SET && SET.logo ? `<img src="${esc(SET.logo)}" alt="" style="width:36px;height:36px;border-radius:12px;object-fit:cover">` : `<span style="width:36px;height:36px;border-radius:12px;background:${p["accent-soft"]};color:${p["accent-text"]};display:flex;align-items:center;justify-content:center;font-family:${F};font-weight:600;font-size:17px">${esc(((SET && SET.name) || "С").charAt(0))}</span>`}
      <span class="stack" style="gap:1px;min-width:0"><b style="font-size:14px;color:${p.fg}">${esc((SET && SET.name) || "Салон")}</b><span style="font-size:12px;color:${p.muted}">${esc((SET && SET.area) || "онлайн-запись")}</span></span></div>
    <div class="dz-hero" style="background:${p.surface};border-color:${p.line}"><b style="font-family:${F};font-weight:600;font-size:21px;color:${p.fg}">Запишитесь онлайн</b>
      <span style="font-size:12px;color:${p.muted}">Выберите услугу, мастера и удобное время</span>
      <span style="margin-top:6px;height:44px;border-radius:${R};background:${p.accent};color:${p["accent-ink"]};font-weight:700;font-size:14px;display:flex;align-items:center;justify-content:center">Записаться</span></div>
    <div style="display:flex;gap:6px;padding:0 12px 14px;flex-wrap:wrap"><span style="padding:7px 12px;border-radius:${R};background:${p.accent};color:${p["accent-ink"]};font-size:12px;font-weight:700">Маникюр</span><span style="padding:7px 12px;border-radius:${R};background:${p.surface};color:${p.fg};border:1px solid ${p.line};font-size:12px;font-weight:600">Педикюр</span><span style="padding:7px 12px;border-radius:${R};background:${p["accent-soft"]};color:${p["accent-text"]};font-size:12px;font-weight:700">Записаться</span></div>
  </div>`;
  const tpls = Object.keys(TPLS).map(k => { const v = Object.assign({}, BASE_L, TPLS[k].v || {});
    return `<button class="dz-tpl" data-act="dz" data-k="tpl" data-v="${k}" aria-pressed="${z.tpl === k}"><span class="dz-sw" style="background:${v.bg};border-color:${v.line}"><span style="background:${v["accent-soft"]}"></span><span style="background:${v.accent}"></span></span><b class="tiny">${TPLS[k].name}</b></button>`; }).join("");
  const sw = [""].concat(ACCENTS).map(c => `<button class="dz-col${c ? "" : " dz-auto"}" data-act="dz" data-k="accent" data-v="${c}" aria-pressed="${(z.accent || "") === c}" aria-label="${c ? "Цвет " + c : "Цвет шаблона"}" style="background:${c || (t.v ? t.v.accent : BASE_L.accent)}"></button>`).join("");
  const opt = (k, list) => `<div class="dz-opts">${list.map(([v, l, x]) => `<button data-act="dz" data-k="${k}" data-v="${v}" aria-pressed="${z[k] === v}">${x || ""}<span>${l}</span></button>`).join("")}</div>`;
  return `${header("Настройки", "Оформление", "settings")}
  <p class="small muted" style="margin:0">Так клиенты увидят страницу записи. Кабинет мастеров не меняется.</p>
  ${prev}
  <h2 class="h2">Готовые шаблоны</h2><div class="dz-grid">${tpls}</div>
  <h2 class="h2">Цвет кнопок</h2><div class="dz-cols">${sw}</div><span class="tiny muted">Первый кружок — цвет из шаблона.</span>
  ${t.dark ? "" : `<h2 class="h2">Тема</h2>${opt("mode", [["light", "Светлая"], ["dark", "Тёмная"], ["auto", "Как в телефоне"]])}`}
  <h2 class="h2">Шрифт заголовков</h2>${opt("font", Object.keys(TH_FONTS).map(k => [k, TH_FONTS[k][1], `<b style="font:${k === "manrope" ? 800 : 600} 20px ${TH_FONTS[k][0]}">Аа</b>`]))}
  <h2 class="h2">Форма кнопок</h2>${opt("shape", [["round", "Круглые", '<i class="dz-shp" style="border-radius:9px"></i>'], ["soft", "Мягкие", '<i class="dz-shp" style="border-radius:5px"></i>'], ["square", "Строгие", '<i class="dz-shp" style="border-radius:1px"></i>']])}
  <h2 class="h2">Фото на главной</h2>
  <div class="card row" style="gap:12px">${cov ? `<img src="${esc(cov)}" alt="" style="width:64px;height:64px;border-radius:12px;object-fit:cover">` : `<span class="dz-ph-empty">${ICON_PHOTO}</span>`}
    <span class="stack" style="gap:6px;flex:1"><span class="tiny muted">Будет фоном вверху страницы записи</span>
    <span style="display:flex;gap:8px;flex-wrap:wrap"><label class="btn sm ghost" for="coverFile" style="cursor:pointer">${cov ? "Заменить" : "Добавить фото"}</label>${cov ? `<button class="btn sm ghost" data-act="dz-nocover">Убрать</button>` : ""}</span>
    <input id="coverFile" type="file" accept="image/*" hidden></span></div>
  ${S.dzErr ? `<div class="err-box" role="alert">${esc(S.dzErr)}</div>` : ""}`;
}
const barDesign = () => `<div class="cta wrap"><button class="btn ghost" data-act="dz-reset" style="flex:1">Сбросить</button><button class="btn" data-act="dz-save" style="flex:2" ${S.saving ? "disabled" : ""}>${S.saving ? "Сохраняем…" : "Сохранить"}</button></div>`;
async function saveDesign() {
  const z = Object.assign({}, TH_DEF, S.dz || {});
  const th = { tpl: TPLS[z.tpl] ? z.tpl : "bordo", accent: /^#[0-9a-f]{6}$/i.test(z.accent || "") ? z.accent : "", mode: ["light", "dark", "auto"].includes(z.mode) ? z.mode : "auto",
    font: TH_FONTS[z.font] ? z.font : "lora", shape: ["round", "soft", "square"].includes(z.shape) ? z.shape : "round", cover: (SET.theme && SET.theme.cover) || 0 };
  S.saving = true; S.dzErr = ""; render(true);
  try {
    const batch = writeBatch(db);
    if (S.dzCover !== undefined) {
      if (S.dzCover) { th.cover = Date.now(); batch.set(SD("settings", "cover"), { img: S.dzCover, updated: th.cover }); }
      else { th.cover = 0; batch.delete(SD("settings", "cover")); }
    }
    batch.set(settingsRef, { theme: th, updated: Date.now() }, { merge: true });
    await batch.commit();
    if (S.dzCover !== undefined) { COVER = S.dzCover || ""; coverReq = th.cover; }
    if (S.draft) S.draft.theme = th;
    S.dz = null; S.dzCover = undefined; toast("Оформление сохранено. Клиенты уже видят его.");
    S.view = "settings";
  } catch (err) { S.dzErr = errText(err); }
  S.saving = false; render(true);
}

const ICON_SHIELD = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z"/></svg>';
const dualCard = () => S.mode === "owner" && DUAL_ART && ROLE === "master" ? `<div class="card stack dual-card"><div class="row" style="gap:10px">${ICON_SHIELD}<b>Вы также администратор</b></div>
  <span class="small">Откройте весь салон: записи всех мастеров, клиентов, отчёты и настройки. Вернуться в свой кабинет можно в любой момент.</span>
  <button class="btn" data-act="role-switch">Перейти в режим администратора</button><span class="tiny">Приложение запомнит выбор на этом телефоне</span></div>` : "";
const SL_LENS = [0, 60, 90, 120, 150, 180];
const lenTxt = m => String(m / 60).replace(".", ",") + " ч";
function slotCard(D) {
  const sl = D.slots || {}, mode = sl.mode || "step", L = Number(sl.len) || 0, al = autoLen(), eff = L || al;
  const opt = (v, t, d) => `<button type="button" class="sl-opt${mode === v ? " on" : ""}" data-act="sl-mode" data-v="${v}" aria-pressed="${mode === v}"><span class="sl-dot" aria-hidden="true"></span><span class="stack" style="gap:2px;text-align:left;min-width:0"><b>${t}</b><span class="tiny muted">${d}</span></span></button>`;
  const ex = []; for (let t = D.open; t + 30 <= D.close && ex.length < 7; t += eff) ex.push(hm(t));
  const arts = D.artists || [], sa = D.slotArt || {};
  return `<div class="card stack" id="slotCard">
    <h2 class="h2">Какое время видят клиенты</h2>
    ${opt("step", "Каждые 30 минут", "Любое свободное время.")}
    ${opt("opt", "Оптимальное время", "День делится на отрезки, чтобы между записями не было «дыр».")}
    ${mode !== "step" ? `<div class="stack sl-sub">
      <span class="small" style="font-weight:700">Отрезок${mode === "fixed" ? " (для дней без фиксированного времени)" : ""}</span>
      <div class="chips" role="group" aria-label="Отрезок">${SL_LENS.map(m => `<button type="button" class="chip${L === m ? " on" : ""}" data-act="sl-len" data-v="${m}" aria-pressed="${L === m}">${m ? lenTxt(m) : "Авто · " + lenTxt(al)}</button>`).join("")}</div>
      <span class="tiny muted">${L ? "" : "Авто — по средней длительности записей и услуг. "}Сейчас: ${lenTxt(eff)}, начало с ${hm(D.open)} → ${ex.join(", ")}.</span>
      <label class="sl-row" for="slAfter"><span class="small">Также предлагать время сразу после других записей</span><input type="checkbox" id="slAfter" class="switch" ${sl.after !== false ? "checked" : ""}></label>
    </div>` : ""}
    ${opt("fixed", "Фиксированное время", "Вы сами задаёте время по дням недели и на определённые даты.")}
    ${mode === "fixed" ? fxEditor(D) : ""}
    ${arts.length > 1 || mode !== "step" ? `<details class="card stack" style="padding:10px 14px" ${S.slArtOpen ? "open" : ""} data-slart-box="1"><summary class="small" style="font-weight:700;cursor:pointer">Свой режим у мастеров</summary>
      ${arts.map(a => `<label class="field" for="sla-${esc(a.id)}" style="margin-top:8px">${esc(a.name || "Мастер")}
        <select id="sla-${esc(a.id)}" data-slart="${esc(a.id)}"><option value="">как в салоне</option>${[["step", "каждые 30 минут"], ["opt", "оптимальное время"], ["fixed", "фиксированное время"]].map(([v, l]) => `<option value="${v}" ${(sa[a.id] || {}).mode === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>`).join("")}
    </details>` : ""}
    <span class="tiny muted">Вы и мастера в кабинете по-прежнему можете записать клиента на любое время.</span>
  </div>`;
}
function fxEditor(D) {
  const sl = D.slots || {}, tk = todayKey();
  const dates = Object.keys(sl.dates || {}).filter(k => k >= tk).sort();
  let sel = S.fxSel || "w1"; if (sel[0] === "d" && !dates.includes(sel.slice(1))) sel = "w1";
  const isW = sel[0] === "w", key = sel.slice(1);
  const list = ((isW ? (sl.fixed || {})[key] : (sl.dates || {})[key]) || []).slice().sort((a, b) => a - b);
  const dl = k => { const d = dateOf(k); return d.getDate() + " " + MONG[d.getMonth()] + ", " + DOW[d.getDay()].toLowerCase(); };
  return `<div class="stack sl-sub fx">
    <span class="small" style="font-weight:700">По дням недели</span>
    <div class="fx-days" role="group" aria-label="День недели">${[1, 2, 3, 4, 5, 6, 0].map(d => `<button type="button" class="${sel === "w" + d ? "on" : ""}${D.closedDays.includes(d) ? " off" : ""}" data-act="fx-sel" data-v="w${d}" aria-pressed="${sel === "w" + d}">${DOW[d]}${((sl.fixed || {})[d] || []).length ? "<i aria-hidden='true'></i>" : ""}</button>`).join("")}</div>
    <span class="small" style="font-weight:700">Определённые дни</span>
    <div class="chips">${dates.map(k => `<button type="button" class="chip${sel === "d" + k ? " on" : ""}" data-act="fx-sel" data-v="d${k}" aria-pressed="${sel === "d" + k}">${esc(dl(k))}</button>`).join("")}
      <span class="fx-add"><input type="date" id="fxDate" min="${tk}" aria-label="Дата"><button type="button" class="btn ghost sm" data-act="fx-adddate">+ Дата</button></span></div>
    <div class="fx-box stack">
      <b class="small">${isW ? esc(DOWL[Number(key)]) : esc(dl(key))} — клиенты могут начать в:</b>
      <div class="chips">${list.length ? list.map(t => `<span class="fx-t">${hm(t)}<button type="button" data-act="fx-del" data-v="${t}" aria-label="Убрать ${hm(t)}">${ICON.x || "×"}</button></span>`).join("") : `<span class="tiny muted">${isW && D.closedDays.includes(Number(key)) ? "Выходной." : "Времени нет — в этот день работает «Оптимальное время»."}</span>`}</div>
      <div class="fx-add"><input type="time" id="fxTime" step="900" aria-label="Время"><button type="button" class="btn ghost sm" data-act="fx-add">+ Добавить время</button></div>
      ${isW ? (list.length ? `<button type="button" class="linkbtn small" data-act="fx-copy">Копировать на все рабочие дни</button>` : "") : `<button type="button" class="linkbtn small" data-act="fx-deldate">Удалить эту дату</button>`}
      ${!isW ? `<span class="tiny muted">Дата важнее дня недели: в этот день клиенты увидят только это время.</span>` : ""}
    </div>
  </div>`;
}
function vSettings() {
  if (!S.draft || !S.dirty) {
    S.draft = clone(SET); S.dirty = false;
    const byId = {}; Object.keys(STAFF).forEach(em => { if (!byId[STAFF[em]]) byId[STAFF[em]] = em; });
    S.draft.artists.forEach(a => { a.email = byId[a.id] || ""; });
  }
  const D = S.draft;
  const order = [1, 2, 3, 4, 5, 6, 0];
  return `<h1 class="h1" style="font-size:26px">Настройки салона</h1>
  ${isAdmin() ? `<button class="card row sub-banner" data-act="go" data-v="salons"><span><b>Мои салоны и оплаты</b><br><span class="tiny muted">${SALONS.length + 1} ${plural(SALONS.length + 1, ["салон", "салона", "салонов"])}${SALONS.filter(m => m.payClaim).length ? " · проверить оплат: " + SALONS.filter(m => m.payClaim).length : ""}</span></span><b>›</b></button>` : ""}
  ${ROLE === "owner" ? `<button class="card row sub-banner" data-act="go" data-v="share"><span><b>Ссылка для клиентов</b><br><span class="tiny muted">Поделиться, QR-код, ссылки мастеров</span></span><b>›</b></button>` : ""}
<button class="linkbtn" data-act="client-view" style="align-self:center">Открыть страницу записи, как видят клиенты</button>
  ${ROLE === "owner" ? `<button class="card row sub-banner neutral" data-act="dz-open"><span><b>Оформление</b><br><span class="tiny muted">${esc((TPLS[(SET.theme && SET.theme.tpl) || "bordo"] || TPLS.bordo).name)} · цвета, шрифт, фото для клиентов</span></span><b>›</b></button>` : ""}
  <button class="card row sub-banner neutral" data-act="go" data-v="notif"><span><b>Уведомления</b><br><span class="tiny muted">${lsGet(lsk("nb-push-on"), false) ? "Включены на этом телефоне" : "Новые записи со звуком"}</span></span><b>›</b></button>
  ${isRealOwner() ? `<button class="card row sub-banner neutral" data-act="go" data-v="admins"><span><b>Администраторы</b><br><span class="tiny muted">${ADMINS.length ? ADMINS.length + " " + plural(ADMINS.length, ["администратор", "администратора", "администраторов"]) : "Дать права владельца другим"}</span></span><b>›</b></button>` : ""}
  <button class="card row sub-banner neutral" data-act="go" data-v="tpl"><span><b>Тексты сообщений</b><br><span class="tiny muted">Подтверждение, отмена — для WhatsApp, Telegram и SMS</span></span><b>›</b></button>
  <button class="card row sub-banner neutral" data-act="export" ${S.expBusy ? "disabled" : ""}><span><b>${S.expBusy ? "Готовим файл…" : "Скачать копию (Excel)"}</b><br><span class="tiny muted">Все записи, клиенты и перерывы одним файлом${BACKUP_AT ? " · автокопия на сервере: " + esc(new Date(BACKUP_AT).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })) : ""}</span></span><b>↓</b></button>
  ${SID && !isAdmin() ? `<button class="card row sub-banner" data-act="go" data-v="sub"><span><b>Подписка</b><br><span class="tiny muted">${esc(subPill(META)[0])}</span></span><b>›</b></button>` : ""}
  <p class="small muted">Изменения увидят все клиенты после нажатия «Сохранить».</p>
  <div class="card stack">
    <h2 class="h2">Логотип</h2>
    <div class="logo-edit">
      ${D.logo ? `<img class="biglogo" src="${esc(D.logo)}" alt="Текущий логотип">` : `<div class="biglogo" aria-hidden="true">${esc((D.name || "N").charAt(0).toUpperCase())}</div>`}
      <div class="stack" style="gap:6px;flex:1">
        <label class="btn sm ghost" for="logoFile" style="cursor:pointer">Загрузить логотип</label>
        <input id="logoFile" type="file" accept="image/*" hidden>
        ${D.logo ? `<button class="linkbtn" data-act="logo-remove" style="align-self:flex-start;padding:0;min-height:32px">Убрать логотип</button>` : ""}
      </div>
    </div>
    <p class="tiny muted">Квадратная картинка, лучше PNG или JPG. Она уменьшится автоматически.</p>
  </div>
  <div class="card stack">
    <h2 class="h2">Салон</h2>
    <label class="field" for="dName">Название салона<input id="dName" data-d="name" maxlength="60" value="${esc(D.name)}"></label>
    <label class="field" for="dArea">Город и адрес<input id="dArea" data-d="area" maxlength="120" value="${esc(D.area)}"></label>
    <label class="field" for="dPhone">Телефон салона (с кодом страны, для звонков и WhatsApp)<input id="dPhone" data-d="phone" type="tel" maxlength="25" value="${esc(D.phone)}" placeholder="+7 900 000-00-00"></label>
    <label class="field" for="dTg">Telegram салона (необязательно)<input id="dTg" data-d="telegram" maxlength="40" autocomplete="off" value="${esc(D.telegram || "")}" placeholder="@zananails"></label>
    <label class="field" for="dOpName">Оператор персональных данных (для документов 152-ФЗ)<input id="dOpName" data-d="opName" maxlength="120" autocomplete="off" value="${esc(D.opName || "")}" placeholder="ИП Иванова Анна Сергеевна / самозанятая …"></label>
    <div class="grid2"><label class="field" for="dOpInn">ИНН<input id="dOpInn" data-d="opInn" maxlength="12" inputmode="numeric" autocomplete="off" value="${esc(D.opInn || "")}" placeholder="12 цифр"></label>
      <label class="field" for="dOpEmail">E-mail для обращений<input id="dOpEmail" data-d="opEmail" maxlength="80" inputmode="email" autocomplete="off" value="${esc(D.opEmail || "")}" placeholder="salon@mail.ru"></label></div>
    <p class="tiny muted legal-inline" style="margin-top:-6px">Эти данные попадают в <button type="button" class="linkbtn tiny" data-act="pd-open" data-v="privacy">Политику</button> и <button type="button" class="linkbtn tiny" data-act="pd-open" data-v="consent">Согласие</button>, которые видят клиенты. Уведомление о начале обработки ПДн владелец подаёт сам на pd.rkn.gov.ru.</p>
    <label class="field" for="dMax">MAX салона — ссылка на профиль (необязательно)<input id="dMax" data-d="max" maxlength="120" autocomplete="off" inputmode="url" value="${esc(D.max || "")}" placeholder="https://max.ru/u/…"></label>
    <p class="tiny muted">Ссылку возьмите в MAX: Профиль → «Поделиться» → «Скопировать ссылку». Клиенты смогут одним нажатием отправить вам свою запись в WhatsApp (на телефон салона), Telegram (на этот ник) или MAX.</p>
  </div>
  <div class="card stack">
    <h2 class="h2">Часы работы</h2>
    <div class="grid2">
      <label class="field" for="dOpen">Открытие<input id="dOpen" data-d="open" type="time" step="1800" value="${hm(D.open)}"></label>
      <label class="field" for="dClose">Закрытие<input id="dClose" data-d="close" type="time" step="1800" value="${hm(D.close)}"></label>
    </div>
    <label class="field" for="dAhead">Онлайн-запись открыта вперёд на
      <select id="dAhead" data-d="bookAhead">${[[14, "2 недели"], [21, "3 недели"], [31, "1 месяц"], [62, "2 месяца"], [92, "3 месяца"], [183, "полгода"], [366, "год"]].map(([n, l]) => `<option value="${n}" ${Number(D.bookAhead || 62) === n ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    <span class="tiny muted" style="margin-top:-6px">Сколько дней вперёд клиенты видят в онлайн-записи. Мастер и владелец могут записывать на любую дату.</span>
    ${SET.artists.length ? `<details class="card stack" style="padding:10px 14px" ${S.aheadOpen ? "open" : ""} data-ahead-box="1"><summary class="small" style="font-weight:700;cursor:pointer">Свой срок у мастеров</summary>${SET.artists.map(a => `<div class="stack" style="gap:4px;margin-top:8px"><b class="small">${esc(a.name)}</b>${aheadSelect(a.id, true).replace("Онлайн-запись ко мне открыта на", "Онлайн-запись к мастеру")}</div>`).join("")}</details>` : ""}
    <label class="field" for="dLead">Онлайн-запись — не позже чем за
      <select id="dLead" data-d="leadMin">${[[30, "30 минут"], [60, "1 час"], [120, "2 часа"], [180, "3 часа"], [240, "4 часа"], [360, "6 часов"], [720, "12 часов"], [1440, "1 день"]].map(([m, l]) => `<option value="${m}" ${Number(D.leadMin ?? 120) === m ? "selected" : ""}>${l} до визита</option>`).join("")}</select></label>
    <span class="tiny muted" style="margin-top:-6px">Клиенты не видят время, до которого осталось меньше. Мастер и владелец могут записать клиента вручную на любое свободное время.</span>
    <div class="field">Выходные дни (нажмите, чтобы выбрать)
      <div class="daypick" role="group" aria-label="Выходные дни">${order.map(d => `<button data-act="dayoff" data-v="${d}" aria-pressed="${D.closedDays.includes(d)}">${DOW[d]}</button>`).join("")}</div></div>
  </div>
  ${slotCard(D)}
  <div class="card stack">
    <h2 class="h2">Подтверждение записей</h2>
    <label class="tick" for="dAuto"><input id="dAuto" type="checkbox" ${D.autoConfirm !== false ? "checked" : ""}> Подтверждать записи автоматически</label>
    <p class="tiny muted">${D.autoConfirm !== false ? "Клиент сразу видит «Запись подтверждена». Новые записи всё равно появляются во вкладке «Новые»." : "Каждую запись нужно подтвердить вручную во вкладке «Новые»."}</p>
  </div>
  <div class="card stack">
    <h2 class="h2">Педикюрное кресло</h2>
    <label class="field" for="dChairs">Сколько педикюрных кресел в салоне<input id="dChairs" data-d="pediChairs" type="number" inputmode="numeric" min="1" max="10" value="${esc(D.pediChairs || 1)}"></label>
    <p class="tiny muted">Кресло общее для всех мастеров: если оно занято, на это время педикюр записать нельзя, даже к другому мастеру. Это касается услуг из категории «Педикюр».</p>
  </div>
  <div class="card stack">
    <h2 class="h2">Мастера</h2>
    <div class="stack" style="gap:0;border:1px solid var(--line);border-radius:14px;overflow:hidden">
      <div style="padding:12px 14px 2px"><b>Доступ мастеров к записям</b></div>
      <button class="sw-row" role="switch" aria-checked="${!!D.shareView}" data-act="d-toggle" data-v="shareView"><span class="stack" style="gap:2px;text-align:left"><b>Видят записи всех мастеров</b><span class="tiny muted">Журнал со всеми колонками, имена и время клиентов</span></span><span class="sw"><i></i></span></button>
      <button class="sw-row" role="switch" aria-checked="${!!(D.shareView && D.shareEdit)}" data-act="d-toggle" data-v="shareEdit" ${D.shareView ? "" : 'disabled style="opacity:.45"'}><span class="stack" style="gap:2px;text-align:left"><b>Могут изменять чужие записи</b><span class="tiny muted">Подтвердить, перенести, передать, отменить</span></span><span class="sw"><i></i></span></button>
    </div>
    <p class="tiny muted">Свои записи мастер может переносить всегда. Отчёт, выручка, настройки и подписка — только у владельца.</p>
    <p class="small muted">Чтобы мастер мог входить и видеть свои записи, впишите его email. Мастер открывает ссылку кабинета, нажимает «Я мастер или новый владелец — регистрация» и сам придумывает пароль.</p>
    ${D.artists.map((a, i) => `<div class="ed">
      <div style="display:flex;gap:8px;align-items:center">
        <button class="av-btn" data-act="av-pick" data-v="${esc(a.id)}" aria-label="Фото профиля: ${esc(a.name || "мастер")}">${avatar(a.id, a.name, 44)}<span class="av-cam">${ICON.camera}</span></button>
        <input class="inp" id="art${i}" aria-label="Имя мастера ${i + 1}" data-d="artist:${i}" maxlength="40" value="${esc(a.name)}" placeholder="Имя мастера">
        ${D.artists.length > 1 ? `<button class="icon-btn" data-act="del-artist" data-v="${i}" aria-label="Удалить мастера ${esc(a.name)}">${ICON.trash}</button>` : ""}</div>
      <input class="inp" id="artEmail${i}" type="email" inputmode="email" autocomplete="off" aria-label="Email мастера ${esc(a.name)} для входа" data-d="artistEmail:${i}" maxlength="80" value="${esc(a.email || "")}" placeholder="Email для входа (необязательно)">
    </div>`).join("")}
    <p class="tiny muted">Нажмите на кружок, чтобы поставить фото мастера. Мастер может сменить своё фото сам во вкладке «Аккаунт».</p>
    <p class="tiny muted">Ссылка для входа мастеров: <b style="user-select:all;word-break:break-all">${esc(SID ? salonUrl(SID, true) : location.origin + location.pathname + "#owner")}</b></p>
    <button class="btn sm ghost" data-act="add-artist">${ICON.plus}Добавить мастера</button>
  </div>
  <div class="card stack">
    <h2 class="h2">Услуги и цены</h2>
    ${D.services.map((s, i) => `<div class="ed">
      <input class="inp" id="svn${i}" aria-label="Название услуги" data-d="svc:${i}:name" maxlength="60" value="${esc(s.name)}" placeholder="Название услуги">
      <div class="ed-row">
        <label class="mini span-all" for="svc${i}">Категория<select class="inp" id="svc${i}" data-d="svc:${i}:cat">${CATS.map(c => `<option ${c.id === s.cat ? "selected" : ""}>${esc(c.id)}</option>`).join("")}</select></label>
        <label class="mini" for="svp${i}">Цена, ₽<input class="inp" id="svp${i}" data-d="svc:${i}:price" inputmode="numeric" value="${esc(s.price)}"></label>
        <label class="mini" for="svd${i}">Время<select class="inp" id="svd${i}" data-d="svc:${i}:dur">${durOptions(s.dur)}</select></label>
        <button class="icon-btn" data-act="del-svc" data-v="${i}" aria-label="Удалить услугу ${esc(s.name)}">${ICON.trash}</button>
      </div>
      ${D.artists.length > 1 ? (S.mpOpen && S.mpOpen[s.id]) || hasMasterPrices(s) && S.mpOpen?.[s.id] !== false
        ? `<div class="mp-box">${D.artists.map(a => `<label class="mp-row" for="mp${i}_${esc(a.id)}"><span>${esc(a.name || "Мастер")}</span>
            <input class="inp" id="mp${i}_${esc(a.id)}" data-d="svcmp:${i}:${esc(a.id)}" inputmode="numeric" placeholder="как обычно" value="${esc((s.mp || {})[a.id] || "")}"></label>`).join("")}
            <span class="tiny muted">Пусто — мастер работает по обычной цене.</span>
            <button class="linkbtn" style="align-self:flex-start;padding-left:0" data-act="mp-toggle" data-v="${esc(s.id)}">Скрыть цены мастеров</button></div>`
        : `<button class="linkbtn" style="align-self:flex-start;padding-left:0" data-act="mp-toggle" data-v="${esc(s.id)}">Своя цена у мастера ›</button>` : ""}
      </div>`).join("")}
    <button class="btn sm ghost" data-act="add-svc">${ICON.plus}Добавить услугу</button>
  </div>
  ${installBlock()}
  <div class="card stack">
    <h2 class="h2">Аккаунт</h2>
    <p class="small muted">Вы вошли как ${esc(USER.email || "")}</p>
    <a class="btn sm ghost" href="#">Открыть приложение для клиентов</a>
    <button class="btn danger" data-act="logout">Выйти из кабинета</button>
  </div>`;
}
/* ---------- cabinet: masters' photos ---------- */
function vWorks() {
  const own = ROLE === "master";
  let ws = own ? ALL_WORKS.filter(w => w.artist === MY_ARTIST) : ALL_WORKS;
  if (!own && S.gMaster !== "all") ws = ws.filter(w => w.artist === S.gMaster);
  const D = S.workDraft;
  const catsWithSvc = CATS.filter(c => SET.services.some(s => s.cat === c.id));
  const form = D ? `<div class="card stack">
      <h2 class="h2">Новое фото работы</h2>
      <div class="photo-full" style="aspect-ratio:auto;max-height:260px"><img src="${esc(D.thumb)}" alt="Выбранное фото" style="max-height:260px;object-fit:contain;background:var(--soft)"></div>
      <label class="field" for="wTitle">Подпись (необязательно)<input id="wTitle" maxlength="60" value="${esc(D.title)}" placeholder="Например: френч с дизайном"></label>
      <label class="field" for="wCat">Услуга<select id="wCat">${(catsWithSvc.length ? catsWithSvc : CATS).map(c => `<option ${c.id === D.cat ? "selected" : ""}>${esc(c.id)}</option>`).join("")}</select></label>
      ${own ? "" : `<label class="field" for="wArtist">Мастер<select id="wArtist">${SET.artists.map(a => `<option value="${esc(a.id)}" ${a.id === D.artist ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>`}
      <div class="btns"><button class="btn sm ghost" data-act="w-cancel">Отмена</button><button class="btn sm" data-act="w-publish" ${S.wBusy ? "disabled" : ""}>${S.wBusy ? "Загружаем…" : "Опубликовать"}</button></div>
    </div>`
    : `<button class="btn" data-act="w-pick" ${S.wBusy ? "disabled" : ""}>${ICON.camera}${S.wBusy ? "Обрабатываем фото…" : "Добавить фото работы"}</button>`;
  const tile = w => {
    const armed = S.armed === "w:" + w.id;
    return `<div class="wtile ${w.hidden ? "whidden" : ""}"><img src="${esc(w.thumb)}" alt="${esc(w.title || "Работа")}" loading="lazy">
      <span class="wtag">${esc(own ? (w.cat || "") : artistName(w.artist))}${w.hidden ? " · скрыто" : ""}</span>
      ${own ? "" : `<button class="wbtn" style="left:4px" data-act="w-hide" data-v="${esc(w.id)}" aria-label="${w.hidden ? "Показать клиентам" : "Скрыть от клиентов"}">${w.hidden ? ICON.eyeOff : ICON.eye}</button>`}
      ${armed ? `<button class="wdel" data-act="w-del" data-v="${esc(w.id)}">Удалить?</button>`
        : `<button class="wbtn" style="right:4px;color:var(--bad)" data-act="w-arm" data-v="${esc(w.id)}" aria-label="Удалить фото">${ICON.trash}</button>`}</div>`;
  };
  const seg = `<div class="seg" role="group" aria-label="Раздел"><button data-act="wtab" data-v="photos" aria-pressed="${S.wTab !== "reviews"}">Фото</button><button data-act="wtab" data-v="reviews" aria-pressed="${S.wTab === "reviews"}">Отзывы${(own ? revOf(MY_ARTIST) : REVIEWS).length ? " · " + (own ? revOf(MY_ARTIST) : REVIEWS).length : ""}</button></div>`;
  if (S.wTab === "reviews") return `<h1 class="h1" style="font-size:26px">${own ? "Мои отзывы" : "Отзывы"}</h1>${seg}${vReviewsAdmin()}`;
  return `<h1 class="h1" style="font-size:26px">${own ? "Мои работы" : "Работы мастеров"}</h1>${seg}
  <p class="small muted" style="margin-top:-10px">${ws.filter(w => !w.hidden).length} фото видят клиенты</p>
  ${form}
  ${!own && SET.artists.length > 1 ? chips("g-master", [["all", "Все мастера"]].concat(SET.artists.map(a => [a.id, a.name])), S.gMaster, "Мастер") : ""}
  ${ws.length ? `<div class="wgrid">${ws.map(tile).join("")}</div>` : `<div class="empty">Фото пока нет. Нажмите «Добавить фото работы».</div>`}
  <p class="tiny muted">${own ? "Фото сразу появятся в «Наших работах» у клиентов. Владелец салона может скрыть любое фото." : "Фото мастеров сразу видны клиентам. Значок глаза скрывает или показывает фото."}</p>`;
}

/* ---------- cabinet: owner's report ---------- */
// S.repOff: 0 = this day/week/month, -1 = the one before, … (arrows ‹ › in the report)
function periodRange(p) {
  const off = Math.min(0, S.repOff || 0), t0 = todayKey();
  if (p === "day") { const t = addDays(t0, off); return [t, t, (off === 0 ? "Сегодня, " : off === -1 ? "Вчера, " : "") + shortDate(t)]; }
  if (p === "week") { const d0 = dateOf(t0), from = addDays(addDays(t0, -((d0.getDay() + 6) % 7)), off * 7), to = addDays(from, 6); const a = dateOf(from), b = dateOf(to);
    return [from, to, a.getDate() + (a.getMonth() === b.getMonth() ? "" : " " + MONG[a.getMonth()]) + "–" + b.getDate() + " " + MONG[b.getMonth()]]; }
  const d0 = dateOf(t0), d = new Date(d0.getFullYear(), d0.getMonth() + off, 1), from = keyOf(d), to = keyOf(new Date(d.getFullYear(), d.getMonth() + 1, 0));
  return [from, to, MONN[d.getMonth()] + " " + d.getFullYear()];
}
async function loadReport() {
  const [from, to] = periodRange(S.repPeriod), key = S.repPeriod + from;
  // a master's own report comes from her own bookings (already loaded) — only her money
  if (ROLE === "master") { REPORT = { key, loading: false, list: MASTER_ALL.filter(b => b.artist === MY_ARTIST && b.date >= from && b.date <= to) }; renderSoon(true); return; }
  if (ROLE !== "owner") return;
  REPORT = { key, loading: true, list: REPORT && REPORT.key === key ? REPORT.list : [] };
  renderSoon(true);
  try {
    const q = await getDocs(query(SC("bookings"), where("date", ">=", from), where("date", "<=", to)));
    const paid = {}, noshow = {}; try { const pq = await getDocs(query(SC("bookingNotes"), where("date", ">=", from), where("date", "<=", to))); pq.docs.forEach(d => { const x = d.data(); if (x.pay) paid[d.id] = x; if (x.att === "noshow") noshow[d.id] = 1; }); } catch (e) {}
    REPORT = { key, loading: false, list: q.docs.map(d => Object.assign({ id: d.id }, d.data())), paid, noshow };
  } catch (e) { REPORT = { key, loading: false, list: [], err: true }; }
  renderSoon(true);
}
const isDone = b => b.status === "confirmed" && (b.date < todayKey() || (b.date === todayKey() && b.start + b.dur <= nowMin()));
const sumTotal = l => l.reduce((n, b) => n + Number(b.total || 0), 0);
const hoursTxt = m => (Math.round(m / 6) / 10).toLocaleString("ru-RU");
function payCard(L, paid) {
  if (!paid) return "";
  const ids = new Set(L.filter(b => b.status !== "cancelled").map(b => b.id)), by = { cash: 0, card: 0, transfer: 0 }; let sum = 0, n = 0;
  Object.keys(paid).forEach(id => { if (!ids.has(id)) return; const p = paid[id].pay; sum += Number(p.sum) || 0; n++; by[p.method] = (by[p.method] || 0) + (Number(p.sum) || 0); });
  if (!n) return `<p class="tiny muted">Оплаты ещё не отмечались — отметьте в записи: «Оплата».</p>`;
  return `<div class="card stack" style="gap:6px"><div class="row" style="justify-content:space-between"><b>Оплачено (отмечено)</b><b class="price">${rub(sum)}</b></div>
    <span class="small muted">${n} ${plural(n, ["запись", "записи", "записей"])} · ${Object.keys(PAY_M).filter(m => by[m]).map(m => PAY_M[m] + " " + rub(by[m])).join(" · ")}</span></div>`;
}
const repNav = (label, extra) => `<div class="rep-nav"><button class="rep-arr" data-act="rep-step" data-v="-1" aria-label="Предыдущий период">‹</button><div class="rep-lbl"><b>${esc(label)}</b>${extra ? `<span class="tiny muted">${extra}</span>` : ""}</div><button class="rep-arr" data-act="rep-step" data-v="1" aria-label="Следующий период"${(S.repOff || 0) >= 0 ? " disabled" : ""}>›</button></div>`;
function vReport() {
  const [, , label] = periodRange(S.repPeriod);
  const L = (REPORT && REPORT.list) || [];
  const NS = (REPORT && REPORT.noshow) || {}, done = L.filter(b => isDone(b) && !NS[b.id]), canc = L.filter(b => b.status === "cancelled"), nsN = L.filter(b => NS[b.id]).length;
  const planned = L.filter(b => (b.status === "confirmed" || b.status === "pending") && !isDone(b));
  const total = sumTotal(done);
  const seg = [["day", "Сегодня"], ["week", "Неделя"], ["month", "Месяц"]].map(([id, l]) => `<button data-act="rep-period" data-v="${id}" aria-pressed="${S.repPeriod === id}">${l}</button>`).join("");
  const cards = SET.artists.map(a => {
    const mine = done.filter(b => b.artist === a.id), r = sumTotal(mine), n = mine.length;
    const cnt = {}; mine.forEach(b => (b.serviceNames || []).forEach(x => { cnt[x] = (cnt[x] || 0) + 1; }));
    const top = Object.keys(cnt).sort((x, y) => cnt[y] - cnt[x])[0];
    const pct = total ? Math.round(r / total * 100) : 0;
    return `<button class="card stack repcard" data-act="rep-master" data-v="${esc(a.id)}">
      <div class="row">${avatar(a.id, a.name, 44)}
        <div style="flex:1;min-width:0;text-align:left"><b>${esc(a.name)}</b><div class="tiny muted">${n} ${plural(n, ["клиент", "клиента", "клиентов"])} · ${pct}% выручки</div></div>
        <b class="price">${rub(r)}</b></div>
      <div class="bar8"><i style="width:${pct}%"></i></div>
      <div class="tiny muted" style="display:flex;justify-content:space-between;gap:8px"><span>${top ? esc(top) + " ×" + cnt[top] : "Нет выполненных записей"}</span><span style="color:var(--accent);font-weight:700">Подробнее ›</span></div>
    </button>`;
  }).join("");
  return `<h1 class="h1" style="font-size:26px">Отчёт</h1>
  <div class="seg" role="group" aria-label="Период">${seg}</div>
  ${repNav(label, REPORT && REPORT.loading ? "обновляем…" : "")}
  ${REPORT && REPORT.err ? `<div class="note">${ICON.info}<span>Не удалось загрузить отчёт. Проверьте интернет.</span></div>` : ""}
  <div class="stat3">
    <div class="card"><span class="tiny muted">Клиентов</span><b>${done.length}</b></div>
    <div class="card"><span class="tiny muted">Выручка</span><b>${rub(total)}</b></div>
    <div class="card"><span class="tiny muted">Отмены</span><b style="color:var(--bad)">${canc.length}</b></div>
  </div>
  ${nsN ? `<p class="small" style="color:var(--bad);font-weight:700;margin:0">Не пришли: ${nsN} — в выручку не входят.</p>` : ""}
  ${payCard(L, REPORT && REPORT.paid)}
  ${planned.length ? `<p class="small muted">Ещё запланировано: ${planned.length} ${plural(planned.length, ["запись", "записи", "записей"])} на ${rub(sumTotal(planned))}</p>` : ""}
  <h2 class="h2">По мастерам</h2>
  ${cards}
  <p class="tiny muted">Считаются подтверждённые записи, время которых уже прошло.</p>
  ${vRetention()}`;
}
function vReportMaster(mine) {
  const id = mine ? MY_ARTIST : S.repMaster;
  const a = SET.artists.find(x => x.id === id);
  const [, , label] = periodRange(S.repPeriod);
  const L = ((REPORT && REPORT.list) || []).filter(b => b.artist === id);
  const done = L.filter(isDone), canc = L.filter(b => b.status === "cancelled");
  const svc = {};
  done.forEach(b => (b.services || []).forEach((id, i) => {
    const s = SET.services.find(x => x.id === id), nm = (b.serviceNames || [])[i] || (s && s.name) || "Услуга";
    svc[nm] = svc[nm] || { n: 0, r: 0 }; svc[nm].n++; svc[nm].r += s ? priceFor(s, b.artist) : Number(b.total || 0) / Math.max(1, (b.services || []).length);
  }));
  const rows = done.concat(canc).sort((x, y) => (y.date + hm(y.start)).localeCompare(x.date + hm(x.start)));
  const mins = done.reduce((n, b) => n + Number(b.dur || 0), 0);
  const seg = [["day", "Сегодня"], ["week", "Неделя"], ["month", "Месяц"]].map(([v, l]) => `<button data-act="rep-period" data-v="${v}" aria-pressed="${S.repPeriod === v}">${l}</button>`).join("");
  const planned = L.filter(b => (b.status === "confirmed" || b.status === "pending") && !isDone(b));
  return `${mine ? `<h1 class="h1" style="font-size:26px">Мой заработок</h1>
  <div class="seg" role="group" aria-label="Период">${seg}</div>
  ${repNav(label, planned.length ? "ещё запланировано: " + planned.length + " на " + rub(sumTotal(planned)) : "")}` : header("Отчёт · " + label, a ? a.name : "Мастер", "report")}
  <div class="stat3">
    <div class="card"><span class="tiny muted">Клиентов</span><b>${done.length}</b></div>
    <div class="card"><span class="tiny muted">${mine ? "Заработано" : "Выручка"}</span><b>${rub(sumTotal(done))}</b></div>
    <div class="card"><span class="tiny muted">Часов</span><b>${hoursTxt(mins)}</b></div>
  </div>
  ${Object.keys(svc).length ? `<div class="card sum"><h2 class="h2">Услуги</h2>${Object.keys(svc).sort((x, y) => svc[y].n - svc[x].n).map(k => `<div class="sumrow"><span>${esc(k)}</span><span class="price"><b>${svc[k].n}</b> · ${rub(svc[k].r)}</span></div>`).join("")}</div>` : ""}
  <h2 class="h2">Выполненные записи</h2>
  ${rows.length ? `<div class="card" style="padding:0">${rows.map((b, i) => `<div class="row" style="padding:12px 14px;${i ? "border-top:1px solid var(--line)" : ""}">
      <div style="width:44px;text-align:center;flex-shrink:0"><b class="price">${dateOf(b.date).getDate()}</b><div class="tiny muted">${MONS[dateOf(b.date).getMonth()]}</div></div>
      <div style="flex:1;min-width:0"><b class="small">${esc(b.name)}</b><div class="tiny ${b.status === "cancelled" ? "" : "muted"}" ${b.status === "cancelled" ? 'style="color:var(--bad)"' : ""}>${hm(b.start)} · ${b.status === "cancelled" ? "Отменена" : esc((b.serviceNames || []).join(", "))}</div></div>
      <b class="price small" ${b.status === "cancelled" ? 'style="color:var(--faint);text-decoration:line-through"' : ""}>${rub(b.total)}</b></div>`).join("")}</div>`
    : `<div class="empty">За этот период выполненных записей нет.</div>`}`;
}

function ownerTabs() {
  const n = PENDING.length + NEWB.filter(b => b.status === "confirmed" && (b.created || 0) > inboxSeen).length;
  const t = (v, ic, lab) => `<button class="tab" data-act="go" data-v="${v}" ${S.view === v || (v === "report" && S.view === "reportMaster") || (v === "journal" && (S.view === "cal" || S.view === "break" || S.view === "sched")) || (v === "settings" && ["share", "tpl", "notif", "admins", "design"].includes(S.view)) || (v === "clients" && (S.view === "client" || S.view === "clientNew" || S.view === "clientImport")) ? 'aria-current="page"' : ""}>${ic}${lab}${v === "inbox" && n ? `<span class="badge">${n}</span>` : ""}</button>`;
  return `<nav class="tabs" aria-label="Меню салона">${t("journal", ICON.cal, "Журнал")}${t("inbox", ICON.bell, "Новые")}${t("clients", ICON.users, "Клиенты")}${t("report", ICON.chart, ROLE === "master" ? "Заработок" : "Отчёт")}${t("works", ICON.grid, "Работы")}${t("settings", ICON.gear, ROLE === "master" ? "Аккаунт" : "Настройки")}</nav>`;
}
function saveBar() {
  if (!S.dirty) return "";
  return `<div class="savebar wrap"><span>${S.draftErr ? `<span style="color:var(--bad)">${esc(S.draftErr)}</span>` : "Есть несохранённые изменения"}</span>
    <button class="btn sm ghost" data-act="discard">Отменить</button><button class="btn sm" data-act="save-settings" ${S.saving ? "disabled" : ""}>${S.saving ? "Сохраняем…" : "Сохранить"}</button></div>`;
}

/* ================= booking sheet (owner) ================= */
function findBooking(id) {
  return JDAY.find(b => b.id === id) || PENDING.find(b => b.id === id) || RECENT.find(b => b.id === id) || MASTER_ALL.find(b => b.id === id);
}
/* ---- notes about a client: a dated list with the master's name; «Важно» notes stay on top.
   Stored in the client card (clients/{key}.notes); .note keeps the top note for older screens. ---- */
const noteWho = () => ROLE === "master" ? artistName(MY_ARTIST) : (DUAL_ART ? artistName(DUAL_ART) : "Салон");
function clientNotes(cd) {
  const l = Array.isArray(cd && cd.notes) ? cd.notes.filter(x => x && x.text).slice() : [];
  if (!l.length && cd && cd.note) l.push({ t: cd.updated || 0, who: "", text: cd.note, pin: false, old: true });
  return l.sort((a, b) => (Number(!!b.pin) - Number(!!a.pin)) || ((b.t || 0) - (a.t || 0)));
}
const clientNoteText = cd => { const l = clientNotes(cd); return l.length ? l[0].text : ""; };
const NOTE_CTX = {};
async function saveNotes(key, list) {
  const id = key.slice(0, 60), old = CLIENT_DOCS[id] || {}, ctx = NOTE_CTX[id] || {};
  const l = list.map(x => ({ t: x.t || Date.now(), who: String(x.who || "").slice(0, 40), text: String(x.text).slice(0, 500), pin: !!x.pin })).slice(0, 50);
  const top = l.slice().sort((a, b) => (Number(b.pin) - Number(a.pin)) || (b.t - a.t))[0];
  await saveClientCard(key, { name: old.name || ctx.name || "", phone: old.phone || ctx.phone || "", notes: l, note: top ? top.text.slice(0, 1000) : "" });
  CLIENT_DOCS[id] = Object.assign({}, old, { notes: l, note: top ? top.text : "" });
}
function notesBlock(key, name, phone, edit) {
  const id = key.slice(0, 60); NOTE_CTX[id] = { name, phone };
  const l = clientNotes(CLIENT_DOCS[id] || {}), me = noteWho(), mine = x => ROLE === "owner" || !x.who || x.who === me;
  const row = (x, i) => `<div class="note-row${x.pin ? " pin" : ""}">
      <div class="row" style="justify-content:space-between;gap:6px"><span class="tiny" style="font-weight:800">${x.pin ? "ВАЖНО · " : ""}${esc(x.who || "Заметка")}${x.t ? " · " + esc(dtShort(x.t).split(" ").slice(0, 2).join(" ")) : ""}</span>
      ${edit && mine(x) ? `<span class="row" style="gap:14px"><button type="button" class="linkbtn tiny" data-act="note-pin" data-v="${esc(id)}|${i}" aria-pressed="${!!x.pin}">${x.pin ? "Открепить" : "Важно"}</button><button type="button" class="linkbtn tiny" data-act="note-del" data-v="${esc(id)}|${i}" aria-label="Удалить заметку">Удалить</button></span>` : ""}</div>
      <span class="small" style="white-space:pre-line">${esc(x.text)}</span></div>`;
  return `<div class="card stack bk-x">
    <div class="row" style="justify-content:space-between"><b>Заметки о клиенте</b><span class="tiny muted" style="display:flex;gap:4px;align-items:center">${ICON.lock}клиент не видит</span></div>
    ${l.length ? l.map(row).join("") : `<span class="small muted">Пока нет заметок.</span>`}
    ${edit ? `<div class="row" style="gap:8px;align-items:flex-end"><textarea id="noteNew" rows="2" maxlength="500" aria-label="Новая заметка" placeholder="Добавить заметку…" data-key="${esc(id)}" style="flex:1">${esc(S.noteNew && S.noteNew.key === id ? S.noteNew.text : "")}</textarea><button class="btn sm" data-act="note-add" data-v="${esc(id)}" style="margin:0">Добавить</button></div>
    <span class="tiny muted">Видны всем мастерам во всех записях этого клиента. «Важно» — закрепить сверху.</span>` : ""}
  </div>`;
}
function bkExtras(b, edit) {
  loadExtras(b.id);
  const key = clientKey(b.name, b.phone).slice(0, 60), cd = CLIENT_DOCS[key] || {}, bn = BNOTES[b.id] || {}, ph = PH_BY_B[b.id] || [];
  const dis = edit ? "" : "disabled";
  const noteTxt = S.bkNote && S.bkNote.id === b.id ? S.bkNote.text : (cd.note || "");
  const pay = bn.pay, pm = S.payM || (pay && pay.method) || "cash";
  const past = b.date < todayKey() || (b.date === todayKey() && b.start <= nowMin());
  const remind = fillTpl(REMIND_APPT, b), review = fillTpl(REVIEW_ASK, b);
  const hist = histNotes(b);
  const started = b.date < todayKey() || (b.date === todayKey() && b.start <= nowMin() + 30);
  const cl = clientList().find(x => x.key === clientKey(b.name, b.phone));
  const gap = cl && cl.cycle ? cl.cycle : REBOOK_DEF(), nextD = addDays(b.date < todayKey() ? todayKey() : b.date, gap);
  const att = b.status !== "cancelled" && started ? (bn.att && !S.attEdit
      ? `<div class="${bn.att === "noshow" ? "warn-box" : "ok-box"}" style="justify-content:space-between"><span class="row" style="gap:8px">${bn.att === "noshow" ? "<b>Не пришла</b>" : ICON.check + "<b>Пришла</b>"}</span>${edit ? `<button class="linkbtn tiny" data-act="att-edit">Изменить</button>` : ""}</div>`
      : edit ? `<div class="btns att-btns"><button class="btn att-came" data-act="att" data-v="${esc(b.id)}|came">Пришла</button><button class="btn att-no" data-act="att" data-v="${esc(b.id)}|noshow">Не пришла</button></div>` : "") : "";
  return `${att}
    ${notesBlock(key, b.name, b.phone, edit)}
    <div class="card stack bk-x"><b>Цвет в журнале</b>
      <div class="bk-colors" role="group" aria-label="Цвет записи">${Object.keys(BK_COLORS).map(c => `<button type="button" class="bk-col${bn.color === c ? " on" : ""}" style="background:${BK_COLORS[c]}" data-act="bk-color" data-v="${esc(b.id)}|${c}" aria-label="${BK_COLOR_NAMES[c]}" aria-pressed="${bn.color === c}" ${dis}></button>`).join("")}</div>
      ${bn.color && edit ? `<button class="linkbtn tiny" data-act="bk-color" data-v="${esc(b.id)}|" style="align-self:flex-start">Убрать цвет</button>` : `<span class="tiny muted">Например: зелёный — постоянный клиент, красный — часто опаздывает.</span>`}
    </div>
    <div class="card stack bk-x"><b>Фото работы</b>
      <div class="bk-photos">${ph.map(x => `<span class="bk-ph"><button type="button" class="bk-ph-img" data-act="bk-ph-open" data-v="${esc(x.id)}" aria-label="Открыть фото"><img src="${esc(x.thumb)}" alt="Фото работы"></button>${edit ? `<button type="button" class="bk-ph-del" data-act="bk-ph-del" data-v="${esc(b.id)}|${esc(x.id)}" aria-label="Удалить фото">×</button>` : ""}</span>`).join("")}
        ${edit ? `<button type="button" class="bk-ph-add" data-act="bk-ph-add" data-v="${esc(b.id)}" aria-label="Добавить фото" ${S.phBusy === b.id ? "disabled" : ""}>${S.phBusy === b.id ? "…" : "+"}</button>` : ""}</div>
      ${S.phView ? `<div class="bk-ph-big"><img src="${esc(S.phView.img)}" alt="Фото работы"><div class="btns">${ROLE === "owner" || b.artist === MY_ARTIST ? `<button class="btn sm" data-act="bk-ph-work" style="margin:0">Добавить в «Работы»</button>` : ""}<button class="btn sm ghost" data-act="bk-ph-close" style="margin:0">Закрыть</button></div></div>` : ""}
      <span class="tiny muted">Видно только салону.</span>
    </div>
    <div class="card stack bk-x">
      <div class="row" style="justify-content:space-between"><b>Оплата</b><span class="small muted">Оплачено <b style="color:var(--fg)">${rub(pay ? pay.sum : 0)}</b> из ${rub(b.total)}</span></div>
      ${pay && !S.payEdit ? `<div class="ok-box">${ICON.check}<span>${rub(pay.sum)} · ${esc(PAY_M[pay.method] || "")} · ${esc(pay.by || "")}, ${esc(dtShort(pay.at))}</span></div>
        ${edit ? `<div class="btns"><button class="btn sm ghost" data-act="pay-edit" style="margin:0">Изменить</button><button class="btn sm ghost" data-act="pay-clear" data-v="${esc(b.id)}" style="margin:0">Снять отметку</button></div>` : ""}`
      : edit ? `<div class="seg" role="group" aria-label="Способ оплаты">${Object.keys(PAY_M).map(m => `<button type="button" data-act="pay-m" data-v="${m}" aria-pressed="${pm === m}">${PAY_M[m][0].toUpperCase() + PAY_M[m].slice(1)}</button>`).join("")}</div>
        <div class="row" style="gap:8px"><input id="bkPay" type="number" inputmode="decimal" min="0" step="1" aria-label="Сумма оплаты" value="${Math.round(pay ? pay.sum : (b.total || 0))}" style="flex:1;min-width:0"><button class="btn sm" data-act="pay-save" data-v="${esc(b.id)}" style="margin:0">Оплачено</button></div>
        <span class="tiny muted">Суммы видны в «Отчёте».</span>` : `<span class="small muted">Не отмечено.</span>`}
    </div>
    ${b.phone && b.status !== "cancelled" ? (past ? msgButtons("Попросить отзыв", waLink(b.phone, review), tgLink("", review), smsLink(b.phone, review), maxBtn("", review, b.phone))
      : msgButtons("Напомнить клиенту о записи", waLink(b.phone, remind), tgLink("", remind), smsLink(b.phone, remind), maxBtn("", remind, b.phone))) : ""}
    ${edit && b.status !== "cancelled" && (b.services || []).some(svcById) ? `<button class="card row bk-next" data-act="next-visit" data-v="${esc(b.id)}|${nextD}"><span class="stack" style="gap:2px;text-align:left;flex:1"><b class="small">Записать на следующий раз</b><span class="tiny muted">обычно через ${gap} ${plural(gap, ["день", "дня", "дней"])} → ${esc(shortDate(nextD))}</span></span><span aria-hidden="true" style="font-size:20px;color:var(--accent)">›</span></button>` : ""}
    ${hist ? `<details class="card bk-x"><summary class="small" style="font-weight:700;cursor:pointer">История записи</summary><div style="margin-top:8px">${hist}</div></details>` : ""}`;
}
function sheet() {
  const b = findBooking(S.sheet);
  if (!b) return "";
  const edit = canEditBooking(b);
  const others = (ROLE === "owner" || (edit && shareEdit())) ? SET.artists.filter(a => a.id !== b.artist && artistFree(a.id, b.date, b.start, b.dur, bz(b))) : [];
  return `<div class="scrim"><div class="sheet wrap" role="dialog" aria-modal="true" aria-label="Детали записи">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">
      <div><span class="when">${esc(shortDate(b.date))} · ${hm(b.start)}–${hm(b.start + b.dur)}</span><h2 class="h1" style="font-size:22px;margin-top:4px">${esc(b.name)}</h2>
      ${b.phone ? `<div class="small muted" style="user-select:all">${esc(b.phone)}</div>` : ""}</div>
      ${b.status === "pending" ? '<span class="pill p-wait">Новая</span>' : b.status === "cancelled" ? '<span class="pill p-off">Отменена</span>' : '<span class="pill p-ok">Подтверждена</span>'}
    </div>
    <div class="card sum">
      <div class="sumrow"><span class="muted">Услуги</span><span>${esc((b.serviceNames || []).join(", "))}</span></div>
      <div class="sumrow"><span class="muted">Мастер</span><span>${esc(artistName(b.artist))}</span></div>
      <div class="sumrow"><span class="muted">Итого</span><span class="price">${rub(b.total)}</span></div>
      ${b.note ? `<div class="sumrow"><span class="muted">Комментарий клиента</span><span>«${esc(b.note)}»</span></div>` : ""}
    </div>
    ${bkExtras(b, edit)}
    ${(() => { if (b.status === "cancelled" || !edit) return ""; const c = clientList().find(x => x.key === clientKey(b.name, b.phone)); if (!c) return "";
      const prev = c.list.filter(x => x.id !== b.id && x.status !== "cancelled" && (x.date + hm(x.start)) < (b.date + hm(b.start))).sort((x, y) => (y.date + hm(y.start)).localeCompare(x.date + hm(x.start)))[0];
      if (!prev) return "";
      return c.wear[prev.id] ? `<div class="small" style="color:var(--ok)">Прошлое покрытие (${esc(shortDate(prev.date))}): ${esc(wearTxt(c.wear[prev.id]))}</div>`
        : `<button class="btn sm ghost" data-act="wear-from-sheet" data-v="${esc(c.key)}|${esc(prev.id)}">Как носилось прошлое покрытие (${esc(shortDate(prev.date))})?</button>`; })()}
    ${b.status !== "cancelled" && others.length ? `<label class="field" for="moveArtist">Передать другому мастеру
      <select id="moveArtist" data-move="${esc(b.id)}"><option value="">Оставить: ${esc(artistName(b.artist))}</option>${others.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("")}</select></label>` : ""}
    ${!edit ? `<p class="small muted">Только просмотр — изменить запись может мастер ${esc(artistName(b.artist))} или владелец.</p>` : ""}
    ${edit && b.status !== "cancelled" ? `<button class="btn ghost" data-act="rs-open" data-v="${esc(b.id)}">${ICON.cal || ""}Изменить запись: время, услуги, длительность</button>` : ""}
    ${!edit ? "" : b.status === "pending" ? `<button class="btn" data-act="accept" data-v="${esc(b.id)}">Подтвердить запись</button>` : clientMsgButtons(b)}
    ${edit && b.status !== "cancelled" ? (S.armed === b.id
      ? `<div class="btns"><button class="btn sm solid-danger" data-act="cancel" data-v="${esc(b.id)}">Да, отменить</button><button class="btn sm ghost" data-act="disarm">Не отменять</button></div>`
      : `<button class="btn danger" data-act="arm" data-v="${esc(b.id)}">Отменить запись</button>`) : ""}
    <button class="btn ghost" data-act="close">Закрыть</button>
    ${b.phone ? `<div class="sheet-foot"><a class="btn ghost" href="tel:${esc(b.phone.replace(/[^\d+]/g, ""))}">${ICON.phone}Позвонить</a>${waLink(b.phone, "Здравствуйте, " + (String(b.name || "").trim().split(/\s+/)[0] || "") + "!") ? `<a class="btn wa-btn" href="${esc(waLink(b.phone, "Здравствуйте, " + (String(b.name || "").trim().split(/\s+/)[0] || "") + "!"))}" target="_blank" rel="noopener">${ICON.wa}WhatsApp</a>` : ""}</div>` : ""}
  </div></div>`;
}

/* ================= render ================= */
let raf = 0, deferred = false;
function renderSoon(background) {
  if (background) {
    const a = document.activeElement;
    const typing = a && (a.tagName === "INPUT" || a.tagName === "SELECT" || a.tagName === "TEXTAREA") && (main.contains(a) || overlay.contains(a));
    if (typing || (S.mode === "owner" && S.view === "settings" && S.dirty)) { deferred = true; refreshChrome(); return; }
  }
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => render(true));
}
document.addEventListener("focusout", () => { if (deferred) { deferred = false; setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) render(true); else deferred = true; }, 0); } });

// show / hide the note's «Сохранить» button without redrawing (keeps the keyboard open)
function refreshSheetBtn() {
  const t = document.getElementById("bkNote"); if (!t || !S.bkNote) return;
  const b = findBooking(S.bkNote.id); if (!b || !canEditBooking(b)) return;
  const orig = (CLIENT_DOCS[clientKey(b.name, b.phone).slice(0, 60)] || {}).note || "";
  let btn = overlay.querySelector('[data-act="bk-note-save"]');
  if (S.bkNote.text === orig) { if (btn) btn.remove(); return; }
  if (!btn) { const row = t.nextElementSibling; if (!row) return; btn = document.createElement("button"); btn.className = "btn sm"; btn.dataset.act = "bk-note-save"; btn.dataset.v = b.id; btn.style.margin = "0"; btn.textContent = "Сохранить"; row.appendChild(btn); }
}
function refreshChrome() {
  if (SET) topBar();
  if (S.mode === "owner" && USER && ROLE && !ownerDenied && SET) bar.innerHTML = S.view === "resched" && S.rs ? barResched() : S.view === "manual" && S.mb ? barManual() : S.view === "design" && ROLE === "owner" ? barDesign() : (S.view === "settings" && ROLE === "owner" ? saveBar() : "") + ownerTabs();
}

function render(keepScroll) {
  if (S.mode === "owner" && USER && ROLE && lsGet(STAFF_KEY, "") !== (SID || "main")) lsSet(STAFF_KEY, SID || "main");
  if (S.mode === "client" && custOk()) startCust(); else if (custFor && !(USER && USER.uid === custFor && custOk())) stopCust();
  applyTheme();
  topBar();
  let html = "", b = "";
  if (S.mode === "client") {
    if (!setLoaded) html = loading();
    else if (SID && metaLoaded && !META) html = vSalonMissing();
    else if (SID && META && !SUB().active && ["home", "master", "services", "artist", "time", "details", "gallery", "photo", "reviews"].includes(S.view || "home")) { html = vClientPaused(); b = clientTabs(); }
    else if (!SET) html = `<div class="note">${ICON.info}<span>${setError ? "Не удалось загрузить данные салона. Проверьте подключение к интернету." : "Салон ещё не настроен. Владельцу нужно войти в кабинет салона."}</span></div><a class="linkbtn" href="#owner" style="align-self:center;text-decoration:none">Вход для владельца салона</a>`;
    else switch (S.view) {
      case "services": html = vServices(); b = barServices(); break;
      case "artist": html = vArtist(); b = barArtist(); break;
      case "time": html = vTime(); b = barTime(); break;
      case "details": html = vDetails(); b = barDetails(); break;
      case "bookings": html = vBookings(); b = clientTabs(); break;
      case "acct": html = vAcct(); break;
      case "master": html = vMaster(); b = barMaster(); break;
      case "done": html = vDone(); b = barDone(); break;
      case "gallery": html = vGallery(); b = barGallery(); break;
      case "consent": html = vConsent(); break;
      case "privacy": html = vPrivacy(); break;
      case "photo": html = vPhoto(); b = barPhoto(); break;
      case "reviews": html = vReviews(); b = barReviews(); break;
      case "review": html = vReviewForm(); b = MY[S.revBooking] ? barReviewForm() : clientTabs(); break;
      default: html = vHome(); b = barHome() + clientTabs();
    }
  } else {
    if (!authReady) html = loading();
    else if (!USER) html = vLogin();
    else if (needVerify) html = vVerify();
    else if (roleChecking) html = loading();
    else if (noStaff) html = vNoStaff();
    else if (ownerDenied || !ROLE) html = vDenied();
    else if (!setLoaded || !SET || (SID && !metaLoaded)) html = loading();
    else if (SID && !isAdmin() && !SUB().active && S.view !== "sub") html = vLocked();
    else if (SID && !isAdmin() && !SUB().active) html = vSub();
    else {
      switch (S.view) {
        case "salons": html = isAdmin() ? vSalons() : vJournal(); break;
        case "salonNew": html = isAdmin() ? vSalonNew() : vJournal(); break;
        case "salonAccess": html = isAdmin() ? vSalonAccess() : vJournal(); break;
        case "billing": html = isAdmin() ? vBilling() : vJournal(); break;
        case "sub": html = ROLE === "owner" ? vSub() : vJournal(); break;
        case "notif": html = vNotif(); break;
        case "clients": html = vClients(); break;
        case "admins": html = isRealOwner() ? vAdmins() : vJournal(); break;
        case "client": html = vClient(); break;
        case "clientNew": html = vClientNew(); break;
        case "clientImport": html = ROLE === "owner" ? vClientImport() : vClients(); break;
        case "tpl": html = ROLE === "owner" ? vTpl() : vJournal(); break;
        case "share": html = ROLE === "owner" ? vShare() : vJournal(); break;
        case "design": html = ROLE === "owner" ? vDesign() : vJournal(); break;
        case "consent": html = vConsent(); break;
        case "privacy": html = vPrivacy(); break;
        case "resched": html = S.rs ? vResched() : vJournal(); break;
        case "break": html = S.brk ? vBreak() : vJournal(); break;
        case "cal": html = S.cal ? vCal() : vJournal(); break;
        case "sched": html = S.sc ? vSched() : vJournal(); break;
        case "inbox": html = vInbox(); break;
        case "works": html = vWorks(); break;
        case "manual": html = S.mb ? vManual() : vJournal(); break;
        case "report": html = ROLE === "owner" ? vReport() : vReportMaster(true); break;
        case "reportMaster": html = ROLE === "owner" ? vReportMaster() : vJournal(); break;
        case "settings": html = ROLE === "master" ? vMasterAccount() : vSettings(); break;
        case "remind": html = vRemind(); break;
        default: html = vJournal();
      }
      b = S.view === "resched" && S.rs ? barResched() : S.view === "manual" && S.mb ? barManual() : S.view === "design" && ROLE === "owner" ? barDesign() : (S.view === "settings" && ROLE === "owner" ? saveBar() : "") + ownerTabs();
    }
  }
  const y = window.scrollY;
  // keep sideways-scrolling rows (dates, chips) where the person left them, so a tap doesn't jump back to the start
  const HS = ".days, .chips, .seg";
  const hs = [...main.querySelectorAll(HS)].map(e => e.scrollLeft);
  if (S.mode === "owner" && DUAL_ART && ROLE === "owner" && USER) html = `<div class="role-strip">${ICON_SHIELD}<span>Режим администратора</span><button data-act="role-switch">Мой кабинет мастера</button></div>` + html;
  main.innerHTML = html; bar.innerHTML = b;
  main.querySelectorAll(HS).forEach((e, i) => { if (hs[i]) e.scrollLeft = hs[i]; });
  // the chosen day must always be visible in the date row
  main.querySelectorAll(".days").forEach(row => { const on = row.querySelector('.day[aria-pressed="true"]'); if (!on) return;
    const l = on.offsetLeft - row.offsetLeft, r = l + on.offsetWidth;
    if (l < row.scrollLeft || r > row.scrollLeft + row.clientWidth) row.scrollLeft = Math.max(0, l - (row.clientWidth - on.offsetWidth) / 2); });
  overlay.innerHTML = (S.mode === "owner" && S.sheet && SET && USER) ? sheet() : "";
  main.style.paddingBottom = (bar.offsetHeight + 24) + "px";
  window.scrollTo(0, keepScroll ? y : 0);
}
function go(view) { if (view !== "tpl") S.tplDraft = null; S.view = view; S.armed = null; S.sheet = null; if (view !== "bookings") S.lastBooked = false; if (view === "report") loadReport(); render(false); }

window.addEventListener("hashchange", () => {
  const owner = location.hash === "#owner";
  S.mode = owner ? "owner" : "client";
  S.view = owner ? (PENDING.length ? "inbox" : "journal") : "home";
  S.sheet = null; S.armed = null;
  render(false);
});

/* ================= actions ================= */
const errText = e => (e && e.code === "permission-denied") ? "Нет прав на это действие." : "Не удалось сохранить. Проверьте интернет и попробуйте ещё раз.";

document.addEventListener("click", async e => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const v = el.dataset.v;
  switch (el.dataset.act) {
    case "max": {   // copy first (still inside the tap), then open MAX
      const t = v || el.dataset.p || "", ph = el.dataset.p || "";
      const done = ok => toast(!ok ? "Откройте MAX и напишите" + (ph ? " на номер " + ph : "") : v ? (ph ? "Текст скопирован. В MAX найдите клиента по номеру " + ph + " и вставьте текст" : "Текст скопирован — вставьте его в чат MAX") : "Номер скопирован — вставьте его в поиск MAX");
      try { if (t && navigator.clipboard) navigator.clipboard.writeText(t).then(() => done(true), () => done(false)); else done(!!t && copyFallback(t)); } catch (err) { done(false); }
      window.open(el.dataset.u || "https://max.ru/", "_blank", "noopener"); break; }
    case "go":
      if (v === "artist" && !S.sel.length) return;
      if (v === "details" && S.time == null) return;
      if (v === "settings" || S.view === "settings") { if (S.dirty && v !== "settings") { toast("Сначала сохраните или отмените изменения"); return; } S.draft = null; S.dirty = false; S.draftErr = ""; }
      go(v); break;
    case "cat": S.cat = v; if (S.view !== "services") { S.sel = []; S.artist = preArtist() || "any"; S.date = null; S.time = null; S.calM = null; S.tried = false; S.addSvc = false; S.flowFrom = null; S.moveFrom = null; } go("services"); break;
    case "tab-cat": S.cat = v; render(true); break;
    case "w-pick": pickWorkPhoto(); break;
    case "reviews": S.revMaster = v; go("reviews"); break;
    case "rev-new": S.revBooking = v; S.revDraft = { rating: 0, text: "" }; S.tried = false; go("review"); break;
    case "rev-star": if (S.revDraft) { S.revDraft.rating = +v; render(true); } break;
    case "rev-send": sendReview(); break;
    case "wtab": S.wTab = v; S.revEdit = null; S.armed = null; render(true); break;
    case "rev-edit": { const r = REVIEWS.find(x => x.id === v); if (r && ROLE === "owner") { S.revEdit = { id: r.id, rating: r.rating, text: r.text || "" }; S.armed = null; render(true); } break; }
    case "rev-estar": if (S.revEdit) { S.revEdit.rating = +v; render(true); } break;
    case "rev-ecancel": S.revEdit = null; render(true); break;
    case "rev-esave": saveReviewEdit(); break;
    case "rev-arm": S.armed = "r:" + v; S.revEdit = null; render(true); break;
    case "rev-del": deleteReview(v); break;
    case "av-pick": if (!S.avBusy && (ROLE === "owner" || v === MY_ARTIST)) pickImage(f => saveAvatar(v, f)); break;
    case "svc": S.sel = S.sel.includes(v) ? S.sel.filter(x => x !== v) : S.sel.concat(v); if (!S.addSvc) { S.time = null; S.date = null; } render(true); break;
    case "artist": S.artist = v; S.time = null; S.date = null; S.calM = null; render(true); break;
    case "date": S.date = v; S.time = null; render(true); break;
    case "master": S.mPage = v; S.mTab = "svc"; go("master"); window.scrollTo(0, 0); break;
    case "m-tab": S.mTab = v; render(true); break;
    case "home-svc": Object.assign(S, { sel: [v], artist: preArtist() || "any", date: null, time: null, calM: null, tried: false, addSvc: false, flowFrom: null, moveFrom: null }); go("time"); window.scrollTo(0, 0); break;
    case "m-book": Object.assign(S, { sel: [v], artist: S.mPage, date: null, time: null, calM: null, tried: false, addSvc: false, flowFrom: "master", moveFrom: null }); go("time"); window.scrollTo(0, 0); break;
    case "cal-m": { const [y, m] = (S.calM || S.date.slice(0, 7)).split("-").map(Number); const d = new Date(y, m - 1 + Number(v), 1); S.calM = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); render(true); break; }
    case "add-svc": S.addSvc = true; S.cat = (svcById(S.sel[0]) || {}).cat || firstCatId(); go("services"); break;
    case "ics": addToCalendar(v); break;
    case "c-move": rebookFrom(v, true); break;
    case "c-again": rebookFrom(v, false); break;
    case "time": S.time = Number(v); render(true); break;
    case "book": book(); break;
    case "btab": S.bookTab = v; render(true); break;
    case "arm": S.armed = v; render(true); break;
    case "disarm": S.armed = null; render(true); break;
    case "cancel": cancelBooking(v); break;
    case "accept":
      try { await logged(() => updateDoc(SD("bookings", v), withLog({ status: "confirmed", updated: Date.now() }, "confirm"))); pushEvent(v, "confirm", "staff"); S.sheet = v; toast("Запись подтверждена. Сообщите клиенту."); }
      catch (err) { toast(errText(err)); }
      render(true); break;
    case "open": S.sheet = v; S.armed = null; S.bkNote = null; S.payEdit = false; S.payM = null; S.phView = null; S.attEdit = false; S.noteNew = null; render(true); break;
    case "att": { const [id, v2] = v.split("|"), b = findBooking(id); if (!b) break;
      try { await saveBn(b, { att: v2 }); S.attEdit = false; toast(v2 === "noshow" ? "Отмечено: не пришла" : "Отмечено: пришла"); } catch (er) { toast(errText(er)); } render(true); break; }
    case "att-edit": S.attEdit = true; render(true); break;
    case "rem-send": { const [id, via] = v.split("|"), b = REM.list.find(x => x.id === id); if (!b) break;
      const txt = fillTpl(REMIND_APPT, b), url = via === "wa" ? waLink(b.phone, txt) : via === "tg" ? tgLink("", txt) : smsLink(b.phone, txt);
      if (url) { if (via === "sms") location.href = url; else window.open(url, "_blank", "noopener"); }
      try { await saveBn(b, { rem: { at: Date.now(), via, by: String(noteWho() || "").slice(0, 40) } }); } catch (er) {}
      render(true); break; }
    case "note-add": { const txt = ((document.getElementById("noteNew") || {}).value || "").trim(); if (!txt) { toast("Напишите заметку"); break; }
      try { const l = clientNotes(CLIENT_DOCS[v] || {}).filter(x => !x.old || x.text); await saveNotes(v, [{ t: Date.now(), who: noteWho(), text: txt, pin: false }].concat(l)); S.noteNew = null; toast("Заметка добавлена"); } catch (er) { toast(errText(er)); } render(true); break; }
    case "note-pin": case "note-del": { const [k, i] = v.split("|"), l = clientNotes(CLIENT_DOCS[k] || {}), x = l[+i]; if (!x) break;
      if (el.dataset.act === "note-del" && S.armed !== "note:" + k + i) { S.armed = "note:" + k + i; toast("Нажмите «Удалить» ещё раз"); break; }
      if (el.dataset.act === "note-pin") x.pin = !x.pin; else l.splice(+i, 1);
      try { await saveNotes(k, l); S.armed = null; } catch (er) { toast(errText(er)); } render(true); break; }
    case "next-visit": { const [id, d] = v.split("|"), b = findBooking(id); if (!b) break;
      const c = clientList().find(x => x.key === clientKey(b.name, b.phone)); loadClientBookings();
      S.mb = { artist: ROLE === "master" ? MY_ARTIST : b.artist, sel: (b.services || []).filter(svcById), date: d, time: null, name: b.name, surname: "", phone: b.phone || "", note: "", clientKey: c ? c.key : null };
      S.sheet = null; S.tried = false; go("manual"); window.scrollTo(0, 0); break; }
    case "bk-note-save": { const b = findBooking(v); if (!b || !S.bkNote) break;
      try { const key = clientKey(b.name, b.phone), old = CLIENT_DOCS[key.slice(0, 60)] || {};
        await saveClientCard(key, { name: old.name || b.name, phone: old.phone || b.phone || "", note: S.bkNote.text.trim().slice(0, 1000) });
        toast("Заметка сохранена"); S.bkNote = null; } catch (er) { toast(errText(er)); } render(true); break; }
    case "bk-color": { const [id, c] = v.split("|"), b = findBooking(id); if (!b) break;
      try { await saveBn(b, { color: c || null }); } catch (er) { toast(errText(er)); } render(true); break; }
    case "bk-ph-add": { const b = findBooking(v); if (b) pickImage(f => addBkPhoto(b, f)); break; }
    case "bk-ph-del": { const [id, pid] = v.split("|");
      if (S.armed !== "ph:" + pid) { S.armed = "ph:" + pid; toast("Нажмите × ещё раз, чтобы удалить фото"); break; }
      try { const bt = writeBatch(db); bt.delete(SD("bookingPhotos", pid)); bt.delete(SD("bookingPhotoFull", pid)); await bt.commit(); PH_BY_B[id] = (PH_BY_B[id] || []).filter(x => x.id !== pid); S.armed = null; S.phView = null; toast("Фото удалено"); }
      catch (er) { toast(errText(er)); } render(true); break; }
    case "bk-ph-open": { try { const d = await getDoc(SD("bookingPhotoFull", v)); S.phView = { id: v, img: d.exists() ? d.data().img : "" }; if (!S.phView.img) { const l = Object.values(PH_BY_B).flat().find(x => x.id === v); S.phView.img = l ? l.thumb : ""; } } catch (er) { toast(errText(er)); } render(true); break; }
    case "bk-ph-close": S.phView = null; render(true); break;
    case "bk-ph-work": { const P = S.phView, b = findBooking(S.sheet); if (!P || !P.img || !b) break;
      const l = (PH_BY_B[b.id] || []).find(x => x.id === P.id); const firstCat = ((svcById((b.services || [])[0]) || {}).cat) || (CATS.find(c => SET.services.some(x => x.cat === c.id)) || CATS[0]).id;
      S.workDraft = { thumb: l ? l.thumb : P.img, img: P.img, title: (b.serviceNames || [])[0] || "", cat: firstCat, artist: b.artist };
      S.sheet = null; S.phView = null; go("works"); break; }
    case "pay-m": S.payM = v; render(true); break;
    case "pay-edit": S.payEdit = true; render(true); break;
    case "pay-save": { const b = findBooking(v), e = document.getElementById("bkPay"); if (!b) break;
      const sum = Math.round(Number(String(e ? e.value : "").replace(",", ".")) || 0);
      if (sum < 0 || sum > 10000000) { toast("Проверьте сумму"); break; }
      try { await saveBn(b, { pay: { sum, method: S.payM || ((BNOTES[b.id] || {}).pay || {}).method || "cash", at: Date.now(), by: logWho().slice(0, 60) } }); S.payEdit = false; S.payM = null; toast("Оплата отмечена: " + rub(sum)); }
      catch (er) { toast(errText(er)); } render(true); break; }
    case "pay-clear": { const b = findBooking(v); if (!b) break;
      try { await saveBn(b, { pay: null }); toast("Отметка об оплате снята"); } catch (er) { toast(errText(er)); } render(true); break; }
    case "close": S.sheet = null; S.armed = null; render(true); break;
    case "adm-scope": if (S.adm) { S.adm.scope = v; render(true); } break;
    case "adm-add": addAdmin(); break;
    case "adm-arm": S.armed = "adm:" + v; render(true); break;
    case "adm-del": try { await deleteDoc(doc(db, "admins", v)); toast("Права администратора убраны"); } catch (err) { toast(errText(err)); } S.armed = null; render(true); break;
    case "cl-open": S.clKey = v; S.clNote = S.clName = S.clSurname = S.clPhone = null; go("client"); break;
    case "cl-new": S.cn = null; S.cnErr = ""; go("clientNew"); break;
    case "export": if (ROLE === "owner" && !S.expBusy) { S.expBusy = true; render(true);
      try { const n = await exportExcel(); toast("Файл сохранён в «Загрузки»: " + n + " " + plural(n, ["запись", "записи", "записей"])); } catch (err) { toast(err && err.message && !/permission/i.test(err.message) ? err.message : errText(err)); }
      S.expBusy = false; render(true); } break;
    case "imp-open": if (ROLE === "owner") { S.imp = {}; go("clientImport"); } break;
    case "imp-pick": pickFile(".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv", async f => {
      S.imp = { busy: "Читаем файл…" }; render(true);
      try { const R = await readDikidi(f);
        if (!R.list.length) S.imp = { err: R.kind === "book" ? "В файле нет ни одной записи." : "В файле не найдено ни одного клиента." };
        else if (R.kind === "book") { const map = {}; R.list.forEach(r => { if (!(r.master in map)) map[r.master] = dkMasterGuess(r.master); }); S.imp = { kind: "book", list: R.list, map }; }
        else S.imp = { kind: "cl", list: R.list }; }
      catch (err) { S.imp = { err: err.message || "Не удалось прочитать файл." }; }
      render(true); }); break;
    case "imp-save": if (S.imp && S.imp.list && !S.imp.busy) { try { if (S.imp.kind === "book") { await saveBookImport(); toast("Записи перенесены"); } else { await saveImport(); toast("Клиенты загружены"); } } catch (err) { S.imp = { list: S.imp.list, err: errText(err) }; toast(errText(err)); } render(true); } break;
    case "cl-save": { const c = clientList().find(x => x.key === S.clKey); if (!c) break;
      const parts = c.name.trim().split(/\s+/), fn0 = parts.shift() || "", sn0 = parts.join(" ");
      const nm = fullName(S.clName != null ? S.clName : fn0, S.clSurname != null ? S.clSurname : sn0);
      try { await saveClientCard(c.key, { name: nm || c.name, phone: (S.clPhone != null ? S.clPhone : c.phone).trim().slice(0, 25), note: (S.clNote != null ? S.clNote : c.note).trim().slice(0, 1000) });
        S.clNote = S.clName = S.clSurname = S.clPhone = null; toast("Сохранено"); } catch (err) { toast(errText(err)); } render(true); break; }
    case "cn-save": { const N = S.cn; const nm = fullName(N.name, N.surname); S.cnErr = "";
      if (!N.name.trim()) { S.cnErr = "Укажите имя"; render(true); break; }
      const key = clientKey(nm, N.phone); S.saving = true; render(true);
      try { await saveClientCard(key, { name: nm, phone: N.phone.trim().slice(0, 25), note: N.note.trim().slice(0, 1000), created: Date.now() }); toast("Клиент сохранён"); S.saving = false; S.cn = null; S.clKey = key; go("client"); }
      catch (err) { S.saving = false; S.cnErr = errText(err); render(true); } break; }
    case "cl-hf": S.clHf = v; render(true); break;
    case "client-view": location.hash = ""; window.scrollTo(0, 0); break;
    case "role-switch": {
      if (!USER || !DUAL_ART) break;
      lsSet("nb-mode-" + USER.uid, ROLE === "master" ? "admin" : "master");
      S.view = "journal"; S.draft = null; S.dirty = false; window.scrollTo(0, 0);
      await resolveRole(USER);
      toast(ROLE === "master" ? "Кабинет мастера" : "Режим администратора");
      if (pushReady || lsGet(lsk("nb-push-on"), false)) staffPushOn(false);
      break;
    }
    case "dz-open": S.dz = null; S.dzCover = undefined; S.dzErr = ""; go("design"); window.scrollTo(0, 0); break;
    case "dz": { const k = el.dataset.k; if (S.dz && k) { S.dz[k] = v; if (k === "tpl") S.dz.accent = ""; } render(true); break; }
    case "dz-reset": S.dz = Object.assign({}, TH_DEF); S.dzCover = ""; render(true); break;
    case "dz-nocover": S.dzCover = ""; render(true); break;
    case "dz-save": saveDesign(); break;
    case "cl-tab": S.clTab = v; if (v === "due") loadClientBookings(); render(true); break;
    case "cl-due": S.clTab = "due"; loadClientBookings(); go("clients"); break;
    case "cl-repeat": { const c = clientList().find(x => x.key === v); const mb = c && repeatBooking(c); if (!mb) break; loadClientBookings(); S.mb = mb; S.tried = false; go("manual"); break; }
    case "mb-repeat": { const c = clientList().find(x => x.key === v); const mb = c && repeatBooking(c, S.mb && S.mb.date); if (!mb || !S.mb) break; Object.assign(S.mb, { artist: mb.artist || S.mb.artist, sel: mb.sel, repeatOf: mb.repeatOf, time: null }); render(true); break; }
    case "cl-reminded": try { await saveClientCard(v, Object.assign({ name: (clientList().find(x => x.key === v) || {}).name || "Клиент", phone: (clientList().find(x => x.key === v) || {}).phone || "" }, { remindedAt: Date.now() })); toast("Отмечено: напомнили"); } catch (err) { toast(errText(err)); } break;
    case "wear-open": S.wearEd = S.wearEd && S.wearEd.id === v ? null : Object.assign({ id: v, w: 0, i: [], n: "" }, ((clientList().find(x => x.key === S.clKey) || {}).wear || {})[v] || {}); render(true); break;
    case "wear-from-sheet": { const [ck, bid] = v.split("|"); S.sheet = null; S.clKey = ck; S.clNote = S.clName = S.clSurname = S.clPhone = null;
      S.wearEd = Object.assign({ id: bid, w: 0, i: [], n: "" }, ((clientList().find(x => x.key === ck) || {}).wear || {})[bid] || {}); go("client"); break; }
    case "wear-close": S.wearEd = null; render(true); break;
    case "wear-w": if (S.wearEd) { const e = document.getElementById("wearNote"); if (e) S.wearEd.n = e.value; S.wearEd.w = Number(v); render(true); } break;
    case "wear-i": if (S.wearEd) { const e = document.getElementById("wearNote"); if (e) S.wearEd.n = e.value; const I = S.wearEd.i || [];
      S.wearEd.i = v === "без сколов" ? (I.includes(v) ? [] : [v]) : (I.includes(v) ? I.filter(x => x !== v) : I.filter(x => x !== "без сколов").concat(v)); render(true); } break;
    case "wear-save": if (S.wearEd && S.wearEd.w) { const e = document.getElementById("wearNote"), W = S.wearEd, c = clientList().find(x => x.key === v); if (!c) break;
      const wear = Object.assign({}, (CLIENT_DOCS[v.slice(0, 60)] || {}).wear || {}, { [W.id]: { w: W.w, i: (W.i || []).slice(0, 5), n: (e ? e.value : W.n || "").trim().slice(0, 80), at: Date.now() } });
      try { await saveClientCard(v, { name: c.name, phone: c.phone || "", wear }); toast("Носка сохранена"); S.wearEd = null; } catch (err) { toast(errText(err)); } render(true); } break;
    case "cl-book": { const c = clientList().find(x => x.key === v); if (!c) break;
      const fav = Object.keys(c.artists).sort((a, b) => c.artists[b] - c.artists[a])[0];
      S.mb = { artist: ROLE === "master" ? MY_ARTIST : (fav && SET.artists.some(a => a.id === fav) ? fav : SET.artists.length === 1 ? SET.artists[0].id : null), sel: [], date: todayKey(), time: null, name: c.name, surname: "", phone: c.phone, note: "", clientKey: c.key }; S.tried = false; go("manual"); break; }
    case "mb-pick": { const c = clientList().find(x => x.key === v); if (!c || !S.mb) break; Object.assign(S.mb, { name: c.name, surname: "", phone: c.phone, clientKey: c.key }); render(true); break; }
    case "mb-unpick": if (S.mb) { Object.assign(S.mb, { name: "", surname: "", phone: "", clientKey: null }); render(true); } break;
    case "mp-toggle": { S.mpOpen = Object.assign({}, S.mpOpen || {}); const sv = (S.draft || SET).services.find(x => x.id === v); const open = (S.mpOpen[v]) || (hasMasterPrices(sv || {}) && S.mpOpen[v] !== false); S.mpOpen[v] = !open; render(true); break; }
    case "d-toggle": if (S.draft) { S.draft[v] = !S.draft[v]; if (v === "shareView" && !S.draft.shareView) S.draft.shareEdit = false; S.dirty = true; S.draftErr = ""; render(true); } break;
    case "tpl-tab": { const e = document.getElementById("tplText"); if (e && S.tplDraft) S.tplDraft[S.tplTab || "ok"] = e.value; S.tplTab = v; render(true); break; }
    case "tpl-ins": { const e = document.getElementById("tplText"); if (!e || !S.tplDraft) break; const a = e.selectionStart ?? e.value.length, z = e.selectionEnd ?? a;
      e.value = e.value.slice(0, a) + v + e.value.slice(z); S.tplDraft[S.tplTab || "ok"] = e.value; render(true);
      const e2 = document.getElementById("tplText"); if (e2) { e2.focus(); e2.setSelectionRange(a + v.length, a + v.length); } break; }
    case "tpl-reset": if (S.tplDraft) { S.tplDraft[S.tplTab || "ok"] = TPL_DEFAULT[S.tplTab || "ok"]; render(true); } break;
    case "tpl-save": { const e = document.getElementById("tplText"); if (e && S.tplDraft) S.tplDraft[S.tplTab || "ok"] = e.value; saveTpl(); break; }
    case "rs-open": { const b = findBooking(v); if (!b || !canEditBooking(b)) break; const sel0 = (b.services || []).filter(svcById);
      S.rs = { id: b.id, date: b.date < todayKey() ? todayKey() : b.date, time: b.date < todayKey() ? null : b.start, dur: b.dur, oldDate: b.date, oldTime: b.start, oldDur: b.dur, sel: sel0.slice(), oldSel: sel0.join() }; S.sheet = null; go("resched"); break; }
    case "brk-new": S.brk = { artist: ROLE === "master" ? MY_ARTIST : (SET.artists.length === 1 ? SET.artists[0].id : null), date: S.jDate < todayKey() ? todayKey() : S.jDate,
      start: Math.min(Math.max(SET.open, 13 * 60), SET.close - 60), dur: 60, allDay: false, label: "", rep: 1 }; S.brkErr = ""; go("break"); break;
    case "brk-artist": if (S.brk) { S.brk.artist = v; render(true); } break;
    case "brk-all": if (S.brk) { S.brk.allDay = !S.brk.allDay; render(true); } break;
    case "brk-save": saveBreak(); break;
    case "cal-open": { const k = S.jDate < todayKey() ? todayKey() : S.jDate;
      S.cal = { ym: k.slice(0, 7), mode: "month", sel: [], artist: ROLE === "master" ? MY_ARTIST : (SET.artists.length === 1 ? SET.artists[0].id : "*"), kind: "off",
        start: Math.min(Math.max(SET.open, 13 * 60), SET.close - 60), dur: 60, label: "", range: false, rangeFrom: null }; S.calErr = ""; go("cal"); break; }
    case "cal-mode": if (S.cal) { calReadForm(); S.cal.mode = v; render(true); } break;
    case "cal-artist": if (S.cal) { calReadForm(); S.cal.artist = v; render(true); } break;
    case "cal-kind": if (S.cal) { calReadForm(); S.cal.kind = v; S.calErr = ""; render(true); } break;
    case "cal-m": if (S.cal) { calReadForm(); const [y, m] = S.cal.ym.split("-").map(Number), d = new Date(y, m - 1 + Number(v), 1); S.cal.ym = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); render(true); } break;
    case "cal-y": if (S.cal) { const [y, m] = S.cal.ym.split("-"); S.cal.ym = (Number(y) + Number(v)) + "-" + m; render(true); } break;
    case "cal-goto": if (S.cal) { S.cal.ym = v; S.cal.mode = "month"; render(true); } break;
    case "cal-range": if (S.cal) { calReadForm(); S.cal.range = !S.cal.range; S.cal.rangeFrom = null; render(true); } break;
    case "cal-clear": if (S.cal) { calReadForm(); S.cal.sel = []; S.calErr = ""; render(true); } break;
    case "cal-allwork": if (S.cal) { calReadForm(); const [y, m] = S.cal.ym.split("-").map(Number), n = new Date(y, m, 0).getDate(), t = todayKey();
      for (let d = 1; d <= n; d++) { const k = ymd(y, m - 1, d); if (k >= t && !isClosed(k) && !S.cal.sel.includes(k)) S.cal.sel.push(k); } render(true); } break;
    case "cal-day": if (S.cal) { calReadForm(); const C = S.cal; S.calErr = "";
      if (C.range) {
        if (!C.rangeFrom) { C.rangeFrom = v; if (!C.sel.includes(v)) C.sel.push(v); }
        else { let a = C.rangeFrom < v ? C.rangeFrom : v; const b = C.rangeFrom < v ? v : C.rangeFrom;
          for (let i = 0; a <= b && i < 400; a = addDays(a, 1), i++) if (!isClosed(a) && !C.sel.includes(a)) C.sel.push(a);
          C.range = false; C.rangeFrom = null; }
      } else C.sel = C.sel.includes(v) ? C.sel.filter(x => x !== v) : C.sel.concat(v);
      render(true); } break;
    case "cal-save": if (S.cal && !S.saving) saveCalBulk(); break;
    case "cal-arm": calReadForm(); S.armed = "cal-del"; render(true); setTimeout(() => { if (S.armed === "cal-del") { S.armed = null; render(true); } }, 4000); break;
    case "cal-del": if (S.cal && !S.saving) delCalBulk(); break;
    case "brk-arm": S.armed = "brk:" + v; render(true); setTimeout(() => { if (S.armed === "brk:" + v) { S.armed = null; render(true); } }, 4000); break;
    case "brk-del": try { await deleteDoc(SD("busy", v)); toast("Перерыв удалён"); } catch (err) { toast(errText(err)); } S.armed = null; render(true); break;
    case "rs-time": if (S.rs) { S.rs.time = +v; render(true); } break;
    case "rs-svc": if (S.rs) { const R = S.rs; R.sel = R.sel.includes(v) ? R.sel.filter(x => x !== v) : R.sel.concat(v);
      const d = R.sel.filter(svcById).reduce((n, id) => n + svcById(id).dur, 0); if (d) R.dur = d; render(true); } break;
    case "rs-save": saveResched(); break;
    case "push-on": staffPushOn(true).then(ok => { if (ok) toast("Уведомления включены"); }); break;
    case "push-off": staffPushOff().then(() => toast("Уведомления выключены на этом телефоне")); break;
    case "push-later": lsSet("nb-push-later", Date.now() + 7 * 864e5); render(true); break;
    case "push-test": { const sub = pushSub || await getPushSub(false); if (!sub) { toast("Сначала включите уведомления"); break; }
      const r = await pushPost("/test", { endpoint: sub.endpoint }); toast(r.ok ? "Отправлено — сейчас придёт уведомление" : "Не удалось отправить. Нажмите «Включить» ещё раз."); break; }
    case "np": { const P = notifPrefs(); P[v] = !P[v]; lsSet("nb-notif-prefs", P); render(true); if (v !== "snd" && (pushReady || lsGet(lsk("nb-push-on"), false))) staffPushOn(false); break; }
    case "remind-yes": clientRemind(v, true).then(ok => { if (ok) toast("Напомним накануне визита"); }); break;
    case "remind-no": lsSet(lsk("nb-remind-no"), true); render(true); break;
    case "sal-open": { const sid = v === "main" ? "" : v; location.href = salonUrl(sid, true); break; }
    case "sal-acc": S.accSid = v; S.acc = null; go("salonAccess"); break;
    case "sal-ok": confirmPayment(v, true); break;
    case "sal-no": confirmPayment(v, false); break;
    case "ns-copy": if (S.ns) { S.ns.copy = !S.ns.copy; render(true); } break;
    case "ns-save": createSalon(); break;
    case "ac-email": salonAdminUpdate("email"); break;
    case "ac-price": salonAdminUpdate("price"); break;
    case "ac-month": salonAdminUpdate("month"); break;
    case "ac-free": salonAdminUpdate("free"); break;
    case "ac-pause": salonAdminUpdate("pause"); break;
    case "share-native": { const url = v, text = el.dataset.t || (url === clientLink() ? shareText() : url);
      if (navigator.share) { try { await navigator.share({ title: SET.name || "Онлайн-запись", text: text.replace(url, "").trim() || undefined, url }); } catch (err) {} break; }
      try { await navigator.clipboard.writeText(text); toast("Скопировано — вставьте в нужный чат"); } catch (err) { toast(copyFallback(text) ? "Скопировано — вставьте в нужный чат" : "Не удалось скопировать"); } break; }
    case "share-copytxt": { const e = document.getElementById("shareTxt"), t = e ? e.value : shareText(); S.shareTxt = t;
      try { await navigator.clipboard.writeText(t); toast("Текст скопирован"); } catch (err) { toast(copyFallback(t) ? "Текст скопирован" : "Не удалось скопировать"); } break; }
    case "qr-poster": if (!S.saving) { S.saving = true; render(true);
      try { const r = await qrPoster(); if (r === "saved") toast("QR-плакат сохранён в «Загрузки»"); } catch (err) { toast(err && err.message ? err.message : "Не удалось сделать картинку"); }
      S.saving = false; render(true); } break;
    case "pd-open": S.pdBack = S.mode === "client" ? (["consent", "privacy"].includes(S.view) ? S.pdBack : (S.view || "home")) : "settings"; go(v); break;
    case "copy": try { await navigator.clipboard.writeText(v); toast("Ссылка скопирована"); } catch (err) { toast("Не удалось скопировать — выделите ссылку и скопируйте"); } break;
    case "bi-qr": pickImage(async f => { try { const img = await loadImg(f); S.bill.qr = toQr(img); render(true); } catch (err) { toast("Не удалось открыть картинку"); } }); break;
    case "bi-save": saveBilling(); break;
    case "sub-n": S.subN = +v; render(true); break;
    case "sub-claim": claimPayment(); break;
    case "mb-new": loadClientBookings(); S.mb = { artist: ROLE === "master" ? MY_ARTIST : (SET.artists.length === 1 ? SET.artists[0].id : null), sel: [], date: S.jDate < todayKey() ? todayKey() : S.jDate, time: null, name: "", phone: "", note: "" }; S.tried = false; go("manual"); break;
    case "mb-artist": if (S.mb) { S.mb.artist = v; if (!S.mb.picked) S.mb.time = null; render(true); } break;
    case "mb-svc": if (S.mb) { S.mb.sel = S.mb.sel.includes(v) ? S.mb.sel.filter(x => x !== v) : S.mb.sel.concat(v); if (!S.mb.picked) S.mb.time = null; render(true); } break;
    case "mb-at": { const [aid, t] = v.split("|");
      if (ROLE === "master" && aid !== MY_ARTIST) break;
      loadClientBookings(); S.mb = { artist: aid, sel: [], date: S.jDate, time: +t, picked: true, name: "", phone: "", note: "" }; S.tried = false; go("manual"); break; }
    case "mb-time": if (S.mb) { S.mb.time = +v; S.mb.picked = false; S.mb.exact = false; S.mb.force = false; render(true); } break;
    case "mb-dur": if (S.mb) { S.mb.dur = Math.min(480, Math.max(15, mbDur(S.mb) + Number(v))); S.mb.force = false; render(true); } break;
    case "mb-durset": if (S.mb) { S.mb.dur = Number(v) || null; S.mb.force = false; render(true); } break;
    case "mb-fixdur": if (S.mb) { S.mb.dur = Number(v); S.mb.force = false; render(true); } break;
    case "mb-fixtime": if (S.mb) { S.mb.time = Number(v); S.mb.exact = true; S.mb.force = false; render(true); } break;
    case "mb-save": saveManual(); break;
    case "jday": S.jDate = addDays(S.jDate, Number(v)); watchJday(); render(true); break;
    case "sc-open": { const k = S.jDate < todayKey() ? todayKey() : S.jDate;
      S.sc = { ym: k.slice(0, 7), artist: ROLE === "master" ? MY_ARTIST : (S.sc && S.sc.artist) || SET.artists[0].id, sel: [], s: SET.open, e: SET.close }; S.scErr = ""; go("sched"); break; }
    case "sc-artist": if (S.sc) { scReadForm(); S.sc.artist = v; S.sc.sel = []; render(true); } break;
    case "sc-m": if (S.sc) { scReadForm(); const [y, m] = S.sc.ym.split("-").map(Number), d = new Date(y, m - 1 + Number(v), 1); S.sc.ym = d.getFullYear() + "-" + pad2(d.getMonth() + 1); render(true); } break;
    case "sc-day": if (S.sc) { scReadForm(); S.scErr = ""; const C = S.sc; C.sel = C.sel.includes(v) ? C.sel.filter(x => x !== v) : C.sel.concat(v);
      if (C.sel.length === 1) { const w = (SCHED[C.artist] || {})[v]; if (w) { C.s = w[0]; C.e = w[1]; } } render(true); } break;
    case "sc-pick": if (S.sc) { scReadForm(); const C = S.sc, [y, m] = C.ym.split("-").map(Number), nd = new Date(y, m, 0).getDate(), t = todayKey();
      if (v === "none") C.sel = []; else for (let d = 1; d <= nd; d++) { const k = ymd(y, m - 1, d), wd = dateOf(k).getDay(); if (k >= t && (v === "all" || (wd > 0 && wd < 6)) && !C.sel.includes(k)) C.sel.push(k); }
      render(true); } break;
    case "sc-unblock": if (S.sc && !S.saving) { const aid = S.sc.artist, t = todayKey();
      const del = Object.keys(SCHED[aid] || {}).filter(k => k >= t).flatMap(k => fullOff(aid, k));
      S.saving = true; render(true);
      try { for (let i = 0; i < del.length; i += 400) { const batch = writeBatch(db); del.slice(i, i + 400).forEach(x => batch.delete(SD("busy", x.id))); await batch.commit(); }
        toast("Снято выходных: " + del.length + ". Клиенты снова могут записаться в открытые дни"); }
      catch (err) { toast(errText(err)); }
      S.saving = false; render(true); } break;
    case "sc-mode": if (S.sc && !S.saving) { const aid = S.sc.artist, on = v === "1"; if (!(ROLE === "owner" || aid === MY_ARTIST)) break;
      try { await setDoc(SD("avatars", aid), { sched: on, updated: Date.now() }, { merge: true }); if (on) SCHED_ON[aid] = true; else delete SCHED_ON[aid];
        toast(on ? "Клиенты видят только дни из графика" : "Клиенты видят все рабочие дни салона"); }
      catch (err) { toast(/permission/i.test(String(err && (err.code || err.message))) ? "Не сохранилось: владельцу нужно обновить правила базы" : errText(err)); }
      render(true); } break;
    case "sc-save": case "sc-close": if (S.sc && !S.saving && S.sc.sel.length) { scReadForm(); const C = S.sc;
      const a = el.dataset.act;
      if (a === "sc-save" && !(C.e > C.s)) { S.scErr = "Время «до» должно быть позже, чем «с»"; render(true); break; }
      const ch = {}; C.sel.forEach(k => { ch[k] = a === "sc-save" ? [C.s, C.e] : null; });
      S.saving = true; render(true);
      try { await scWrite(ch); const n = C.sel.length; C.sel = [];
        toast((a === "sc-save" ? "Открыто для записи: " : "Закрыто: ") + n + " " + plural(n, ["день", "дня", "дней"]) + (S.scRemoved ? " · снято выходных: " + S.scRemoved : "") + (a === "sc-save" && !SCHED_ON[C.artist] ? ". Включите «Только по графику»" : "")); }
      catch (err) { S.scErr = /permission/i.test(String(err && (err.code || err.message))) ? "Не сохранилось: владельцу нужно обновить правила базы" : errText(err); }
      S.saving = false; render(true); } break;
    case "jset": if (v !== S.jDate) { S.jDate = v; watchJday(); render(true); } break;
    case "jtoday": S.jDate = todayKey(); watchJday(); render(true); break;
    case "forgot": forgot(); break;
    case "gallery-master": S.gMaster = v || "all"; S.gCat = "all"; go("gallery"); break;
    case "g-master": S.gMaster = v; render(true); break;
    case "g-cat": S.gCat = v; render(true); break;
    case "photo": S.photo = v; loadFull(v); go("photo"); break;
    case "photo-nav": { const l = galleryList(PUB_WORKS), i = l.findIndex(x => x.id === S.photo); if (l.length) { S.photo = l[(i + Number(v) + l.length) % l.length].id; loadFull(S.photo); render(true); } break; }
    case "book-master": S.mPage = v; S.mTab = "svc"; go("master"); window.scrollTo(0, 0); break;
    case "w-cancel": S.workDraft = null; render(true); break;
    case "w-publish": publishWork(); break;
    case "w-arm": S.armed = "w:" + v; render(true); break;
    case "w-del": deleteWork(v); break;
    case "w-hide": { const w = ALL_WORKS.find(x => x.id === v); if (w) { try { await updateDoc(SD("works", v), { hidden: !w.hidden }); toast(w.hidden ? "Фото снова видно клиентам" : "Фото скрыто от клиентов"); } catch (err) { toast(errText(err)); } } break; }
    case "rep-period": S.repPeriod = v; S.repOff = 0; loadReport(); render(true); break;
    case "rep-step": S.repOff = Math.min(0, (S.repOff || 0) + (+v)); loadReport(); render(true); break;
    case "rep-master": S.repMaster = v; go("reportMaster"); break;
    case "login-mode": S.login.mode = S.login.mode === "register" ? "login" : "register"; S.login.err = ""; S.login.info = ""; render(true); break;
    case "pw-eye": S.pwShow[v] = !S.pwShow[v]; render(true); { const i = document.getElementById(v); if (i) { i.focus(); const n = i.value.length; try { i.setSelectionRange(n, n); } catch (er) {} } } break;
    case "verified": verified(); break;
    case "resend": resend(); break;
    case "recheck": resolveRole(auth.currentUser); break;
    case "cu-mode": {
      const C = S.cust; Object.assign(C, { mode: v, err: "", info: "", tried: false, busy: false });
      if (!C.name) C.name = fullName(S.form.name || "", S.form.surname || "").trim(); if (!C.phone) C.phone = S.form.phone || "";
      go("acct"); window.scrollTo(0, 0); break; }
    case "cu-verified": custVerified(); break;
    case "cu-resend": { const C = S.cust; C.err = ""; C.info = "";
      try { await sendEmailVerification(auth.currentUser); C.info = "Письмо отправлено ещё раз."; }
      catch (er) { C.err = /too-many-requests/.test(er && er.code || "") ? "Письмо уже отправлено. Подождите пару минут." : "Не удалось отправить письмо. Попробуйте позже."; }
      render(true); break; }
    case "cu-forgot": { const C = S.cust; C.err = ""; C.info = "";
      if (!C.email.trim()) { C.err = "Сначала введите email."; render(true); break; }
      try { await sendPasswordResetEmail(auth, C.email.trim()); C.info = "Письмо для смены пароля отправлено на " + C.email.trim() + "."; } catch (er) { C.err = authErr(er); }
      render(true); break; }
    case "cu-logout": stopCust(); await signOut(auth); Object.assign(S.cust, { mode: "login", pw: "", err: "", info: "" }); go("bookings"); break;
    case "cu-prof": { const C = S.cust; C.err = "";
      const nm = (C.name || S.form.name || "").trim(), ph = C.phone || S.form.phone || "";
      if (!nm || phoneN(ph).length < 7) { C.err = "Укажите имя и телефон."; render(true); break; }
      if (!(await saveCust(nm, ph))) C.err = "Не удалось сохранить. Проверьте интернет.";
      render(true); break; }
    case "cl-link": clLink(v); break;
    case "logout": lsSet(STAFF_KEY, ""); S.draft = null; S.dirty = false; S.login = { email: "", pw: "", err: "", busy: false, info: "", mode: "login" }; S.pwShow = {}; await signOut(auth); location.hash = "#owner"; break;
    case "install": if (S.installEvt) { S.installEvt.prompt(); try { await S.installEvt.userChoice; } catch (er) {} S.installEvt = null; render(true); } break;
    case "hide-install": S.hideInstall = true; lsSet("nb-install-hide", true); render(true); break;
    /* settings editing */
    case "sl-mode": case "sl-len": case "fx-sel": case "fx-add": case "fx-del": case "fx-copy": case "fx-adddate": case "fx-deldate": {
      const act = el.dataset.act, D = S.draft; if (!D) break;
      const sl = D.slots = Object.assign({ mode: "step", len: 0, after: true, fixed: {}, dates: {} }, D.slots || {});
      sl.fixed = Object.assign({}, sl.fixed); sl.dates = Object.assign({}, sl.dates);
      const sel = S.fxSel || "w1", isW = sel[0] === "w", key = sel.slice(1), bag = isW ? sl.fixed : sl.dates;
      if (act === "sl-mode") sl.mode = v;
      else if (act === "sl-len") sl.len = Number(v) || 0;
      else if (act === "fx-sel") { S.fxSel = v; render(true); break; }
      else if (act === "fx-add") { const m = parseHM((document.getElementById("fxTime") || {}).value || "");
        if (m == null) { toast("Выберите время"); break; }
        bag[key] = [...new Set((bag[key] || []).concat(m))].sort((a, b) => a - b); }
      else if (act === "fx-del") { bag[key] = (bag[key] || []).filter(t => t !== Number(v)); if (!bag[key].length) delete bag[key]; }
      else if (act === "fx-copy") { [0, 1, 2, 3, 4, 5, 6].forEach(d => { if (!D.closedDays.includes(d) && String(d) !== key) sl.fixed[d] = (sl.fixed[key] || []).slice(); }); toast("Скопировано на все рабочие дни"); }
      else if (act === "fx-adddate") { const k = (document.getElementById("fxDate") || {}).value || "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || k < todayKey()) { toast("Выберите дату"); break; }
        if (!sl.dates[k]) sl.dates[k] = []; S.fxSel = "d" + k; }
      else if (act === "fx-deldate") { delete sl.dates[key]; S.fxSel = "w1"; }
      S.dirty = true; S.draftErr = ""; render(true); break; }
    case "dayoff": {
      const d = Number(v), D = S.draft;
      D.closedDays = D.closedDays.includes(d) ? D.closedDays.filter(x => x !== d) : D.closedDays.concat(d);
      S.dirty = true; render(true); break; }
    case "add-artist": S.draft.artists.push({ id: "a" + uid(), name: "Мастер " + (S.draft.artists.length + 1) }); S.dirty = true; render(true); break;
    case "del-artist": S.draft.artists.splice(Number(v), 1); S.dirty = true; render(true); break;
    case "add-svc": S.draft.services.push({ id: "s" + uid(), cat: S.draft.services.length ? S.draft.services[S.draft.services.length - 1].cat : CATS[0].id, name: "", dur: 60, price: 0 }); S.dirty = true; render(true); break;
    case "del-svc": S.draft.services.splice(Number(v), 1); S.dirty = true; render(true); break;
    case "logo-remove": S.draft.logo = ""; S.dirty = true; render(true); break;
    case "discard": S.draft = null; S.dirty = false; S.draftErr = ""; render(true); break;
    case "save-settings": saveSettings(); break;
  }
});
overlay.addEventListener("click", e => { if (e.target.classList.contains("scrim")) { S.sheet = null; S.armed = null; render(true); } });

document.addEventListener("input", e => {
  const t = e.target;
  if (t.id === "fName") { S.form.name = t.value; lsSet("nb-form", S.form); }
  else if (t.id === "fSurname") { S.form.surname = t.value; lsSet("nb-form", S.form); }
  else if (S.mb && t.id === "mbSurname") S.mb.surname = t.value;
  else if (S.adm && t.id === "admEmail") S.adm.email = t.value;
  else if (S.brk && t.id === "brkLabel") S.brk.label = t.value;
  else if (t.id === "clQ") { S.clQ = t.value; const box = document.getElementById("clList"); if (box) box.innerHTML = clientRows(S.clQ.trim().length >= 2 ? matchClients(S.clQ) : clientList()); }
  else if (t.id === "clNote") S.clNote = t.value;
  else if (t.id === "clName") S.clName = t.value;
  else if (t.id === "clSurname") S.clSurname = t.value;
  else if (t.id === "clPhone") S.clPhone = t.value;
  else if (S.cn && ["cnName", "cnSurname", "cnPhone", "cnNote"].includes(t.id)) S.cn[{ cnName: "name", cnSurname: "surname", cnPhone: "phone", cnNote: "note" }[t.id]] = t.value;
  else if (t.id === "fPhone") { S.form.phone = t.value; lsSet("nb-form", S.form); }
  else if (t.id === "fNote") S.form.note = t.value;
  else if (t.id === "fAgree") S.form.agree = t.checked;
  else if (t.id === "revText" && S.revDraft) S.revDraft.text = t.value;
  else if (t.id === "tplText" && S.tplDraft) { S.tplDraft[S.tplTab || "ok"] = t.value; const pv = document.getElementById("tplPreview");
    if (pv) pv.textContent = fillTpl(t.value, { name: "Мария", date: addDays(todayKey(), 2), start: 780, serviceNames: [(SET.services[0] || {}).name || "Маникюр"], artist: (SET.artists[0] || {}).id, phone: "+7 900 555-66-77" }); }
  else if (S.ns && t.id === "nsName") { S.ns.name = t.value; if (!S.ns.slugTouched) { S.ns.slug = translit(t.value); const e = document.getElementById("nsSlug"); if (e) e.value = S.ns.slug; } }
  else if (S.ns && t.id === "nsCity") S.ns.city = t.value;
  else if (S.ns && t.id === "nsPhone") S.ns.phone = t.value;
  else if (S.ns && t.id === "nsEmail") S.ns.email = t.value;
  else if (S.ns && t.id === "nsSlug") { S.ns.slug = t.value.toLowerCase().replace(/[^a-z0-9-]/g, ""); S.ns.slugTouched = true; }
  else if (S.acc && t.id === "acEmail") S.acc.email = t.value;
  else if (S.acc && t.id === "acPrice") S.acc.price = t.value.replace(/\D/g, "");
  else if (S.bill && t.id === "biPrice") S.bill.price = Number(t.value.replace(/\D/g, "")) || 0;
  else if (S.bill && t.id === "biTrial") S.bill.trialDays = Math.min(365, Number(t.value.replace(/\D/g, "")) || 0);
  else if (S.bill && t.id === "biPhone") S.bill.phone = t.value;
  else if (S.bill && t.id === "biBank") S.bill.bank = t.value;
  else if (S.bill && t.id === "biRecip") S.bill.recipient = t.value;
  else if (S.mb && t.id === "mbName") { S.mb.name = t.value; refreshMbSuggest(); }
  else if (S.mb && t.id === "mbPhone") { S.mb.phone = t.value; refreshMbSuggest(); }
  else if (S.mb && t.id === "mbNote") S.mb.note = t.value;
  else if (t.id === "revEditText" && S.revEdit) S.revEdit.text = t.value;
  else if (t.id === "lEmail") S.login.email = t.value;
  else if (t.id === "bkNote") { S.bkNote = { id: t.dataset.bk, text: t.value }; refreshSheetBtn(); }
  else if (t.id === "noteNew") S.noteNew = { key: t.dataset.key, text: t.value };
  else if (t.id === "cuName") S.cust.name = t.value;
  else if (t.id === "cuPhone") S.cust.phone = t.value;
  else if (t.id === "cuEmail") S.cust.email = t.value;
  else if (t.id === "cuPw") S.cust.pw = t.value;
  else if (t.id === "cuAgree") S.cust.agree = t.checked;
  else if (t.id === "lPw") S.login.pw = t.value;
  else if (t.id === "wTitle" && S.workDraft) S.workDraft.title = t.value;
  else if (t.id === "slAfter" && S.draft) { S.draft.slots = Object.assign({ mode: "step" }, S.draft.slots, { after: t.checked }); S.dirty = true; refreshChrome(); }
  else if (t.dataset.slart && S.draft) { const sa = S.draft.slotArt = Object.assign({}, S.draft.slotArt); S.slArtOpen = true;
    if (t.value) sa[t.dataset.slart] = { mode: t.value }; else delete sa[t.dataset.slart]; S.dirty = true; refreshChrome(); }
  else if (t.dataset.d && S.draft) {
    const D = S.draft, p = t.dataset.d.split(":");
    if (["name", "area", "phone", "telegram", "max", "opName", "opInn", "opEmail"].includes(p[0])) D[p[0]] = t.value;
    else if (p[0] === "open" || p[0] === "close") { const m = parseHM(t.value); if (m != null) D[p[0]] = m; }
    else if (p[0] === "leadMin") D.leadMin = parseInt(t.value, 10) || 0;
    else if (p[0] === "bookAhead") D.bookAhead = parseInt(t.value, 10) || 62;
    else if (p[0] === "pediChairs") { const n = parseInt(t.value, 10); D.pediChairs = isNaN(n) ? 0 : n; }
    else if (p[0] === "artist") D.artists[+p[1]].name = t.value;
    else if (p[0] === "artistEmail") D.artists[+p[1]].email = t.value;
    else if (p[0] === "svc") {
      const s = D.services[+p[1]];
      if (p[2] === "name") s.name = t.value;
      else if (p[2] === "cat") s.cat = t.value;
      else if (p[2] === "price") { const n = parseInt(t.value.replace(/\D/g, ""), 10); s.price = isNaN(n) ? 0 : n; }
      else if (p[2] === "dur") { const n = parseInt(t.value, 10); s.dur = isNaN(n) ? 0 : n; }
    }
    else if (p[0] === "svcmp") { const s = D.services[+p[1]], n = parseInt(t.value.replace(/\D/g, ""), 10); s.mp = Object.assign({}, s.mp || {}); if (n > 0) s.mp[p[2]] = n; else delete s.mp[p[2]]; }
    if (!S.dirty) { S.dirty = true; S.draftErr = ""; refreshChrome(); }
  }
});
// reminder sent from «Пора записаться» (WhatsApp / Telegram / SMS / MAX): hide the client from the list for a week
document.addEventListener("click", e => {
  const el = e.target.closest("[data-remind]"); if (!el) return;
  const k = el.dataset.remind, c = clientList().find(x => x.key === k); if (!c) return;
  saveClientCard(k, { name: c.name, phone: c.phone || "", remindedAt: Date.now() }).catch(() => {});
}, true);
document.addEventListener("input", e => { if (e.target && e.target.id === "shareTxt") S.shareTxt = e.target.value; });
// swipe the journal schedule left / right to change the day
{ let sx = 0, sy = 0, st = 0, el = null;
  document.addEventListener("touchstart", e => { el = e.target.closest && e.target.closest("[data-swipe]"); if (!el || e.touches.length !== 1) { el = null; return; }
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now(); }, { passive: true });
  document.addEventListener("touchend", e => { if (!el) return; const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy; el = null;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5 || Date.now() - st > 800 || S.view !== "journal") return;
    S.jDate = addDays(S.jDate, dx < 0 ? 1 : -1); S.jSlide = dx < 0 ? "l" : "r"; watchJday(); render(true); setTimeout(() => { S.jSlide = null; }, 30); }, { passive: true }); }
document.addEventListener("change", async e => {
  if (e.target.dataset && e.target.dataset.ahead) { const id = e.target.dataset.ahead, n = Number(e.target.value); if (e.target.closest("[data-ahead-box]")) S.aheadOpen = true;
    if (!(ROLE === "owner" || id === MY_ARTIST)) return;
    S.aheadBusy = true;
    try { await setDoc(SD("avatars", id), n ? { ahead: n, updated: Date.now() } : { ahead: 0, updated: Date.now() }, { merge: true });
      if (n) ARTIST_AHEAD[id] = n; else delete ARTIST_AHEAD[id]; toast(n ? "Онлайн-запись открыта на " + aheadLabel(n) : "Как в салоне: " + aheadLabel(salonAhead())); }
    catch (err) { toast(/permission/i.test(String(err && (err.code || err.message))) ? "Не сохранилось: владельцу нужно обновить правила базы" : errText(err)); }
    S.aheadBusy = false; render(true); return; }
  if (e.target.dataset && e.target.dataset.rebook && ROLE === "owner") { try { await updateDoc(settingsRef, { rebookDays: Number(e.target.value) }); toast("Сохранено"); } catch (err) { toast(errText(err)); } return; }
  if (e.target.dataset && e.target.dataset.impMaster != null && S.imp && S.imp.map) { S.imp.map[e.target.dataset.impMaster] = e.target.value; render(true); return; }
  if (S.brk && ["brkDate", "brkStart", "brkDur", "brkRep"].includes(e.target.id)) { const K = S.brk, v = e.target.value;
    if (e.target.id === "brkDate" && v) K.date = v < todayKey() ? todayKey() : v; else if (e.target.id === "brkStart") K.start = +v; else if (e.target.id === "brkDur") K.dur = +v; else if (e.target.id === "brkRep") K.rep = +v;
    render(true); return; }
  if (e.target.id === "rsDur" && S.rs) { S.rs.dur = +e.target.value; render(true); return; }
  if (e.target.id === "rsDate" && S.rs && e.target.value) { S.rs.date = e.target.value < todayKey() ? todayKey() : e.target.value; S.rs.time = null; render(true); return; }
  if (e.target.id === "mbExact" && S.mb) { const m = parseHM(e.target.value); if (m != null) { S.mb.time = m; S.mb.exact = true; S.mb.picked = false; S.mb.force = false; render(true); } return; }
  if (e.target.id === "mbForce" && S.mb) { S.mb.force = e.target.checked; render(true); return; }
  if (e.target.id === "mbDate" && S.mb && e.target.value) { S.mb.date = e.target.value < todayKey() ? todayKey() : e.target.value; S.mb.time = null; S.mb.picked = false; render(true); return; }
  const t = e.target;
  if ((t.dataset.d || t.dataset.slart) && t.tagName === "SELECT") t.dispatchEvent(new Event("input", { bubbles: true }));
  if (t.id === "coverFile" && t.files && t.files[0]) {
    try { const img = await loadImg(t.files[0]); S.dzCover = toJpeg(img, 1200, 420000); render(true); }
    catch (err) { toast("Не удалось открыть картинку. Попробуйте другой файл."); }
  }
  if (t.id === "logoFile" && t.files && t.files[0]) {
    S.dirty = true; S.draftErr = "";
    const draft = S.draft;
    try { const logo = await resizeImage(t.files[0]); draft.logo = logo; S.draft = draft; S.dirty = true; render(true); }
    catch (err) { toast("Не удалось открыть картинку. Попробуйте другой файл."); }
  }
  if (t.dataset.move && t.value) moveBooking(t.dataset.move, t.value);
  if (t.id === "dAuto" && S.draft) { S.draft.autoConfirm = t.checked; S.dirty = true; S.draftErr = ""; render(true); }
  if (t.id === "wCat" && S.workDraft) S.workDraft.cat = t.value;
  if (t.id === "wArtist" && S.workDraft) S.workDraft.artist = t.value;
});
document.addEventListener("submit", e => {
  e.preventDefault();
  if (e.target.id === "loginForm") { if (S.login.mode === "register") register(); else login(); }
  if (e.target.id === "custForm") { if (S.cust.mode === "reg") custRegister(); else custLogin(); }
});

/* photo picker lives outside the app screen, so live updates can't remove it while the gallery is open */
let workPicker = null, pickTarget = null;
function pickImage(onFile) {
  pickTarget = onFile;
  if (!workPicker) {
    workPicker = document.createElement("input");
    workPicker.type = "file"; workPicker.accept = "image/*"; workPicker.id = "workFile";
    workPicker.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0";
    document.body.appendChild(workPicker);
    workPicker.addEventListener("change", () => { const f = workPicker.files && workPicker.files[0]; if (f && pickTarget) pickTarget(f); workPicker.value = ""; });
  }
  workPicker.click();
}
const pickWorkPhoto = () => pickImage(usePickedPhoto);
// square-crop the photo to a small round-avatar picture and save it straight away
async function saveAvatar(id, file) {
  S.avBusy = true; render(true);
  try {
    const img = await loadImg(file), side = Math.min(img.width, img.height);
    const c = document.createElement("canvas"); c.width = c.height = 240;
    const ctx = c.getContext("2d"); ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 240, 240);
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 240, 240);
    let q = 0.85, out = c.toDataURL("image/jpeg", q);
    while (out.length > 45000 && q > 0.4) { q -= 0.1; out = c.toDataURL("image/jpeg", q); }
    await setDoc(SD("avatars", id), { img: out, updated: Date.now() }, { merge: true });
    AVATARS[id] = out; toast("Фото профиля сохранено");
  } catch (err) { toast(err && err.message === "bad image" ? "Не удалось открыть фото. Попробуйте другое." : errText(err)); }
  S.avBusy = false; render(true);
}
async function usePickedPhoto(file) {
    S.wBusy = true; render(true);
    try {
      const img = await loadImg(file);
      const firstCat = (CATS.find(c => SET.services.some(s => s.cat === c.id)) || CATS[0]).id;
      S.workDraft = { thumb: toJpeg(img, 420, 60000), img: toJpeg(img, 1280, 700000), title: "", cat: firstCat, artist: ROLE === "master" ? MY_ARTIST : (S.gMaster !== "all" ? S.gMaster : (SET.artists[0] || {}).id) };
    } catch (err) { toast("Не удалось открыть фото. Попробуйте другое."); }
    S.wBusy = false; render(true);
}

/* ================= writes: salons & subscription ================= */
function toQr(img) {
  const side = Math.min(img.width, img.height), c = document.createElement("canvas"); c.width = c.height = 360;
  const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 360, 360);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 360, 360);
  return c.toDataURL("image/png");
}
async function createSalon() {
  const N = S.ns; S.nsErr = "";
  const slug = (N.slug || "").replace(/^-+|-+$/g, ""), email = (N.email || "").trim().toLowerCase();
  if (!N.name.trim()) S.nsErr = "Укажите название салона";
  else if (!/^[a-z0-9][a-z0-9-]{2,29}$/.test(slug) || slug === "main") S.nsErr = "Адрес ссылки: от 3 латинских букв или цифр (можно дефис)";
  else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) S.nsErr = "Укажите email владельца";
  if (S.nsErr) { render(true); return; }
  S.saving = true; render(true);
  try {
    const ex = await getDocFromServer(doc(db, "salons", slug));
    if (ex.exists()) { S.nsErr = "Такой адрес ссылки уже занят — придумайте другой"; S.saving = false; render(true); return; }
    const now = Date.now(), base = defaultSettings();
    const st = Object.assign(base, { name: N.name.trim().slice(0, 60), area: N.city.trim().slice(0, 80), phone: N.phone.trim().slice(0, 25), logo: "",
      artists: [{ id: "a1", name: "Мастер 1" }], services: N.copy && SET ? clone(SET.services) : base.services });
    const batch = writeBatch(db);
    batch.set(doc(db, "salons", slug), { name: st.name, city: st.area, created: now, until: now + (Number(billing().trialDays) || 7) * DAY,
      free: false, paused: false, paidOnce: false, payClaim: null, rejected: false, price: null, paidLog: [] });
    batch.set(doc(db, "salonsPrivate", slug), { ownerEmail: email });
    batch.set(doc(db, "salons", slug, "settings", "salon"), st);
    await batch.commit();
    toast("Салон создан. Отправьте владельцу ссылку для входа.");
    S.ns = null; S.saving = false; S.accSid = slug; S.acc = null; go("salonAccess"); return;
  } catch (err) { S.nsErr = errText(err); }
  S.saving = false; render(true);
}
async function salonAdminUpdate(what) {
  const m = SALONS.find(x => x.id === S.accSid); if (!m) return;
  try {
    if (what === "email") {
      const em = (S.acc.email || "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { toast("Проверьте email"); return; }
      await setDoc(doc(db, "salonsPrivate", m.id), { ownerEmail: em }); toast("Email владельца сохранён");
    } else if (what === "price") {
      const pr = Number(S.acc.price) || null; await updateDoc(doc(db, "salons", m.id), { price: pr }); toast(pr ? "Своя цена: " + rub(pr) : "Обычная цена");
    } else if (what === "month") {
      await updateDoc(doc(db, "salons", m.id), { until: addMonths(Math.max(m.until || 0, Date.now()), 1) }); toast("Добавлен бесплатный месяц");
    } else if (what === "free") {
      await updateDoc(doc(db, "salons", m.id), { free: !m.free }); toast(m.free ? "Салон снова платный" : "Салон бесплатный навсегда");
    } else if (what === "pause") {
      await updateDoc(doc(db, "salons", m.id), { paused: !m.paused }); toast(m.paused ? "Салон снова работает" : "Салон приостановлен");
    }
  } catch (err) { toast(errText(err)); }
  render(true);
}
async function confirmPayment(sid, ok) {
  const m = SALONS.find(x => x.id === sid); if (!m || !m.payClaim) return;
  const c = m.payClaim, now = Date.now();
  try {
    if (ok) await updateDoc(doc(db, "salons", sid), { until: addMonths(Math.max(m.until || 0, now), Number(c.months) || 1), paidOnce: true, payClaim: null, rejected: false,
      paidLog: (m.paidLog || []).concat({ amount: Number(c.amount) || 0, months: Number(c.months) || 1, at: now }).slice(-60) });
    else await updateDoc(doc(db, "salons", sid), { payClaim: null, rejected: true });
    toast(ok ? "Подписка продлена: " + (m.name || sid) : "Салону показано: перевод не найден");
  } catch (err) { toast(errText(err)); }
}
async function claimPayment() {
  const x = SUB(), n = S.subN || 1;
  S.saving = true; render(true);
  try { await updateDoc(doc(db, "salons", SID), { payClaim: { months: n, amount: x.price * n, at: Date.now() }, rejected: false }); toast("Спасибо! Ждём подтверждения оплаты."); }
  catch (err) { toast(errText(err)); }
  S.saving = false; render(true);
}
async function saveBilling() {
  const B = S.bill;
  if (!(B.price > 0)) { toast("Укажите цену"); return; }
  S.saving = true; render(true);
  try { await setDoc(doc(db, "billing", "config"), { price: B.price, trialDays: B.trialDays || 7, phone: (B.phone || "").trim(), bank: (B.bank || "").trim(), recipient: (B.recipient || "").trim(), qr: B.qr || "" }); toast("Сохранено"); S.bill = null; S.saving = false; go("salons"); return; }
  catch (err) { toast(errText(err)); }
  S.saving = false; render(true);
}

/* ================= writes ================= */
async function book() {
  const f = S.form;
  S.tried = true;
  if (!f.name.trim() || f.phone.replace(/\D/g, "").length < 7 || !f.agree) {
    render(true);
    const bad = document.querySelector(".err"); if (bad) bad.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  const dur = selDur();
  let artist = S.artist;
  if (artist === "any") artist = SET.artists.map(a => a.id).find(a => canTake(a, S.date, S.time, dur, false));
  else if (!canTake(artist, S.date, S.time, dur, false)) artist = null;
  const chair = selNeedsChair();
  if (!artist || !artistFree(artist, S.date, S.time, dur) || (chair && !chairFree(S.date, S.time, dur))) { toast("Это время только что заняли. Выберите другое."); S.time = null; go("time"); return; }
  const id = doc(SC("bookings")).id;
  const now = Date.now();
  const services = S.sel.filter(svcById);
  const data = {
    date: S.date, start: S.time, dur, artist, anyArtist: S.artist === "any",
    services, serviceNames: services.map(x => svcById(x).name), total: Math.round(sumFor(services, artist)),
    name: fullName(f.name, f.surname), phone: f.phone.trim().slice(0, 25), note: f.note.trim().slice(0, 250),
    status: SET.autoConfirm === false ? "pending" : "confirmed", created: now, updated: now, ...(chair ? { chair: true } : {}),
    consent: PD_VER + " " + new Date(now).toISOString().slice(0, 16),   // proof of the separate consent (152-ФЗ)
    ...(LOG_ON ? { log: [logLine("new", S.moveFrom ? "онлайн, перенос" : "онлайн")] } : {}),
    ...(custOk() && CUST ? { cuid: USER.uid } : {})
  };
  S.saving = true; render(true);
  const cell = await busyCell(id); data.bz = cell.H;
  const save = async (claims = true) => {
    const batch = writeBatch(db);
    batch.set(SD("bookings", id), data);
    batch.set(SD("busy", cell.H), { date: data.date, start: data.start, dur: data.dur, artist: data.artist, ...(chair ? { chair: true } : {}), k: cell.k });
    // double-booking guard: the database refuses these "claims" if another client has just taken the same half-hours
    if (claims) for (let t = Math.floor(data.start / 30) * 30, n = 0; t < data.start + data.dur && n < 8; t += 30, n++)
      batch.set(SD("claims", data.artist + "~" + data.date + "~" + t), { b: id, artist: data.artist, date: data.date, t });
    await batch.commit();
  };
  const denied = err => /permission/i.test(String(err && (err.code || err.message)));
  const trySave = async claims => {
    try { await save(claims); }
    catch (err) {
      // older database rules only accept "pending" — fall back so the booking is never lost
      if (data.status !== "confirmed" || !denied(err)) throw err;
      data.status = "pending"; await save(claims);
    }
  };
  try {
    try { await trySave(true); }
    catch (err) {
      if (!denied(err)) throw err;
      // refused: was the time really taken a moment ago? ask the server for this day's schedule
      const q = await getDocs(query(SC("busy"), where("date", "==", data.date)));
      const taken = q.docs.some(d => { const x = d.data(); return d.id !== cell.H && !x.off && x.start < data.start + data.dur && data.start < x.start + x.dur && (x.artist === data.artist); });
      if (taken) throw Object.assign(new Error("taken"), { taken: true });
      data.status = SET.autoConfirm === false ? "pending" : "confirmed";
      // time is free — save without the guard (e.g. database rules not updated yet); last resort: older rules without the consent field
      try { await trySave(false); } catch (e2) {
        if (!denied(e2)) throw e2;
        let ok = false;
        if (data.cuid) { delete data.cuid; data.status = SET.autoConfirm === false ? "pending" : "confirmed"; try { await trySave(false); ok = true; } catch (e4) { if (!denied(e4)) throw e4; } }
        if (!ok && data.log) { delete data.log; LOG_ON = false; data.status = SET.autoConfirm === false ? "pending" : "confirmed"; try { await trySave(false); ok = true; } catch (e3) { if (!denied(e3)) throw e3; } }
        if (!ok) { delete data.consent; data.status = SET.autoConfirm === false ? "pending" : "confirmed"; await trySave(false); } }
    }
  } catch (err) {
    S.saving = false;
    if (err && err.taken) { toast("Это время только что заняли. Выберите другое."); S.time = null; go("time"); return; }
    toast(errText(err)); render(true); return; }
  S.saving = false;
  const ids = lsGet(lsk("nb-my"), []); ids.unshift(id); lsSet(lsk("nb-my"), ids.slice(0, 30));
  MY[id] = Object.assign({ id }, data); watchMine();
  const moved = S.moveFrom && MY[S.moveFrom] && MY[S.moveFrom].status !== "cancelled" ? S.moveFrom : null;
  if (!moved) pushEvent(id, "new", "client");
  if (pushSupported() && Notification.permission === "granted") clientRemind(id, false);
  if (moved) {   // «Перенести»: the new time is saved — now free the old one
    try { await logged(async () => { const bt = writeBatch(db); bt.update(SD("bookings", moved), withLog({ status: "cancelled", updated: Date.now() }, "cancel", "перенос на " + shortDate(data.date) + " " + hm(data.start))); await freeBusy(bt, MY[moved] || { id: moved }); await bt.commit(); }); pushEvent(id, "resched", "client", { from: moved }); }
    catch (e) { pushEvent(id, "new", "client"); toast("Новое время сохранено, но старую запись отменить не удалось — отмените её в «Мои записи»"); }
  }
  S.lastBooked = false; S.bookTab = "upcoming";
  Object.assign(S, { sel: [], artist: "any", date: null, time: null, calM: null, tried: false, addSvc: false, flowFrom: null, moveFrom: null, done: id, form: { name: f.name, surname: f.surname || "", phone: f.phone, note: "", agree: !!f.agree } });
  S.view = "done"; S.armed = null; render(false); window.scrollTo(0, 0);
}
// free a cancelled booking's time: staff delete the cell; the client uses her cancel key (she can't delete it)
async function freeBusy(batch, b) {
  const staff = S.mode === "owner" && (ROLE === "owner" || ROLE === "master");
  if (!b.bz) { batch.delete(SD("busy", b.id)); return; }          // old booking: allowed once it is cancelled
  if (staff) batch.delete(SD("busy", b.bz));
  else batch.update(SD("busy", b.bz), { off: true, s: await cancelProof(b.id) });
}
async function cancelBooking(id) {
  try {
    const b = findBookingAny(id);
    await logged(async () => {
      const batch = writeBatch(db);
      batch.update(SD("bookings", id), withLog({ status: "cancelled", updated: Date.now() }, "cancel"));
      await freeBusy(batch, b);
      await batch.commit();
    });
    pushEvent(id, "cancel", S.mode === "owner" ? "staff" : "client");
    toast("Запись отменена");
  } catch (err) { toast(errText(err)); }
  S.armed = null; render(true);
}
function findBookingAny(id) { return (S.mode === "owner" && findBooking(id)) || MY[id] || { id }; }
async function moveBooking(id, artist) {
  const b = findBooking(id);
  if (!b || !artistFree(artist, b.date, b.start, b.dur, bz(b))) { toast("У этого мастера уже занято"); render(true); return; }
  try {
    const svcs = (b.services || []).filter(svcById);
    await logged(async () => {
      const batch = writeBatch(db);
      batch.update(SD("bookings", id), withLog(Object.assign({ artist, anyArtist: false, updated: Date.now() }, svcs.length ? { total: Math.round(sumFor(svcs, artist)) } : {}), "master", artistName(b.artist) + " → " + artistName(artist)));
      batch.update(SD("busy", bz(b)), { artist });
      await batch.commit();
    });
    pushEvent(id, "move", "staff");
    toast("Запись передана: " + artistName(artist));
  } catch (err) { toast(errText(err)); }
  render(true);
}
async function saveSettings() {
  const D = S.draft;
  const fail = msg => { S.draftErr = msg; refreshChrome(); };
  D.name = (D.name || "").trim(); D.area = (D.area || "").trim(); D.phone = (D.phone || "").trim(); D.telegram = tgUser(D.telegram);
  if ((D.max || "").trim() && !maxUrl(D.max)) return fail("Ссылка MAX должна начинаться с https://max.ru/"); D.max = maxUrl(D.max);
  D.opName = (D.opName || "").trim().slice(0, 120); D.opInn = (D.opInn || "").replace(/\D/g, "").slice(0, 12); D.opEmail = (D.opEmail || "").trim().slice(0, 80);
  if (D.opInn && !/^(\d{10}|\d{12})$/.test(D.opInn)) return fail("ИНН: 10 или 12 цифр");
  if (D.opEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(D.opEmail)) return fail("Проверьте e-mail для обращений");
  D.artists = D.artists.map(a => ({ id: a.id, name: (a.name || "").trim(), email: (a.email || "").trim().toLowerCase() }));
  D.services = D.services.map(s => { const mp = {}; Object.keys(s.mp || {}).forEach(a => { const v = Math.round(Number(s.mp[a]) || 0); if (v > 0 && D.artists.some(x => x.id === a)) mp[a] = v; });
    return Object.assign({ id: s.id, cat: s.cat, name: (s.name || "").trim(), dur: Math.round((Number(s.dur) || 0) / 5) * 5, price: Math.round(Number(s.price) || 0) }, Object.keys(mp).length ? { mp } : {}); });
  if (!D.name) return fail("Укажите название салона");
  if (D.close <= D.open) return fail("Время закрытия должно быть позже открытия");
  if (!(D.pediChairs >= 1 && D.pediChairs <= 10)) return fail("Педикюрных кресел: от 1 до 10");
  if (!D.artists.length || D.artists.some(a => !a.name)) return fail("Укажите имена всех мастеров");
  if (D.services.some(s => !s.name)) return fail("У каждой услуги должно быть название");
  if (D.services.some(s => s.dur < 5 || s.dur > 480)) return fail("Длительность услуги: от 5 до 480 минут");
  const staff = {};
  for (const a of D.artists) {
    if (!a.email) continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) return fail("Проверьте email мастера " + a.name);
    if (staff[a.email]) return fail("Один и тот же email указан у двух мастеров");
    staff[a.email] = a.id;
  }
  if (D.slots) { const sl = D.slots, tk = todayKey(), cl = l => [...new Set((l || []).map(Number).filter(t => t >= 0 && t < 1440))].sort((a, b) => a - b).slice(0, 48);
    const fx = {}, dt = {}; Object.keys(sl.fixed || {}).forEach(d => { const l = cl(sl.fixed[d]); if (l.length && /^[0-6]$/.test(d)) fx[d] = l; });
    Object.keys(sl.dates || {}).forEach(k => { const l = cl(sl.dates[k]); if (l.length && k >= tk) dt[k] = l; });
    D.slots = { mode: ["step", "opt", "fixed"].includes(sl.mode) ? sl.mode : "step", len: SL_LENS.includes(Number(sl.len)) ? Number(sl.len) : 0, after: sl.after !== false, fixed: fx, dates: dt };
    if (D.slots.mode === "fixed" && !Object.keys(fx).length && !Object.keys(dt).length) return fail("Добавьте хотя бы одно фиксированное время или выберите другой режим"); }
  if (D.slotArt) { const sa = {}; Object.keys(D.slotArt).forEach(a => { const m = (D.slotArt[a] || {}).mode; if (D.artists.some(x => x.id === a) && ["step", "opt", "fixed"].includes(m)) sa[a] = { mode: m }; }); D.slotArt = sa; }
  const pub = Object.assign({}, D, { artists: D.artists.map(a => ({ id: a.id, name: a.name })), updated: Date.now() });
  S.saving = true; S.draftErr = ""; refreshChrome();
  try {
    const batch = writeBatch(db);
    batch.set(settingsRef, pub);
    // Only touch the masters' email list when there is something to save, so saving the salon
    // still works before the new security rules are published.
    if (Object.keys(staff).length || Object.keys(STAFF).length) batch.set(staffRef, { map: staff, updated: Date.now() });
    await batch.commit();
    S.draft = null; S.dirty = false; toast("Сохранено. Клиенты уже видят изменения.");
  } catch (err) { S.draftErr = errText(err); }
  S.saving = false; render(true);
}
function loadImg(file) {
  return new Promise((res, rej) => { const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); res(img); }; img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("bad image")); }; img.src = url; });
}
// Shrink a photo to JPEG under `limit` characters (stored in the free database instead of paid file storage).
function toJpeg(img, max, limit) {
  let size = max, q = 0.82, out = "";
  for (let i = 0; i < 10; i++) {
    const s = Math.min(1, size / Math.max(img.width, img.height)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
    const ctx = c.getContext("2d"); ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
    out = c.toDataURL("image/jpeg", q);
    if (out.length <= limit) return out;
    if (q > 0.62) q -= 0.1; else size = Math.round(size * 0.8);
  }
  return out;
}
async function publishWork() {
  const D = S.workDraft;
  if (!D || !D.thumb) return;
  const artist = ROLE === "master" ? MY_ARTIST : D.artist;
  if (!artist) { toast("Выберите мастера"); return; }
  S.wBusy = true; render(true);
  try {
    const id = doc(SC("works")).id, batch = writeBatch(db);
    batch.set(SD("works", id), { artist, cat: D.cat, title: (D.title || "").trim().slice(0, 60), thumb: D.thumb, created: Date.now(), hidden: false });
    batch.set(SD("workImages", id), { img: D.img });
    await batch.commit();
    FULL[id] = D.img; S.workDraft = null; toast("Фото опубликовано. Клиенты уже видят его.");
  } catch (err) { toast(errText(err)); }
  S.wBusy = false; render(true);
}
async function deleteWork(id) {
  try { const batch = writeBatch(db); batch.delete(SD("works", id)); batch.delete(SD("workImages", id)); await batch.commit(); toast("Фото удалено"); }
  catch (err) { toast(errText(err)); }
  S.armed = null; render(true);
}
function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const max = 256, s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      let out = c.toDataURL("image/png");
      if (out.length > 150000) out = c.toDataURL("image/jpeg", 0.85);
      resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad image")); };
    img.src = url;
  });
}

/* ================= auth ================= */
const authErr = e => {
  const c = e && e.code || "";
  if (/invalid-credential|wrong-password|user-not-found|invalid-email/.test(c)) return "Неверный email или пароль.";
  if (/too-many-requests/.test(c)) return "Слишком много попыток. Подождите несколько минут.";
  if (/network/.test(c)) return "Нет соединения с интернетом.";
  return "Не удалось войти. Попробуйте ещё раз.";
};
async function login() {
  const L = S.login;
  L.err = ""; L.info = "";
  if (!L.email.trim() || !L.pw) { L.err = "Введите email и пароль."; render(true); return; }
  L.busy = true; render(true);
  try { await signInWithEmailAndPassword(auth, L.email.trim(), L.pw); L.pw = ""; S.view = PENDING.length ? "inbox" : "journal"; }
  catch (e) { L.err = authErr(e); }
  L.busy = false; render(true);
}
const regErr = e => {
  const c = e && e.code || "";
  if (/email-already-in-use/.test(c)) return "Этот email уже зарегистрирован. Войдите или нажмите «Забыли пароль?».";
  if (/weak-password/.test(c)) return "Пароль должен быть не короче 6 символов.";
  if (/invalid-email/.test(c)) return "Проверьте email.";
  if (/network/.test(c)) return "Нет соединения с интернетом.";
  if (/operation-not-allowed/.test(c)) return "Регистрация отключена в Firebase (Authentication → Sign-in method → Email/Password).";
  return "Не удалось зарегистрироваться. Попробуйте ещё раз.";
};
async function register() {
  const L = S.login;
  L.err = ""; L.info = "";
  const email = L.email.trim();
  if (!email || !L.pw) { L.err = "Введите email и пароль."; render(true); return; }
  if (L.pw.length < 6) { L.err = "Пароль должен быть не короче 6 символов."; render(true); return; }
  L.busy = true; render(true);
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, L.pw);
    await sendEmailVerification(cred.user);
    L.pw = ""; L.mode = "login"; S.view = "journal";
  } catch (e) { L.err = regErr(e); }
  L.busy = false; render(true);
}
async function custRegister() {
  const C = S.cust; C.err = ""; C.info = ""; C.tried = true;
  const email = C.email.trim().toLowerCase();
  if (!C.name.trim() || phoneN(C.phone).length < 7) { C.err = "Укажите имя и телефон."; render(true); return; }
  if (!email || !C.pw) { C.err = "Введите email и пароль."; render(true); return; }
  if (C.pw.length < 6) { C.err = "Пароль должен быть не короче 6 символов."; render(true); return; }
  if (!C.agree) { C.err = "Отметьте согласие на обработку персональных данных."; render(true); return; }
  C.busy = true; render(true);
  try {
    lsSet("nb-cust-pend", { email, name: C.name.trim(), phone: C.phone.trim() });
    const cred = await createUserWithEmailAndPassword(auth, email, C.pw);
    try { await sendEmailVerification(cred.user); } catch (e) {}
    C.pw = ""; C.mode = "verify"; C.tried = false;
  } catch (e) { C.err = regErr(e); }
  C.busy = false; render(true);
}
async function custLogin() {
  const C = S.cust; C.err = ""; C.info = "";
  if (!C.email.trim() || !C.pw) { C.err = "Введите email и пароль."; render(true); return; }
  C.busy = true; render(true);
  try {
    const cred = await signInWithEmailAndPassword(auth, C.email.trim(), C.pw); C.pw = "";
    if (cred && cred.user && !cred.user.emailVerified) C.mode = "verify"; else { C.busy = false; go("bookings"); return; }
  } catch (e) { C.err = authErr(e); }
  C.busy = false; render(true);
}
async function custVerified() {
  const C = S.cust, u = auth.currentUser; C.err = ""; C.info = "";
  if (!u) { C.mode = "login"; render(true); return; }
  C.busy = true; render(true);
  try {
    await reload(u);
    if (auth.currentUser.emailVerified) {
      await auth.currentUser.getIdToken(true); USER = auth.currentUser; C.busy = false;
      await resolveRole(auth.currentUser); go("bookings"); toast("Аккаунт готов"); return;
    }
    C.err = "Email ещё не подтверждён. Нажмите ссылку в письме и попробуйте снова.";
  } catch (e) { C.err = "Нет соединения. Попробуйте ещё раз."; }
  C.busy = false; render(true);
}
async function verified() {
  const L = S.login, u = auth.currentUser;
  L.err = ""; L.info = "";
  if (!u) return;
  try {
    await reload(u);
    if (auth.currentUser.emailVerified) { await auth.currentUser.getIdToken(true); USER = auth.currentUser; resolveRole(auth.currentUser); return; }
    L.err = "Email ещё не подтверждён. Нажмите ссылку в письме и попробуйте снова.";
  } catch (e) { L.err = "Нет соединения. Попробуйте ещё раз."; }
  render(true);
}
async function resend() {
  const L = S.login;
  L.err = ""; L.info = "";
  try { await sendEmailVerification(auth.currentUser); L.info = "Письмо отправлено ещё раз."; }
  catch (e) { L.err = /too-many-requests/.test(e && e.code || "") ? "Письмо уже отправлено. Подождите пару минут." : "Не удалось отправить письмо. Попробуйте позже."; }
  render(true);
}
async function forgot() {
  const L = S.login;
  L.err = ""; L.info = "";
  if (!L.email.trim()) { L.err = "Сначала введите email."; render(true); return; }
  try { await sendPasswordResetEmail(auth, L.email.trim()); L.info = "Письмо для смены пароля отправлено на " + L.email.trim() + "."; }
  catch (e) { L.err = authErr(e); }
  render(true);
}

render(false);
