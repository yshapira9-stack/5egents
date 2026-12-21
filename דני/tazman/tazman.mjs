// חיבור לתזמן (מערכת ניהול הקורסים) — External API v2.
// תלמיד קיים מזוהה לפי מספר הוואטסאפ, ויכול דרך הבוט: לראות את השיעורים שלו,
// לבדוק מקומות פנויים, לבטל שיעור (לפי cancel-rules.json) ולהירשם לשיעור השלמה.
// מזהה הלקוח נקבע בשרת לפי הטלפון — הסוכן לעולם לא בוחר client_id, כך שתלמיד
// יכול לפעול רק על השיעורים של עצמו.
//
// משתני סביבה:
//   TAZMAN_API_TOKEN     — אסימון External API v2 (הגדרות → אסימוני External API v2)
//   TAZMAN_STUDENT_PHONES — מי מקבל את מצב התלמיד: רשימת מספרים מופרדת בפסיקים
//                           (לבדיקה), או * לכולם. ריק = כבוי.
import fs from "node:fs";

const BASE = (process.env.TAZMAN_API_BASE || "https://tazman.co.il/manager-api/external/v2").replace(/\/$/, "");
const TZ = "Asia/Jerusalem";
const RULES = JSON.parse(fs.readFileSync(new URL("./cancel-rules.json", import.meta.url), "utf8")).rules || [];

export function tazmanEnabled() { return !!process.env.TAZMAN_API_TOKEN; }

const digits = (s) => String(s || "").replace(/\D/g, "");

/** האם מצב התלמיד פתוח למספר הזה (שלב בדיקה: רק מספרים ברשימה). */
export function studentModeFor(phone) {
  if (!tazmanEnabled()) return false;
  const list = (process.env.TAZMAN_STUDENT_PHONES || "").trim();
  if (!list) return false;
  if (list === "*") return true;
  const me = localPhone(phone);
  return list.split(",").some((p) => localPhone(p) === me);
}

/** 972501234567 / +972-50-123-4567 / 0501234567 → 0501234567 (כך שמורים בתזמן). */
export function localPhone(phone) {
  let d = digits(phone);
  if (d.startsWith("972")) d = "0" + d.slice(3);
  return d;
}

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      Authorization: "Bearer " + process.env.TAZMAN_API_TOKEN,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* לא JSON */ }
  if (!res.ok) {
    const msg = data?.message || data?.error || text.slice(0, 200);
    const err = new Error(`tazman ${method} ${path.split("?")[0]} → ${res.status}: ${typeof msg === "string" ? msg : JSON.stringify(msg)}`);
    err.status = res.status; err.data = data;
    throw err;
  }
  return data;
}

/** בדיקת חיבור בעליית השרת — מחזיר מחרוזת ללוג. */
export async function checkConnection() {
  if (!tazmanEnabled()) return "תזמן: אין TAZMAN_API_TOKEN — כבוי";
  try {
    const d = ymd(new Date());
    const j = await api("GET", `/course-meetings?filter[date_from]=${d}&filter[date_to]=${d}&items_on_page=1`);
    const mode = (process.env.TAZMAN_STUDENT_PHONES || "").trim();
    return `תזמן: מחובר ✓ (${j?.meta?.total ?? "?"} שיעורים היום) · מצב תלמיד: ${mode === "*" ? "לכולם" : mode ? `בדיקה (${mode.split(",").length} מספרים)` : "כבוי"}`;
  } catch (e) {
    return `תזמן: ✗ ${e.message}`;
  }
}

/** תלמיד לפי טלפון → { id, first_name, last_name } או null. */
export async function findStudent(phone) {
  const p = localPhone(phone);
  if (p.length < 9) return null;
  const j = await api("POST", "/reports/clients", { filter: { any_phone: p }, items_on_page: 5 });
  const list = j?.data || [];
  if (!list.length) return null;
  // כמה לקוחות על אותו מספר (משפחה) — מעדיפים את מי שהטלפון הראשי שלו הוא המספר הזה.
  const c = list.find((x) => digits(x.phone) === p) || list[0];
  return { id: c.client_id, first_name: c.first_name || "", last_name: c.last_name || "", family: list.length > 1 };
}

