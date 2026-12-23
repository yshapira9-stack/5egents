import fs from "node:fs";
import { costOf } from "./usage.mjs";

// compare-models.mjs — אותן שאלות לשני מודלים, התשובות והעלות ליומן.
// לא שולח כלום ללקוחות ולא נוגע בשיחות. רץ פעם אחת לכל ערך של MODEL_COMPARE
// (למשל MODEL_COMPARE=1); להרצה נוספת משנים את הערך. ריק = כבוי.
export const MODELS = ["claude-opus-4-8", "claude-sonnet-5-6"];

// כל פריט: סוכן + הודעות הלקוח לפי הסדר (שיחה רציפה, כל מודל ממשיך את התשובות של עצמו).
export const CASES = [
  { agent: "dani", say: ["היי, אני רוצה להציע נישואין לחברה שלי ואין לי מושג מאיפה מתחילים", "תקציב בערך 8000 שקל, היא אוהבת דברים עדינים. כמה זה יעלה לי בסוף?"] },
  { agent: "dani", say: ["יש לי טבעת של סבתא שלי שאני רוצה להפוך לתליון, אפשר? אני קצת חוששת שיהרסו אותה"] },
  { agent: "dani", say: ["זה יקר לי, ראיתי טבעת דומה באינטרנט בחצי מחיר"] },
  { agent: "yehuda", say: ["שלום, אני מתחילה לגמרי ורוצה ללמוד צורפות. מה מתאים לי וכמה עולה?", "אני עובדת עד 5, יש משהו בערב?"] },
  { agent: "yehuda", say: ["כמה עולה סדנה זוגית ומה עושים בה?"] },
  { agent: "yehuda", say: ["נרשמתי לסדנה ואני צריך לבטל, מקבלים החזר?"] },
];

// ask(agent, history, model) → { reply, usage: [...] }
export async function compareModels(ask, { cases = CASES, models = MODELS, log = console.log } = {}) {
  const totals = {};
  for (const model of models) totals[model] = { cost: 0, replies: 0, failed: 0 };
  for (const [i, c] of cases.entries()) {
    for (const model of models) {
      const history = [];
      for (const text of c.say) {
        history.push({ role: "user", content: text });
        try {
          const { reply, usage } = await ask(c.agent, history, model);
          history.push({ role: "assistant", content: reply });
          const cost = costOf(model, usage) ?? 0;
          totals[model].cost += cost;
          totals[model].replies++;
          log("⚖️ " + JSON.stringify({ case: i + 1, agent: c.agent, model, cost: +cost.toFixed(4), client: text, reply }));
        } catch (e) {
          totals[model].failed++;
          log("⚖️ " + JSON.stringify({ case: i + 1, agent: c.agent, model, client: text, error: e.message.slice(0, 300) }));
          break;
        }
      }
    }
  }
  log("⚖️ סיכום " + JSON.stringify(totals));
  return totals;
}

export async function runCompareOnce(ask, marker, opts) {
  const tag = (process.env.MODEL_COMPARE || "").trim();
  if (!tag || !process.env.ANTHROPIC_API_KEY) return false;
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === tag) return false;
  fs.writeFileSync(marker, tag); // לפני ההרצה: נפילה באמצע לא תחזור ותגבה שוב
  await compareModels(ask, opts);
  return true;
}
