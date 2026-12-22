import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startFollowup, stopFollowup, onIncoming, runFollowups, handleRequest, findPhone } from "./followup.mjs";
import { SERIES, DAYS } from "./messages.mjs";

const A = "972500000001", B = "972500000002";
const at = (day, hour = 12) => new Date(`${day}T${String(hour - 2).padStart(2, "0")}:30:00Z`); // חורף: UTC+2
const add = (day, n) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);
function setup(env = {}) {
  for (const k of Object.keys(process.env)) if (k.startsWith("FOLLOWUP_")) delete process.env[k];
  process.env.CONV_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fu-")), "conversations");
  Object.assign(process.env, { FOLLOWUP_MODE: "send", FOLLOWUP_SECRET: "s", ...env });
  const out = [];
  return { out, send: async (to, t) => { out.push([to, t]); } };
}
async function simulate(start, days, send, hook = () => {}) {
  const log = [];
  for (let i = 0; i <= days; i++) for (const h of [9, 12, 15]) {
    const now = at(add(start, i), h);
    await hook(i, h, now);
    const r = await runFollowups({ now, send });
    if (r.sent) log.push(i);
  }
  return log;
}

test("הימים בסדרות הם 1-3-8-15-30-60, ובכל הודעה יש דרך הסרה", () => {
  for (const s of Object.values(SERIES)) {
    assert.deepEqual(s.steps.map((x) => x.day), DAYS);
    assert.deepEqual(DAYS, [1, 3, 8, 15, 30, 60]);
    for (const x of s.steps) { assert.match(x.text, /להסרה השיבו: הסר$/); assert.match(x.template, /^[a-z0-9_]+$/); }
  }
});
test("סדרה מלאה: שש הודעות, אחת מכל סוג, ואז נגמר", async () => {
  const { out, send } = setup();
  startFollowup({ phone: A, topic: "studies" }, { now: at("2026-12-27") }); // יום ראשון
  assert.deepEqual(await simulate("2026-12-27", 90, send), [1, 3, 8, 15, 30, 60]);
  assert.deepEqual(out.map((x) => x[1]), SERIES.studies.steps.map((x) => x.template));
});
test("לא שולחים בשישי ושבת, ושומרים על רווח של יומיים", async () => {
  for (let i = 0; i < 7; i++) {
    const { out, send } = setup();
    const start = add("2026-12-20", i);
    startFollowup({ phone: A, topic: "studies" }, { now: at(start) });
    const log = await simulate(start, 90, send);
    assert.equal(out.length, 6, start);
    for (const d of log) assert.ok(new Date(add(start, d)).getUTCDay() <= 4);
    for (let k = 1; k < log.length; k++) assert.ok(log[k] - log[k - 1] >= 2);
  }
});
test("הלקוח ענה: אין יותר הודעות, והסוכן מקבל הקשר", async () => {
  const { out, send } = setup();
  startFollowup({ phone: A, topic: "studies" }, { now: at("2026-12-27") });
  let ctx;
  await simulate("2026-12-27", 90, send, (i, h, now) => { if (i === 5 && h === 9) ctx = onIncoming("050-0000001", "כן, אשמח", { now }); });
  assert.equal(out.length, 2);
  assert.equal(ctx.agent, "yehuda");
  assert.match(ctx.note, /שיעור ניסיון/);
});
test("הסרה היא לתמיד, גם אם פיקס מבקש להתחיל שוב", async () => {
  const { out, send } = setup();
  startFollowup({ phone: A, topic: "studies" }, { now: at("2026-12-27") });
  assert.deepEqual(onIncoming(A, "הסר", { now: at("2026-12-28", 9) }), { optOut: true });
  assert.equal(startFollowup({ phone: A, topic: "studies" }, { now: at("2027-06-01") }), "opted-out");
  await simulate("2026-12-28", 90, send);
  assert.equal(out.length, 0);
  assert.deepEqual(onIncoming(B, "אפשר להסיר את האבן מהטבעת?"), {});
});
test("שינוי סטטוס בפיקס עוצר", async () => {
  const { out, send } = setup();
  startFollowup({ phone: A, topic: "studies" }, { now: at("2026-12-27") });
  await simulate("2026-12-27", 90, send, (i, h, now) => { if (i === 2) stopFollowup({ phone: A }, { now }); });
  assert.equal(out.length, 1);
});
test("קריאות כפולות מפיקס לא מתחילות מחדש", () => {
  setup();
  assert.equal(startFollowup({ phone: A, topic: "studies" }), "started");
  assert.equal(startFollowup({ phone: "0500000001", topic: "studies" }), "already-active");
  stopFollowup({ phone: A });
  assert.equal(startFollowup({ phone: A, topic: "studies" }), "recently-ended");
});
test("כשל בשליחה: ניסיון חוזר, ואחרי שלושה עוצרים", async () => {
  setup();
  startFollowup({ phone: A, topic: "studies" }, { now: at("2026-12-27") });
  let n = 0;
  await simulate("2026-12-27", 30, async () => { n++; throw new Error("x"); });
  assert.equal(n, 3);
});
test("ענה בזמן ששולחים לאחרים: לא מקבל", async () => {
  const { out } = setup();
  for (const p of [A, B]) startFollowup({ phone: p, topic: "studies" }, { now: at("2026-12-27") });
  await runFollowups({ now: at("2026-12-28"), send: async (to, t) => { out.push(to); if (to === A) onIncoming(B, "היי"); } });
  assert.deepEqual(out, [A]);
});
test("השבתה ארוכה: לא יורים כמה הודעות ברצף", async () => {
  const { out, send } = setup();
  startFollowup({ phone: A, topic: "studies" }, { now: at("2026-12-27") });
  await simulate(add("2026-12-27", 21), 1, send);
  assert.deepEqual(out.map((x) => x[1]), ["studies_followup_d15"]);
});
test("מצבי בטיחות: כבוי, dry, רשימת בדיקה, מכסה, טלפון קווי, שיחה פעילה", async () => {
  let { out, send } = setup({ FOLLOWUP_MODE: "off" });
  assert.equal(startFollowup({ phone: A, topic: "studies" }), "off");
  ({ out, send } = setup({ FOLLOWUP_MODE: "dry" }));
  startFollowup({ phone: A, topic: "studies" }, { now: at("2026-12-27") });
  assert.equal((await runFollowups({ now: at("2026-12-28"), send })).would_send, 1);
  assert.equal(out.length, 0);
  setup({ FOLLOWUP_ONLY_TO: "0500000001" });
  assert.equal(startFollowup({ phone: B, topic: "studies" }), "not-in-test-list");
  ({ out, send } = setup({ FOLLOWUP_DAILY_MAX: "1" }));
  for (const p of [A, B]) startFollowup({ phone: p, topic: "studies" }, { now: at("2026-12-27") });
  await runFollowups({ now: at("2026-12-28"), send }); await runFollowups({ now: at("2026-12-28", 13), send });
  assert.equal(out.length, 1);
  assert.equal(startFollowup({ phone: "03-5555555", topic: "studies" }), "not-mobile");
  assert.equal(startFollowup({ phone: "0500000003", topic: "studies" }, { recentChat: true }), "recent-chat");
  assert.equal(startFollowup({ phone: "0500000003", topic: "jewelry" }), "unknown-topic");
});
test("הכתובת לפיקס דורשת סוד", () => {
  setup();
  assert.equal(handleRequest({ event: "start", phone: A, topic: "studies" }, {}).code, 401);
  assert.equal(handleRequest({ event: "start", phone: A, topic: "studies", secret: "s" }, {}).body, "started");
  assert.equal(handleRequest({ event: "stop", phone: A }, { "x-followup-secret": "s" }).body, "stopped");
  setup({ FOLLOWUP_SECRET: "" });
  assert.equal(handleRequest({ event: "start", phone: A, topic: "studies", secret: "" }, {}).code, 404);
});

test("הטלפון נמצא גם כשפיקס שולח אותו בשם שדה אחר, ובלי לנחש בין שניים", () => {
  setup();
  assert.equal(findPhone({ phone: "050-000-0001" }), A);
  assert.equal(findPhone({ event: "start", cf_123: "050-0000001", record: "38280631", email: "a@b.c" }), A);
  assert.equal(findPhone({ data: { mobile: "+972 50 000 0001" } }), A);
  assert.equal(findPhone({ a: "0500000001", b: "0500000002" }), "");
  assert.equal(findPhone({ a: "שלום 0500000001" }), "");
  assert.equal(findPhone({}), "");
  const h = { "x-followup-secret": "s" };
  assert.equal(handleRequest({ event: "start", topic: "studies", cf_9: "0500000001" }, h).body, "started");
  assert.equal(handleRequest({ event: "stop", cf_9: "0500000001" }, h).body, "stopped");
  assert.equal(handleRequest({ event: "start", topic: "studies" }, h).body, "not-mobile");
});