// --- זמן: תאריך+שעה בשעון ישראל → Date ---
export function ymd(date, days = 0) {
  const d = new Date(date.getTime() + days * 86400000);
  return d.toLocaleDateString("en-CA", { timeZone: TZ });
}
export function israelTime(date, time) {
  const guess = new Date(`${date}T${(time || "00:00:00").slice(0, 8)}Z`);
  const inTz = new Date(guess.toLocaleString("en-US", { timeZone: TZ }));
  const inUtc = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(guess.getTime() - (inTz - inUtc));
}

/** כמה שעות לפני השיעור מותר לבטל דרך הבוט; null = אסור. */
export function cancelHours(meeting) {
  const title = meeting?.course?.title || "";
  const rule = RULES.find((r) => r.match && title.includes(r.match));
  if (rule) return rule.hours ?? null;
  const h = Number(meeting?.cancellation_deadline_hours_before_start || 0);
  return h > 0 ? h : null;
}

const DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
function when(m) {
  const [, mo, d] = m.date.split("-");
  return `יום ${DAYS[new Date(m.date + "T12:00:00Z").getUTCDay()]} ${+d}.${+mo} ${m.start_time.slice(0, 5)}–${(m.end_time || "").slice(0, 5)}`;
}

/** האם אפשר לבטל עכשיו — { allowed, hours, reason }. */
export function cancelStatus(meeting, now = new Date()) {
  const hours = cancelHours(meeting);
  const start = israelTime(meeting.date, meeting.start_time);
  const left = (start - now) / 3600000;
  if (left <= 0) return { allowed: false, hours, reason: "השיעור כבר התחיל או הסתיים" };
  if (hours == null) return { allowed: false, hours, reason: "בקורס הזה אי אפשר לבטל שיעור דרך הבוט (קורס קבוצתי) — רק דרך המשרד" };
  if (left < hours) {
    return { allowed: false, hours, reason: `אפשר לבטל עד ${hours} שעות לפני השיעור, ונשארו פחות מ-${hours} שעות (כ-${Math.max(1, Math.floor(left))})` };
  }
  const until = new Date(start.getTime() - hours * 3600000);
  return { allowed: true, hours, until, reason: `אפשר לבטל עד ${until.toLocaleString("he-IL", { timeZone: TZ, weekday: "long", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" })}` };
}

function brief(m, now) {
  return {
    meeting_id: m.meeting_id,
    course: (m.course?.title || "").trim(),
    when: when(m),
    location: m.location?.title || "",
    teacher: m.teacher?.name && m.teacher.name !== "ללא מורה" ? m.teacher.name : undefined,
    free_places: m.slots_available,
    ...(now ? {} : {}),
  };
}

/** השיעורים הקרובים של התלמיד (ברירת מחדל: 30 יום), כולל האם אפשר לבטל כל אחד. */
export async function myLessons(clientId, days = 30, now = new Date()) {
  const j = await api("GET", `/clients/${clientId}/course-meetings?filter[date_from]=${ymd(now)}&filter[date_to]=${ymd(now, days)}&items_on_page=100`);
  return (j?.data || [])
    .filter((m) => !m.canceled && israelTime(m.date, m.end_time || m.start_time) > now)
    .sort((a, b) => israelTime(a.date, a.start_time) - israelTime(b.date, b.start_time))
    .map((m) => {
      const c = cancelStatus(m, now);
      return { ...brief(m), waiting_list: !!m.client?.is_waiting_list || undefined, can_cancel: c.allowed, cancel_note: c.reason };
    });
}

