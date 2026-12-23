import http from "node:http";
import fs from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { loadEnv, PROJECT_ROOT, normalizeNumber } from "./lib/env.mjs";
import { sendText, sendImage, sendButtons } from "./whatsapp/send.mjs";
import { downloadMedia, sniffType, forModel } from "./whatsapp/media.mjs";
import { parseBody, FIELD_ALIASES, pick, authorized } from "./whatsapp/receive.mjs";
import { handleLead, alertTeam, resolveDomain, formatSlot } from "./handoff.mjs";
import { createLead } from "./crm/client.mjs";
import { getAvailableSlots } from "./calendar/check-availability.mjs";
import { bookSlot, suggestedCallback, parseCallback, CALLBACK_WINDOWS } from "./calendar/book-meeting.mjs";
import { studentModeFor, findStudent, checkConnection, STUDENT_TOOLS, runStudentTool, studentNote } from "./tazman/tazman.mjs";
import { startPostWorkshopScheduler } from "./post-workshop/post-workshop.mjs";
import { onIncoming, handleRequest as handleFollowup, startFollowupScheduler } from "./followup/followup.mjs";
import { quickReply, BUTTONS } from "./quick/quick-replies.mjs";
import { alertBrainFailure } from "./ops/brain-alert.mjs";
import { runCompareOnce } from "./ops/compare-models.mjs";
import { costOf } from "./ops/usage.mjs";

// server.mjs — "המוח" של המספר העסקי: מאחד את כל הצינורות לבוט שעונה לבד.
//
//   webhook (360dialog) → טוען היסטוריית שיחה → מנתב לסוכן (דני = תכשיטים,
//   יהודה = לימודים/סדנאות) → מריץ אותו (Claude API + playbook) → מייצר תמונת
//   קונספט מיובל אם צריך (פרוטוקול [[IMAGE: ...]], דני בלבד) → עונה בוואטסאפ.
//
// ניתוב: פנייה חדשה מסווגת אוטומטית לפי תוכן ההודעה; אם לא ברור — שאלת הבהרה
// אחת. באמצע שיחה סוכן יכול להעביר לעמית עם [[HANDOFF: dani|yehuda]].
//
// מצב בדיקה מדורג: בלי ANTHROPIC_API_KEY המוח מחזיר תשובת stub; ב-DANI_DRY_RUN=1
// (או בלי D360_API_KEY) השליחות והתמונות מודפסות במקום להישלח/להיווצר.
//
// הרצה:  node "דני/server.mjs"   (ראה דני/whatsapp/README.md למשתני הסביבה)

loadEnv();

const PORT = process.env.WHATSAPP_WEBHOOK_PORT || 3030;
const MODEL = process.env.DANI_MODEL || "claude-opus-4-8";
const ROUTER_MODEL = process.env.ROUTER_MODEL || MODEL;
const DRY = process.env.DANI_DRY_RUN === "1" || !process.env.D360_API_KEY;
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "dani-verify";
// ב-Railway: CONV_DIR מצביע ל-Volume קבוע (למשל /data/conversations), אחרת
// כל פריסה מתחילה עם דיסק ריק והשיחות נשכחות.
const CONV_DIR = process.env.CONV_DIR || resolve(PROJECT_ROOT, "דני", "conversations");
const LEADS_DIR = resolve(CONV_DIR, "..", "leads");
const OUT_DIR = resolve(PROJECT_ROOT, "yuval", "outputs");
// תמונות שנשלחו ללקוחות — נשמרות ליד השיחות (על ה-Volume ב-Railway) ומוגשות בקישור פרטי
// (שם אקראי של 32 תווים) כדי שהצוות יראה אותן מתוך הליד בפיקס ומההתראה.
const IMG_DIR = resolve(CONV_DIR, "..", "images");
const PUBLIC_BASE = (process.env.PUBLIC_BASE_URL ||
  (process.env.RAILWAY_PUBLIC_DOMAIN ? "https://" + process.env.RAILWAY_PUBLIC_DOMAIN : `http://localhost:${PORT}`))
  .replace(/\/$/, "");
const IMG_NAME_RE = /^[a-f0-9]{32}(?:[a-f0-9]{8})?\.(png|jpg|webp|pdf)$/;
const MIME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", pdf: "application/pdf" };

// שם הקובץ = 8 תווים קבועים ללקוח (hash) + 32 אקראיים. כך אפשר למצוא את התמונות
// של לקוח גם מהדיסק, בלי לסמוך רק על השדה images בקובץ השיחה.
function phoneTag(phone) {
  return createHash("sha256").update("img:" + normalizeNumber(phone)).digest("hex").slice(0, 8);
}
function publishImage(file, phone) {
  fs.mkdirSync(IMG_DIR, { recursive: true });
  const name = phoneTag(phone) + randomBytes(16).toString("hex") + ".png";
  fs.copyFileSync(file, resolve(IMG_DIR, name));
  return `${PUBLIC_BASE}/img/${name}`;
}
// --- תמונות וקבצים שהלקוח שולח: נשמרים ליד השיחות, והסוכן רואה אותם ---
const CLIENT_FILES_IN_CONTEXT = 4; // כמה קבצים אחרונים הסוכן רואה בכל תור
const MEDIA_FAILED_NOTE = "(הערת מערכת: הלקוח שלח קובץ, אבל לא הצלחנו לפתוח אותו. אמור לו זאת, אל תתאר מה יש בו, " +
  "ובקש לשלוח שוב כתמונה רגילה או PDF)";
// מחזיר את תוכן ההודעה להיסטוריה (טקסט), ואם הקובץ נשמר — גם את שמו.
async function receiveClientFile(media, phone, conv) {
  const caption = media.caption ? `\n${media.caption}` : "";
  try {
    const buffer = await downloadMedia(media.id);
    const type = sniffType(buffer);
    if (!type) throw new Error("unsupported file type");
    fs.mkdirSync(IMG_DIR, { recursive: true });
    const file = phoneTag(phone) + randomBytes(16).toString("hex") + "." + type.ext;
    fs.writeFileSync(resolve(IMG_DIR, file), buffer);
    (conv.images ||= []).push({ at: new Date().toISOString(), url: `${PUBLIC_BASE}/img/${file}`, from: "client" });
    console.log(`📎 ${normalizeNumber(phone)} שלח/ה ${type.ext} — נשמר`);
    return { content: `(הלקוח שלח ${type.ext === "pdf" ? "קובץ PDF" : "תמונה"})${caption}`, file };
  } catch (e) {
    console.error("client media failed:", e.message);
    return { content: MEDIA_FAILED_NOTE + caption };
  }
}
// ההיסטוריה בפורמט של Claude: הקבצים האחרונים מצורפים, הישנים נשארים כטקסט בלבד.
async function toModelMessages(history) {
  const recent = new Set(history.filter((m) => m.file).slice(-CLIENT_FILES_IN_CONTEXT));
  return Promise.all(history.map(async (m) => {
    const plain = { role: m.role, content: m.content };
    if (!recent.has(m) || !IMG_NAME_RE.test(m.file)) return plain;
    try {
      const raw = fs.readFileSync(resolve(IMG_DIR, m.file));
      const ready = await forModel(raw, sniffType(raw));
      if (!ready) throw new Error("too large for model");
      return { role: m.role, content: [
        { type: ready.mime === "application/pdf" ? "document" : "image",
          source: { type: "base64", media_type: ready.mime, data: ready.buffer.toString("base64") } },
        { type: "text", text: m.content },
      ] };
    } catch (e) {
      console.error("client file unreadable:", e.message);
      return { role: m.role, content: m.content + "\n(הערת מערכת: הקובץ נשמר לצוות, אבל אינך רואה אותו — אל תתאר אותו)" };
    }
  }));
}

