import fs from "node:fs";
import { resolve } from "node:path";
import { normalizeNumber } from "./lib/env.mjs";
import { sendText, sendTemplate } from "./whatsapp/send.mjs";
import { createLead } from "./crm/client.mjs";
import { parseCallback } from "./calendar/book-meeting.mjs";

// handoff.mjs — העברת ליד מהבוט לאנשים אמיתיים (מופעל ע"י server.mjs כשסוכן
// פולט [[LEAD: {...}]]):
//   1. שומר את הליד כקובץ JSON (ליד ה-conversations, על ה-Volume).
//   2. דוחף ל-CRM של פיקס — דני לנכס התכשיטים, יהודה לנכס הלימודים.
//   3. שולח התראת וואטסאפ לאנשי הקשר של התחום.
//
// נמענים לפי תחום (מספרים מופרדים בפסיק, ב-.env / Railway):
//   HANDOFF_JEWELRY_TO   — תכשיטים (דני)
//   HANDOFF_STUDIES_TO   — לימודים (יהודה)
//   HANDOFF_WORKSHOPS_TO — סדנאות (יהודה)
//
// ההתראה נשלחת כתבנית מאושרת (HANDOFF_TEMPLATE, ברירת מחדל שפה he) כי איש
// המכירות לרוב לא כתב למספר העסקי ב-24 השעות האחרונות. בלי HANDOFF_TEMPLATE —
// נשלחת הודעת טקסט רגילה (תעבור רק אם הנמען כתב למספר לאחרונה).

export const DOMAINS = {
  jewelry: { label: "תכשיטים", agent: "dani", env: "HANDOFF_JEWELRY_TO" },
  studies: { label: "לימודים", agent: "yehuda", env: "HANDOFF_STUDIES_TO" },
  // סדנאות: יהודה מנהל את השיחה, אבל הליד נכנס לנכס/תהליך "תכשיטים" בפיקס (החלטת המשתמש 2026-12-13).
  workshops: { label: "סדנאות", agent: "yehuda", crmAgent: "dani", env: "HANDOFF_WORKSHOPS_TO" },
};

// תחום הליד/היומן: מה שהסוכן ציין, אחרת ברירת מחדל לפי הסוכן.
export function resolveDomain(domain, agent) {
  return DOMAINS[domain] ? domain : agent === "yehuda" ? "studies" : "jewelry";
}

// "יום חמישי, 10.12 בשעה 11:00" — שעון ישראל.
export function formatSlot(iso) {
  const d = new Date(iso);
  const tz = { timeZone: "Asia/Jerusalem" };
  const weekday = d.toLocaleDateString("he-IL", { ...tz, weekday: "long" });
  const date = d.toLocaleDateString("he-IL", { ...tz, day: "numeric", month: "numeric" });
  const time = d.toLocaleTimeString("he-IL", { ...tz, hour: "2-digit", minute: "2-digit", hour12: false });
  return `${weekday}, ${date} בשעה ${time}`;
}

// "יום שלישי, 15.12" — שעון ישראל.
export function formatDay(date) {
  const tz = { timeZone: "Asia/Jerusalem" };
  return new Date(date).toLocaleDateString("he-IL", { ...tz, weekday: "long" }) + ", " +
    new Date(date).toLocaleDateString("he-IL", { ...tz, day: "numeric", month: "numeric" });
}

export function recipients(domain) {
  return (process.env[DOMAINS[domain].env] || "")
    .split(",").map((s) => s.trim()).filter(Boolean);
}