/** הכרטיסיות/המינויים הפעילים של התלמיד: כמה מפגשים נשארו ועד מתי. */
export async function myBalance(clientId) {
  const j = await api("GET", `/clients/${clientId}/active-payments`);
  return (j?.data || []).map((p) => ({
    title: (p.title || "").trim(),
    lessons_total: p.num_meetings ?? undefined,
    lessons_left: p.num_meetings_remain ?? undefined,
    valid_until: p.end_date ? p.end_date.split("-").reverse().join(".") : undefined,
  }));
}

/** שיעורים עם מקום פנוי שאפשר להירשם אליהם, בטווח תאריכים; course = חלק משם הקורס (לא חובה). */
export async function freeLessons({ date_from, date_to, course } = {}, now = new Date()) {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(date_from || "") ? date_from : ymd(now);
  let to = /^\d{4}-\d{2}-\d{2}$/.test(date_to || "") ? date_to : ymd(now, 14);
  if (to < from) to = from;
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const j = await api("GET", `/course-meetings?filter[date_from]=${from}&filter[date_to]=${to}&items_on_page=100&page=${page}`);
    for (const m of j?.data || []) {
      if (m.canceled || !m.registration_allowed || !(m.slots_available > 0)) continue;
      if (israelTime(m.date, m.start_time) <= now) continue;
      if (course && !(m.course?.title || "").includes(course.trim())) continue;
      out.push(brief(m));
    }
    if ((j?.data || []).length < 100) break;
  }
  return out.slice(0, 40);
}

/** ביטול שיעור של התלמיד — רק שיעור שלו, ורק לפי כללי הביטול. */
export async function cancelLesson(clientId, meetingId, { dryRun = false } = {}, now = new Date()) {
  const id = Number(meetingId);
  const mine = await api("GET", `/clients/${clientId}/course-meetings?filter[date_from]=${ymd(now)}&filter[date_to]=${ymd(now, 120)}&items_on_page=100`);
  const m = (mine?.data || []).find((x) => x.meeting_id === id);
  if (!m) return { ok: false, message: "השיעור הזה לא מופיע ברשימת השיעורים של התלמיד" };
  const c = cancelStatus(m, now);
  if (!c.allowed) return { ok: false, message: c.reason, lesson: brief(m) };
  if (dryRun) return { ok: true, dry_run: true, message: "(dry-run) השיעור היה מבוטל", lesson: brief(m) };
  try {
    await api("DELETE", `/course-meetings/${id}/clients/${clientId}`);
  } catch (e) {
    return { ok: false, message: "תזמן לא אישר את הביטול: " + (e.data?.message || e.message), lesson: brief(m) };
  }
  return { ok: true, message: "השיעור בוטל בתזמן", lesson: brief(m) };
}

/** רישום התלמיד לשיעור (השלמה) — רק אם יש מקום והרישום פתוח. */
export async function bookLesson(clientId, meetingId, { dryRun = false } = {}, now = new Date()) {
  const id = Number(meetingId);
  let m;
  try { m = (await api("GET", `/course-meetings/${id}`))?.data; }
  catch (e) { return { ok: false, message: e.status === 404 ? "השיעור לא נמצא" : "לא הצלחתי לבדוק את השיעור: " + e.message }; }
  if (!m) return { ok: false, message: "השיעור לא נמצא" };
  if (m.canceled) return { ok: false, message: "השיעור הזה בוטל" };
  if (israelTime(m.date, m.start_time) <= now) return { ok: false, message: "השיעור כבר התחיל" };
  if ((m.clients || []).some((c) => c.client_id === clientId)) return { ok: false, message: "התלמיד כבר רשום לשיעור הזה", lesson: brief(m) };
  if (!m.registration_allowed || !(m.slots_available > 0)) return { ok: false, message: "אין מקום פנוי בשיעור הזה", lesson: brief(m) };
  if (dryRun) return { ok: true, dry_run: true, message: "(dry-run) התלמיד היה נרשם", lesson: brief(m) };
  try {
    await api("POST", `/course-meetings/${id}/clients`, { client_id: clientId });
  } catch (e) {
    const code = e.data?.message || e.data?.error;
    return { ok: false, message: "תזמן לא אישר את הרישום" + (code ? ` (${typeof code === "string" ? code : JSON.stringify(code)})` : ""), lesson: brief(m) };
  }
  return { ok: true, message: "התלמיד נרשם לשיעור בתזמן", lesson: brief(m) };
}

