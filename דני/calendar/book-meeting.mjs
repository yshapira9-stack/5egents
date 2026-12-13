import fs from "node:fs";
import { parseLeadFile, leadToCrmParams } from "../crm/mapping.mjs";
import { setField } from "../lib/lead-fields.mjs";
import { getConfig, assertConfigured } from "./config.mjs";
import { getAccessToken } from "./google-auth.mjs";
import { listEvents, createEvent } from "./client.mjs";
import { isSlotAvailable } from "./availability.mjs";

// book-meeting.mjs — קובע פגישה בפועל ביומן התחום המבוקש, ומעדכן את קובץ הליד.
// זו הנקודה שראובן מריץ אחרי שהלקוח בחר שעה מתוך ההצעות של check-availability.mjs.
//
// CLI:
//   node "דני/calendar/book-meeting.mjs" jewelry "דני/לידים/<ליד>.md" "2026-08-03T11:00:00+03:00" [--dry-run]
//   node "דני/calendar/book-meeting.mjs" studies "יהודה/לידים/<ליד>.md" "2026-08-04T14:00:00+03:00" [--dry-run]
//
// ב-dry-run: לא נוצר אירוע אמיתי ביומן, אבל קובץ הליד עדיין מתעדכן (מסומן בבירור
// כ-DRY-RUN בשדה "פגישה שנקבעה"), כדי שאפשר לבדוק את כל הזרימה בלי credentials.

const DOMAIN_LABEL = { jewelry: "תכשיטים", studies: "לימודים", workshops: "סדנאות" };

// קובע אירוע ביומן מתוך פרטי ליד גולמיים (בלי קובץ ליד) — משמש את השרת החי,
// וגם את bookMeeting למטה (שמוסיף מעליו עדכון של קובץ ליד MD).
export async function bookSlot(domain, { name, phone, comments }, slotIso, { dryRun = false } = {}) {
  const label = DOMAIN_LABEL[domain];
  if (!label) throw new Error(`unknown calendar domain: "${domain}" (expected "jewelry", "studies" or "workshops")`);

  const config = getConfig(domain);
  const summary = `שיחת ${label} — ${name}`;
  const description = [`טלפון: ${phone || "—"}`, comments].filter(Boolean).join("\n\n");
  const start = new Date(slotIso);
  const end = new Date(start.getTime() + config.slotMinutes * 60 * 1000);

  if (dryRun) {
    console.log(`DRY-RUN (${domain}) — היה נוצר אירוע:`);
    console.log(JSON.stringify(
      { calendarId: config.calendarId || "<not-set>", summary, description, start, end },
      null,
      2
    ));
  } else {
    assertConfigured(config);
    const accessToken = await getAccessToken(config.serviceAccountKeyFile);
    const now = new Date();
    const timeMax = new Date(now.getTime() + config.lookaheadDays * 24 * 60 * 60 * 1000);
    const events = await listEvents(config.calendarId, {
      timeMin: now.toISOString(),
      timeMax: timeMax.toISOString(),
      accessToken,
    });
    if (!isSlotAvailable(events, slotIso, { blockTitle: config.blockTitle, slotMinutes: config.slotMinutes })) {
      throw new Error(`השעה ${slotIso} כבר לא פנויה — בקש/י מהלקוח שעה אחרת`);
    }
    await createEvent(
      config.calendarId,
      { summary, description, start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() } },
      { accessToken }
    );
  }
  return { summary, description, start: start.toISOString(), end: end.toISOString(), dryRun };
}

// --- חזרה ללקוח בטווח שעות (במקום שעה מדויקת) ---
// הלקוח בוחר יום + טווח ("10-14" או "14-18"); נוצרת ביומן תזכורת לצוות על כל הטווח,
// מסומנת "פנוי" (transparent) כדי שלא תחסום שום דבר אחר ביומן.
export const CALLBACK_WINDOWS = {
  "10-14": { from: 10, to: 14, label: "בין 10:00 ל-14:00" },
  "14-18": { from: 14, to: 18, label: "בין 14:00 ל-18:00" },
};

// שעה עגולה בשעון ישראל (כולל מעבר שעון קיץ/חורף) → Date.
export function israelTime(dateStr, hour) {
  const [y, m, d] = dateStr.split("-").map(Number);
  let t = Date.UTC(y, m - 1, d, hour - 2);
  for (let i = 0; i < 2; i++) {
    const h = Number(new Date(t).toLocaleString("en-US", { timeZone: "Asia/Jerusalem", hour: "numeric", hourCycle: "h23" }));
    t += (hour - h) * 3600 * 1000;
  }
  return new Date(t);
}