// קישורים לתמונות האחרונות של הלקוח: מהשיחה, ואם אין — מהתיקייה עצמה.
function recentImageLinks(phone, conv, n = 3) {
  if (conv.images?.length) return conv.images.slice(-n).map((i) => i.url);
  try {
    const tag = phoneTag(phone);
    return fs.readdirSync(IMG_DIR).filter((f) => f.startsWith(tag) && IMG_NAME_RE.test(f))
      .map((f) => ({ f, t: fs.statSync(resolve(IMG_DIR, f)).mtimeMs }))
      .sort((a, b) => a.t - b.t).slice(-n).map(({ f }) => `${PUBLIC_BASE}/img/${f}`);
  } catch { return []; }
}

// --- system prompts: ה-playbook של כל סוכן מתוך ההגדרה, בלי ה-frontmatter ---
function readAgent(name) {
  return fs.readFileSync(resolve(PROJECT_ROOT, `.claude/agents/${name}.md`), "utf8")
    .replace(/^---[\s\S]*?\n---\s*/, ""); // הסרת frontmatter
}

// בסיס הידע של יהודה (קובצי .md בלבד, בלי README) — השרת אין לו כלי Read,
// אז הידע נכנס ישירות ל-system prompt.
function readKnowledge(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = resolve(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md") && e.name !== "README.md") {
        out.push(`### ${p.slice(PROJECT_ROOT.length + 1).replace(/\\/g, "/")}\n\n` + fs.readFileSync(p, "utf8"));
      }
    }
  };
  try { walk(resolve(PROJECT_ROOT, dir)); } catch (e) { console.warn("knowledge base missing:", e.message); }
  return out.join("\n\n");
}

// --- מאגר תמונות אמיתיות מסדנאות (יהודה): תיקייה לכל סוג סדנה תחת GALLERY_DIR ---
// שמות הקבצים מתחילים בקטגוריה: vibe-* (אווירה), product-* (תוצרים), people-* (משתתפים).
const GALLERY_DIR = resolve(PROJECT_ROOT, "יהודה", "ידע", "סדנאות", "תמונות");
const PHOTOS_PER_REQUEST = 4;
const PHOTO_PLAN = ["vibe", "product", "product", "people"]; // הסדר שבו נשלחות התמונות

