// post-workshop.mjs — הודעת תודה בערב הסדנה לכל מי שהשתתף בה.
//
// כל ערב (ברירת מחדל 20:00 שעון ישראל) השרת שולף מתזמן את הסדנאות של היום,
// לוקח את המשתתפים בהן, ושולח לכל אחד את התבנית המאושרת (שם פרטי = {{1}}).
// כל שליחה נרשמת בקובץ, כך שאף אחד לא מקבל את ההודעה פעמיים.
//
// ⚠️ כבוי כברירת מחדל. משתני סביבה:
//   POST_WORKSHOP_MODE      off (ברירת מחדל) — לא קורה כלום
//                           dry  — רק מדפיס ללוג למי ההודעה הייתה נשלחת
//                           send — שולח באמת (רק אחרי שהתבנית אושרה ב-360dialog)
//   POST_WORKSHOP_TEMPLATE  שם התבנית המאושרת (חובה ב-send), למשל post_workshop_thanks
//   POST_WORKSHOP_TEMPLATE_LANG  שפת התבנית (ברירת מחדל he)
//   POST_WORKSHOP_HOUR      השעה שבה רץ כל ערב (ברירת מחדל 20)
//   POST_WORKSHOP_MATCH     מילים בשם הקורס בתזמן שמסמנות סדנה, מופרדות בפסיקים
//                           (ברירת מחדל "סדנ" — תופס "סדנה", "סדנת", "סדנאות")
//   POST_WORKSHOP_EXCLUDE   מילים נוספות בשם הקורס שלא שולחים להן, מופרדות בפסיקים.
//                           נוסף על ALWAYS_EXCLUDE שבקוד, ולא מחליף אותו
//   POST_WORKSHOP_ONLY_TO   בדיקה: אם מוגדר, שולח רק למספרים האלה (מופרדים בפסיקים),
//                           ורק אם הם באמת השתתפו בסדנה היום
//
// CLI (קריאה בלבד מתזמן, לא שולח כלום):
//   node "דני/post-workshop/post-workshop.mjs"              # היום
//   node "דני/post-workshop/post-workshop.mjs" 2026-12-20   # תאריך אחר
import fs from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv, PROJECT_ROOT, normalizeNumber } from "../lib/env.mjs";
import { tazmanEnabled, meetingsOn, meetingWithClients, clientById, ymd, israelTime } from "../tazman/tazman.mjs";
import { sendTemplate } from "../whatsapp/send.mjs";

const TZ = "Asia/Jerusalem";

// קבוצות רגישות (משפחות שכולות, פוסט טראומה): הודעת שיווק לא מתאימה להן, ולכן
// ההחרגה קבועה בקוד ואי אפשר לבטל אותה בטעות דרך משתנה סביבה.
const ALWAYS_EXCLUDE = ["שכול", "טראומ", "אחים לחיים"];

function settings() {
  const mode = (process.env.POST_WORKSHOP_MODE || "off").trim().toLowerCase();
  return {
    mode: ["dry", "send"].includes(mode) ? mode : "off",
    template: (process.env.POST_WORKSHOP_TEMPLATE || "").trim(),
    lang: (process.env.POST_WORKSHOP_TEMPLATE_LANG || "he").trim(),
    hour: Number(process.env.POST_WORKSHOP_HOUR || 20),
    match: (process.env.POST_WORKSHOP_MATCH || "סדנ").split(",").map((s) => s.trim()).filter(Boolean),
    exclude: [...ALWAYS_EXCLUDE, ...(process.env.POST_WORKSHOP_EXCLUDE || "").split(",").map((s) => s.trim()).filter(Boolean)],
    onlyTo: (process.env.POST_WORKSHOP_ONLY_TO || "").split(",").map((s) => normalizeNumber(s)).filter(Boolean),
  };
}

function logFile() {
  const convDir = process.env.CONV_DIR || resolve(PROJECT_ROOT, "דני", "conversations");
  return resolve(convDir, "..", "post-workshop-sent.json");
}
function readLog() {
  try { return JSON.parse(fs.readFileSync(logFile(), "utf8")); } catch { return { sent: {}, runs: {} }; }
}
function writeLog(log) {
  fs.mkdirSync(dirname(logFile()), { recursive: true });
  fs.writeFileSync(logFile(), JSON.stringify(log, null, 2));
}

const pickPhone = (c) => c?.phone || c?.mobile_phone || c?.cell_phone || c?.client?.phone || "";
const pickFirst = (c) => (c?.first_name || c?.client?.first_name || "").trim();

/**
 * מי השתתף היום בסדנה שכבר הסתיימה. קריאה בלבד מתזמן.
 * מחזיר { date, workshops: [{ meeting_id, course, time, participants: [{ client_id, name, phone }] }], skipped: [...] }
 */
