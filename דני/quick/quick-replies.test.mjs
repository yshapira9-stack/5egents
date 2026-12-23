import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { quickReply, TEXTS, BUTTONS, WELCOME } from "./quick-replies.mjs";
import { PROJECT_ROOT } from "../lib/env.mjs";

const key = (m, conv, o) => quickReply(m, conv, o)?.key ?? null;
const talk = { agent: "yehuda", messages: [{ role: "user", content: "x" }, { role: "assistant", content: "y" }] };

test("שאלות פשוטות מקבלות תשובה קבועה", () => {
  const cases = {
    address: ["איפה אתם נמצאים?", "מה הכתובת", "היי, מה הכתובת שלכם?", "שעות פתיחה"],
    coursePrices: ["כמה עולה הקורס?", "מה המחיר של הקורסים", "היי כמה עולה קורס צורפות?", "כמה עולים הלימודים"],
    workshopPrices: ["כמה עולה סדנה?", "מה המחירים של הסדנאות?"],
    courseContent: ["מה לומדים בקורס?", "סילבוס"],
    customJewelry: ["מה זה תכשיט בעיצוב אישי?", "איך עובד עיצוב אישי"],
  };
  for (const [k, list] of Object.entries(cases)) for (const m of list) assert.equal(key(m, talk), k, m);
});
test("כל מה שאינו שאלה פשוטה אחת ממשיך לסוכן", () => {
  for (const m of ["כמה עולה?", "כמה עולה טבעת?", "כמה עולה קורס ומתי מתחילים?", "כמה עולה קורס ריינו?", "אני רוצה לבטל סדנה",
    "נרשמתי לסדנה, מה הכתובת ומה להביא?", "כמה עולה סדנה זוגית", "יקר לי", "טבעת אירוסין", "כמה עולה קורס מסטר", ""])
    assert.equal(key(m, talk), null, m);
});
test("ברכה בפתיחה מקבלת כפתורים, ובאמצע שיחה לא", () => {
  const r = quickReply("היי!", {});
  assert.deepEqual([r.text, r.buttons.length], [WELCOME, 3]);
  assert.equal(key("היי", talk), null);
  assert.equal(key("היי", {}, { student: true }), null);
  assert.equal(key("היי אני מחפש טבעת", {}), null);
});
test("כפתור מנתב לסוכן הנכון", () => {
  assert.deepEqual(BUTTONS.map((b) => quickReply(b.title, talk).agent), ["dani", "yehuda", "yehuda"]);
  for (const b of BUTTONS) assert.ok(b.title.length <= 20, "מגבלת וואטסאפ: 20 תווים");
});
test("תודה: רק אחרי ליד, ופעם אחת", () => {
  assert.equal(key("תודה רבה!", talk), null);
  const done = { ...talk, leads: [{}] };
  assert.equal(quickReply("תודה רבה!", done).text, TEXTS.thanks);
  assert.equal(quickReply("👍", { ...done, messages: [{ role: "assistant", content: TEXTS.thanks }] }).silent, true);
});
test("אותה תשובה לא נשלחת פעמיים, ותלמיד קיים מקבל רק כתובת", () => {
  assert.equal(key("כמה עולה הקורס?", { ...talk, messages: [{ role: "assistant", content: TEXTS.coursePrices }] }), null);
  assert.equal(key("כמה עולה הקורס?", talk, { student: true }), null);
  assert.equal(key("מה הכתובת?", talk, { student: true }), "address");
});
test("המחירים זהים לבסיס הידע", () => {
  const read = (p) => fs.readFileSync(`${PROJECT_ROOT}/יהודה/ידע/${p}`, "utf8");
  const check = (text, src) => { for (const [n] of text.matchAll(/\d{1,2},\d{3}|\d{3}(?= ₪)/g)) assert.ok(src.includes(n), n); };
  check(TEXTS.coursePrices, read("לימודים/מחירים/מחירון.md"));
  check(TEXTS.workshopPrices, read("סדנאות/מחירים/מחירון-סדנאות.md"));
});
