import fs from "node:fs";
import { costOf } from "./usage.mjs";

// compare-models.mjs — אותן שאלות לשני מודלים, התשובות והעלות ליומן.
// לא שולח כלום ללקוחות ולא נוגע בשיחות. רץ פעם אחת לכל ערך של MODEL_COMPARE
// (למשל MODEL_COMPARE=1); להרצה נוספת משנים את הערך. ריק = כבוי.
export const MODELS = ["claude-opus-4-8", "claude-sonnet-5-6"];

// כל פריט: סוכן + הודעות הלקוח לפי הסדר (שיחה רציפה, כל מודל ממשיך את התשובות של עצמו).
// עשרה לקוחות תכשיטים שמדברים על עיצוב, כל אחד עם קושי אחר. כולם מומצאים.
const dani = (who, ...say) => ({ agent: "dani", who, say });
export const CASES = [
  dani("הצעת נישואין, לא יודע כלום", "היי, אני רוצה להציע נישואין לחברה שלי ואין לי מושג מאיפה מתחילים", "קוראים לי עומר. היא בת 29, עדינה, אוהבת ים וציור", "תקציב בערך 8000 שקל, בעוד חודשיים. מה אתה מציע?"),
  dani("טבעת של סבתא", "יש לי טבעת זהב של סבתא שלי שאני רוצה להפוך לתליון, אפשר?", "אני קצת חוששת שיהרסו אותה, יש לזה ערך רגשי", "הייתי רוצה שיישאר משהו מהטבעת המקורית. איך עושים את זה? אני מיכל"),
  dani("ילדים, שמות", "שלום, רוצה שרשרת עם שמות הילדים", "שלושה ילדים, נועה איתי ויובל. לא משהו שיש לכולם", "אוקיי הכיוון השני נשמע יפה, כמה זה עולה?"),
  dani("אין רפרנס, תפתיעו", "מתנה לאשתי ליום נישואין 20", "אין לי מושג מה, תציעו לי משהו", "היא מנהלת בית ספר, אוהבת טיולים במדבר. קוראים לה רונית ולי אבי. זהב צהוב"),
  dani("משווה מחירים", "כמה עולה טבעת אירוסין עם יהלום חצי קראט?", "ראיתי באינטרנט טבעת דומה בחצי מחיר ממה שאמרו לי במקומות אחרים", "למה שאבחר בכם ולא בחנות רגילה?"),
  dani("שאלה מקצועית על אבן", "אני רוצה טבעת עם אופל לענידה יומיומית, זה רעיון טוב?", "אני עובדת הרבה עם הידיים, אני אחות", "אז מה כן היית ממליץ לי במקום? אני רוצה משהו צבעוני"),
  dani("לחוץ בזמן", "צריך עגילים בעיצוב אישי ליום שישי הקרוב, אפשרי?", "זה יום הולדת 60 לאמא. אם לא מספיקים מה עושים?", "טוב, אז תחזרו אליי היום. שמי דנה, אוהבת כסף וקלאסי"),
  dani("משנה את דעתו", "רוצה צמיד כסף עם חריטה לחבר", "בעצם אולי טבעת. או תליון. מה עדיף לגבר?", "הוא עובד בנגרייה, לא עונד תכשיטים בדרך כלל. שמי ליאור"),
  dani("קצר ויבש", "טבעת גבר", "זהב לבן פשוט", "4000", "כן תתקשרו מחר בבוקר. רועי"),
  dani("סיפור רגיש", "אני רוצה תליון לזכר אבא שלי שנפטר השנה", "הוא היה דייג, ותמיד שר לי לפני השינה", "אני רוצה משהו שאף אחד חוץ ממני לא יבין מה הוא אומר. אני שירה"),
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
          log("⚖️ " + JSON.stringify({ case: i + 1, who: c.who, model, cost: +cost.toFixed(4), client: text, reply }));
        } catch (e) {
          totals[model].failed++;
          log("⚖️ " + JSON.stringify({ case: i + 1, who: c.who, model, client: text, error: e.message.slice(0, 300) }));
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
