// followup.mjs — מעקב אוטומטי אחרי מי שפנה ולא ענה לטלפון: ימים 1, 3, 8, 15, 30, 60.
//
// מתחיל: פיקס קורא ל-/followup?event=start כשהסטטוס הוא "אין מענה".
// נעצר: הלקוח כתב לבוט (כל הודעה), ביקש הסרה, או שפיקס קרא ל-event=stop.
//
// ⚠️ כבוי כברירת מחדל. משתני סביבה — ראה README.md בתיקייה.
import fs from "node:fs";
import { resolve, dirname } from "node:path";
import { timingSafeEqual, createHash } from "node:crypto";
import { PROJECT_ROOT, normalizeNumber } from "../lib/env.mjs";
import { sendTemplate } from "../whatsapp/send.mjs";
import { SERIES } from "./messages.mjs";

const TZ = "Asia/Jerusalem";
const DAY_MS = 864e5;
const MIN_GAP_DAYS = 2;       // לפחות יומיים בין הודעה להודעה, גם אם שבת דחתה אחת מהן
const REENTRY_DAYS = 30;      // מי שסיים סדרה לא נכנס לחדשה לפני שעברו 30 יום
const MAX_ATTEMPTS = 3;
export const MOBILE_RE = /^9725\d{8}$/;
const list = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);

function settings() {
  const mode = (process.env.FOLLOWUP_MODE || "off").trim().toLowerCase();
  return {
    mode: ["dry", "send"].includes(mode) ? mode : "off",
    secret: (process.env.FOLLOWUP_SECRET || "").trim(),
    onlyTo: list(process.env.FOLLOWUP_ONLY_TO).map(normalizeNumber),
    hour: Number(process.env.FOLLOWUP_HOUR || 12),
    dailyMax: Number(process.env.FOLLOWUP_DAILY_MAX || 50),
    skipDates: list(process.env.FOLLOWUP_SKIP_DATES), // חגים: YYYY-MM-DD,YYYY-MM-DD
  };
}

// --- זמן ישראל ---
const ymd = (d) => d.toLocaleDateString("en-CA", { timeZone: TZ });
const hourOf = (d) => Number(d.toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }));
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS); // בין שני YYYY-MM-DD
const weekday = (day) => new Date(day + "T00:00:00Z").getUTCDay(); // 0 = ראשון

// --- אחסון (על ה-Volume, ליד השיחות) ---
function file() {
  const convDir = process.env.CONV_DIR || resolve(PROJECT_ROOT, "דני", "conversations");
  return resolve(convDir, "..", "followups.json");
}
function read() {
  if (!fs.existsSync(file())) return { people: {}, optedOut: {} };
  // קובץ פגום זורק שגיאה בכוונה: רשימה ריקה הייתה שולחת שוב לכולם ומוחקת הסרות.
  return JSON.parse(fs.readFileSync(file(), "utf8"));
}
function write(db) {
  fs.mkdirSync(dirname(file()), { recursive: true });
  const tmp = file() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, file());
}
function end(p, status, now) { p.status = status; p.endedAt = now.toISOString(); }

/** התחלת סדרה. recentChat = הלקוח כתב לבוט לאחרונה, ולכן אין מה לעקוב. */
export function startFollowup({ phone, topic }, { now = new Date(), recentChat = false } = {}) {
  const s = settings();
  const to = normalizeNumber(phone);
  if (s.mode === "off") return "off";
  if (!SERIES[topic]) return "unknown-topic";
  if (!MOBILE_RE.test(to)) return "not-mobile";
  if (s.onlyTo.length && !s.onlyTo.includes(to)) return "not-in-test-list";
  const db = read();
  if (db.optedOut[to]) return "opted-out";
  const p = db.people[to];
  if (p?.status === "active") return "already-active";
  if (p && now - new Date(p.endedAt) < REENTRY_DAYS * DAY_MS && !s.onlyTo.includes(to)) return "recently-ended";
  if (recentChat) return "recent-chat";
  db.people[to] = { topic, status: "active", startDay: ymd(now), sent: {}, attempts: 0 };
  write(db);
  return "started";
}

