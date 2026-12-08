import fs from "node:fs";
import { resolve } from "node:path";
import { normalizeNumber } from "./lib/env.mjs";
import { sendText, sendTemplate } from "./whatsapp/send.mjs";
import { createLead } from "./crm/client.mjs";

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
  workshops: { label: "סדנאות", agent: "yehuda", env: "HANDOFF_WORKSHOPS_TO" },
};

export function recipients(domain) {
  return (process.env[DOMAINS[domain].env] || "")
    .split(",").map((s) => s.trim()).filter(Boolean);
}

function oneLine(s, max) {
  const t = String(s || "").replace(/\s*\n+\s*/g, " · ").replace(/\s{2,}/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

export async function handleLead({ lead, agent, clientPhone, leadsDir }, { dryRun = false } = {}) {
  let domain = lead.domain;
  if (!DOMAINS[domain]) domain = agent === "yehuda" ? "studies" : "jewelry";
  const d = DOMAINS[domain];
  const phone = "+" + normalizeNumber(clientPhone);
  const name = oneLine(lead.name, 60) || "לא ידוע";
  const summary = oneLine([
    lead.summary,
    lead.interest && `עניין: ${lead.interest}`,
    lead.city && `עיר: ${lead.city}`,
    lead.email && `מייל: ${lead.email}`,
    lead.preferred_time && `נוח לחזור: ${lead.preferred_time}`,
  ].filter(Boolean).join(" | "), 700);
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
    }, { dryRun, agent: d.agent });
  } catch (e) { result.errors.push("crm: " + e.message); }

  // 3. התראה לאנשי הקשר
  const template = process.env.HANDOFF_TEMPLATE;
  const lang = process.env.HANDOFF_TEMPLATE_LANG || "he";
  const text = `🔔 ליד חדש — ${d.label}\nשם: ${name}\nטלפון: ${phone}\nתקציר: ${summary}\nנא לחזור ללקוח/ה בהקדם.`;
  for (const to of recipients(domain)) {
    try {
      if (template) await sendTemplate(to, template, lang, [d.label, name, phone, summary], { dryRun });
      else await sendText(to, text, { dryRun });
      result.notified.push(to);
    } catch (e) { result.errors.push(`notify ${to}: ` + e.message); }
  }
  if (!recipients(domain).length) result.errors.push(`no recipients: ${d.env} is empty`);
  return result;
}
