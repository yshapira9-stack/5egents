// הרשמה לסדנה דרך הבוט — מקדמה 50% בקישור תשלום של תזמן (אופציה B, 2026-12-17).
//
// הזרימה:
//   1. יהודה מציג מחיר ותנאים, אוסף פרטים ומקבל "כן" מפורש.
//   2. הכלי workshop_deposit_link: מוצא את הלקוח בתזמן לפי הטלפון (או יוצר לקוח חדש),
//      יוצר בקשת תשלום (POST /payment-requests, שורת מוצר "מקדמה 50%"), ומחזיר קישור.
//      יהודה שולח את הקישור ופולט LEAD (domain=workshops) כרגיל, כדי שהצוות יתאם מועד.
//   3. תזמן שולח POST ל-/tazman/paid/<secret> אחרי תשלום → השרת מאמת, מסמן ששולם
//      (פעם אחת בלבד, גם אם ההודעה חוזרת), מאשר ללקוח ומתריע לצוות.
//   4. הצוות פותח ידנית קורס "סדנה פרטית" בתזמן ורושם אליו את הלקוח. מתזמן קטן בשרת
//      (workshopTick, כל 10 דקות) מזהה את השיעור ושולח: אישור מועד, תזכורת 24 שעות לפני,
//      ותודה + קישור לביקורת בגוגל אחרי הסדנה.
//
// ביטולים, שינויי מועד והחזרים — לא כאן. נשארים אצל הצוות.
//
// משתני סביבה:
//   TAZMAN_WORKSHOP_PAYMENTS=1  — מפעיל את הכלי ליהודה (בלי זה — כמו היום: ליד בלבד).
//   TAZMAN_WEBHOOK_SECRET       — הסוד בכתובת ההתראה (ברירת מחדל: נגזר מהאסימון).
//   GOOGLE_REVIEW_URL           — קישור לכתיבת ביקורת בגוגל (בלעדיו לא נשלחת הודעת תודה).
//   WORKSHOP_CONFIRM_TEMPLATE / WORKSHOP_REMINDER_TEMPLATE / WORKSHOP_THANKS_TEMPLATE
//     — תבניות וואטסאפ מאושרות להודעות יזומות (מחוץ לחלון 24 השעות). בלי תבנית — טקסט רגיל.
import fs from "node:fs";
import { resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { api, findStudent, localPhone, israelTime, ymd, tazmanEnabled } from "./tazman.mjs";

const TZ = "Asia/Jerusalem";
export const DEPOSIT_RATE = 0.5;

// מחירון (יהודה/ידע/סדנאות/מחירים/מחירון-סדנאות.md, אושר 2026-12-14). כולל מע"מ.
// סדנאות לפי הצעת מחיר (קבוצות 6+, שעה וחצי, טבעות נישואין, ימי הולדת, גיבוש, מילואים) — לא כאן: ליד לצוות.
export const WORKSHOPS = {
  silver_bracelet: { label: "סדנת צמיד כסף (3 שעות)", perPerson: 290, extra: "עלות הכסף (150–400 ₪ לצמיד) משולמת בנפרד ואינה כלולה במקדמה" },
  family_bracelet: { label: "סדנת צמיד משפחתי (3 שעות)", perPerson: 290, extra: "עלות הכסף (150–400 ₪ לצמיד) משולמת בנפרד ואינה כלולה במקדמה" },
  experiential: { label: "סדנת צורפות חווייתית (2.5 שעות)", perPerson: 295 },
  three_sessions: { label: "סדנה בת 3 מפגשים", perPerson: 790 },
  private_group: { label: "סדנה פרטית (עד 5 משתתפים)", flat: 1800, maxParticipants: 5 },
  couple_private: { label: "סדנה פרטית לזוג", flat: 1500, maxParticipants: 2 },
};

export function workshopPaymentsEnabled() {
  return tazmanEnabled() && process.env.TAZMAN_WORKSHOP_PAYMENTS === "1";
}

export function webhookSecret() {
  return process.env.TAZMAN_WEBHOOK_SECRET ||
    createHash("sha256").update("tazman-paid:" + (process.env.TAZMAN_API_TOKEN || "")).digest("hex").slice(0, 32);
}

export function priceFor(workshop, participants) {
  const w = WORKSHOPS[workshop];
  if (!w) return null;
  const n = Math.max(1, Math.floor(Number(participants) || 1));
  const total = w.flat ?? w.perPerson * n;
  return { total, deposit: Math.round(total * DEPOSIT_RATE), participants: n };
}

// --- אחסון: קובץ JSON אחד ליד השיחות (על ה-Volume ב-Railway) ---
let STORE_FILE = null;
export function initWorkshops(dir) { STORE_FILE = resolve(dir, "workshops.json"); }
function load() {
  try { return JSON.parse(fs.readFileSync(STORE_FILE, "utf8")); } catch { return { bookings: {} }; }
}
function save(db) {
  fs.mkdirSync(resolve(STORE_FILE, ".."), { recursive: true });
  const tmp = STORE_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, STORE_FILE);
}
function update(id, patch) {
  const db = load();
  if (!db.bookings[id]) return null;
  Object.assign(db.bookings[id], patch);
  save(db);
  return db.bookings[id];
}
export function listBookings() { return Object.values(load().bookings); }

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, n);
const day = (date) => new Date(date + "T12:00:00Z").toLocaleDateString("he-IL", { timeZone: "UTC", weekday: "long", day: "numeric", month: "numeric" });