function listGalleries() {
  try {
    return fs.readdirSync(GALLERY_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .filter((name) => galleryFiles(name).length);
  } catch { return []; }
}
function galleryFiles(name) {
  try {
    return fs.readdirSync(resolve(GALLERY_DIR, name)).filter((f) => /\.(jpe?g|png)$/i.test(f)).sort();
  } catch { return []; }
}

// בוחר תמונות לפי PHOTO_PLAN, ומעדיף כאלה שהמתעניין עוד לא ראה (sent = שמות שכבר נשלחו).
function pickPhotos(name, sent = []) {
  const all = galleryFiles(name);
  const fresh = all.filter((f) => !sent.includes(`${name}/${f}`));
  const pool = fresh.length >= PHOTOS_PER_REQUEST ? fresh : all; // נגמרו חדשות — מתחילים סבב חדש
  const picked = [];
  const take = (pred) => {
    const options = pool.filter((f) => pred(f) && !picked.includes(f));
    if (options.length) picked.push(options[Math.floor(Math.random() * options.length)]);
  };
  for (const cat of PHOTO_PLAN) take((f) => f.startsWith(cat + "-"));
  while (picked.length < Math.min(PHOTOS_PER_REQUEST, pool.length)) take(() => true);
  return picked;
}

function galleryOps() {
  const names = listGalleries();
  if (!names.length) return "";
  return "- כשמתעניין רוצה לראות מה עושים/מכינים בסדנה (\"אפשר לראות?\", \"מה יוצא בסוף?\", \"יש תמונות?\"), " +
    "או כשתמונות יעזרו לו להחליט — פלוט בשורה נפרדת [[PHOTOS: <שם-גלריה>]]. השרת ישלח " +
    `${PHOTOS_PER_REQUEST} תמונות אמיתיות מסדנאות קודמות (אווירה, תוצרים, משתתפים) בדיוק במקום ההנחיה: ` +
    "הטקסט שלפניה נשלח לפני התמונות, והטקסט שאחריה — אחריהן. " +
    "בקשה נוספת שולחת תמונות אחרות. אל תזכיר את ההנחיה ללקוח.\n" +
    "  כל גלריה שייכת לסדנה אחת. לסדנה שאין לה גלריה ברשימה (למשל סדנת צמיד כסף) — אל תציע ואל תבטיח תמונות, " +
    "ואל תשלח במקומן תמונות של סדנה אחרת בלי לומר במפורש מאיזו סדנה הן.\n" +
    "  גלריות זמינות: " + names.map((n) => `${n} (${galleryFiles(n).length} תמונות)`).join(", ") + ".";
}

const SHARED_OPS =
  "\n\n## הוראות הפעלה אוטומטית (שרת)\n" +
  "- זו שיחת וואטסאפ אמיתית. כתוב בעברית, חם ואישי, הודעות קצרות.\n" +
  "- המספר העסקי משותף: **דני** מטפל בתכשיטים בעיצוב אישי (הזמנת טבעת/תליון/תכשיט), " +
  "**יהודה** מטפל בלימודי צורפות וסדנאות. ייתכן שבהיסטוריה יש הודעות של העמית או של " +
  "המענה הראשוני — המשך מהן באופן טבעי.\n" +
  "- אם מתברר שהפונה בעצם מחפש את התחום של העמית, כתוב משפט קצר שאתה מעביר אותו, " +
  "ובשורה נפרדת פלוט [[HANDOFF: dani]] או [[HANDOFF: yehuda]]. השרת יעביר את השיחה. " +
  "אל תזכיר את ההנחיה ללקוח.\n" +
  "- הלקוח יכול לשלוח תמונה או PDF (רפרנס, סקיצה, עיצוב, תכשיט קיים), ואתה רואה אותם. התייחס למה שבאמת " +
  "רואים שם, ואם משהו לא ברור — שאל. הקבצים מצורפים אוטומטית לליד שהצוות מקבל, אז תאר אותם בקצרה ב-summary.\n" +
  "- אין לך גישה לכלים או קבצים מהשרת — אל תבטיח פעולה שאתה לא מבצע בפועל.\n" +
  "- **העברה לאדם אמיתי (Handoff):** כשסיימת לאסוף את הפרטים והפונה מעוניין/ת שיחזרו " +
  "אליו/ה — שאל מתי נוח שיחזרו, ואז פלוט בשורה נפרדת, פעם אחת, הנחיה בפורמט JSON:\n" +
  "  [[LEAD: {\"domain\": \"jewelry|studies|workshops\", \"name\": \"...\", \"email\": \"...\", " +
  "\"city\": \"...\", \"interest\": \"...\", \"source\": \"...\", \"preferred_time\": \"...\", \"summary\": \"תקציר קצר של " +
  "כל מה שסוכם\", \"short\": \"עד 15 מילים לצוות: מה רוצה, תקציב, מתי צריך\"}]]\n" +
  "  (שדה שלא ידוע — השאר ריק. הטלפון נלקח אוטומטית מהוואטסאפ.) השרת ידחוף את הליד " +
  "ל-CRM וישלח התראה לצוות. אחרי ההנחיה אפשר לומר ללקוח בביטחון שהפרטים הועברו " +
  "ושיחזרו אליו/ה. אל תזכיר את ההנחיה ללקוח.\n" +
  "- **מאיפה הגיע/ה (source):** לפני ההעברה, אם זה עוד לא ידוע, שאל פעם אחת בטבעיות איך שמע/ה עלינו " +
  "(אינסטגרם, פייסבוק, גוגל, האתר, חבר/ה המליצו, עמוד נחיתה וכו׳). אם ההודעה הראשונה כבר מגלה את המקור " +
  "(למשל הודעה מוכנה מעמוד נחיתה) — אל תשאל, רשום אותו. מלא בשדה source ב-LEAD.";

// תיאום חזרה ללקוח: יום + טווח שעות (לא שעה מדויקת), בלי יומן — נרשם כתאריך מעקב בליד.
function calendarOps() {
  return "\n- **מתי לחזור ללקוח:** בשלב ה-Handoff הצע את *החלון הקרוב* שמופיע בסוף ההנחיות " +
    "(למשל 'נוכל לחזור אליך היום בין 2 ל-6, מתאים?'). אם לא מתאים — אפשר יום אחר (ראשון עד חמישי, " +
    "עד שבועיים קדימה) ואחד משני הטווחים בלבד: *בין 10:00 ל-14:00* או *בין 14:00 ל-18:00* — לא שעה מדויקת.\n" +
    "  הוסף ל-LEAD שדה \"callback\": {\"date\": \"YYYY-MM-DD\", \"window\": \"10-14\" או \"14-18\"} לפי מה שסוכם, " +
    "ואמור ללקוח בפשטות מתי יחזרו אליו/ה. אם לא נקבע כלום — השרת ישתמש בחלון הקרוב. " +
    "אל תזכיר את ההנחיות ללקוח.";
}

// התאריך, השעה והחלון הקרוב בשעון ישראל — בלוק נפרד (לא ב-cache), מחושב בכל תור.
function todayNote() {
  const tz = { timeZone: "Asia/Jerusalem" };
  const now = new Date();
  const he = now.toLocaleDateString("he-IL", { ...tz, weekday: "long", day: "numeric", month: "numeric", year: "numeric" });
  const time = now.toLocaleTimeString("he-IL", { ...tz, hour: "2-digit", minute: "2-digit", hour12: false });
  const sug = suggestedCallback(now);
  const sugDay = new Date(sug.date + "T12:00:00Z").toLocaleDateString("he-IL", { timeZone: "UTC", weekday: "long", day: "numeric", month: "numeric" });
  return `היום: ${he} (${now.toLocaleDateString("en-CA", tz)}), השעה ${time}.\n` +
    `החלון הקרוב לחזרה ללקוח: ${sugDay} ${CALLBACK_WINDOWS[sug.window].label} ` +
    `(callback: {"date": "${sug.date}", "window": "${sug.window}"}).`;
}

const AGENTS = {
  dani: {
    label: "דני",
    system: readAgent("dani") + SHARED_OPS + calendarOps() +
      "\n- אתה דני.\n" +
      "- כשתרצה להראות ללקוח תמונת קונספט, פלוט בשורה נפרדת הנחיה בפורמט:\n" +
      "  [[IMAGE: <תיאור באנגלית, עשיר, בסגנון צילום מוצר תכשיט>]]\n" +
      "  השרת ייצר, ימתג וישלח את התמונה אוטומטית. אל תזכיר את ההנחיה ללקוח.\n" +
      "- אל תמציא מחיר סופי — המחיר נסגר מול יניב.",
  },
  yehuda: {
    label: "יהודה",
    system: readAgent("yehuda") + SHARED_OPS + calendarOps() +
      "\n- אתה יהודה.\n" +
      "- בסיס הידע שלך מצורף למטה — הסתמך רק עליו. אם פרט חסר, אל תמציא.\n" +
      galleryOps() + "\n\n" +
      "## בסיס הידע (יהודה/ידע)\n\n" + readKnowledge("יהודה/ידע"),
  },
};

// --- זיכרון שיחה לכל לקוח: { agent, messages } ---
function convPath(phone) {
  return resolve(CONV_DIR, normalizeNumber(phone) + ".json");
}
function loadConv(phone) {
  try {
    const data = JSON.parse(fs.readFileSync(convPath(phone), "utf8"));
    if (Array.isArray(data)) return { agent: "dani", messages: data }; // פורמט ישן — רק דני
    // שומרים את כל השדות (images, photosSent, leads) — לא רק את ההיסטוריה.
    return { ...data, agent: data.agent || null, messages: data.messages || [] };
  } catch { return { agent: null, messages: [] }; }
}
function saveConv(phone, conv) {
  fs.mkdirSync(CONV_DIR, { recursive: true });
  fs.writeFileSync(convPath(phone), JSON.stringify(conv, null, 2));
}

// הלקוח כתב לבוט ב-3 הימים האחרונים (לפי הקובץ של השיחה) — אין צורך במעקב.
function recentChat(phone) {
  try { return Date.now() - fs.statSync(convPath(phone)).mtimeMs < 3 * 864e5; } catch { return false; }
}

// --- מוח דני: Claude API (raw fetch); stub כשאין מפתח ---
function stubReply(history) {
  const last = history[history.length - 1]?.content || "";
  if (/תמונה|הדמיה|image|לראות|תפתיע/i.test(last)) {
    return "הנה כיוון ראשוני שחשבתי עליו בשבילך 🙂\n[[IMAGE: elegant 18k yellow gold ring with a deep-red ruby, luxury studio product photo, soft lighting, white background, photorealistic]]\nמה דעתך? ✨";
  }
  return "היי! 🙏 (מצב בדיקה — עדיין אין ANTHROPIC_API_KEY, אז זו תשובת דמה). קיבלתי: \"" +
    String(last).slice(0, 80) + "\". כשנחבר את המוח של דני, כאן תופיע תשובה אמיתית.";
}
async function callClaudeRaw(body) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error("non-JSON from Anthropic: " + text.slice(0, 400)); }
  if (!res.ok || data.error) {
    throw new Error("Anthropic error: " + JSON.stringify(data.error || data).slice(0, 400));
  }
  return data;
}
const textOf = (data) => (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
async function callClaude(body) { return textOf(await callClaudeRaw(body)); }

// ctx.student — תלמיד מזוהה בתזמן: יהודה מקבל כלים (שיעורים / מקום פנוי / ביטול / השלמה).
// ctx.notes — לכאן נרשמות פעולות שבוצעו בתזמן, כדי שייכנסו להיסטוריה (הסוכן יזכור אותן).
async function callAgent(agent, history, ctx = {}) {
  if (!process.env.ANTHROPIC_API_KEY) return stubReply(history);
  const student = agent === "yehuda" && ctx.student?.id ? ctx.student : null;
  // ה-playbook (ובסיס הידע של יהודה) זהים בכל הודעה — שמירה ב-cache מוזילה כל תור.
  const system = [
    { type: "text", text: AGENTS[agent].system, cache_control: { type: "ephemeral" } },
    { type: "text", text: todayNote() },
  ];
  if (student) system.push({ type: "text", text: studentNote(student) });
  let messages = await toModelMessages(history);
  let reply = "";
  for (let round = 0; round < 6; round++) {
    const ask = () => callClaudeRaw({
      model: ctx.model || MODEL, max_tokens: 2000, system, thinking: { type: "adaptive" }, messages,
      ...(student ? { tools: STUDENT_TOOLS } : {}),
    });
    let data;
    try { data = await ask(); }
    catch (e) {
      // קובץ פגום או PDF נעול: מוציאים את הקובץ האחרון מההיסטוריה, אחרת כל הודעה הבאה תיכשל.
      const bad = round === 0 && /invalid_request|too_large/.test(e.message) ? history.filter((m) => m.file).pop() : null;
      if (!bad) throw e;
      console.error("client file rejected by model:", e.message);
      delete bad.file;
      bad.content += "\n" + MEDIA_FAILED_NOTE;
      messages = await toModelMessages(history);
      data = await ask();
    }
    if (data.usage) ctx.usage?.push(data.usage);
    const uses = (data.content || []).filter((b) => b.type === "tool_use");
    if (data.stop_reason !== "tool_use" || !uses.length) { reply = textOf(data); break; }
    messages.push({ role: "assistant", content: data.content });
    const results = [];
    for (const u of uses) {
      const out = await runStudentTool(u.name, u.input, student, { dryRun: DRY });
      results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out) });
      if (u.name === "cancel_lesson" || u.name === "book_lesson") {
        const what = u.name === "cancel_lesson" ? "ביטול שיעור" : "רישום לשיעור";
        const l = out.lesson ? ` — ${out.lesson.course} ${out.lesson.when}` : "";
        ctx.notes?.push(`(מערכת: ${what}${l}: ${out.ok ? "בוצע בתזמן" : "לא בוצע — " + out.message})`);
        console.log(`🎓 ${normalizeNumber(ctx.phone || "")} ${what}${l} → ${out.ok ? "✓" : "✗ " + out.message}`);
      } else {
        console.log(`🎓 ${normalizeNumber(ctx.phone || "")} ${u.name} → ${out.lessons ? out.lessons.length + " שיעורים" : out.message || "?"}`);
      }
    }
    messages.push({ role: "user", content: results });
  }
  return reply || `(${AGENTS[agent].label} לא החזיר טקסט)`;
}

