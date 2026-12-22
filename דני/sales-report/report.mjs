// report.mjs — שולח ליניב ולטלי את דוח המכירות היומי (תבנית sales_morning_report).
//
//   node "דני/sales-report/report.mjs" <report.json>          # בדיקה בלבד, לא שולח
//   node "דני/sales-report/report.mjs" <report.json> --send   # שולח
//
// הנמענים קבועים: YANIV_WHATSAPP ו-TALI_WHATSAPP מ-.env. אי אפשר להעביר מספר אחר.
// בלי TALI_WHATSAPP הדוח נשלח רק ליניב. כל נמען נרשם בנפרד, ולא מקבל אותו דוח פעמיים.
// הסקריפט לא שולח אם הבדיקות נכשלות, או אם כולם כבר קיבלו דוח לאותו תאריך.
// לא לקרוא לקובץ הזה send.mjs: ה-CLI של whatsapp/send.mjs מזהה את עצמו לפי סוף השם, ויופעל במקומו.
import fs from "node:fs";
import { resolve, dirname } from "node:path";
import { config, PROJECT_ROOT, normalizeNumber } from "../whatsapp/config.mjs";
import { sendTemplate } from "../whatsapp/send.mjs";

const LOG = resolve(PROJECT_ROOT, "דני", "conversations", "sales-report-sent.json"); // לא נכנס ל-git
const send = process.argv.includes("--send");
const file = process.argv.slice(2).find((a) => a !== "--send");
const fail = (m) => { console.error("לא נשלח: " + m); process.exit(1); };
if (!file) fail("חסר קובץ דוח");

const r = JSON.parse(fs.readFileSync(file, "utf8"));
const int = (k) => { if (!Number.isInteger(r[k]) || r[k] < 0) fail(`${k} חייב להיות מספר שלם`); return r[k]; };

if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date || "")) fail("date חייב להיות YYYY-MM-DD");
if (!r.period_label) fail("חסר period_label");
const n = Object.fromEntries(["studies_leads", "studies_closed", "month_closed", "month_leads", "jewelry_leads", "waiting", "notes_total", "notes_nina", "notes_auto"].map((k) => [k, int(k)]));
const actions = Object.entries(r.actions || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
if (actions.some(([, v]) => !Number.isInteger(v))) fail("actions חייב להכיל מספרים שלמים");
const sum = actions.reduce((s, [, v]) => s + v, 0);
if (sum + n.notes_nina + n.notes_auto !== n.notes_total) fail(`הערות לא מסתדרות: צוות ${sum} + נינה ${n.notes_nina} + אוטומטיות ${n.notes_auto} ≠ סך הכל ${n.notes_total}`);
if (n.studies_leads > n.month_leads && !r.crosses_month) fail("יותר לידים ביום מאשר בכל החודש");
if (n.studies_closed > n.month_closed && !r.crosses_month) fail("יותר סגירות ביום מאשר בכל החודש");
const urgent = r.urgent || [];
if (urgent.length !== Math.min(3, n.waiting)) fail(`urgent צריך ${Math.min(3, n.waiting)} שמות`);
if (/\d{7,}/.test(JSON.stringify([r.period_label, r.actions, urgent]).replace(/[-\s]/g, ""))) fail("נראה שיש מספר טלפון בטקסט");

const dayText = (d) => (d === 1 ? "יום" : d === 2 ? "יומיים" : `${d} ימים`);
const params = [
  r.period_label, n.studies_leads, n.studies_closed, n.month_closed, n.month_leads, n.jewelry_leads,
  actions.length ? actions.map(([k, v]) => `${k} ${v}`).join(", ") : "אין",
  n.waiting,
  urgent.length ? urgent.map((u) => `${u.name} (${dayText(u.days)})`).join(", ") : "אין",
].map(String);

const log = fs.existsSync(LOG) ? JSON.parse(fs.readFileSync(LOG, "utf8")) : {};
const done = log[r.date]?.at ? { yaniv: log[r.date] } : log[r.date] || {}; // רישום ישן = רק יניב
const people = [
  { key: "yaniv", name: "יניב", to: normalizeNumber(config.yaniv) },
  { key: "tali", name: "טלי", to: normalizeNumber(process.env.TALI_WHATSAPP) },
].filter((p) => p.to);
if (!people.some((p) => p.key === "yaniv")) fail("חסר YANIV_WHATSAPP ב-.env");
if (people.some((p) => !/^9725\d{8}$/.test(p.to))) fail("מספר נמען לא תקין ב-.env");
if (new Set(people.map((p) => p.to)).size !== people.length) fail("אותו מספר מוגדר לשני נמענים");

params.forEach((p, i) => console.log(`{{${i + 1}}} ${p}`));
for (const p of people) console.log(`נמען: ${p.name} (…${p.to.slice(-3)})${done[p.key] ? " — כבר קיבל/ה" : ""}`);
const todo = people.filter((p) => !done[p.key]);
if (!todo.length) fail(`כבר נשלח דוח ל-${r.date}`);
if (!send) { console.log("בדיקה בלבד. לא נשלח כלום."); process.exit(0); }

let failed = 0;
for (const p of todo) {
  try {
    const res = await sendTemplate(p.to, "sales_morning_report", "he", params);
    done[p.key] = { at: new Date().toISOString(), id: res.messages?.[0]?.id || "" };
    log[r.date] = done;
    fs.mkdirSync(dirname(LOG), { recursive: true });
    fs.writeFileSync(LOG, JSON.stringify(log, null, 2));
    console.log(`נשלח ל${p.name}. מזהה: ${done[p.key].id}`);
  } catch (e) {
    failed++;
    console.error(`השליחה ל${p.name} נכשלה: ${e.message.slice(0, 200)}`);
  }
}
process.exit(failed ? 1 : 0);