async function findOrCreateClient(phone, { first_name, last_name, email }, dryRun) {
  let found = null;
  try { found = await findStudent(phone); } catch (e) { if (!dryRun) throw e; }
  if (found) return { id: found.id, created: false };
  if (dryRun) return { id: null, created: true };
  try {
    const j = await api("POST", "/clients", {
      first_name, last_name: last_name || null, phone: localPhone(phone), email: email || null,
      comment: "נרשם/ה לסדנה דרך בוט הוואטסאפ",
    });
    return { id: j?.data?.client_id, created: true };
  } catch (e) {
    const existing = e.data?.args?.client_id; // 409 client_already_exists
    if (e.status === 409 && existing) return { id: existing, created: false };
    throw e;
  }
}

/** יצירת קישור מקדמה. phone = מספר הוואטסאפ (נקבע בשרת, לא על ידי הסוכן). */
export async function createDepositLink(phone, input = {}, { publicBase, dryRun = false } = {}, now = new Date()) {
  const w = WORKSHOPS[input.workshop];
  if (!w) return { ok: false, message: "סוג סדנה לא מוכר או שאין לה מחיר קבוע — העבר לצוות להצעת מחיר (LEAD)" };
  const full = clean(input.full_name, 100);
  const email = clean(input.email, 50);
  if (full.split(/\s+/).length < 2) return { ok: false, message: "חסר שם מלא (פרטי + משפחה)" };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, message: "חסר אימייל תקין" };
  const n = Math.floor(Number(input.participants) || 0);
  if (n < 1) return { ok: false, message: "חסר מספר משתתפים" };
  if (w.maxParticipants && n > w.maxParticipants) return { ok: false, message: `ב${w.label} עד ${w.maxParticipants} משתתפים` };
  if (input.youngest_age != null && Number(input.youngest_age) < 12) return { ok: false, message: "הסדנאות מגיל 12 — אי אפשר לרשום משתתף צעיר יותר" };
  if (!isDate(input.requested_date) || input.requested_date < ymd(now, 1)) return { ok: false, message: "חסר תאריך מבוקש עתידי (YYYY-MM-DD)" };
  if (input.workshop.endsWith("bracelet") && !input.old_silver) return { ok: false, message: "בסדנת צמיד צריך לשאול אם מביאים כסף ישן (כן/לא)" };

  const price = priceFor(input.workshop, n);
  const time = clean(input.requested_time, 40);

  // אותה בקשה פעמיים (הלקוח ביקש שוב את הקישור) — מחזירים את הקישור הקיים.
  const db = load();
  const same = Object.values(db.bookings).find((b) => b.phone === localPhone(phone) && b.status === "awaiting_payment" &&
    b.workshop === input.workshop && b.requested_date === input.requested_date && b.participants === n &&
    now - Date.parse(b.created_at) < 3 * 86400000);
  if (same) return { ok: true, reused: true, payment_link: same.payment_link, deposit: same.deposit, total: same.total, message: "קישור קיים לאותה הרשמה" };

  const [first_name, ...rest] = full.split(/\s+/);
  let client;
  try { client = await findOrCreateClient(phone, { first_name, last_name: rest.join(" "), email }, dryRun); }
  catch (e) { return { ok: false, message: "לא הצלחתי לפתוח כרטיס לקוח בתזמן — הצוות יחזור לסגור את ההרשמה והתשלום (LEAD)", error: e.message.slice(0, 200) }; }

  const id = randomBytes(8).toString("hex");
  const title = `מקדמה 50% — ${w.label} · ${n} משתתפים · ${input.requested_date.split("-").reverse().join(".")}`;
  let pr = { payment_request_id: null, link: `https://tazman.co.il/pay/DRY-RUN-${id}` };
  if (!dryRun) {
    try {
      const j = await api("POST", "/payment-requests", {
        client_id: client.id,
        payment_request_type: "default",
        language: "he",
        max_payments: 1,
        invoice_comment: clean(`${w.label}, ${n} משתתפים, מועד מבוקש ${input.requested_date} ${time}`, 255),
        indicator_url: `${publicBase}/tazman/paid/${webhookSecret()}`,
        custom_data: { booking_id: id },
        items: [{ payment_title: title, payment_template_type: 3, price: price.deposit, quantity: 1 }],
      });
      pr = { payment_request_id: j?.data?.payment_request_id, link: j?.data?.payment_link?.url };
      if (!pr.link) throw new Error("no payment_link in response");
    } catch (e) {
      return { ok: false, message: "לא הצלחתי ליצור קישור תשלום — הצוות יחזור לסגור את ההרשמה והתשלום (LEAD)", error: e.message.slice(0, 200) };
    }
  }

  db.bookings[id] = {
    id, phone: localPhone(phone), name: full, email, workshop: input.workshop, workshop_label: w.label,
    participants: n, youngest_age: input.youngest_age ?? null, old_silver: input.old_silver || null,
    occasion: clean(input.occasion, 200) || null, requested_date: input.requested_date, requested_time: time,
    total: price.total, deposit: price.deposit, client_id: client.id, client_created: client.created,
    payment_request_id: pr.payment_request_id, payment_link: pr.link,
    status: "awaiting_payment", created_at: now.toISOString(), dry_run: dryRun || undefined,
  };
  save(db);
  return {
    ok: true, dry_run: dryRun || undefined, payment_link: pr.link, deposit: price.deposit, total: price.total,
    workshop: w.label, requested: `${day(input.requested_date)}${time ? " " + time : ""}`, extra: w.extra,
    message: "נוצר קישור למקדמה. שלח אותו ללקוח, והסבר שאחרי התשלום הצוות יאשר את המועד.",
  };
}

