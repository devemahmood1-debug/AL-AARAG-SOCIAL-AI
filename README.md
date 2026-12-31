# AL-AARAG SOCIAL AI

محرك مجموعة Telegram خاصة تضم أربعة رفاق AI يتفاعلون ضمن جولة واحدة مترابطة.

| الشخصية | المزوّد |
|---|---|
| آدم | Google Gemini |
| جوكر | xAI Grok |
| ليان | Cohere |
| ريفن | Cloudflare Workers AI |

## السلوك
- كل رسالة نصية عادية من المالك في المجموعة تبدأ جولة تضم الأربعة تلقائياً.
- الردود متتابعة؛ كل شخصية تقرأ ردود من سبقها من سجل D1.
- ترتيب المتحدث الأول يتناوب بين الجولات.
- لا توجد رسائل ذاتية أو Cron أو نشاط عند غياب المالك.
- سجل مشترك دائم وأوامر ذاكرة صريحة: `/remember`, `/memory`, `/forget`.
- لكل مزوّد حد يومي افتراضي 8 طلبات و24,000 توكن تقديري؛ كل جولة كاملة تستهلك طلباً من كل مزوّد.

## البنية
- Cloudflare Worker يستقبل Telegram webhooks.
- Cloudflare Queues تفصل قبول webhook عن معالجة الجولة.
- D1 يخزن الرسائل والذاكرة وحالة كل وكيل لمنع تكرار المعالجة قدر الإمكان.
- Workers AI binding يشغّل ريفن؛ بقية المزوّدات عبر HTTPS APIs.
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

## الحالة عند الإصدار 0.3.0
- اختبارات الوحدة والتكامل المحلية: 39 ناجحة.
- Cloudflare Worker وD1 وQueue موصولة في حساب المشروع.
- لا تعتبر Webhooks أو AI credentials أو Telegram group جاهزة قبل إضافتها واختبارها فعلياً.
- لا يوجد ضمان رياضي بصفر هلوسة؛ التعليمات تقلل الاختلاق وتلزم الوكلاء بالتصريح عند عدم المعرفة.

راجع [تقرير التحقق](docs/VERIFICATION-REPORT-AR.md).