// --- כלים לסוכן (Claude tool use). מזהה הלקוח נקבע בשרת, לא על ידי הסוכן. ---
export const STUDENT_TOOLS = [
  {
    name: "my_lessons",
    description: "השיעורים הקרובים של התלמיד שמדבר איתך (30 יום קדימה), כולל לכל שיעור האם אפשר לבטל אותו עכשיו ועד מתי.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "my_balance",
    description: "הכרטיסיות/המינויים הפעילים של התלמיד: כמה מפגשים נשארו לו מתוך כמה, ועד מתי בתוקף. רשימה ריקה = אין לו כרטיסייה/מינוי פעיל.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "free_lessons",
    description: "שיעורים שיש בהם מקום פנוי ושאפשר להירשם אליהם (לשיעור השלמה), בטווח תאריכים. אפשר לסנן לפי חלק משם הקורס, למשל 'קצב אישי' או 'תרגול עצמי'.",
    input_schema: {
      type: "object",
      properties: {
        date_from: { type: "string", description: "YYYY-MM-DD (ברירת מחדל: היום)" },
        date_to: { type: "string", description: "YYYY-MM-DD (ברירת מחדל: שבועיים מהיום)" },
        course: { type: "string", description: "חלק משם הקורס (לא חובה)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "cancel_lesson",
    description: "מבטל לתלמיד שיעור אחד שלו. להפעיל רק אחרי שהתלמיד אישר במפורש את השיעור המדויק (יום, תאריך, שעה). השרת בודק את כללי הביטול ויסרב אם עבר המועד.",
    input_schema: {
      type: "object",
      properties: { meeting_id: { type: "integer", description: "meeting_id מתוך my_lessons" } },
      required: ["meeting_id"],
      additionalProperties: false,
    },
  },
  {
    name: "book_lesson",
    description: "רושם את התלמיד לשיעור (שיעור השלמה). להפעיל רק אחרי שהתלמיד אישר במפורש את השיעור המדויק. השרת בודק שיש מקום.",
    input_schema: {
      type: "object",
      properties: { meeting_id: { type: "integer", description: "meeting_id מתוך free_lessons" } },
      required: ["meeting_id"],
      additionalProperties: false,
    },
  },
];

/** מריץ כלי עבור תלמיד מסוים. מחזיר אובייקט JSON-able. */
export async function runStudentTool(name, input, student, { dryRun = false } = {}) {
  try {
    switch (name) {
      case "my_lessons": return { lessons: await myLessons(student.id) };
      case "my_balance": return { payments: await myBalance(student.id) };
      case "free_lessons": return { lessons: await freeLessons(input || {}) };
      case "cancel_lesson": return await cancelLesson(student.id, input?.meeting_id, { dryRun });
      case "book_lesson": return await bookLesson(student.id, input?.meeting_id, { dryRun });
      default: return { ok: false, message: "כלי לא מוכר" };
    }
  } catch (e) {
    return { ok: false, message: "תקלה בחיבור לתזמן — הצע לתלמיד שהמשרד יחזור אליו", error: e.message.slice(0, 200) };
  }
}

/** הנחיות לסוכן כשמדבר עם תלמיד קיים (בלוק system נוסף). */
export function studentNote(student) {
  const rules = RULES.map((r) => `  - קורס שבשמו "${r.match}": ${r.hours == null ? "אי אפשר לבטל דרך הבוט" : `אפשר לבטל עד ${r.hours} שעות לפני`}`).join("\n");
  return "## תלמיד/ה קיים/ת — מזוהה בתזמן לפי מספר הוואטסאפ\n" +
    `שם: ${[student.first_name, student.last_name].filter(Boolean).join(" ")}` +
    (student.family ? " (על המספר הזה רשומים כמה בני משפחה — אם מדברים על שיעור של מישהו אחר, ודא מול מי מדובר)" : "") + "\n" +
    "פנה אליו/ה בשם הפרטי **כפי שרשום בתזמן** (גם אם בהיסטוריה הופיע שם אחר — זה הנתון הנכון). אם התלמיד שואל על שיעורים ו-my_lessons ריק — אמור בפשטות שכרגע לא רשום לו שיעור קרוב, והצע לקבוע. יש לך כלים לתזמן: my_lessons, my_balance, free_lessons, cancel_lesson, book_lesson.\n" +
    "- כשהתלמיד שואל כמה שיעורים נשארו לו / עד מתי הכרטיסייה — השתמש ב-my_balance. אם נשארו מעט מפגשים או שהתוקף קרוב, ציין זאת בעדינות. " +
    "אם אין כרטיסייה פעילה — אמור שלא מופיעה כרטיסייה פעילה והצע שהמשרד יחזור אליו לחידוש (Handoff רגיל).\n" +
    "- כשהתלמיד שואל על השיעורים שלו / רוצה לבטל / לקבוע השלמה / לבדוק מקום — השתמש בכלים, אל תנחש.\n" +
    "- **לפני ביטול או רישום** כתוב לתלמיד את השיעור המדויק (קורס, יום, תאריך, שעה) ושאל 'לאשר?'. " +
    "הפעל cancel_lesson / book_lesson רק אחרי 'כן' מפורש בהודעה הבאה שלו.\n" +
    "- כללי ביטול:\n" + rules + "\n  - קורס אחר: לפי מה שמוגדר בתזמן (אם לא מוגדר — אי אפשר לבטל דרך הבוט).\n" +
    "  אם אי אפשר לבטל — הסבר בעדינות את הכלל, ואל תבטיח חריגה. אם התלמיד מתעקש/יש מקרה מיוחד — הצע שהמשרד יחזור אליו (Handoff רגיל עם LEAD, domain=studies).\n" +
    "- שיעור השלמה: אפשר לכל שיעור שיש בו מקום, גם באותו יום עד תחילת השיעור. אם השיעור המבוקש מלא — הצע את הקרובים שיש בהם מקום.\n" +
    "- אחרי ביטול, אפשר להציע לקבוע השלמה.\n" +
    "- אם כלי מחזיר תקלה — אל תאמר שבוצע. אמור שהמשרד יטפל ויחזור אליו.\n" +
    "- אל תציג ללקוח meeting_id או מונחים טכניים.";
}

// --- בשביל ההודעה שאחרי הסדנה (דני/post-workshop) — קריאה בלבד ---

/** כל השיעורים/הסדנאות בתאריך אחד (YYYY-MM-DD), כולל מבוטלים. */
export async function meetingsOn(date) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const j = await api("GET", `/course-meetings?filter[date_from]=${date}&filter[date_to]=${date}&items_on_page=100&page=${page}`);
    out.push(...(j?.data || []));
    if ((j?.data || []).length < 100) break;
  }
  return out;
}

/** שיעור אחד עם רשימת המשתתפים שלו (clients). */
export async function meetingWithClients(meetingId) {
  return (await api("GET", `/course-meetings/${Number(meetingId)}`))?.data || null;
}

/** פרטי לקוח (שם וטלפון) לפי מזהה — כשרשימת המשתתפים לא כוללת טלפון. */
export async function clientById(clientId) {
  return (await api("GET", `/clients/${Number(clientId)}`))?.data || null;
}