// --- התראת תשלום מתזמן ---
const inFlight = new Set();

/** מחזיר { booking, first } — first=true רק בפעם הראשונה שהתשלום נקלט. */
export async function handlePaymentNotification(body, { dryRun = false } = {}) {
  const prId = Number(body?.payment_request_id);
  if (body?.status !== "OK" || !prId) return { ignored: "not a success notification" };
  const b = listBookings().find((x) => x.payment_request_id === prId);
  if (!b) return { ignored: `unknown payment_request_id ${prId}` };
  if (body.custom_data?.booking_id && body.custom_data.booking_id !== b.id) return { ignored: "booking_id mismatch" };
  if (b.paid_at || inFlight.has(prId)) return { booking: b, first: false };
  inFlight.add(prId);
  try {
    // אימות מול תזמן: ההתראה עצמה לא חתומה. בלי הרשאת דוח — מסתפקים בכתובת הסודית ומסמנים.
    let verified = null;
    if (!dryRun) {
      try {
        const j = await api("POST", "/reports/payment-requests", { filter: { payment_request_id: prId }, items_on_page: 1 });
        const row = (j?.data || [])[0];
        verified = row?.status?.code === "paid";
        if (!verified) return { booking: b, first: false, rejected: `status in Tazman: ${row?.status?.code || "not found"}` };
      } catch (e) {
        if (e.status !== 403) throw e;
      }
    }
    const done = update(b.id, { status: "paid", paid_at: new Date().toISOString(), payment_verified: verified });
    return { booking: done, first: true };
  } finally { inFlight.delete(prId); }
}

