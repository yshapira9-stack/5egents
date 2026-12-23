import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { markDelivered, handleDelivered, runReviews } from "./jewelry-review.mjs";
import { onIncoming } from "../followup/followup.mjs";

const A = "972500000001";
const at = (d, h = 12) => new Date(`${d}T${String(h).padStart(2, "0")}:30:00+02:00`);
function setup(env = {}) {
  for (const k of Object.keys(process.env)) if (/^(FOLLOWUP|JEWELRY)_/.test(k)) delete process.env[k];
  process.env.CONV_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "jr-")), "conversations");
  Object.assign(process.env, { JEWELRY_REVIEW_MODE: "send", FOLLOWUP_SECRET: "s", ...env });
  const out = [];
  return { out, send: async (to, t) => { out.push([to, t]); } };
}
test("נשלח פעם אחת, שלושה ימים אחרי", async () => {
  const { out, send } = setup();
  assert.equal(markDelivered(A, { now: at("2026-12-27") }), "scheduled");
  assert.equal(markDelivered(A, { now: at("2026-12-28") }), "already-waiting");
  for (const d of ["2026-12-28", "2026-12-29"]) await runReviews({ now: at(d), send });
  await runReviews({ now: at("2026-12-30", 9), send });
  assert.equal(out.length, 0);
  for (const h of [12, 13]) await runReviews({ now: at("2026-12-30", h), send });
  assert.deepEqual(out, [[A, "jewelry_review_request"]]);
  assert.equal(markDelivered(A, { now: at("2027-01-10") }), "recently-asked");
});
test("שישי ושבת נדחים לראשון", async () => {
  const { out, send } = setup();
  markDelivered(A, { now: at("2026-12-22") }); // שלישי, יום 3 = שישי
  await runReviews({ now: at("2026-12-25"), send });
  await runReviews({ now: at("2026-12-26"), send });
  assert.equal(out.length, 0);
  await runReviews({ now: at("2026-12-27"), send });
  assert.equal(out.length, 1);
});
test("מי שביקש הסרה לא מקבל", async () => {
  const { out, send } = setup();
  markDelivered(A, { now: at("2026-12-27") });
  onIncoming(A, "הסר");
  await runReviews({ now: at("2026-12-30"), send });
  assert.equal(out.length, 0);
});
test("סוד, מצב כבוי, ושליחה שנכשלת", async () => {
  setup();
  assert.equal(handleDelivered({ phone: A }, {}).code, 401);
  assert.equal(handleDelivered({ phone: A }, { "x-followup-secret": "s" }).body, "scheduled");
  let n = 0;
  const later = new Date(Date.now() + 30 * 864e5); while (later.getUTCDay() !== 2) later.setDate(later.getDate() + 1); later.setUTCHours(11);
  for (let i = 0; i < 5; i++) await runReviews({ now: later, send: async () => { n++; throw new Error("x"); } });
  assert.equal(n, 3);
  process.env.JEWELRY_REVIEW_MODE = "off";
  assert.equal(handleDelivered({ phone: A }, { "x-followup-secret": "s" }).code, 404);
});
