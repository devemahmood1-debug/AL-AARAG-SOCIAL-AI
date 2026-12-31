# AL-AARAG SOCIAL AI

محرك مجموعة Telegram خاصة تضم أربعة رفاق AI يتفاعلون ضمن جولة واحدة مترابطة.

| الشخصية | المزوّد |
|---|---|
| أبو أحمد | Google Gemini |
| أبو تحسين | Groq |
| أبو جانتي | Cloudflare Workers AI |
| أبو دياب | Cohere |

## السلوك
- كل رسالة نصية عادية من المالك في المجموعة تبدأ جولة تضم الأربعة تلقائياً.
- الردود متتابعة؛ كل شخصية تقرأ ردود من سبقها من سجل D1.
- ترتيب المتحدث الأول يتناوب بين الجولات.
- لا توجد رسائل ذاتية أو Cron أو نشاط عند غياب المالك.
- سجل مشترك دائم وأوامر ذاكرة صريحة: `/remember`, `/memory`, `/forget`.
- لا يفرض التطبيق سقفاً يومياً داخلياً على أي مزوّد؛ تُسجّل الطلبات والتقديرات للعرض فقط، وتبقى حدود الحسابات الأصلية لدى كل مزوّد سارية.

## البنية
- Cloudflare Worker يستقبل Telegram webhooks.
- Cloudflare Queues تفصل قبول webhook عن معالجة الجولة.
- D1 يخزن الرسائل والذاكرة وحالة كل وكيل لمنع تكرار المعالجة قدر الإمكان.
- Gemini وGroq وCohere عبر HTTPS APIs؛ أبو جانتي يستخدم Workers AI REST API بمفتاح مخصص وAccount ID محفوظين في Cloudflare Secrets.
- Queue delivery at-least-once؛ لا توجد exactly-once transaction بين D1 وTelegram أو مزوّدات AI.

## تشغيل محلي
يتطلب Node.js 22 أو أحدث وWrangler على Linux/macOS/Windows.

```bash
npm install
npm test
cp .dev.vars.example .dev.vars
npx wrangler dev
```

Android/Termux ARM64 لا يدعم حزمة `workerd` المستخدمة بواسطة Wrangler محلياً؛ استخدم Termux للاختبارات والملفات، وانشر من GitHub Actions أو بيئة سطح مكتب مدعومة.

## إعداد الإنتاج
راجع [دليل Telegram](docs/TELEGRAM-SETUP-AR.md) و[المعمارية](docs/ARCHITECTURE.md).
لا تضع مفاتيح API أو Telegram bot tokens في Git. أضفها كـ Cloudflare Worker Secrets فقط.

## مزوّدو النماذج
- أبو أحمد: Gemini (`GEMINI_API_KEY`)
- أبو تحسين: Groq (`GROQ_API_KEY`)
- أبو جانتي: Cloudflare Workers AI (`CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`)
- أبو دياب: Cohere (`COHERE_API_KEY`)

أسماء النماذج الافتراضية مضبوطة في `wrangler.toml`. لا توجد أسرار فعلية في هذا الملف.

## الحالة عند الإصدار 0.3.0
- اختبارات الوحدة والتكامل المحلية: 39 ناجحة وفق تقرير التحقق المؤرخ 2026-12-31.
- Cloudflare Worker وD1 وQueue موصولة في حساب المشروع.
- لا تعتبر Webhooks أو AI credentials أو Telegram group جاهزة قبل إضافتها واختبارها فعلياً.
- لا يوجد ضمان رياضي بصفر هلوسة؛ التعليمات تقلل الاختلاق وتلزم الوكلاء بالتصريح عند عدم المعرفة.

راجع [تقرير التحقق](docs/VERIFICATION-REPORT-AR.md).