export async function workshopParticipants(date = ymd(new Date()), now = new Date()) {
  const { match, exclude } = settings();
  const all = await meetingsOn(date);
  const workshops = [];
  const skipped = [];
  for (const m of all) {
    const course = (m.course?.title || "").trim();
    const time = `${(m.start_time || "").slice(0, 5)}–${(m.end_time || "").slice(0, 5)}`;
    if (m.canceled) { skipped.push({ course, time, why: "בוטל" }); continue; }
    if (!match.some((w) => course.includes(w))) { skipped.push({ course, time, why: "לא סדנה (לפי POST_WORKSHOP_MATCH)" }); continue; }
    if (exclude.some((w) => course.includes(w))) { skipped.push({ course, time, why: "קבוצה מוחרגת — לא שולחים" }); continue; }
    if (israelTime(m.date, m.end_time || m.start_time) > now) { skipped.push({ course, time, why: "עוד לא הסתיימה" }); continue; }
    const full = await meetingWithClients(m.meeting_id);
    const participants = [];
    for (const c of full?.clients || []) {
      if (c.is_waiting_list || c.client?.is_waiting_list || c.canceled) continue;
      let phone = pickPhone(c);
      let first = pickFirst(c);
      if (!phone || !first) {
        const d = await clientById(c.client_id).catch(() => null);
        phone = phone || pickPhone(d);
        first = first || pickFirst(d);
      }
      participants.push({ client_id: c.client_id, name: first, phone: phone ? normalizeNumber(phone) : "" });
    }
    workshops.push({ meeting_id: m.meeting_id, course, time, participants });
  }
  return { date, workshops, skipped };
}

/** ריצה אחת: מוצא את המשתתפים ושולח (רק ב-send). מחזיר סיכום לשורת לוג. */
export async function runPostWorkshop({ date = ymd(new Date()), now = new Date(), mode = settings().mode } = {}) {
  const s = settings();
  if (mode === "off") return { mode, note: "כבוי (POST_WORKSHOP_MODE=off)" };
  if (!tazmanEnabled()) return { mode, note: "אין TAZMAN_API_TOKEN — אין מאיפה לדעת מי השתתף" };
  if (mode === "send" && !s.template) return { mode, note: "חסר POST_WORKSHOP_TEMPLATE — לא נשלח כלום" };

  const { workshops, skipped } = await workshopParticipants(date, now);
  const log = readLog();
  const result = { mode, date, workshops: workshops.length, would_send: [], sent: [], already: 0, no_phone: [], errors: [], skipped };

  for (const w of workshops) {
    for (const p of w.participants) {
      if (!p.phone) { result.no_phone.push(`${p.name || p.client_id} (${w.course})`); continue; }
      if (s.onlyTo.length && !s.onlyTo.includes(p.phone)) continue;
      const key = `${w.meeting_id}:${p.phone}`;
      if (log.sent[key]) { result.already++; continue; }
      const name = p.name || "חברים";
      if (mode === "dry") { result.would_send.push({ to: p.phone, name, course: w.course, time: w.time }); continue; }
      try {
        await sendTemplate(p.phone, s.template, s.lang, [name]);
        log.sent[key] = { at: new Date().toISOString(), name, course: w.course };
        result.sent.push({ to: p.phone, name, course: w.course });
      } catch (e) {
        result.errors.push({ to: p.phone, error: e.message.slice(0, 200) });
      }
    }
  }
  // ריצה עם שגיאות לא נסגרת, כדי שתנסה שוב בבדיקה הבאה (מי שכבר קיבל לא יקבל שוב).
  if (mode === "send") { if (!result.errors.length) log.runs[date] = new Date().toISOString(); writeLog(log); }
  return result;
}

/** מתזמן פנימי: בודק כל 10 דקות, ורץ פעם אחת בכל ערב אחרי POST_WORKSHOP_HOUR. */
export function startPostWorkshopScheduler() {
  const s = settings();
  if (s.mode === "off") { console.log("הודעה אחרי סדנה: כבוי"); return null; }
  console.log(`הודעה אחרי סדנה: ${s.mode === "send" ? "שולח" : "dry-run (לא שולח)"} · כל ערב אחרי ${s.hour}:00 · תבנית: ${s.template || "(אין)"}${s.onlyTo.length ? ` · רק ל-${s.onlyTo.length} מספרים` : ""}`);
  let lastDryRun = null;
  const tick = async () => {
    const now = new Date();
    const date = ymd(now);
    const hour = Number(now.toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }));
    if (hour < s.hour) return;
    if (s.mode === "send" && readLog().runs[date]) return;
    if (s.mode === "dry" && lastDryRun === date) return;
    lastDryRun = date;
    try {
      const r = await runPostWorkshop({ date, now });
      console.log("📨 הודעה אחרי סדנה:", JSON.stringify(r));
    } catch (e) {
      console.error("post-workshop:", e.message);
    }
  };
  const timer = setInterval(tick, 10 * 60 * 1000);
  timer.unref?.();
  tick();
  return timer;
}

// --- CLI: הצגה בלבד, לעולם לא שולח ---
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnv();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(process.argv[2] || "") ? process.argv[2] : ymd(new Date());
  runPostWorkshop({ date, mode: "dry", now: israelTime(date, "23:59:00") })
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
