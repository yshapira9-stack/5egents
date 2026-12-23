// usage.mjs — כמה עולה כל תשובה, לפי ה-usage שחוזר מ-Claude.
// דולר למיליון טוקנים: קלט, פלט, כתיבה ל-cache (5 דק'), קריאה מ-cache. נבדק 2026-12-23:
// https://platform.claude.com/docs/en/about-claude/pricing
const PRICES = {
  "claude-opus-4-8": [5, 25, 6.25, 0.5],
  "claude-sonnet-5-6": [2, 10, 2.5, 0.1],
};
// null = מודל בלי מחיר בטבלה
export function costOf(model, usages) {
  const p = PRICES[model];
  if (!p) return null;
  return usages.reduce((sum, u) => sum + ((u.input_tokens || 0) * p[0] + (u.output_tokens || 0) * p[1] +
    (u.cache_creation_input_tokens || 0) * p[2] + (u.cache_read_input_tokens || 0) * p[3]) / 1e6, 0);
}