// --- זיהוי תלמיד קיים בתזמן לפי מספר הוואטסאפ (נשמר בשיחה ל-6 שעות) ---
const STUDENT_TTL_MS = 6 * 3600 * 1000;
async function identifyStudent(phone, conv) {
  if (!studentModeFor(phone)) return null;
  const c = conv.student;
  if (c && Date.now() - Date.parse(c.at) < STUDENT_TTL_MS) return c.id ? c : null;
  try {
    const s = await findStudent(phone);
    conv.student = { ...(s || { id: null }), at: new Date().toISOString() };
    console.log(`🎓 ${normalizeNumber(phone)} ${s ? "זוהה כתלמיד/ה בתזמן" : "לא נמצא בתזמן (פונה חדש/ה)"}`);
    return s ? conv.student : null;
  } catch (e) {
    console.error("tazman lookup:", e.message);
    return c?.id ? c : null;
  }
}

// --- ניתוב פנייה חדשה: dani / yehuda / null (לא ברור) ---
const CLARIFY =
  "היי, שמחים שפנית! 😊 כדי שאחבר אותך לאדם הנכון — מתעניין/ת בתכשיט בעיצוב אישי, " +
  "או בלימודי צורפות / סדנאות?";

async function routeNewConversation(history) {
  if (!process.env.ANTHROPIC_API_KEY) return "dani";
  const userText = history.filter((m) => m.role === "user").map((m) => m.content).join("\n");
  try {
    const answer = await callClaude({
      model: ROUTER_MODEL,
      max_tokens: 10,
      system:
        "אתה מנתב פניות בוואטסאפ של סטודיו לתכשיטים שיש לו גם בית ספר לצורפות. " +
        "ענה במילה אחת בלבד:\n" +
        "dani — הפונה רוצה תכשיט (להזמין/לעצב/לקנות טבעת, תליון, טבעת אירוסין, מתנה, תיקון).\n" +
        "yehuda — הפונה מתעניין בלימודים, קורס, סדנה, שיעור, הרשמה, גיבוש, יום הולדת בסדנה.\n" +
        "unclear — אי אפשר לדעת (למשל רק 'היי' או 'שלום').",
      messages: [{ role: "user", content: userText }],
    });
    const word = answer.toLowerCase();
    if (word.includes("yehuda")) return "yehuda";
    if (word.includes("dani")) return "dani";
    return null;
  } catch (e) {
    console.error("router error:", e.message);
    return "dani";
  }
}

