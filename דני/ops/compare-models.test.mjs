import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compareModels, runCompareOnce, CASES, MODELS } from "./compare-models.mjs";
import { costOf } from "./usage.mjs";

const turns = CASES.reduce((n, c) => n + c.say.length, 0);

test("כל מודל מקבל את אותן הודעות", async () => {
  const seen = {};
  const t = await compareModels(async (a, h, m) => {
    (seen[m] ||= []).push(h.filter((x) => x.role === "user").map((x) => x.content).join("|"));
    return { reply: "תשובה", usage: [{ input_tokens: 1000, output_tokens: 100 }] };
  }, { log() {} });
  assert.deepEqual(seen[MODELS[0]], seen[MODELS[1]]);
  assert.equal(t[MODELS[0]].replies, turns);
  assert.ok(t[MODELS[0]].cost > t[MODELS[1]].cost);
});
test("שגיאה במודל אחד לא עוצרת את השני", async () => {
  const t = await compareModels(async (a, h, m) => {
    if (m === MODELS[0]) throw new Error("x");
    return { reply: "ok", usage: [] };
  }, { log() {} });
  assert.equal(t[MODELS[0]].failed, CASES.length);
  assert.equal(t[MODELS[1]].replies, turns);
});
test("כבוי כברירת מחדל, ורץ פעם אחת לכל ערך", async () => {
  const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mc-")), "m");
  let n = 0;
  const ask = async () => { n++; return { reply: "", usage: [] }; };
  const o = { log() {}, cases: [{ agent: "dani", say: ["היי"] }], models: [MODELS[0]] };
  process.env.ANTHROPIC_API_KEY = "test";
  delete process.env.MODEL_COMPARE;
  assert.equal(await runCompareOnce(ask, marker, o), false);
  process.env.MODEL_COMPARE = "1";
  assert.equal(await runCompareOnce(ask, marker, o), true);
  assert.equal(await runCompareOnce(ask, marker, o), false);
  process.env.MODEL_COMPARE = "2";
  assert.equal(await runCompareOnce(ask, marker, o), true);
  assert.equal(n, 2);
});
test("חישוב עלות", () => {
  assert.equal(costOf("claude-opus-4-8", [{ input_tokens: 1e6, cache_read_input_tokens: 1e6 }]), 5.5);
  assert.equal(costOf("unknown", []), null);
});