/** עצירה מפיקס (הסטטוס השתנה). */
export function stopFollowup({ phone }, { now = new Date(), why = "stopped" } = {}) {
  const db = read();
  const p = db.people[normalizeNumber(phone)];
  if (p?.status !== "active") return "not-active";
  end(p, why, now);
  write(db);
  return "stopped";
}

const OPT_OUT_RE = /^(הסר|הסרה|להסרה|להסיר|הסירו|הסירו אותי|תסירו אותי|נא להסיר|נא להסיר אותי|stop|unsubscribe)[\s.!]*$/i;

/**
 * נקרא על כל הודעה נכנסת, לפני הסוכן. עוצר את הסדרה.
 * מחזיר { optOut } אם ביקש הסרה, או { note, agent } כדי שהסוכן ידע על מה הלקוח עונה.
 */
export function onIncoming(phone, message, { now = new Date() } = {}) {
  const to = normalizeNumber(phone);
  const optOut = OPT_OUT_RE.test(String(message || "").trim());
  if (!optOut && !fs.existsSync(file())) return {};
  const db = read();
  const p = db.people[to];
  if (optOut) {
    db.optedOut[to] = now.toISOString();
    if (p?.status === "active") end(p, "opted-out", now);
    write(db);
    return { optOut: true };
  }
  if (p?.status !== "active") return {};
  end(p, "replied", now);
  write(db);
  const last = SERIES[p.topic].steps.filter((x) => p.sent[x.day]?.at).pop();
  if (!last) return {};
  return { agent: SERIES[p.topic].agent, note: `(הערת מערכת: הלקוח עונה להודעת מעקב ששלחנו לו: "${last.text}")` };
}

/** מי שביקש הסרה לא מקבל שום הודעה יזומה. */
export const isOptedOut = (to) => !!read().optedOut[to];

export function sendingDay(now, s) {
  const day = ymd(now);
  return weekday(day) <= 4 && !s.skipDates.includes(day) && hourOf(now) >= s.hour && hourOf(now) < 19; // ראשון עד חמישי
}

// ההודעה הבאה של אדם, אם הגיע הזמן. אחרי השבתה ארוכה מדלגים על הודעות שעבר זמנן.
function nextStep(p, today) {
  const age = daysBetween(p.startDay, today);
  if (p.lastDay && daysBetween(p.lastDay, today) < MIN_GAP_DAYS) return null;
  const open = SERIES[p.topic].steps.filter((x) => !p.sent[x.day]);
  while (open.length > 1 && age >= open[1].day + MIN_GAP_DAYS) p.sent[open.shift().day] = { skipped: true };
  return open.length && age >= open[0].day ? open[0] : null;
}