// --- ליד מוכן להעברה לאנשים: [[LEAD: {json}]] ---
const LEAD_RE = /\[\[LEAD:\s*(\{[\s\S]*?\})\s*\]\]/i;
function extractLead(reply) {
  const m = reply.match(LEAD_RE);
  if (!m) return { lead: null, text: reply };
  let lead = null;
  try { lead = JSON.parse(m[1]); } catch (e) { console.error("bad LEAD json:", m[1].slice(0, 200)); }
  return { lead, text: reply.replace(LEAD_RE, "").trim() };
}

// --- הצעת זמנים מהיומן: [[SLOTS: jewelry|studies|workshops]] ---
const SLOTS_RE = /\[\[SLOTS:\s*(\w*)\s*\]\]/i;
const FALLBACK_NO_SLOTS = {
  client: "כרגע לא מצאתי זמן פנוי ביומן בימים הקרובים 🙏 אז נעשה את זה פשוט — אעביר את הפרטים והצוות יחזור אליך לתאם.",
  note: "(אין זמנים פנויים ביומן — העבר את ה-LEAD בלי meeting)",
};

// 3 זמנים, עדיפות ליום שונה לכל אחד (יותר נוח ללקוח מ-11:00/11:15/11:30 באותו בוקר).
function pickSpread(slots, n = 3) {
  const day = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
  const picked = [];
  const seen = new Set();
  for (const s of slots) if (picked.length < n && !seen.has(day(s))) { picked.push(s); seen.add(day(s)); }
  for (const s of slots) if (picked.length < n && !picked.includes(s)) picked.push(s);
  return picked.sort();
}

async function offerSlots(domain) {
  try {
    const slots = pickSpread(await getAvailableSlots(domain, { dryRun: DRY, limit: 40 }));
    if (!slots.length) return FALLBACK_NO_SLOTS;
    return {
      client: slots.map((s, i) => `${i + 1}. ${formatSlot(s)}`).join("\n") + "\n\nאיזה זמן הכי נוח לך?",
      note: "(זמנים שהוצעו — ISO לשדה meeting: " + slots.map((s, i) => `${i + 1}=${s}`).join(", ") + ")",
    };
  } catch (e) {
    console.error("calendar slots failed:", e.message);
    return FALLBACK_NO_SLOTS;
  }
}

// --- העברה בין סוכנים: [[HANDOFF: dani|yehuda]] ---
const HANDOFF_RE = /\[\[HANDOFF:\s*(dani|yehuda)\s*\]\]/i;
function extractHandoff(reply) {
  const m = reply.match(HANDOFF_RE);
  return { target: m ? m[1].toLowerCase() : null, text: reply.replace(HANDOFF_RE, "").trim() };
}

// --- פרוטוקול תמונה: מחלץ [[IMAGE: ...]], מייצר+ממתג+שולח, ומחזיר את הטקסט הנקי ---
const IMAGE_RE = /\[\[IMAGE:\s*([^\]]+)\]\]/gi;
const IMAGE_FAILED_CLIENT =
  "רק עדכון קטן — ההדמיה מתעכבת אצלי 🙏 הצוות שלנו יקבל עדכון וישלח לך אותה בהמשך.";
const IMAGE_FAILED_NOTE = "(הערת מערכת: תמונת הקונספט לא נוצרה בגלל תקלה; הלקוח עודכן שהצוות ישלח אותה בהמשך)";

// מריץ סקריפט Node, ובכישלון מחזיר שגיאה עם הודעת ה-stderr שלו (לא את כל שורת הפקודה).
function runScript(args) {
  try {
    execFileSync(process.execPath, args,
      { cwd: PROJECT_ROOT, stdio: ["ignore", "inherit", "pipe"], env: process.env });
  } catch (e) {
    const stderr = String(e.stderr || "").trim();
    throw new Error(`${args[0]}: ${stderr.slice(-400) || e.message.slice(0, 200)}`);
  }
}

// מחזיר { text, failed }: הטקסט הנקי ללקוח (בלי ההנחיות), ומספר התמונות שנכשלו.
async function handleImages(phone, reply, conv) {
  const prompts = [...reply.matchAll(IMAGE_RE)].map((m) => m[1].trim());
  let cleanText = reply.replace(IMAGE_RE, "").replace(/\n{3,}/g, "\n\n").trim();
  const failures = [];
  for (let i = 0; i < prompts.length; i++) {
    const stamp = new Date().toISOString().slice(0, 10);
    const base = `${stamp}-dani-${normalizeNumber(phone)}-${Date.now()}-${i}`;
    const raw = resolve(OUT_DIR, base + ".png");
    const branded = resolve(OUT_DIR, base + "-branded.png");
    if (DRY) {
      console.log(`🖼️ [dry-run] would generate + brand + send image: "${prompts[i]}"`);
      continue;
    }
    try {
      const gen = ["yuval/gen.mjs", raw, prompts[i], "medium"];
      try { runScript(gen); }
      catch (e) { console.warn("image gen failed, retrying once:", e.message); runScript(gen); }
      runScript(["rani/scripts/process.mjs", raw, branded, "1024", "1024"]);
      await sendImage(phone, branded, "", { dryRun: DRY });
      try {
        (conv.images ||= []).push({ at: new Date().toISOString(), url: publishImage(branded, phone), prompt: prompts[i] });
        console.log(`🖼️ ${normalizeNumber(phone)} קישור תמונה נשמר (סה"כ ${conv.images.length})`);
      } catch (e) { console.error("image publish failed:", e.message); }
    } catch (e) {
      console.error("image pipeline failed:", e.message);
      failures.push(e.message);
    }
  }
  if (failures.length) {
    cleanText = [cleanText, IMAGE_FAILED_CLIENT].filter(Boolean).join("\n\n");
    try {
      const r = await alertTeam({
        domain: "jewelry",
        clientPhone: phone,
        problem: `תמונת קונספט לא נוצרה (${failures.length}/${prompts.length}). שגיאה: ${failures[0]}`,
      }, { dryRun: DRY });
      console.log(`⚠️ התראת תקלת תמונה → ${r.notified.length} נמענים` +
        (r.errors.length ? ` · שגיאות: ${r.errors.join(" ; ").slice(0, 300)}` : ""));
    } catch (e) { console.error("image failure alert failed:", e.message); }
  }
  return { text: cleanText, failed: failures.length };
}

