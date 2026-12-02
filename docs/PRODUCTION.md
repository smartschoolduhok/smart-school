# بيئة Production

| | STAGING | Production |
|---|---|---|
| مشروع Pages | `smart-school-staging` (مربوط بـ GitHub، ينشر تلقائيًا من `main`) | `smart-school` (بدون ربط GitHub، نشر يدوي فقط) |
| الرابط | https://smart-school-staging.pages.dev | https://smart-school-61z.pages.dev |
| قاعدة D1 | `smart-school-staging-db` | `smart-school-production-db` (منطقة EEUR) |
| R2 للواجبات | `smart-school-homework-staging` | `smart-school-homework-production` |
| الإعدادات | `wrangler.jsonc` بجذر المستودع | `deploy/production/wrangler.jsonc` |
| `APP_ENV` | — | `production` |

أوامر Production تشتغل دائمًا من مجلد `deploy/production`، حتى ما تنطبق إعدادات STAGING (الموجودة بجذر المستودع) على Production بالغلط. اختبار `test:school-extract` يتأكد إن إعدادات Production ما تشير لقاعدة STAGING أو حاويتها.

## الأسرار (Pages → smart-school)

- `JWT_SECRET`: سر جلسات مستقل عن STAGING (40 حرف أو أكثر). يُضبط بـ `wrangler pages secret put JWT_SECRET --project-name smart-school` بدون ما يُطبع.
- `TELEGRAM_BOT_TOKEN` و`TELEGRAM_CHAT_ID`: اختيارية، لتنبيهات أخطاء الخادم.

## النشر

```bash
npm run deploy:production -- --confirm production
```

السكربت يرفض النشر إذا: الفرع مو `main`، أو بيه تعديلات غير محفوظة، أو `main` المحلي يختلف عن `origin/main`، أو CI (`validate`) ما نجح لنفس الـ commit، أو بـ Production migrations معلّقة. بعد الرفع يفحص `/api/health`.

## الـ migrations

نفس إجراء STAGING: نسخة احتياطية كاملة من Production + اختبار استعادة محلي + موافقة صريحة، بعدها:

```bash
npm run db:migrate:production
```

ثم النشر. الـ migration لازم تكون إضافية (additive) حتى تشتغل مع الكود القديم لحين النشر.

## نقل مدرسة من STAGING

`npm run school:extract -- --backup FULL.sql --school ID --output SCHOOL.sql --d1-load LOAD.sql [--exclude "table:WHERE"]...`

يستخرج مدرسة وحدة من تصدير D1 كامل مع نفس الأرقام وسجل الـ migrations والجداول المشتركة، ويستبعد بيانات الاختبار وكل ما يعتمد عليها. الملف `SCHOOL.sql` يُفحص بـ `backup:tools manifest/verify` (استعادة D1 محلية مطابقة). `LOAD.sql` هو نفس البيانات بصيغة يقبلها استيراد D1 البعيد: الجداول الأب قبل الأبناء، وما في أمر أطول من حد D1 (100 KB) لأن القيم الطويلة تنقسم بجدول مؤقت وتنجمع داخل القاعدة. جرّبه أولًا بـ `wrangler d1 execute --local --file` وقارن التصدير، بعدها `cd deploy/production` و`wrangler d1 execute smart-school-production-db --remote --file LOAD.sql`.

## النسخ الاحتياطي والمراقبة

- نسخة يومية: مهمة Windows `SmartSchool-Daily-D1-Backup-Production` (نفس `scripts/run-daily-backup.mjs`) إلى `C:\Users\ibrah\D1-Production-Backups` مع `production-target.json`.
- فحص التوفر: `.github/workflows/health-check.yml` يفحص STAGING وProduction كل 15 دقيقة.
