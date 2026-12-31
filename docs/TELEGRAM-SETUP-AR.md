# إعداد Telegram وCloudflare

## 1) أسرار Worker
من Cloudflare Dashboard افتح Worker باسم `al-aarag-social-ai` ثم Settings → Variables and Secrets وأضف القيم التالية كـ Secrets:

- `GEMINI_API_KEY`
- `GROQ_API_KEY`
- `CLOUDFLARE_API_TOKEN` — رمز Workers AI API بصلاحيات Workers AI Read أو Workers AI Write.
- `CLOUDFLARE_ACCOUNT_ID` — معرّف حساب Cloudflare.
- `COHERE_API_KEY`
- `BOT_TOKEN_ADAM`
- `BOT_TOKEN_JOKER`
- `BOT_TOKEN_LAYAN`
- `BOT_TOKEN_RAVEN`
- `BOOTSTRAP_CODE` — رمز عشوائي طويل لمرة تسجيل المالك.
- `ADMIN_TOKEN` — رمز عشوائي طويل لإدارة تسجيل webhooks.
- `WEBHOOK_MASTER_SECRET` — سر عشوائي قوي لا يقل عن 32 محرفاً.

لا ترسل هذه القيم في المحادثة أو تضعها في GitHub. لا تستخدم أمثلة placeholder كقيم إنتاج.

## 2) إنشاء البوتات
أنشئ أربعة بوتات عبر BotFather، واحتفظ بكل token في Secret مطابق للاسم أعلاه.
لكل بوت أرسل `/setprivacy` ثم اختر Disable حتى يرى الرسائل العادية داخل المجموعة.

## 3) تسجيل المالك وربط المجموعة
بعد إضافة الأسرار:
1. أرسل إلى أحد البوتات في محادثة خاصة: `/claim YOUR_BOOTSTRAP_CODE`.
2. أضف البوتات الأربعة إلى مجموعة Telegram.
3. داخل المجموعة أرسل `/bind`.
4. تأكد أن رسائل المالك وحده هي التي تُعالج.

## 4) تسجيل Webhooks
بعد التأكد من وجود Worker URL الصحيح، شغّل:
`POST /admin/register-webhooks`
مع ترويسة:
`Authorization: Bearer YOUR_ADMIN_TOKEN`

الطريقة الموصى بها هي تنفيذ طلب POST من بيئة محلية آمنة لا تسجل الترويسة أو الأسرار. السكربت `scripts/register-webhooks.mjs` يمكن تشغيله بعد ضبط `WORKER_URL` و`ADMIN_TOKEN` في البيئة.

## 5) الفحص الأول
- افتح `/health` وتأكد من `ok: true`.
- أرسل رسالة اختبار بسيطة للمجموعة.
- راقب Worker Logs وQueue، ثم تحقق من أن الردود الأربعة وصلت بالتسلسل.
- ابدأ برسالة غير حساسة. لا ترسل بيانات خاصة.

## ملاحظة Termux
قد يفشل Wrangler محلياً على Android ARM64 بسبب عدم دعم حزمة workerd لهذه المنصة؛ هذا لا يعني أن Worker المنشور غير صالح. نفّذ الاختبارات في Termux، واستخدم Dashboard أو بيئة مدعومة للنشر.
