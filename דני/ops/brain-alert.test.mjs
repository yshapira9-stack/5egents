import test from "node:test";
import assert from "node:assert/strict";
import { alertBrainFailure, reasonOf, resetAlerts } from "./brain-alert.mjs";

const CREDIT = 'Anthropic error: {"message":"Your credit balance is too low to access the Anthropic API."}';
function setup(to = "0500000009") {
  resetAlerts();
  for (const k of ["OPS_ALERT_TEMPLATE", "HANDOFF_TEMPLATE", "HANDOFF_TEMPLATE_LANG"]) delete process.env[k];
  process.env.OPS_ALERT_TO = to;
  const out = [];
  return { out, send: async (...a) => { out.push(a); } };
}
const fail = (clientPhone, opts) => alertBrainFailure({ clientPhone, agentLabel: "דני", error: CREDIT }, opts);

test("כבוי כשאין נמען", async () => {
  const { out, send } = setup("");
  assert.equal((await fail("0500000001", { send })).skipped, "off");
  assert.equal(out.length, 0);
});
test("ההתראה כוללת מספר לקוח וסיבה, בארבעה משתנים כמו התבנית", async () => {
  const { out, send } = setup();
  await fail("0500000001", { send });
  const [to, template, lang, params] = out[0];
  assert.deepEqual([to, template, lang, params.length], ["0500000009", "lead_alert", "he", 4]);
  assert.equal(params[2], "+972500000001");
  assert.match(params[3], /נגמר הקרדיט/);
});
test("אותו לקוח: פעם בשעה; לקוח אחר: כן", async () => {
  const { out, send } = setup();
  await fail("0500000001", { send, now: 0 });
  await fail("0500000001", { send, now: 60_000 });
  await fail("0500000002", { send, now: 60_000 });
  await fail("0500000001", { send, now: 3600_000 });
  assert.equal(out.length, 3);
});
test("עד 10 בשעה", async () => {
  const { out, send } = setup();
  for (let i = 0; i < 15; i++) await fail("05000001" + String(i).padStart(2, "0"), { send, now: i });
  assert.equal(out.length, 10);
});
test("שליחה שנכשלה לא חוסמת את הבאה ולא זורקת", async () => {
  const { out, send } = setup();
  const r = await fail("0500000001", { send: async () => { throw new Error("x"); }, now: 0 });
  assert.equal(r.sent, 0);
  await fail("0500000001", { send, now: 1 });
  assert.equal(out.length, 1);
});
test("סיבה לא מוכרת לא חושפת את השגיאה הגולמית", () => {
  assert.doesNotMatch(reasonOf("secret-thing blew up"), /secret/);
  assert.match(reasonOf("overloaded_error"), /עומס/);
});
