// quick-replies.mjs — תשובות קבועות לשאלות פשוטות, בלי לקרוא ל-Claude (מיידי ובלי עלות).
//
// הכלל: רק הודעה קצרה שהיא כולה שאלה פשוטה אחת מקבלת תשובה קבועה. כל דבר אחר —
// שאלה כפולה, פרטים אישיים, מחיר של תכשיט, ביטולים — ממשיך לסוכן כרגיל.
// המחירים והשעות זהים לבסיס הידע (יהודה/ידע). שינוי שם מחייב שינוי גם כאן.

export const BUTTONS = [
  { id: "dani", title: "תכשיט בעיצוב אישי", agent: "dani", text: "customJewelry" },
  { id: "studies", title: "לימודי צורפות", agent: "yehuda", text: "courseContent" },
  { id: "workshops", title: "סדנאות", agent: "yehuda", text: "workshopPrices" },
];
export const WELCOME = "היי, שמחים שפנית! 😊 במה אפשר לעזור?";

export const TEXTS = {
  address:
    "📍 אנחנו ברחוב אילת 6, תל אביב-יפו, בין נווה צדק למתחם התחנה (החנות עם המסגרת הזהב).\n" +
    "🕙 א'–ה' 10:00–19:00 · ו' 9:30–14:00\n" +
    "🚗 וייז: https://waze.com/ul/hsv8wqgzg0\n" +
    "🅿️ חניון מתחם התחנה, או תחנת אליפלט ברכבת הקלה.",
  coursePrices:
    "🎓 לימודי צורפות בקצב אישי\n" +
    "כל מפגש נמשך 3 שעות מלאות, שהן 4 שעות אקדמיות.\n" +
    "💎 12 מפגשים | 48 שעות אקדמיות – 4,260 ₪\n" +
    "💎 24 מפגשים | 96 שעות אקדמיות – 7,360 ₪\n" +
    "💎 40 מפגשים | 160 שעות אקדמיות – 10,890 ₪\n" +
    "✨ המחיר כולל ערכת כלים ושעות תרגול במתנה.\n\n" +
    "אפשר להתחיל בשיעור ניסיון: שעתיים וחצי, 220 ₪.\n" +
    "יש לך כבר ניסיון בצורפות, או שזו התחלה?",
  courseContent:
    "🎓 בצורפות בקצב אישי מכינים תכשיטים כבר מההתחלה:\n" +
    "💎 *12 מפגשים:* ניסור, הלחמות, טבעת לפי מידה, צמיד חוליות, שיבוץ אבן ותליון מכסף.\n" +
    "💎 *24 מפגשים:* גם טבעת חותם, שרשראות, טבעות נישואים ופרויקט אישי בכסף.\n" +
    "💎 *40 מפגשים:* גם שיבוצים מתקדמים, טבעת אירוסין, לוקט ופרויקט אישי מסכם.\n\n" +
    "כל אחד מתקדם בקצב שלו, ואפשר להתחיל בלי ניסיון ובכל זמן.\n" +
    "מה הכי מושך אותך ללמוד?",
  workshopPrices:
    "✨ הסדנאות שלנו:\n" +
    "• סדנה חווייתית, שעתיים וחצי – 295 ₪ למשתתף\n" +
    "• צמיד כסף, 3 שעות – 290 ₪ למשתתף, ועוד 150–400 ₪ לכסף\n" +
    "• סדנה של 3 מפגשים – 790 ₪ למשתתף\n" +
    "• סדנה פרטית לזוג – 1,500 ₪\n" +
    "• סדנה פרטית עד 5 משתתפים – 1,800 ₪\n" +
    "• מ-6 משתתפים – הצעת מחיר אישית\n\n" +
    "כמה תהיו, ולאיזה אירוע?",
  customJewelry:
    "💍 תכשיט בעיצוב אישי נוצר במיוחד בשבילך, מתוך הסיפור שלך. ככה זה עובד:\n" +
    "1. מספרים לי למי התכשיט ומה מיוחד בו.\n" +
    "2. מקבלים כמה כיווני עיצוב, ואפשר גם הדמיה.\n" +
    "3. יניב המעצב מתקשר לסגור פרטים, מחיר ולוח זמנים.\n" +
    "4. מכינים את התכשיט.\n\n" +
    "על איזה תכשיט חשבת, ולמי הוא?",
  thanks: "בשמחה! 💛 אנחנו כאן לכל שאלה.",
};

