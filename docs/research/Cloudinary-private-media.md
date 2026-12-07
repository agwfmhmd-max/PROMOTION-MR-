# Cloudinary: رفع الوسائط الخاصة وعرضها

تمت مراجعة توثيق Cloudinary الرسمي في 6 ديسمبر 2026 أثناء تنفيذ نقل الأصول.

- تتيح Cloudinary رفع الأصول بنوع `authenticated`، ولا تُسلّم هذه الأصول عبر روابط عرض غير موقعة. يجب أن تُنشأ توقيعات روابط التسليم في الخادم، ولا يجوز كشف `api_secret` في المتصفح.
- توثيق Cloudinary يذكر أن الوصول عبر الرموز القصيرة/الكوكيز ميزة Advanced plan أو أعلى وتتطلب تفعيلًا ومفتاح تشفير منفصلًا؛ لذلك لا يعتمد التنفيذ عليها. تُستخدم API وسيطة خادمية للتحقق من صلاحية المستخدم ثم بث الملف دون تخزين وسيط.
- ملفات العلامات/الشعارات وصور الشهادات التي كانت عامة أصلًا يمكن أن تظل أصولًا عامة؛ لا يُطبّق هذا على إثباتات الدفع أو الذكريات أو الفواتير أو صور الطلبة.
- توثيق الرفع يذكر تنزيل الملفات الخاصة/المحمية عبر `private_download_url`؛ يستخدم الخادم رابط تنزيل موقّعًا قصير الصلاحية ثم يعيد المحتوى للعميل بعد فحص صلاحية السجل، مع `Cache-Control: no-store`.

## المصادر الرسمية

- [Cloudinary media access control](https://cloudinary.com/documentation/control_access_to_media): أنواع الحماية وإتاحة token/cookie-based access وخطة Advanced أو أعلى.
- [Cloudinary delivery URL signatures](https://cloudinary.com/documentation/delivery_url_signatures): توقيع روابط الأصول authenticated ووجوب إنشاء التوقيع في الخادم وعدم كشف `api_secret`.
- [Cloudinary Upload API reference](https://cloudinary.com/documentation/image_upload_api_reference): واجهات الرفع والتنزيل وإدارة الأصول، ويتضمن إشارة إلى `private_download_url` للملفات الخاصة أو authenticated.
