// candidates.mjs — מסנן מתוך רשימות לידים מפיקס את מי שאולי עדיין מחכה לטיפול.
// אותם כללים כמו בדשבורד בקרת המכירות. קריאה בלבד, לא ניגש לרשת.
//
//   node "דני/sales-report/candidates.mjs" "<עכשיו: YYYY-MM-DDTHH:MM>" <קובץ.json> [עוד קבצים...]
//
// כל קובץ הוא תשובה של crm_leads_list ({ items: [...] }) לתהליך לימודים או תכשיטים.
// את מי שיוצא ברשימה צריך עוד לבדוק מול ההערות שלו (ראו README).
import fs from "node:fs";

const [now, ...files] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(now || "") || !files.length) {
  console.error('usage: node candidates.mjs "YYYY-MM-DDTHH:MM" <leads.json> [...]');
  process.exit(1);
}

const isNew = (s) => /^(חדש|פנייה חוזרת|המשך טיפול צוות)/.test(s) && !/אין מענה/.test(s);
const leads = new Map();
for (const f of files) {
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  if (!Array.isArray(j.items)) throw new Error("אין items בקובץ " + f);
  if (j.hasMore) console.error(`שימו לב: ב-${f} יש עוד עמודים (hasMore). צריך להביא גם אותם.`);
  for (const l of j.items) leads.set(l.id ?? `${l.clientId}|${l.createDate}`, l);
}

const seen = new Set();
const out = [];
for (const l of [...leads.values()].sort((a, b) => (a.createDate < b.createDate ? 1 : -1))) {
  const key = l.phone || String(l.clientId); // אותו טלפון בשני כרטיסים = אותו אדם
  if (seen.has(key)) continue;
  seen.add(key);
  const answered = l.call?.status === "answered" && l.call.seconds > 0;
  const ageMs = new Date(now) - new Date(l.createDate);
  if (![0, 4].includes(l.clientStageId) || !isNew(l.clientStatusTitle || "חדש") || answered) continue;
  if (/orders sheet/i.test(l.tag || "") || ageMs <= 864e5) continue;
  const samePhone = [...new Set([...leads.values()].filter((x) => (x.phone || String(x.clientId)) === key).map((x) => x.clientId))];
  const fromForm = (l.leadData || "").match(/FIRST_NAME = (.+)/)?.[1]?.trim();
  const name = (l.fullName || "").replace(/^[\s-]+$/, "").trim();
  out.push({ lead_id: l.id, client_ids: samePhone, created: l.createDate, days: Math.floor(ageMs / 864e5),
    first_name: (name || fromForm || "").split(/\s+/)[0] || "ללא שם", status: l.clientStatusTitle || "חדש" });
}
console.log(JSON.stringify({ leads: leads.size, candidates: out }, null, 1));
