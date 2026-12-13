# שכבת חיבור WhatsApp לדני

קוד Node (בלי תלויות חיצוניות) שמחבר את דני ל-**WhatsApp Business Platform
דרך 360dialog** (BSP — לא Meta ישירות, ולא דרך פיקס). ✅ **מקצה לקצה עובד
וחי** (webhook → Claude → תשובה, דרך Railway), על מספר בדיקה זמני של Meta —
⏳ אבל **חסום זמנית** עד שMeta יאשרו את שם התצוגה (ראה "מצב נוכחי" למטה).

**רקע:** בהתחלה תוכנן מודל שבו פיקס (fixdigital) מנהל את מספר הוואטסאפ
ומעביר אלינו webhook (ראה `receive.mjs`). פיקס סירבו לתת גישת בוט למספר
שלהם, ולכן עברנו ל-**360dialog** — ספק (BSP) שנותן גישה ישירה ל-WhatsApp
Business Platform, עם payload זהה ל-Meta Cloud API אבל endpoint משלו
(`waba-v2.360dialog.io`) ואימות דרך header `D360-API-KEY` (לא
`Authorization: Bearer`).

## קבצים

| קובץ | תפקיד |
|------|-------|
| `config.mjs` | טוען `.env`, חושף `config`, `apiUrl()`, `normalizeNumber()`, `assertConfigured()`. |
| `send.mjs` | `sendText(to, body)` ו-`sendImage(to, file\|url, caption)` (כולל העלאת מדיה מקומית). ✅ עובד. |
| `group.mjs` | `sendHandoff()` — שולח את הודעת הסיכום ליניב + סטודיו + לקוח. |
| `receive.mjs` | פענוח webhook נכנס — תומך גם בפורמט **360dialog/Meta Cloud API** (חי, `parseD360Body`) וגם בפורמט הישן של פיקס (לתאימות). ✅ נבדק. |

## משתני סביבה (ב-`.env` שבשורש — מוחרג מגיט)

```
WHATSAPP_BUSINESS_NUMBER=+972526935619   # ✅ כבר הוגדר (מספר עסקי סופי, לא זה שבשימוש כרגע)
YANIV_WHATSAPP=+972509900216             # ✅ כבר הוגדר
STUDIO_WHATSAPP=+972515010839            # ✅ כבר הוגדר
D360_API_KEY=                            # ✅ מולא — מ-360dialog Hub (Direct API Access)
D360_BASE_URL=https://waba-v2.360dialog.io  # ברירת מחדל
WHATSAPP_TEST_NUMBER=+15553852038        # מספר בדיקה זמני של Meta (עד שיהיה סים אמיתי)
WHATSAPP_VERIFY_TOKEN=dani-verify        # מחרוזת חופשית לאימות ה-webhook
```

את `D360_API_KEY` מקבלים מ-**360dialog Hub → הערוץ → Direct API Access →
Generate API key**.

## בדיקה עכשיו — `--dry-run` או שליחה חיה

```bash
node "דני/whatsapp/send.mjs" 0509900216 "שלום, כאן דני 🙂" --dry-run
node "דני/whatsapp/send.mjs" 0509900216 "שלום, כאן דני 🙂"              # ✅ שליחה אמיתית — נבדק ועובד
node "דני/whatsapp/send.mjs" --image 0509900216 "yuval/outputs/....png" "הדמיה"
node "דני/whatsapp/group.mjs" "🔔 ליד מוכן" --client 0501234567 --dry-run
```

`--dry-run` מדפיס את ה-payload שהיה נשלח, בלי לקרוא ל-API. מספר ישראלי מקומי
(0XX) מומר אוטומטית לבינלאומי (972XX). **הערה:** שליחה חיה למספר שלא פתח
שיחה איתנו קודם (בתוך חלון 24 שעות) דורשת תבנית מאושרת של Meta.

## מצב נוכחי (14.7.2026) — הכל עובד מקצה לקצה, חוץ מאישור Meta

1. ✅ **אירוח ציבורי** — Railway, `5egents-production.up.railway.app`
   (branch `add-dani-agent`, כל משתני הסביבה מוזנו ב-Railway Variables).
2. ✅ **`receive.mjs` תומך בפורמט 360dialog/Meta Cloud API** (`parseD360Body`) —
   נבדק חי: webhook נכנס מתקבל, מפוענח נכון (name/phone/message), ומועבר
   ל-Claude. `server.mjs` תומך גם ב-handshake `hub.mode=subscribe`/
   `hub.verify_token`/`hub.challenge` הסטנדרטי של Meta.
3. ✅ **ה-webhook רשום** בממשק 360dialog Hub (Direct API Access → Set webhook)
   לכתובת `https://5egents-production.up.railway.app/webhook`.