const COURSE = "(?:ה?קורס(?:ים)?(?: ה?צורפות)?|ה?לימודים|לימודי ה?צורפות|ללמוד(?: צורפות)?|ה?מסלולים)";
const WORKSHOP = "(?:ה?סדנ(?:ה|א|אות)(?: ה?צורפות| ה?חוו?יי?תית)?)";
const PRICE = "(?:כמה (?:עולה|עולים|עולות|זה עולה)|מה (?:ה)?(?:מחיר(?:ים)?|עלות)(?: של)?|(?:ה)?(?:מחיר(?:ים|ון)?|עלות)(?: של)?)";
const full = (s) => new RegExp(`^(?:${s})$`);
const RULES = [
  { key: "address", re: full("(?:איפה אתם(?: נמצאים| ממוקמים)?|מה (?:ה)?כתובת(?: שלכם)?|(?:ה)?כתובת(?: שלכם)?|איפה (?:ה)?סטודיו(?: נמצא)?|איך (?:מגיעים|מגיעים אליכם|להגיע)|(?:מה )?שעות (?:ה)?(?:פתיחה|פעילות)(?: שלכם)?|מתי אתם פתוחים|מה השעות שלכם)") },
  { key: "coursePrices", agent: "yehuda", re: full(`${PRICE} ?${COURSE}|(?:כמה עולה )?ללמוד צורפות כמה (?:זה )?עולה`) },
  { key: "workshopPrices", agent: "yehuda", re: full(`${PRICE} ?${WORKSHOP}`) },
  { key: "courseContent", agent: "yehuda", re: full(`מה (?:לומדים|נלמד|עושים|יש)(?: ב)?${COURSE}|מה תוכנית הלימודים|(?:ה)?סילבוס`) },
  { key: "customJewelry", agent: "dani", re: full("מה זה (?:תכשיט(?:ים)? (?:ב)?עיצוב אישי|עיצוב אישי)|איך (?:זה )?עובד(?: ה?עיצוב| עיצוב)? אישי|איך עובד תהליך העיצוב|מה התהליך של (?:תכשיט ב)?עיצוב אישי") },
];
const GREETING = full("היי+|הי+|שלום(?: לכם)?|אהלן|הלו|בוקר טוב|צהריים טובים|ערב טוב|hi|hello|hey");
const THANKS = full("(?:מעולה |סבבה |אוקיי? |יופי |מושלם )?תודה(?: רבה| לכם| לך)?(?: יום טוב)?|תודה רבה לך|👍|🙏|❤️|💛");

// בלי סימני פיסוק, אימוג'י ופתיח ("היי", "אשמח לדעת"), כדי שהכללים יישארו פשוטים.
function clean(text) {
  return String(text || "").toLowerCase().replace(/[?!.,:;"'״׳()\-–]/g, " ").replace(/\s+/g, " ").trim();
}
function core(text) {
  return clean(text).replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").trim()
    .replace(/^(?:(?:היי|הי|שלום|אהלן|בוקר טוב|ערב טוב) )+/, "")
    .replace(/^(?:אשמח לדעת|רציתי לדעת|אפשר לדעת|תגידו|אפשר לקבל) /, "")
    .replace(/ (?:בבקשה|תודה|אצלכם)$/, "").trim();
}

/**
 * null = להמשיך לסוכן. אחרת { key, text?, agent?, buttons?, silent? }.
 * conv — השיחה כפי שהיא לפני ההודעה הזו; student — תלמיד מזוהה.
 */
export function quickReply(message, conv = {}, { student = false } = {}) {
  const raw = clean(message);
  if (!raw || raw.length > 70) return null;
  const button = BUTTONS.find((b) => clean(b.title) === raw);
  if (button) {
    const already = conv.messages?.some((m) => m.content === TEXTS[button.text]);
    return { key: "button", agent: button.agent, ...(already ? {} : { text: TEXTS[button.text] }) };
  }

  const fresh = !conv.messages?.length && !conv.agent;
  if (fresh && !student && GREETING.test(core(message) || raw)) return { key: "welcome", text: WELCOME, buttons: BUTTONS };

  // "תודה" סוגרת שיחה רק אחרי שהפרטים כבר הועברו לצוות. אחרת זו יכולה להיות תשובה באמצע שיחה.
  if (THANKS.test(raw) && conv.leads?.length) {
    const last = conv.messages?.[conv.messages.length - 1]?.content || "";
    return last === TEXTS.thanks ? { key: "thanks", silent: true } : { key: "thanks", text: TEXTS.thanks };
  }
  const hit = RULES.find((r) => r.re.test(core(message)));
  if (!hit || (student && hit.key !== "address")) return null;
  // שאלה חוזרת: הלקוח רוצה משהו אחר ממה שכבר קיבל.
  if (conv.messages?.some((m) => m.role === "assistant" && m.content === TEXTS[hit.key])) return null;
  return { key: hit.key, text: TEXTS[hit.key], agent: hit.agent };
}
