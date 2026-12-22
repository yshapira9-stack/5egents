# דוח מכירות יומי ליניב ולטלי

הודעת וואטסאפ אחת (תבנית מאושרת `sales_morning_report`), ליניב ולטלי בלבד, בסביבות 08:00. המספרים ב-`.env`: `YANIV_WHATSAPP`, `TALI_WHATSAPP` (בלעדיו נשלח רק ליניב).
רצה מהמחשב כמשימה מתוזמנת, כי הנתונים מגיעים מהחיבור FixDigital CRM שהשרת ב-Railway לא יכול להשתמש בו.

- ראשון עד שישי. דוח של יום ראשון מכסה את שישי ושבת יחד, ואין דוח בשבת.
- קריאה בלבד מפיקס. לא מעדכנים שם שום דבר.
- הריפו ציבורי: לא שומרים כאן שמות או מספרי טלפון. קבצי עבודה הולכים לתיקיית ה-scratchpad.

## איך מחשבים

`FROM` = 00:00 של היום הראשון בדוח, `TO` = 00:00 של היום (לא כולל), `MONTH` = ה-1 בחודש של היום האחרון בדוח.
תהליכים בפיקס: לימודים 700, תכשיטים 719. שלב 9 = עסקה נסגרה.

| שדה | מאיפה |
|---|---|
| `studies_leads` | `crm_leads_stats` תהליך 700, FROM–TO, `count` |
| `studies_closed` | `crm_leads_stats` תהליך 700, `dateField: stageChanged`, `clientStageId: 9`, `groupBy: [stage]`, FROM–TO, `clientCount` |
| `month_closed` | אותו דבר, MONTH–TO |
| `month_leads` | `crm_leads_stats` תהליך 700, MONTH–TO, `groupBy: [stage]`, סכום `count` |
| `jewelry_leads` | `crm_leads_stats` תהליך 719, FROM–TO, `groupBy: [tag]`, `count` בלי התגית `orders sheet sync` |
| `notes_total` | `crm_notes_list` FROM–TO עם `includeTotal`, עד `nextCursor: null` |
| `notes_nina` | הערות של משתמש 13714 |
| `notes_auto` | הערות אחרות שמכילות "עודכן על ידי Fixdigital", שמתחילות ב-`question_`, או ריקות |
| `actions` | כל שאר ההערות, לפי השם האחרון שמופיע כמילה שלמה: שרון, טלי, עומר, נטלי. "לטלי" או "לשרון" זה לא חתימה. בלי שם: "בלי חתימה" |

שורה בלי תוצאות פירושה 0.

### מי מחכה מעל 24 שעות

1. `crm_leads_list` מ-14 ימים אחורה עד עכשיו, `take: 100`, מהחדש לישן, עד `nextCursor: null`: פעם אחת לתהליך 700 ופעם לתהליך 719.
   תשובה גדולה נשמרת לבד בקובץ. תשובה שהגיעה ישירות: לכתוב לקובץ `{"items":[...]}` עם השדות
   `id, clientId, createDate, fullName, phone, clientStageId, clientStatusTitle, tag, call`, ו-`leadData` אם השם חסר.
2. `node "דני/sales-report/candidates.mjs" "<עכשיו>" <קבצים>` מחזיר את מי שאולי מחכה.
3. לכל אחד: `crm_client_notes_list` לכל `client_ids`, ו-`crm_lead_notes_list` לליד. אם יש הערה של הצוות
   (לא של 13714 ולא אוטומטית) מאוחרת מ-`created` פחות שעה, הוא טופל ויוצא מהרשימה.
4. `waiting` = כמה נשארו. `urgent` = עד 3 שמחכים הכי הרבה, שם פרטי וימים בלבד.

אותם כללים נמצאים בדשבורד (`waiting_studies`, `waiting_jewelry`, `actions`). משנים כאן, משנים גם שם.

## שליחה

```json
{"date":"2026-12-21","period_label":"יום שני, 21.12","studies_leads":0,"studies_closed":0,"month_closed":0,"month_leads":0,
 "jewelry_leads":0,"actions":{"טלי":0},"notes_total":0,"notes_nina":0,"notes_auto":0,"waiting":0,"urgent":[{"name":"דנה","days":4}]}
```

`date` = היום האחרון בדוח. ליום ראשון: `"period_label":"שישי-שבת, 25-26.12"`. אם הימים בדוח נופלים בשני חודשים: `"crosses_month": true`.

```
node "דני/sales-report/report.mjs" <report.json>          # בדיקה, לא שולח
node "דני/sales-report/report.mjs" <report.json> --send   # שולח ליניב ולטלי
```

הסקריפט לא שולח אם סכום ההערות לא מסתדר, אם יש מספר טלפון בטקסט, או אם כולם כבר קיבלו דוח לאותו תאריך
(הרישום ב-`דני/conversations/sales-report-sent.json`, לא ב-git).
