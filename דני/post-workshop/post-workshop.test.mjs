import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";

const dir = fs.mkdtempSync(join(os.tmpdir(), "pw-"));
Object.assign(process.env, {
  CONV_DIR: join(dir, "conversations"), TAZMAN_API_TOKEN: "t", D360_API_KEY: "k",
  POST_WORKSHOP_MODE: "send", POST_WORKSHOP_TEMPLATE: "tpl_today", POST_WORKSHOP_NEXT_DAY_TEMPLATE: "tpl_yesterday",
});
for (const k of ["POST_WORKSHOP_ONLY_TO", "POST_WORKSHOP_HOUR", "POST_WORKSHOP_NEXT_DAY_HOUR"]) delete process.env[k];

const mk = (id, title, end) => ({ meeting_id: id, course: { title }, date: "2026-12-23", start_time: "17:00:00", end_time: end });
const meetings = [mk(1, "סדנת צמיד", "20:00:00"), mk(2, "סדנה זוגית", "21:00:00"), mk(3, "סדנה אחים לחיים", "21:00:00"), mk(4, "קורס צורפות", "21:00:00")];
const sent = [];
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  let body;
  const one = url.match(/course-meetings\/(\d+)/);
  if (one) body = { data: { clients: [{ client_id: +one[1], first_name: "דנה", phone: "050000000" + one[1] }] } };
  else if (url.includes("course-meetings")) body = { data: meetings };
  else { const b = JSON.parse(opts.body); sent.push([b.to, b.template.name]); body = { messages: [{ id: "x" }] }; }
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};
const { runPostWorkshop, dueRun } = await import("./post-workshop.mjs");
const log = () => JSON.parse(fs.readFileSync(join(dir, "post-workshop-sent.json"), "utf8"));
const at = (t) => new Date(`${t}:00+02:00`);

test("late workshop is thanked the next morning, exactly once", async () => {
  assert.equal(dueRun(at("2026-12-23T11:00"), { runs: {} }), null); // בלי ערב שרץ אין שליחה לאתמול
  // גם אם הריצה מתעכבת עד 21:30, הסדנה המאוחרת מחכה למחר
  let now = at("2026-12-23T21:30");
  assert.deepEqual(dueRun(now, { runs: {} }), { date: "2026-12-23", late: false });
  await runPostWorkshop({ date: "2026-12-23", now });
  assert.deepEqual(sent.map((x) => x[1]), ["tpl_today"]);
  assert.match(sent[0][0], /1$/);
  assert.equal(dueRun(now, log()), null);
  assert.equal(dueRun(at("2026-12-24T09:50"), log()), null);
  now = at("2026-12-24T10:05");
  const due = dueRun(now, log());
  assert.deepEqual(due, { date: "2026-12-23", late: true });
  await runPostWorkshop({ ...due, now });
  assert.equal(sent.length, 2);
  assert.equal(sent[1][1], "tpl_yesterday");
  assert.match(sent[1][0], /2$/);
  assert.equal(dueRun(now, log()), null);
});
test("without a next-day template nothing goes out in the morning", () => {
  delete process.env.POST_WORKSHOP_NEXT_DAY_TEMPLATE;
  assert.equal(dueRun(at("2026-12-24T10:05"), { runs: {}, late: { "2026-12-23": true } }), null);
});
