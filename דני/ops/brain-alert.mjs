import { normalizeNumber } from "../lib/env.mjs";
import { sendTemplate } from "../whatsapp/send.mjs";

// brain-alert.mjs — כשהבוט לא מצליח לענות ללקוח ("יש לי תקלה רגעית"), יוצאת התראה
// בוואטסאפ עם מספר הלקוח והסיבה. כבוי כל עוד OPS_ALERT_TO ריק.
//
//   OPS_ALERT_TO        מספרים מופרדים בפסיק
//   OPS_ALERT_TEMPLATE  ברירת מחדל: HANDOFF_TEMPLATE, ואם אין — lead_alert
//
// נגד הצפה: התראה אחת ללקוח בשעה, ועד 10 התראות בשעה בסך הכול.

const HOUR = 3600_000;
const MAX_PER_HOUR = 10;
let sentAt = [];               // זמני ההתראות האחרונות
const lastByClient = new Map(); // מספר לקוח → זמן ההתראה האחרונה עליו

export function resetAlerts() { sentAt = []; lastByClient.clear(); }

// הסיבה במילים פשוטות. לא מעבירים את טקסט השגיאה הגולמי.
export function reasonOf(message) {
  const m = String(message || "").toLowerCase();
  if (m.includes("credit balance")) return "נגמר הקרדיט בחשבון Claude. צריך לטעון ב-platform.claude.com בעמוד Billing";
  if (/authentication|invalid x-api-key|permission_error/.test(m)) return "המפתח של Claude לא תקין או בוטל";
  if (m.includes("rate_limit")) return "יותר מדי פניות ל-Claude בבת אחת";
  if (m.includes("overloaded")) return "עומס זמני אצל Claude";
  if (/fetch failed|timeout|econn|network|non-json/.test(m)) return "אין חיבור ל-Claude כרגע";
  return "תקלה לא מזוהה. הפרטים ביומן של Railway";
}

export async function alertBrainFailure({ clientPhone, agentLabel, error }, { now = Date.now(), send = sendTemplate, dryRun = false } = {}) {
  const to = (process.env.OPS_ALERT_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!to.length) return { sent: 0, skipped: "off" };
  const client = normalizeNumber(clientPhone);
  if (now - (lastByClient.get(client) ?? -Infinity) < HOUR) return { sent: 0, skipped: "same-client" };
  sentAt = sentAt.filter((t) => now - t < HOUR);
  if (sentAt.length >= MAX_PER_HOUR) return { sent: 0, skipped: "hourly-max" };
  // נרשם לפני השליחה, כדי ששתי הודעות סמוכות לא ישלחו שתי התראות.
  sentAt.push(now);
  lastByClient.set(client, now);

  const template = process.env.OPS_ALERT_TEMPLATE || process.env.HANDOFF_TEMPLATE || "lead_alert";
  const params = ["תקלה בבוט", "⚠️ הבוט לא ענה ללקוח", "+" + client,
    `${reasonOf(error)}. השיחה הייתה עם ${agentLabel}. כדאי לחזור ללקוח ידנית`];
  let sent = 0;
  const errors = [];
  for (const n of to) {
    try { await send(n, template, process.env.HANDOFF_TEMPLATE_LANG || "he", params, { dryRun }); sent++; }
    catch (e) { errors.push(e.message); }
  }
  // אם אף התראה לא יצאה, התקלה הבאה תנסה שוב.
  if (!sent) { lastByClient.delete(client); sentAt.pop(); }
  return { sent, errors };
}