// --- הודעות ללקוח ---
const ADDRESS = "רחוב אילת 6, תל אביב";
const meetingText = (m) => `${day(m.date)} בשעה ${m.start.slice(0, 5)}`;
export const MESSAGES = {
  paid: (b) => `תודה ${b.name.split(" ")[0]}! 🙏 המקדמה (${b.deposit} ₪) התקבלה.\n` +
    `${b.workshop_label}, ${b.participants} משתתפים, מועד מבוקש ${day(b.requested_date)}${b.requested_time ? " " + b.requested_time : ""}.\n` +
    "הצוות יאשר איתך את המועד הסופי בהקדם, ונשלח לך כאן אישור. 😊",
  confirmed: (b, m) => `היי ${b.name.split(" ")[0]} 😊 הסדנה שלך נקבעה: ${meetingText(m)}, ב${ADDRESS}.\n` +
    "תזכורת: ביטול או שינוי מועד עד 48 שעות לפני הסדנה. נתראה!",
  reminder: (b, m) => `היי ${b.name.split(" ")[0]}, תזכורת לסדנה מחר — ${meetingText(m)}, ב${ADDRESS}. ` +
    "מחכים לך! ✨ (לשאלות: 073-3332123)",
  thanks: (b, url) => `${b.name.split(" ")[0]}, תודה שבאת לסדנה! 💛 נשמח מאוד אם תכתוב/תכתבי לנו כמה מילים בגוגל: ${url}`,
};

/** השיעור של הלקוח בתזמן שהצוות פתח לסדנה (קורס שבשמו "סדנ"), מהיום והלאה. */
async function findWorkshopMeeting(b, now) {
  const j = await api("GET", `/clients/${b.client_id}/course-meetings?filter[date_from]=${ymd(now, -3)}&filter[date_to]=${ymd(now, 120)}&items_on_page=100`);
  const m = (j?.data || [])
    .filter((x) => !x.canceled && /סדנ/.test(x.course?.title || "") && israelTime(x.date, x.end_time || x.start_time) > new Date(Date.parse(b.paid_at) - 86400000))
    .sort((a, c) => israelTime(a.date, a.start_time) - israelTime(c.date, c.start_time))[0];
  return m ? { meeting_id: m.meeting_id, date: m.date, start: m.start_time, end: m.end_time || m.start_time, course: m.course?.title } : null;
}