// החלון הקרוב להצעה, לפי שעת השיחה (שעון ישראל), בימי ראשון–חמישי:
//   לפני 14:00 ביום עבודה → היום 14:00–18:00
//   אחרת (אחה"צ/ערב/סופ"ש) → יום העבודה הבא 10:00–14:00
export function suggestedCallback(now = new Date()) {
  const tz = "Asia/Jerusalem";
  const ymd = (d) => d.toLocaleDateString("en-CA", { timeZone: tz });
  const weekday = (d) => new Date(ymd(d) + "T12:00:00Z").getUTCDay(); // 0=ראשון … 6=שבת
  const hour = Number(now.toLocaleString("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }));
  const isWorkday = (d) => weekday(d) <= 4;
  if (isWorkday(now) && hour < 14) return { date: ymd(now), window: "14-18" };
  let d = new Date(now.getTime() + 864e5);
  while (!isWorkday(d)) d = new Date(d.getTime() + 864e5);
  return { date: ymd(d), window: "10-14" };
}

export function parseCallback(cb) {
  const date = String(cb?.date || "").trim();
  const win = CALLBACK_WINDOWS[String(cb?.window || "").replace(/\s|:00/g, "")];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !win) return null;
  const start = israelTime(date, win.from);
  if (isNaN(start)) return null;
  return { date, window: win, start, end: israelTime(date, win.to) };
}

export async function bookCallback(domain, { name, phone, comments }, cb, { dryRun = false } = {}) {
  const label = DOMAIN_LABEL[domain];
  if (!label) throw new Error(`unknown calendar domain: "${domain}"`);
  const parsed = parseCallback(cb);
  if (!parsed) throw new Error(`callback לא תקין: ${JSON.stringify(cb)}`);
  const config = getConfig(domain);
  const summary = `📞 לחזור ל${name} (${label}, ${parsed.window.label})`;
  const description = [`טלפון: ${phone || "—"}`, comments].filter(Boolean).join("\n\n");
  const event = {
    summary, description, transparency: "transparent",
    start: { dateTime: parsed.start.toISOString() }, end: { dateTime: parsed.end.toISOString() },
  };
  if (dryRun) {
    console.log(`DRY-RUN (${domain}) — הייתה נוצרת תזכורת:`);
    console.log(JSON.stringify({ calendarId: config.calendarId || "<not-set>", ...event }, null, 2));
  } else {
    assertConfigured(config);
    const accessToken = await getAccessToken(config.serviceAccountKeyFile);
    await createEvent(config.calendarId, event, { accessToken });
  }
  return { ...event, dryRun };
}

export async function bookMeeting(domain, leadFilePath, slotIso, { dryRun = false } = {}) {
  const lead = parseLeadFile(leadFilePath);
  const params = leadToCrmParams(lead);
  const booked = await bookSlot(domain, { name: lead.name, phone: params.phone, comments: params.comments }, slotIso, { dryRun });

  const markdown = fs.readFileSync(leadFilePath, "utf8");
  const meetingValue = dryRun ? `${slotIso} (DRY-RUN — לא נוצר אירוע אמיתי ביומן)` : slotIso;
  let updated = setField(markdown, "Handoff", "אופן העברה", "תיאום פגישה");
  updated = setField(updated, "Handoff", "פגישה שנקבעה", meetingValue);
  fs.writeFileSync(leadFilePath, updated, "utf8");

  return booked;
}

// --- CLI ---
if (process.argv[1] && process.argv[1].endsWith("book-meeting.mjs")) {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const [domain, leadFile, slotIso] = argv.filter((x) => x !== "--dry-run");
  if (!domain || !leadFile || !slotIso) {
    console.error(
      'usage: node "דני/calendar/book-meeting.mjs" <jewelry|studies> <lead-file.md> <ISO-datetime> [--dry-run]'
    );
    process.exit(1);
  }
  try {
    await bookMeeting(domain, leadFile, slotIso, { dryRun });
    console.log(dryRun ? "DRY-RUN — קובץ הליד עודכן, לא נוצר אירוע אמיתי" : "BOOKED");
  } catch (e) {
    console.error("ERROR: " + e.message);
    process.exit(1);
  }
}