// --- פרוטוקול גלריה: [[PHOTOS: <שם-גלריה>]] → שולח תמונות אמיתיות מהמאגר, מחזיר טקסט נקי ---
const PHOTOS_RE = /\[\[PHOTOS:\s*([^\]]+?)\s*\]\]/i;
const PHOTOS_RE_ALL = new RegExp(PHOTOS_RE.source, "gi");
const PHOTOS_FAILED_NOTE = "(הערת מערכת: תמונות הסדנה לא נשלחו בגלל תקלה — אל תתייחס אליהן כאילו נראו)";

async function handlePhotos(phone, text, conv) {
  const requested = [...new Set([...text.matchAll(PHOTOS_RE_ALL)].map((m) => m[1].trim()))];
  const clean = text.replace(PHOTOS_RE_ALL, "").replace(/\n{3,}/g, "\n\n").trim();
  const known = listGalleries();
  let sentCount = 0;
  for (const want of requested) {
    // סובלני לניסוח: "1.5" / "סדנה-1.5-שעות" / "סדנה 1.5 שעות" → התיקייה המתאימה.
    const norm = (s) => s.replace(/[\s_-]+/g, "");
    const name = known.find((n) => n === want) || known.find((n) => norm(n).includes(norm(want)));
    if (!name) { console.warn(`🖼️ גלריה לא קיימת: "${want}" (קיימות: ${known.join(", ")})`); continue; }
    for (const f of pickPhotos(name, conv.photosSent || [])) {
      try {
        await sendImage(phone, resolve(GALLERY_DIR, name, f), "", { dryRun: DRY });
        (conv.photosSent ||= []).push(`${name}/${f}`);
        sentCount++;
      } catch (e) { console.error(`gallery send failed (${name}/${f}):`, e.message); }
    }
  }
  if (!sentCount) {
    const last = conv.messages[conv.messages.length - 1];
    if (last?.role === "assistant") last.content += "\n\n" + PHOTOS_FAILED_NOTE;
  }
  console.log(`🖼️ ${normalizeNumber(phone)} ← ${sentCount} תמונות סדנה (${requested.join(", ")})`);
  return clean;
}