4. ⏳ **חסום זמנית** — Meta עדיין לא אישרו את שם התצוגה **"yaniv shapira"**
   של מספר הבדיקה (לא "my art stydio ltd" — זה רק שם החשבון ב-360dialog).
   הודעה ראשונה בשיחה בדרך כלל עוברת, אבל הודעות המשך נכשלות עם שגיאת API
   `(#131037) WhatsApp provided number needs display name approval before
   message can be sent`. **אין מה לעשות מלבד לחכות** (עד 5 ימי עסקים) —
   לא באג בקוד. **לא ניתן לערוך את שם התצוגה בזמן שהוא בבדיקה** (ניסינו —
   360dialog חוסם עם השגיאה "Display name can't be edited while it is
   being reviewed"). לפי אתר העסק (`my-studio.co.il`), הלוגו הרשמי הוא
   **"Shapira"** — אם "yaniv shapira" יידחה, זה השם לנסות בסבב הבא (תואם
   ללוגו בדיוק, לפי כלל ההתאמה של Meta). שים לב: אחרי אישור מוצלח יש
   Cooldown של 30 יום בין שינויי שם.
5. **מספר ייצור אמיתי** — להחליף את מספר הבדיקה הזמני של Meta במספר סים
   אמיתי, כשנרצה לצאת לאוויר בפועל (גם הוא יעבור תהליך אישור דומה).

**מלכודת שכבר נתקלנו בה:** אם עורכים משתני סביבה ב-Railway דרך ה-"Raw
Editor" עם ערכים ארוכים — ייתכן קלקול (הערך נשמר עם תווי מסכה `•` במקום
הערך האמיתי, גורם לשגיאת `Cannot convert argument to a ByteString`
ב-`fetch`). במקרה כזה — לערוך את המשתנה הספציפי ישירות (לא ב-Raw Editor)
ולוודא שהערך שנשמר תואם למקור.

## ⚠️ מגבלת קבוצות

WhatsApp Business Platform **לא תומך ביצירת קבוצות** פרוגרמטית. לכן `sendHandoff()`
שולח את הודעת הסיכום ליניב, לסטודיו וללקוח **בנפרד**, ויניב פותח את הקבוצה ידנית.
אם בעתיד יחובר ספק לא-רשמי שתומך בקבוצות (Baileys / whatsapp-web.js) — אפשר
להחליף את המימוש ב-`group.mjs`.

## ניתוב דני / יהודה (מספר משותף)

`דני/server.mjs` משרת את **שני** הסוכנים מאותו מספר:

- **פנייה חדשה** מסווגת אוטומטית (Claude, תשובה במילה אחת): תכשיט → **דני**,
  לימודים/סדנה → **יהודה**. אם לא ברור (למשל רק "היי") — נשלחת שאלת הבהרה אחת,
  והסיווג חוזר על עצמו בהודעה הבאה.
- **באמצע שיחה** סוכן יכול להעביר לעמית עם `[[HANDOFF: dani]]` / `[[HANDOFF: yehuda]]`;
  השרת שולח את משפט המעבר + תשובת העמית כהודעה אחת.
- בסיס הידע של יהודה (`יהודה/ידע/**/*.md`, בלי README) נטען ל-system prompt בעליית
  השרת — **שינוי בידע דורש פריסה מחדש**. ה-system prompt נשמר ב-prompt cache.
- כל שיחה נשמרת כ-`{ agent, messages }` (קובץ ישן בפורמט מערך = דני).

## זיכרון שיחות קבוע (Railway Volume)

השיחות נשמרות כקבצים ב-`CONV_DIR` (ברירת מחדל `דני/conversations/`). ב-Railway
הדיסק מתאפס בכל פריסה, לכן מחברים **Volume** עם Mount path `/data` ומגדירים:

```
CONV_DIR=/data/conversations
```

בלי זה — כל push לגיט מוחק את הזיכרון של כל השיחות הפעילות.

## Handoff לאנשים (ליד → CRM + התראה)

כשסוכן סיים לאסוף פרטים והפונה רוצה שיחזרו אליו, הוא פולט
`[[LEAD: {"domain": "jewelry|studies|workshops", "name", "email", "city", "interest", "preferred_time", "summary"}]]`.
השרת מסיר את ההנחיה מההודעה ללקוח ומפעיל את `דני/handoff.mjs`:

1. שומר את הליד כ-JSON ב-`<CONV_DIR>/../leads/` (על ה-Volume).
2. דוחף ל-CRM של פיקס (`createLead`) — דני לנכס התכשיטים, יהודה לנכס `_YEHUDA`.
3. שולח התראה לאחראי התחום:

```
HANDOFF_JEWELRY_TO=+9725XXXXXXXX,+9725YYYYYYYY   # תכשיטים — יניב + נציג/ה
HANDOFF_STUDIES_TO=+9725ZZZZZZZZ                 # לימודים — יועץ הלימודים
HANDOFF_WORKSHOPS_TO=+9725YYYYYYYY               # סדנאות
HANDOFF_TEMPLATE=lead_alert                      # תבנית מאושרת (UTILITY, he)
HANDOFF_TEMPLATE_LANG=he
```

**למה תבנית:** Meta מאפשרת הודעה חופשית רק למי שכתב לעסק ב-24 השעות האחרונות.
בלי `HANDOFF_TEMPLATE` נשלח טקסט רגיל — יגיע רק לנמען שכתב למספר לאחרונה.
התבנית `lead_alert` הוגשה ב-2026-12-08; סטטוס: `GET {D360_BASE_URL}/v1/configs/templates`.

כל ליד מתועד גם ב-`conv.leads` של השיחה (מי קיבל התראה, שגיאות). היומן עדיין לא
מחובר לשרת — הסוכנים לא מציעים תיאום שעה, רק "יחזרו אליך".

## אימות הודעות נכנסות (webhook)

השרת מקבל ב-`/webhook` רק בקשות עם header `x-webhook-secret` נכון. הסוד **נגזר אוטומטית**
ממפתח ה-360dialog (`D360_API_KEY`), כך שאין משתנה נוסף להעתיק ל-Railway. אם מחליפים
מפתח 360dialog או כתובת שרת — להריץ שוב:

```
node "דני/whatsapp/set-webhook-secret.mjs"
```

(אפשר לעקוף עם משתנה מפורש `FIXDIGITAL_WEBHOOK_SECRET`, אבל אז חייבים שהערך יהיה זהה בשני הצדדים.)
