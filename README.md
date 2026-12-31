# AL-AARAG SOCIAL AI

مجموعة Telegram خاصة تضم أربعة رفاق AI مستقلين، يتحدث كل منهم بشخصيته وبمزوده الخاص، مع ذاكرة وسياق مشتركين.

| الشخصية | المزوّد |
|---|---|
| أبو أحمد | Google Gemini |
| أبو تحسين | Groq |
| أبو جانتي | Cloudflare Workers AI |
| أبو دياب | Cohere |

## السلوك
- كل رسالة عادية من المالك تصل إلى Webhook مستقل لكل بوت.
- البوتات تعالج الرسالة بالتوازي؛ لا يوجد متحدث أول أو ترتيب إجباري أو انتظار بين البوتات.
- كل بوت يقرر بنفسه إن كان لديه إضافة طبيعية، ويمكنه ألا يرد عندما لا يكون لديه شيء مفيد.
- الردود تُرسل مباشرة على رسالة محمود الأصلية، وقد تظهر بترتيب مختلف حسب سرعة كل مزوّد.
- سجل محادثة وذكريات مشتركة؛ كل بوت يقرأ ما قيل سابقاً، بما في ذلك ردود الرفاق المحفوظة.
- لا توجد رسائل ذاتية أو Cron أو نشاط عند غياب المالك.
- أوامر الذاكرة الصريحة: `/remember`, `/memory`, `/forget`.
- لا يفرض التطبيق سقفاً يومياً داخلياً أو سقفاً لطول الرد على أي مزوّد؛ تُسجّل الطلبات والتقديرات للعرض فقط، وتبقى حدود الحسابات الأصلية لدى كل مزوّد سارية.

## البنية
- Cloudflare Worker يستقبل أربعة Telegram webhooks مستقلة.
- Cloudflare Queues تفصل قبول webhook عن المعالجة، وتسمح بأربع عمليات متزامنة.
- D1 يخزن الرسائل والذاكرة وسجل منع التكرار المستقل لكل بوت.
- Gemini وGroq وCohere عبر HTTPS APIs؛ أبو جانتي يستخدم ربط Workers AI الأصلي `env.AI.run`.
- Queue delivery at-least-once؛ لا توجد exactly-once transaction بين D1 وTelegram أو مزوّدات AI.

## تشغيل محلي
يتطلب Node.js 22 أو أحدث وWrangler على Linux/macOS/Windows.

```bash
npm install
npm test
cp .dev.vars.example .dev.vars
npx wrangler dev
```

Android/Termux ARM64 لا يدعم حزمة `workerd` المستخدمة بواسطة Wrangler محلياً؛ استخدم Termux لإدارة الملفات، وانشر من GitHub Actions أو بيئة سطح مكتب مدعومة.

## إعداد الإنتاج
راجع [دليل Telegram](docs/TELEGRAM-SETUP-AR.md) و[المعمارية](docs/ARCHITECTURE.md).
لا تضع مفاتيح API أو Telegram bot tokens في Git. أضفها كـ Cloudflare Worker Secrets فقط.

## مزوّدو النماذج
- أبو أحمد: Gemini (`GEMINI_API_KEY`)
- أبو تحسين: Groq (`GROQ_API_KEY`)
- أبو جانتي: Cloudflare Workers AI عبر الربط `AI`
- أبو دياب: Cohere (`COHERE_API_KEY`)

أسماء النماذج الافتراضية مضبوطة في `wrangler.toml`. لا توجد أسرار فعلية في هذا الملف.

## الإصدار 0.4.0
يعتمد هذا الإصدار معالجة مستقلة ومتوازية لكل بوت. يجب تشغيل `npm test` والتحقق من استجابة البوتات الأربعة بعد النشر قبل اعتبار التغيير مُتحققاً في بيئة الإنتاج.

راجع [تقرير التحقق](docs/VERIFICATION-REPORT-AR.md).