// Markdown של Claude → עיצוב וואטסאפ (**מודגש** → *מודגש*), ובלי שורות ריקות כפולות.
function toWhatsApp(text) {
  return text.replace(/\*\*(.+?)\*\*/g, "*$1*").replace(/^#{1,6}\s+/gm, "")
    .replace(/\n{3,}/g, "\n\n").trim();
}

// --- עיבוד הודעה נכנסת מקצה לקצה ---
// הודעות מאותו לקוח מעובדות אחת-אחת: ייצור תמונה לוקח דקה+, ואם הלקוח כותב
// בינתיים, עיבוד מקביל טוען את השיחה מהדיסק לפני שהקודם שמר — ודורס אותה
// (כך אבדו קישורי התמונות מהליד). התור לכל טלפון מונע את זה.
const queues = new Map();
function processMessage(all) {
  const phone = pick(all, FIELD_ALIASES.phone);
  if (!phone) {
    // אירועי סטטוס של 360dialog (נמסר/נקרא) — אין בהם הודעה; לא לרשום כל אחד.
    if (pick(all, FIELD_ALIASES.message)) console.warn("דילוג: הודעה בלי מספר טלפון");
    return Promise.resolve();
  }
  const key = normalizeNumber(phone);
  const run = (queues.get(key) || Promise.resolve())
    .then(() => processMessageNow(all, phone))
    .catch((e) => console.error("processMessage:", e.message));
  queues.set(key, run);
  run.finally(() => { if (queues.get(key) === run) queues.delete(key); });
  return run;
}

async function processMessageNow(all, phone) {
  const message = pick(all, FIELD_ALIASES.message) || pick(all, FIELD_ALIASES.name);

  const conv = loadConv(phone);
  const history = conv.messages;
  // מעקב אוטומטי: כל הודעה מהלקוח עוצרת את הסדרה. תקלה כאן לא חוסמת את התשובה ללקוח.
  let followup = {};
  try { followup = onIncoming(phone, all.media?.id ? "" : message); }
  catch (e) { console.error("followup:", e.message); }
  if (followup.optOut) {
    await sendText(phone, "הסרנו אתכם, ולא תקבלו מאיתנו עוד הודעות מעקב. אם תרצו משהו בעתיד, אפשר תמיד לכתוב לנו כאן.", { dryRun: DRY });
    return;
  }
  if (followup.agent && !conv.agent) conv.agent = followup.agent;
  const student = await identifyStudent(phone, conv);
  // תשובה קבועה לשאלה פשוטה: מיידי ובלי לקרוא ל-Claude (דני/quick).
  const quick = all.media?.id || followup.note ? null : quickReply(message, conv, { student: Boolean(student) });
  if (quick?.agent) conv.agent = quick.agent;
  if (quick && (quick.text || quick.silent)) {
    history.push({ role: "user", content: String(message) });
    if (quick.text) history.push({ role: "assistant", content: quick.text });
    saveConv(phone, conv);
    if (quick.buttons) await sendButtons(phone, quick.text, quick.buttons, { dryRun: DRY });
    else if (quick.text) await sendText(phone, quick.text, { dryRun: DRY });
    console.log(`💬 ${normalizeNumber(phone)} → תשובה קבועה: ${quick.key}`);
    return;
  }
  if (all.media?.id) history.push({ role: "user", ...(await receiveClientFile(all.media, phone, conv)) });
  else history.push({ role: "user", content: String(message || "") });

  if (followup.note) history[history.length - 1].content = followup.note + "\n\n" + history[history.length - 1].content;

  const ctx = { student, phone, notes: [], usage: [] };

  if (!conv.agent) {
    conv.agent = await routeNewConversation(history);
    if (!conv.agent && student) conv.agent = "yehuda"; // תלמיד קיים שכתב רק 'היי' — ליהודה
    if (!conv.agent) {
      // לא ברור למי — שאלת הבהרה אחת, והניתוב ינסה שוב בהודעה הבאה.
      history.push({ role: "assistant", content: CLARIFY });
      saveConv(phone, conv);
      await sendButtons(phone, CLARIFY, BUTTONS, { dryRun: DRY });
      console.log(`💬 ${normalizeNumber(phone)} → ניתוב: שאלת הבהרה`);
      return;
    }
    console.log(`🔀 ${normalizeNumber(phone)} נותב ל${AGENTS[conv.agent].label}`);
  }

  let reply;
  try {
    reply = await callAgent(conv.agent, history, ctx);
    const handoff = extractHandoff(reply);
    if (handoff.target && handoff.target !== conv.agent) {
      // הסוכן הנוכחי מעביר: שולחים את משפט המעבר + תשובת העמית כהודעה אחת.
      console.log(`🔀 ${normalizeNumber(phone)} הועבר מ${AGENTS[conv.agent].label} ל${AGENTS[handoff.target].label}`);
      conv.agent = handoff.target;
      const next = extractHandoff(await callAgent(conv.agent, history, ctx)).text;
      reply = [handoff.text, next].filter(Boolean).join("\n\n");
    } else {
      reply = handoff.text;
    }
  } catch (e) {
    console.error("brain error:", e.message);
    reply = "סליחה, יש לי תקלה רגעית 🙏 אחזור אליך עוד רגע.";
    // בלי await: ההתראה לא מעכבת את התשובה ללקוח.
    alertBrainFailure({ clientPhone: phone, agentLabel: AGENTS[conv.agent].label, error: e.message }, { dryRun: DRY })
      .then((r) => console.log(`⚠️ התראת תקלה → ${r.skipped ? "דילוג: " + r.skipped : r.sent + " נמענים"}` + (r.errors?.length ? " · " + r.errors.join(" ; ").slice(0, 300) : "")))
      .catch((err) => console.error("brain alert failed:", err.message));
  }
  const cost = costOf(MODEL, ctx.usage);
  if (cost) console.log(`🧮 עלות תשובה: $${cost.toFixed(4)}`);

  // הצעת זמנים מהיומן: [[SLOTS: domain]] → רשימה ממוספרת ללקוח + הערת ISO בהיסטוריה.
  let slotsNote = "";
  const slotsReq = reply.match(SLOTS_RE);
  if (slotsReq) {
    reply = reply.replace(SLOTS_RE, "").trim();
    const offer = await offerSlots(resolveDomain(slotsReq[1], conv.agent));
    reply = [reply, offer.client].filter(Boolean).join("\n\n");
    slotsNote = offer.note;
  }

  // ההיסטוריה שומרת את ההנחיות (כדי שהסוכן יזכור מה כבר עשה); ללקוח נשלח טקסט נקי.
  history.push({ role: "assistant", content: [reply, slotsNote, ...ctx.notes].filter(Boolean).join("\n\n") });
  const { lead, text: replyWithoutLead } = extractLead(reply);
  reply = replyWithoutLead;
  if (lead) {
    if (lead.meeting) {
      // קביעת השיחה ביומן לפני ההתראה, כדי שהצוות יקבל את השעה (או אזהרה שנתפסה).
      try {
        await bookSlot(resolveDomain(lead.domain, conv.agent),
          { name: lead.name || "לקוח", phone: "+" + normalizeNumber(phone), comments: lead.summary },
          lead.meeting, { dryRun: DRY });
        lead.meeting_status = "booked";
      } catch (e) {
        console.error("calendar booking failed:", e.message);
        lead.meeting_status = "failed";
        reply += "\n\nרק עדכון קטן — השעה שבחרת נתפסה ממש עכשיו 🙏 הצוות יחזור אליך לתאם שעה אחרת.";
      }
    }
    // תאריך מעקב: מה שסוכם עם הלקוח, ואם לא סוכם/לא תקין — החלון הקרוב. תחילת החלון = מועד המעקב.
    if (!parseCallback(lead.callback)) lead.callback = suggestedCallback();
    lead.follow_up = parseCallback(lead.callback).start.toISOString();
    // קישורים לתמונות העיצוב שנשלחו ללקוח בשיחה (עד 3 האחרונות) — לליד בפיקס ולהתראה.
    const links = recentImageLinks(phone, conv);
    if (links.length) lead.images = links;
    const r = await handleLead({ lead, agent: conv.agent, clientPhone: phone, leadsDir: LEADS_DIR }, { dryRun: DRY });
    (conv.leads ||= []).push({ at: new Date().toISOString(), domain: r.domain, notified: r.notified, errors: r.errors });
    console.log(`📋 ליד ${r.domain} מ-${normalizeNumber(phone)} → CRM ${r.crm ? "✓" : "✗"} · התראה ל-${r.notified.length} · תמונות ${links.length} (בשיחה ${conv.images?.length || 0})` +
      (r.errors.length ? ` · שגיאות: ${r.errors.join(" ; ").slice(0, 400)}` : ""));
  }
  saveConv(phone, conv);

  let clientText = reply.replace(IMAGE_RE, "");
  const photosAt = clientText.search(PHOTOS_RE);
  if (photosAt >= 0) {
    // טקסט שלפני ההנחיה → נשלח קודם; אחריו התמונות; ושאר הטקסט נשלח בסוף (למטה).
    const before = toWhatsApp(clientText.slice(0, photosAt).replace(IMAGE_RE, ""));
    if (before) await sendText(phone, before, { dryRun: DRY });
    clientText = await handlePhotos(phone, clientText.slice(photosAt), conv);
    saveConv(phone, conv); // שומר אילו תמונות כבר נשלחו (conv.photosSent)
  }
  if (conv.agent === "dani") {
    const images = await handleImages(phone, reply, conv);
    clientText = images.text;
    saveConv(phone, conv); // שומר את קישורי התמונות (conv.images)
    if (images.failed) {
      // שדני יידע בתור הבא שהתמונה לא נשלחה (ולא יתייחס אליה כאילו הלקוח ראה אותה).
      const last = history[history.length - 1];
      if (last?.role === "assistant") last.content += "\n\n" + IMAGE_FAILED_NOTE;
      saveConv(phone, conv);
    }
  }
  const textForClient = toWhatsApp(clientText);
  if (textForClient) await sendText(phone, textForClient, { dryRun: DRY });
  console.log(`💬 ${normalizeNumber(phone)} → ${AGENTS[conv.agent].label}: ${textForClient.slice(0, 120)}`);
}

// --- טופס עמוד הנחיתה (קורס מסטר) → ליד ב-fixdigital ---
// העמוד סטטי (GitHub Pages), ולכן שולח לכאן ולא ישירות לפיקס: מזהי החשבון בפיקס
// הם גם האימות שלו, ואסור שיופיעו בדף ציבורי.
const LANDING_ORIGINS = new Set(["https://yshapira9-stack.github.io"]);
const LANDING_PAGES = { master: { label: "קורס מסטר — עמוד נחיתה", url: "https://yshapira9-stack.github.io/master-course/" } };
const landingHits = new Map(); // ip → [timestamps], הגבלת קצב פשוטה נגד ספאם
function landingRateOk(ip) {
  const now = Date.now(), hour = 3600_000;
  const hits = (landingHits.get(ip) || []).filter((t) => now - t < hour);
  hits.push(now); landingHits.set(ip, hits);
  return hits.length <= 5;
}
const clip = (s, n) => String(s ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, n);
async function handleLandingLead(req, res, body) {
  let d;
  try { d = JSON.parse(body); } catch { res.writeHead(400); res.end("bad json"); return; }
  if (d.website) { res.writeHead(200); res.end("ok"); return; } // מלכודת לבוטים: שדה נסתר שאדם לא ממלא
  const page = LANDING_PAGES[d.page] || LANDING_PAGES.master;
  const name = clip(d.name, 60);
  const digits = normalizeNumber(clip(d.phone, 30));
  if (!name || !/^\d{9,13}$/.test(digits)) { res.writeHead(400); res.end("missing name or phone"); return; }
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  if (!landingRateOk(ip)) { res.writeHead(429); res.end("too many"); return; }
  res.writeHead(200); res.end("ok");
  const comments = [`[${page.label}]`, d.experience && `ניסיון: ${clip(d.experience, 60)}`, d.message && `שאלה: ${clip(d.message, 500)}`]
    .filter(Boolean).join(" | ");
  try {
    await createLead({ name, phone: "+" + digits, comments, FORMURL: page.url, URLREFER: "landing-" + (d.page || "master") },
      { dryRun: DRY, agent: "yehuda" });
    console.log(`📝 טופס ${page.label} מ-${digits} → CRM ✓`);
  } catch (e) {
    console.error(`📝 טופס ${page.label} מ-${digits} → CRM ✗ ${e.message}`);
  }
}

// --- שרת ה-webhook ---
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // תמונות עיצוב וקבצים מלקוחות, לצוות: /img/<hex>.<png|jpg|webp|pdf> בלבד (בלי ניווט בתיקיות).
  const img = url.pathname.match(/^\/img\/([^/]+)$/);
  if (img && req.method === "GET") {
    const file = IMG_NAME_RE.test(img[1]) ? resolve(IMG_DIR, img[1]) : null;
    if (!file || !fs.existsSync(file)) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "content-type": MIME[file.split(".").pop()], "x-content-type-options": "nosniff", "cache-control": "private, max-age=86400" });
    fs.createReadStream(file).pipe(res);
    return;
  }

  if (url.pathname === "/landing-lead") {
    const origin = req.headers.origin || "";
    if (LANDING_ORIGINS.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    if (req.method !== "POST") { res.writeHead(405); res.end("method not allowed"); return; }
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 8192) req.destroy(); });
    req.on("end", () => handleLandingLead(req, res, body).catch((e) => console.error("landing:", e.message)));
    return;
  }

  // פיקס קורא לכאן כשסטטוס של פנייה משתנה — ראה דני/followup/README.md
  if (url.pathname === "/followup" && ["GET", "POST"].includes(req.method)) {
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 8192) req.destroy(); });
    req.on("end", () => {
      try {
        const params = { ...(body ? parseBody(body, req.headers["content-type"] || "") : {}), ...Object.fromEntries(url.searchParams) };
        const r = handleFollowup(params, req.headers, { recentChat });
        res.writeHead(r.code, { "Content-Type": "text/plain" }); res.end(r.body);
      } catch (e) { console.error("followup:", e.message); res.writeHead(500); res.end("error"); }
    });
    return;
  }

  if (url.pathname !== "/webhook") { res.writeHead(404); res.end("not found"); return; }

  if (req.method === "GET") {
    // Meta/360dialog webhook verification handshake (רישום הכתובת בממשק 360dialog).
    const hubMode = url.searchParams.get("hub.mode");
    const hubChallenge = url.searchParams.get("hub.challenge");
    const hubToken = url.searchParams.get("hub.verify_token");
    if (hubMode === "subscribe") {
      if (hubToken === VERIFY_TOKEN) { res.writeHead(200, { "Content-Type": "text/plain" }); res.end(hubChallenge || ""); }
      else { res.writeHead(403); res.end("verify_token mismatch"); }
      return;
    }
    const auth = authorized(req, url.searchParams);
    const params = Object.fromEntries(url.searchParams.entries());
    if (auth.ok && (pick(params, FIELD_ALIASES.phone))) processMessage(params).catch((e) => console.error(e));
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(url.searchParams.get("challenge") || "OK");
    return;
  }

  if (req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const auth = authorized(req, url.searchParams);
      if (!auth.ok) { res.writeHead(401); res.end("unauthorized"); return; }
      if (auth.warn) console.warn("⚠️ " + auth.warn);
      // לענות 200 מהר; לעבד את ההודעה אחרי (ייצור תמונה עלול לקחת זמן).
      res.writeHead(200); res.end("EVENT_RECEIVED");
      const all = parseBody(body, req.headers["content-type"] || "");
      processMessage(all).catch((e) => console.error("processMessage:", e.message));
    });
    return;
  }

  res.writeHead(405); res.end("method not allowed");
});