function oneLine(s, max) {
  const t = String(s || "").replace(/\s*\n+\s*/g, " · ").replace(/\s{2,}/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

// התראה לאנשי הקשר של התחום (תבנית מאושרת אם הוגדרה, אחרת טקסט רגיל).
// params של התבנית: [תחום, שם/כותרת, טלפון, תקציר] — אותו מבנה כמו בליד.
async function notifyTeam(domain, { name, phone, summary, text }, { dryRun = false } = {}) {
  const template = process.env.HANDOFF_TEMPLATE;
  const lang = process.env.HANDOFF_TEMPLATE_LANG || "he";
  const notified = [];
  const errors = [];
  for (const to of recipients(domain)) {
    try {
      if (template) await sendTemplate(to, template, lang, [DOMAINS[domain].label, name, phone, summary], { dryRun });
      else await sendText(to, text, { dryRun });
      notified.push(to);
    } catch (e) { errors.push(`notify ${to}: ` + e.message); }
  }
  if (!recipients(domain).length) errors.push(`no recipients: ${DOMAINS[domain].env} is empty`);
  return { notified, errors };
}

// התראת תקלה לצוות — למשל תמונת קונספט שלא נוצרה, כדי שמישהו ישלים ידנית.
export async function alertTeam({ domain, clientPhone, problem }, { dryRun = false } = {}) {
  const phone = "+" + normalizeNumber(clientPhone);
  const summary = oneLine(problem, 700);
  const text = `⚠️ תקלה בבוט — ${DOMAINS[domain].label}\nלקוח/ה: ${phone}\n${summary}\nנא לבדוק ולהשלים ידנית.`;
  return notifyTeam(domain, { name: "⚠️ תקלה בבוט", phone, summary, text }, { dryRun });
}

export async function handleLead({ lead, agent, clientPhone, leadsDir }, { dryRun = false } = {}) {
  const domain = resolveDomain(lead.domain, agent);
  const d = DOMAINS[domain];
  const phone = "+" + normalizeNumber(clientPhone);
  const name = oneLine(lead.name, 60) || "לא ידוע";
  const meeting = !lead.meeting ? null
    : lead.meeting_status === "booked" ? `📅 שיחה נקבעה ביומן: ${formatSlot(lead.meeting)}`
    : `⚠️ ביקש שיחה ב-${formatSlot(lead.meeting)} אבל השעה נתפסה — לתאם ידנית`;
  const cb = parseCallback(lead.callback);
  const callback = !cb ? null
    : `📞 לחזור ב${formatDay(cb.start)} ${cb.window.label}` +
      (lead.callback_status === "booked" ? " (נכנס ליומן)" : "");
  const images = Array.isArray(lead.images) && lead.images.length
    ? `🖼️ תמונות העיצוב: ${lead.images.join(" ")}` : null;
  const summary = oneLine([
    meeting,
    callback,
    images,
    lead.summary,
    lead.interest && `עניין: ${lead.interest}`,
    lead.source && `הגיע/ה דרך: ${lead.source}`,
    lead.city && `עיר: ${lead.city}`,
    lead.email && `מייל: ${lead.email}`,
    lead.preferred_time && `נוח לחזור: ${lead.preferred_time}`,
  ].filter(Boolean).join(" | "), 900); // מקום גם לקישורי תמונות (גוף תבנית וואטסאפ מוגבל ל-1024 תווים)
  // להתראה בוואטסאפ: רק מה שצריך כדי להרים טלפון. הפירוט המלא נמצא בפיקס (summary).
  const brief = oneLine([
    oneLine(lead.short || lead.summary, 160),
    meeting,
    callback,
    Array.isArray(lead.images) && lead.images.length ? `🖼️ ${lead.images[lead.images.length - 1]}` : null,
  ].filter(Boolean).join(" | "), 500);
  const result = { domain, file: null, crm: null, notified: [], errors: [] };

  // 1. קובץ ליד
  try {
    fs.mkdirSync(leadsDir, { recursive: true });
    const file = resolve(leadsDir, `${new Date().toISOString().slice(0, 10)}-${domain}-${normalizeNumber(clientPhone)}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...lead, domain, phone, agent, at: new Date().toISOString() }, null, 2));
    result.file = file;
  } catch (e) { result.errors.push("lead file: " + e.message); }

  // 2. CRM
  try {
    result.crm = await createLead({
      name,
      phone,
      email: lead.email || "",
      comments: `[${d.label}] ${summary}`,
    }, { dryRun, agent: d.crmAgent || d.agent });
  } catch (e) { result.errors.push("crm: " + e.message); }

  // 3. התראה לאנשי הקשר
  const text = `🔔 ליד חדש — ${d.label}\nשם: ${name}\nטלפון: ${phone}\nתקציר: ${brief}`;
  const n = await notifyTeam(domain, { name, phone, summary: brief, text }, { dryRun });
  result.notified.push(...n.notified);
  result.errors.push(...n.errors);
  return result;
}
