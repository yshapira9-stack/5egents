// jewelry-review.mjs — בקשת ביקורת מלקוח תכשיטים, כמה ימים אחרי שהתכשיט נמסר.
// מתחיל: פיקס קורא ל-/followup?event=delivered כשהסטטוס משתנה ל"תכשיט נמסר - סיום".
// ⚠️ כבוי כברירת מחדל. משתני סביבה — ראה README.md בתיקייה.
import fs from "node:fs";
import { resolve, dirname } from "node:path";
import { PROJECT_ROOT, normalizeNumber } from "../lib/env.mjs";
import { sendTemplate } from "../whatsapp/send.mjs";
import { findPhone, same, sendingDay, isOptedOut, MOBILE_RE } from "../followup/followup.mjs";

const DAY_MS = 864e5;
const REPEAT_DAYS = 180; // לקוח שהזמין שוב לא מתבקש לכתוב ביקורת פעמיים בחצי שנה
const MAX_ATTEMPTS = 3;
const list = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);
const ymd = (d) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });

function settings() {
  const mode = (process.env.JEWELRY_REVIEW_MODE || "off").trim().toLowerCase();
  return {
    mode: ["dry", "send"].includes(mode) ? mode : "off",
    secret: (process.env.FOLLOWUP_SECRET || "").trim(),
    template: (process.env.JEWELRY_REVIEW_TEMPLATE || "jewelry_review_request").trim(),
    days: Number(process.env.JEWELRY_REVIEW_DAYS || 3),
    hour: Number(process.env.JEWELRY_REVIEW_HOUR || 11),
    onlyTo: list(process.env.JEWELRY_REVIEW_ONLY_TO).map(normalizeNumber),
    skipDates: list(process.env.FOLLOWUP_SKIP_DATES),
  };
}

function file() {
  const convDir = process.env.CONV_DIR || resolve(PROJECT_ROOT, "דני", "conversations");
  return resolve(convDir, "..", "jewelry-reviews.json");
}
// קובץ פגום זורק שגיאה בכוונה: רשימה ריקה הייתה שולחת שוב לכולם.
const read = () => (fs.existsSync(file()) ? JSON.parse(fs.readFileSync(file(), "utf8")) : {});
function write(db) {
  fs.mkdirSync(dirname(file()), { recursive: true });
  fs.writeFileSync(file() + ".tmp", JSON.stringify(db, null, 2));
  fs.renameSync(file() + ".tmp", file());
}

export function markDelivered(phone, { now = new Date() } = {}) {
  const s = settings();
  const to = normalizeNumber(phone);
  if (!MOBILE_RE.test(to)) return "not-mobile";
  if (s.onlyTo.length && !s.onlyTo.includes(to)) return "not-in-test-list";
  const db = read();
  const p = db[to];
  if (p?.status === "waiting") return "already-waiting";
  if (p?.sentAt && now - new Date(p.sentAt) < REPEAT_DAYS * DAY_MS && !s.onlyTo.includes(to)) return "recently-asked";
  db[to] = { status: "waiting", deliveredDay: ymd(now), attempts: 0 };
  write(db);
  return "scheduled";
}

/** /followup?event=delivered. אותו סוד כמו המעקב. */
export function handleDelivered(params, headers) {
  const { mode, secret } = settings();
  if (mode === "off" || !secret) return { code: 404, body: "not found" };
  if (!same(String(headers["x-followup-secret"] || params.secret || ""), secret)) return { code: 401, body: "unauthorized" };
  const to = findPhone(params);
  const result = markDelivered(to);
  console.log(`ביקורת תכשיט: …${to.slice(-4)} → ${result}`);
  return { code: 200, body: result };
}

let running = false;
export async function runReviews({ now = new Date(), send = sendTemplate } = {}) {
  const s = settings();
  const r = { mode: s.mode, sent: 0, would_send: 0, errors: 0 };
  if (s.mode === "off" || running || !sendingDay(now, s)) return r;
  running = true;
  try {
    for (const to of Object.keys(read())) {
      const db = read();
      const p = db[to];
      if (p.status !== "waiting" || (s.onlyTo.length && !s.onlyTo.includes(to))) continue;
      if (Math.round((Date.parse(ymd(now)) - Date.parse(p.deliveredDay)) / DAY_MS) < s.days) continue;
      if (isOptedOut(to)) { p.status = "opted-out"; write(db); continue; }
      if (s.mode === "dry") { r.would_send++; continue; }
      // רושמים לפני השליחה: עדיף הודעה חסרה מהודעה כפולה.
      Object.assign(p, { status: "sent", sentAt: now.toISOString() });
      write(db);
      try { await send(to, s.template, "he", []); r.sent++; }
      catch (e) {
        r.errors++;
        console.error(`ביקורת תכשיט: שליחה נכשלה …${to.slice(-4)}: ${e.message.slice(0, 200)}`);
        const after = read();
        const q = after[to];
        delete q.sentAt;
        q.attempts++;
        q.status = q.attempts >= MAX_ATTEMPTS ? "failed" : "waiting";
        write(after);
      }
    }
  } finally { running = false; }
  return r;
}

export function startReviewScheduler() {
  const s = settings();
  if (s.mode === "off") { console.log("ביקורת תכשיט: כבוי"); return null; }
  console.log(`ביקורת תכשיט: ${s.mode === "send" ? "שולח" : "dry-run (לא שולח)"} · ${s.days} ימים אחרי מסירה, א-ה אחרי ${s.hour}:00 · ${s.template}${s.onlyTo.length ? ` · רק ל-${s.onlyTo.length} מספרים` : ""}${s.secret ? "" : " · חסר FOLLOWUP_SECRET"}`);
  const tick = () => runReviews().then((r) => { if (r.sent || r.errors || r.would_send) console.log("ביקורת תכשיט:", JSON.stringify(r)); })
    .catch((e) => console.error("jewelry-review:", e.message));
  const timer = setInterval(tick, 10 * 60 * 1000);
  timer.unref?.();
  tick();
  return timer;
}
