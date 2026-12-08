import fs from "node:fs";
import path from "node:path";
import { loadEnv, PROJECT_ROOT } from "../lib/env.mjs";

// config.mjs — הגדרות חיבור היומן (Google Calendar) לפי תחום.
// שלושה תחומים: "jewelry" (תכשיטים, לדני), "studies" (לימודים) ו-"workshops"
// (סדנאות) — שני האחרונים של יהודה. כולם חולקים אותו Service Account אבל כל אחד
// עם יומן Google Calendar משלו. סדנאות בלי WORKSHOPS_CALENDAR_ID נופלות ליומן הלימודים.
//
// פרטי ה-Service Account: קובץ JSON (GOOGLE_SERVICE_ACCOUNT_KEY_FILE, מקומי) או
// התוכן עצמו במשתנה GOOGLE_SERVICE_ACCOUNT_JSON (ב-Railway, שם אין קבצים מחוץ לגיט).

export { PROJECT_ROOT };

loadEnv();

export const DOMAINS = ["jewelry", "studies", "workshops"];
const CALENDAR_ENV = {
  jewelry: "JEWELRY_CALENDAR_ID",
  studies: "STUDIES_CALENDAR_ID",
  workshops: "WORKSHOPS_CALENDAR_ID",
};

// קורא משתנה סביבה כמספר שלם חיובי. אם המשתנה לא הוגדר (או ריק) — מחזיר ברירת
// מחדל. אם הוגדר אבל הערך לא תקין (לא מספר שלם חיובי) — זורק שגיאה ברורה, כדי
// שטעות הקלדה ב-.env תיכשל בקול רם ולא תיבלע בשקט לתוך חישובי לוח-הזמנים.
function positiveIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${name} חייב להיות מספר שלם חיובי — ערך לא תקין: "${raw}"`);
  }
  return n;
}

export function getConfig(domain) {
  if (!DOMAINS.includes(domain)) {
    throw new Error(`unknown calendar domain: "${domain}" (expected "jewelry", "studies" or "workshops")`);
  }
  const calendarId = process.env[CALENDAR_ENV[domain]] ||
    (domain === "workshops" ? process.env.STUDIES_CALENDAR_ID : "");
  return {
    domain,
    calendarId: calendarId || "",
    serviceAccountKeyFile: process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE || "",
    serviceAccountJson: process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "",
    blockTitle: process.env.CALENDAR_BLOCK_TITLE || "פניות לקוחות",
    slotMinutes: positiveIntEnv("CALENDAR_SLOT_MINUTES", 15),
    lookaheadDays: positiveIntEnv("CALENDAR_LOOKAHEAD_DAYS", 14),
  };
}

// זורק שגיאה ברורה אם חסרים פרטי החיבור הנדרשים לגישה אמיתית ל-API.
export function assertConfigured(config) {
  const missing = [];
  if (!config.calendarId) {
    missing.push(CALENDAR_ENV[config.domain]);
  }
  if (config.serviceAccountJson) {
    // התוכן עצמו סופק במשתנה סביבה — אין קובץ לבדוק.
  } else if (!config.serviceAccountKeyFile) {
    missing.push("GOOGLE_SERVICE_ACCOUNT_KEY_FILE");
  } else if (!fs.existsSync(path.resolve(PROJECT_ROOT, config.serviceAccountKeyFile))) {
    missing.push(`GOOGLE_SERVICE_ACCOUNT_KEY_FILE (file not found: ${config.serviceAccountKeyFile})`);
  }
  if (missing.length) {
    throw new Error(
      "היומן עדיין לא מחובר (" + config.domain + ") — חסר: " + missing.join(", ") +
      ". (אפשר לבדוק בלי פרטי גישה עם הדגל --dry-run)"
    );
  }
}

// האם היומן של התחום מוגדר — בלי לזרוק (לשימוש השרת, שמציע תיאום רק כשיש יומן).
export function isConfigured(domain) {
  try { assertConfigured(getConfig(domain)); return true; } catch { return false; }
}