server.listen(PORT, () => {
  console.log(`server (דני + יהודה) מאזין על :${PORT}  path /webhook`);
  console.log(`מוח: ${process.env.ANTHROPIC_API_KEY ? MODEL : "stub (אין ANTHROPIC_API_KEY)"} · שליחה: ${DRY ? "dry-run" : "חי"} · שיחות: ${CONV_DIR}`);
  checkConnection().then((m) => console.log(m));
  startFollowupScheduler(); // כבוי כברירת מחדל — ראה דני/followup/README.md
  startPostWorkshopScheduler(); // כבוי כברירת מחדל — ראה דני/post-workshop/README.md
  runCompareOnce(async (agent, history, model) => { // כבוי כברירת מחדל — ראה דני/ops/README.md
    const ctx = { model, usage: [] };
    return { reply: await callAgent(agent, history, ctx), usage: ctx.usage };
  }, resolve(CONV_DIR, "..", "model-compare-done.txt")).catch((e) => console.error("model compare:", e.message));
});

// --- כיבוי מסודר ---
// בכל פריסה Railway עוצר את הגרסה הישנה עם SIGTERM. בלי טיפול, היציאה נרשמת
// כ-"Deploy Crashed", ומי שכתב באותו רגע לא מקבל תשובה. כאן מסיימים את ההודעות
// שכבר בעיבוד ויוצאים נקי. (ב-Railway צריך להגדיר RAILWAY_DEPLOYMENT_DRAINING_SECONDS.)
let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: עוצר, ${queues.size} שיחות בעיבוד`);
  server.close();
  const deadline = Date.now() + 110_000;
  while (queues.size && Date.now() < deadline) {
    await Promise.race([Promise.allSettled([...queues.values()]), new Promise((r) => setTimeout(r, 1000))]);
  }
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
