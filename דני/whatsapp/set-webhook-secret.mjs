// מגדיר ב-360dialog את ה-header x-webhook-secret שהשרת מצפה לו (נגזר ממפתח ה-API).
// הרצה: node "דני/whatsapp/set-webhook-secret.mjs" [--url https://.../webhook]
import "./config.mjs";
import { derivedSecret } from "./receive.mjs";

const base = process.env.D360_BASE_URL || "https://waba-v2.360dialog.io";
const H = { "D360-API-KEY": process.env.D360_API_KEY, "content-type": "application/json" };
const i = process.argv.indexOf("--url");
const url = i > 0 ? process.argv[i + 1]
  : (await (await fetch(base + "/v1/configs/webhook", { headers: H })).json()).url;
const secret = process.env.FIXDIGITAL_WEBHOOK_SECRET || derivedSecret();
if (!url || !secret) { console.error("חסר url או D360_API_KEY"); process.exit(1); }
const r = await fetch(base + "/v1/configs/webhook", {
  method: "POST", headers: H, body: JSON.stringify({ url, headers: { "x-webhook-secret": secret } }),
});
console.log(r.ok ? `✓ 360dialog → ${url} עם x-webhook-secret` : `✗ ${r.status} ${await r.text()}`);