let running = false;
export async function runFollowups({ now = new Date(), send = sendTemplate } = {}) {
  const s = settings();
  const r = { mode: s.mode, sent: 0, would_send: 0, errors: 0, finished: 0 };
  if (s.mode === "off" || running || !sendingDay(now, s)) return r;
  running = true;
  try {
    const today = ymd(now);
    let count = Object.values(read().people).filter((p) => p.lastDay === today).length;
    for (const to of Object.keys(read().people)) {
      if (count >= s.dailyMax) { r.capped = true; break; }
      const db = read(); // מחדש לכל אדם: אולי ענה בזמן ששלחנו לאחרים
      const p = db.people[to];
      if (p?.status !== "active" || db.optedOut[to] || !SERIES[p.topic]) continue;
      if (s.onlyTo.length && !s.onlyTo.includes(to)) continue;
      const step = nextStep(p, today);
      if (!step) continue;
      if (s.mode === "dry") { r.would_send++; console.log(`מעקב (dry): …${to.slice(-4)} · יום ${step.day}`); continue; }
      // רושמים לפני השליחה: אם השרת נופל באמצע, עדיף הודעה חסרה מהודעה כפולה.
      const before = { lastDay: p.lastDay };
      p.sent[step.day] = { at: now.toISOString() };
      p.lastDay = today;
      const isLast = SERIES[p.topic].steps.every((x) => p.sent[x.day]);
      write(db);
      try {
        await send(to, step.template, "he", []);
        count++; r.sent++;
        if (isLast) {
          const after = read();
          if (after.people[to].status === "active") { end(after.people[to], "done", now); write(after); r.finished++; }
        }
      } catch (e) {
        r.errors++;
        console.error(`מעקב: שליחה נכשלה …${to.slice(-4)} יום ${step.day}: ${e.message.slice(0, 200)}`);
        const after = read();
        const q = after.people[to];
        delete q.sent[step.day];
        q.lastDay = before.lastDay;
        q.attempts = (q.attempts || 0) + 1;
        if (q.attempts >= MAX_ATTEMPTS && q.status === "active") end(q, "failed", now);
        write(after);
      }
    }
  } finally { running = false; }
  return r;
}

export const same = (a, b) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

// זרימת עבודה בפיקס שולחת את שדות הפנייה בשמות שלה, ולכן אם אין phone מחפשים את הנייד בין הערכים.
export function findPhone(params) {
  if (params.phone) return normalizeNumber(params.phone);
  const values = (v) => (v && typeof v === "object" ? Object.values(v).flatMap(values) : [v]);
  const found = new Set(values({ ...params, secret: "" })
    .filter((v) => ["string", "number"].includes(typeof v) && /^[+\d\s().-]+$/.test(String(v)))
    .map(normalizeNumber).filter((v) => MOBILE_RE.test(v)));
  return found.size === 1 ? [...found][0] : ""; // שני מספרים שונים: לא מנחשים
}

/** /followup — הכתובת שפיקס קורא לה. params: event, phone, topic. הסוד: x-followup-secret או secret. */
export function handleRequest(params, headers, { recentChat = () => false } = {}) {
  const { secret, mode } = settings();
  if (mode === "off" || !secret) return { code: 404, body: "not found" };
  if (!same(String(headers["x-followup-secret"] || params.secret || ""), secret)) return { code: 401, body: "unauthorized" };
  const to = findPhone(params);
  let result;
  // רק שמות השדות, בלי ערכים: עוזר לראות מה פיקס שולח בלי לרשום פרטי לקוח
  if (!to) console.warn(`מעקב: לא נמצא טלפון. שדות: ${Object.keys(params).filter((k) => k !== "secret").join(", ").slice(0, 200)}`);
  if (params.event === "start") result = startFollowup({ phone: to, topic: params.topic }, { recentChat: recentChat(to) });
  else if (params.event === "stop") result = stopFollowup({ phone: to });
  else return { code: 400, body: "bad event" };
  console.log(`מעקב: ${params.event} …${to.slice(-4)} → ${result}`);
  return { code: 200, body: result };
}

export function startFollowupScheduler() {
  const s = settings();
  if (s.mode === "off") { console.log("מעקב אוטומטי: כבוי"); return null; }
  console.log(`מעקב אוטומטי: ${s.mode === "send" ? "שולח" : "dry-run (לא שולח)"} · א-ה אחרי ${s.hour}:00 · עד ${s.dailyMax} ביום${s.onlyTo.length ? ` · רק ל-${s.onlyTo.length} מספרים` : ""}${s.secret ? "" : " · חסר FOLLOWUP_SECRET"}`);
  const tick = () => runFollowups().then((r) => { if (r.sent || r.errors || r.would_send) console.log("מעקב:", JSON.stringify(r)); })
    .catch((e) => console.error("followup:", e.message));
  const timer = setInterval(tick, 10 * 60 * 1000);
  timer.unref?.();
  tick();
  return timer;
}
