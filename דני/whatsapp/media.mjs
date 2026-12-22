import { config, assertConfigured } from "./config.mjs";

// media.mjs — הורדת קובץ שלקוח שלח בוואטסאפ, דרך 360dialog:
//   1. GET /{media-id} → JSON עם url זמני (תקף 5 דקות).
//   2. מחליפים את ה-host של Meta ב-host של 360dialog ומורידים עם אותו מפתח.

const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

export async function downloadMedia(id) {
  assertConfigured();
  if (!/^[\w-]+$/.test(String(id || ""))) throw new Error("invalid media id");
  const base = config.baseUrl.replace(/\/$/, "");
  const headers = { "D360-API-KEY": config.apiKey };
  const metaRes = await fetch(`${base}/${id}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!metaRes.ok) throw new Error(`media lookup failed: HTTP ${metaRes.status}`);
  const meta = await metaRes.json();
  if (!meta.url) throw new Error("media lookup returned no url");
  if (Number(meta.file_size) > MAX_BYTES) throw new Error("media too large");
  // תמיד מול 360dialog — כך המפתח לא נשלח לשום host אחר.
  const src = new URL(meta.url);
  const res = await fetch(base + src.pathname + src.search, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`media download failed: HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("media is empty");
  if (buffer.length > MAX_BYTES) throw new Error("media too large");
  return buffer;
}

// סוג הקובץ לפי התוכן עצמו (לא לפי מה שהוצהר). null = סוג שלא נתמך.
export function sniffType(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return { ext: "png", mime: "image/png" };
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return { ext: "webp", mime: "image/webp" };
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return { ext: "pdf", mime: "application/pdf" };
  return null;
}

// מקטין תמונה גדולה לפני שליחה ל-Claude. אם אי אפשר (למשל webp) — null.
const MODEL_IMAGE_BYTES = 3.5 * 1024 * 1024;
export async function forModel(buffer, type) {
  if (type.ext === "pdf") return { buffer, mime: type.mime };
  if (buffer.length <= MODEL_IMAGE_BYTES) return { buffer, mime: type.mime };
  if (type.ext === "webp") return null;
  const { Jimp } = await import("jimp");
  const img = await Jimp.read(buffer);
  img.scaleToFit({ w: 1568, h: 1568 });
  return { buffer: await img.getBuffer("image/jpeg", { quality: 85 }), mime: "image/jpeg" };
}