function daytime(now) {
  const h = Number(now.toLocaleString("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }));
  return h >= 9 && h < 21;
}

/**
 * מתזמן: עובר על הרשמות ששולמו. send(kind, booking, text, templateParams) שולח ללקוח.
 * אישור מועד → כשהצוות רשם את הלקוח לשיעור סדנה בתזמן. תזכורת → 24 שעות לפני. תודה → 2+ שעות אחרי.
 */
export async function workshopTick(send, now = new Date()) {
  for (const b of listBookings()) {
    if (b.status !== "paid" || !b.client_id || b.done) continue;
    try {
      // בדיקת השיעור בתזמן פעם בשעה (המועד יכול לזוז).
      let m = b.meeting;
      if (!b.checked_at || now - Date.parse(b.checked_at) > 3600000) {
        // הצליח → מה שבתזמן קובע (גם null: הצוות הסיר את הרישום). נכשל → נשארים עם המועד האחרון הידוע.
        try { m = await findWorkshopMeeting(b, now); }
        catch (e) { console.error(`🧵 workshop ${b.id} lookup:`, e.message); }
        update(b.id, { meeting: m || null, checked_at: now.toISOString() });
      }
      if (!m) {
        if (now - Date.parse(b.paid_at) > 60 * 86400000) update(b.id, { done: true });
        continue;
      }
      const start = israelTime(m.date, m.start), end = israelTime(m.date, m.end);
      const toStart = (start - now) / 3600000;
      const key = m.meeting_id + "@" + m.date + m.start;
      if (b.confirmed_for !== key && toStart > 2 && daytime(now)) {
        await send("confirm", b, MESSAGES.confirmed(b, m), [b.name.split(" ")[0], meetingText(m)]);
        update(b.id, { confirmed_for: key });
      }
      if (b.reminded_for !== key && toStart <= 24 && toStart > 2 && daytime(now)) {
        await send("reminder", b, MESSAGES.reminder(b, m), [b.name.split(" ")[0], meetingText(m)]);
        update(b.id, { reminded_for: key });
      }
      const after = (now - end) / 3600000;
      if (after >= 2 && daytime(now)) {
        const url = process.env.GOOGLE_REVIEW_URL;
        if (url && after < 72 && !b.thanked_at) {
          await send("thanks", b, MESSAGES.thanks(b, url), [b.name.split(" ")[0], url]);
          update(b.id, { thanked_at: now.toISOString(), done: true });
        } else if (after >= 72) update(b.id, { done: true });
      }
    } catch (e) {
      console.error(`🧵 workshop ${b.id}:`, e.message);
    }
  }
}

// --- כלי לסוכן ---
export const WORKSHOP_TOOLS = [{
  name: "workshop_deposit_link",
  description: "יוצר קישור תשלום למקדמה (50%) על הרשמה לסדנה במחיר קבוע, ופותח/מאתר את הלקוח בתזמן. " +
    "להפעיל רק אחרי שהצגת מחיר + תנאי ביטול + גיל מינימלי, אספת את כל הפרטים, והלקוח אישר במפורש שהוא רוצה להירשם. " +
    "השרת מחשב את המחיר והמקדמה בעצמו. לא לסדנאות לפי הצעת מחיר.",
  input_schema: {
    type: "object",
    properties: {
      workshop: { type: "string", enum: Object.keys(WORKSHOPS), description: Object.entries(WORKSHOPS).map(([k, w]) => `${k} = ${w.label}`).join("; ") },
      full_name: { type: "string", description: "שם פרטי + שם משפחה" },
      email: { type: "string" },
      participants: { type: "integer", minimum: 1 },
      requested_date: { type: "string", description: "YYYY-MM-DD" },
      requested_time: { type: "string", description: "שעה/חלק ביום מבוקש, למשל '10:00' או 'אחר הצהריים'" },
      youngest_age: { type: "integer", description: "גיל המשתתף הצעיר, אם יש ילדים/נוער" },
      old_silver: { type: "string", description: "בסדנת צמיד בלבד: האם מביאים כסף ישן (כן/לא + פירוט)" },
      occasion: { type: "string", description: "אירוע מיוחד / מתנה (לא חובה)" },
    },
    required: ["workshop", "full_name", "email", "participants", "requested_date"],
    additionalProperties: false,
  },
}];

export function workshopNote() {
  return "## הרשמה לסדנה עם קישור למקדמה (פעיל)\n" +
    "זה **גובר** על ההנחיה בבסיס הידע ש'התשלום לא דרך הבוט': בסדנאות במחיר קבוע " +
    "(צמיד כסף אישי/משפחתי, חווייתית, 3 מפגשים, פרטית עד 5, פרטית לזוג) אפשר לסגור הרשמה עם קישור מקדמה:\n" +
    "1. הצג מחיר כולל, המקדמה (50%), מה לא כלול (עלות הכסף בצמיד), תנאי ביטול (עד 48 שעות; אחר כך/אי-הגעה = נחשב כאילו התקיים, בלי החזר) וגיל מינימלי 12.\n" +
    "2. אסוף: שם מלא, אימייל, סוג סדנה, מספר משתתפים, תאריך ושעה מבוקשים, גיל הצעיר אם יש ילדים, כסף ישן (בצמיד). מה שכבר נאמר — לא לשאול שוב.\n" +
    "3. סכם ללקוח את ההרשמה ושאל 'לשלוח לך קישור למקדמה?'. רק אחרי 'כן' מפורש — הפעל workshop_deposit_link.\n" +
    "4. שלח את הקישור כפי שהוא, עם הסכום. אמור שהמועד ייקבע סופית אחרי התשלום ואישור הצוות — **אל תבטיח שהמועד פנוי**.\n" +
    "   באותה הודעה פלוט LEAD (domain=workshops) עם כל הפרטים ו'נשלח קישור מקדמה', כדי שהצוות יתאם את המועד.\n" +
    "5. אם הכלי נכשל — אל תמציא קישור. אמור שהצוות יחזור לסגור הרשמה ותשלום, ופלוט LEAD כרגיל.\n" +
    "- אל תבקש פרטי אשראי בשיחה; התשלום רק בקישור. אישור התשלום מגיע אוטומטית — אל תאשר תשלום בעצמך.\n" +
    "- ביטול / שינוי מועד / החזר — לא דרכך: אסוף פרטים והעבר לצוות.";
}
