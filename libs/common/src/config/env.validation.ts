import * as Joi from 'joi';
import { stagingGuardProblems } from './staging-guard';

/**
 * Muhit o'zgaruvchilari sxemasi. Dastur ishga tushishida tekshiriladi —
 * majburiy (`required`) qiymat yo'q yoki noto'g'ri bo'lsa, dastur ishga tushmaydi
 * va aniq xato beradi (`abortEarly:false` — barcha xatolar birdan ko'rsatiladi).
 */
export const envValidationSchema = Joi.object({
  // Umumiy
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  // BE-129: test muhiti belgisi. Stub va haqiqiy provayderlar aralashmasligi — pastda, stagingGuardProblems.
  APP_ENV: Joi.string().valid('production', 'staging', '').optional(),
  // Stagingda ruxsat etilgan provayder sandboxlari (host nomlari, vergul bilan); stub uchun kerak emas
  STAGING_SANDBOX_HOSTS: Joi.string().allow('').optional(),
  // BE-73: log shakli va eng past darajasi (AppLogger). Berilmasa: production — json va info, aks holda text va trace.
  LOG_FORMAT: Joi.string()
    .valid('json', 'text')
    .insensitive()
    .empty('')
    .optional(),
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'log', 'debug', 'trace', 'verbose')
    .insensitive()
    .empty('')
    .optional(),
  API_GATEWAY_PORT: Joi.number().port().default(3000),
  CORS_ORIGINS: Joi.string().allow('').optional(),
  // `TRUST_PROXY_HOPS` endi o'qilmaydi: ishonchli proksilar tarmoq bo'yicha
  // aniqlanadi (apps/api-gateway/src/trust-proxy.ts). Eski env faylida qolsa
  // ham xato bermaydi — noma'lum kalitlarga ruxsat bor.

  // Rate limiting — umumiy chegara. Auth kabi nozik endpointlarda controller
  // darajasida @Throttle bilan qattiqroq limit qo'yiladi.
  RATE_LIMIT_WINDOW_MS: Joi.number().integer().min(1000).default(60000),
  RATE_LIMIT_MAX: Joi.number().integer().min(1).default(300),
  // BE-36: bir nechta nusxa (gateway, lead-service) uchun umumiy so'rov chegarasi. Berilmasa — har nusxa o'z
  // xotirasida sanaydi (ishga tushishda bitta nusxa). Redis uzilsa ham so'rovlar to'xtamaydi.
  REDIS_URL: Joi.string()
    .uri({ scheme: ['redis', 'rediss'] })
    .empty('')
    .optional(),

  // Migratsiya konteyner ko'tarilishida avtomat ishlasinmi. Productionda
  // nazoratli rollout uchun `false` qilib, alohida qadamda ishga tushiriladi.
  DB_AUTO_MIGRATE: Joi.boolean().default(true),

  // Birinchi deploy uchun idempotent seed.
  SEED_ADMIN_PHONE: Joi.string()
    .pattern(/^\+998\d{9}$/)
    .optional(),
  SEED_ADMIN_PASSWORD: Joi.string().min(4).optional(),
  SEED_DEFAULT_CATEGORIES: Joi.boolean().default(false),

  // PostgreSQL
  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().port().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),

  // RabbitMQ
  RABBITMQ_URL: Joi.string()
    .uri({ scheme: ['amqp', 'amqps'] })
    .required(),

  // MinIO
  MINIO_ENDPOINT: Joi.string().required(),
  MINIO_PORT: Joi.number().port().default(9000),
  MINIO_USE_SSL: Joi.boolean().default(false),
  MINIO_ACCESS_KEY: Joi.string().required(),
  MINIO_SECRET_KEY: Joi.string().required(),
  MINIO_BUCKET: Joi.string().default('marketplace-media'),
  MINIO_PUBLIC_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  // BE-08: kreativlar sozlamasi (fayl turi va hajm) [taklif]. Tur faqat ma’lum ro‘yxatdan — noma’lum tur jim
  // tushib qolib, ro‘yxat bo‘sh qolmasin.
  CREATIVE_VIDEO_TYPES: Joi.string()
    .pattern(/^\s*video\/(mp4|webm)\s*(,\s*video\/(mp4|webm)\s*)*$/i)
    .default('video/mp4,video/webm'),
  CREATIVE_VIDEO_MAX_MB: Joi.number().integer().min(1).max(2048).default(100),
  CREATIVE_IMAGE_TYPES: Joi.string()
    .pattern(/^\s*image\/(jpeg|png|webp)\s*(,\s*image\/(jpeg|png|webp)\s*)*$/i)
    .default('image/jpeg,image/png,image/webp'),
  CREATIVE_IMAGE_MAX_MB: Joi.number().integer().min(1).max(100).default(10),
  // Yuklash policy sini imzolovchi alohida MinIO kaliti (faqat `creative-uploads/*` ga yozish); bo‘sh — asosiy kalit
  CREATIVE_UPLOAD_ACCESS_KEY: Joi.string().allow('').optional(),
  CREATIVE_UPLOAD_SECRET_KEY: Joi.string().allow('').optional(),

  // Auth (JWT)
  JWT_SECRET: Joi.string().min(16).required(),
  JWT_EXPIRES_IN: Joi.string().default('1h'),
  JWT_REFRESH_SECRET: Joi.string().min(16).required(),
  JWT_REFRESH_EXPIRES_IN: Joi.string().default('7d'),
  // false — login/register/refresh tokenni body'da qaytarmaydi, faqat
  // HttpOnly cookie'da (API_CONTRACT.md §2.2.1). Frontend cookie'ga o'tgach.
  AUTH_TOKENS_IN_BODY: Joi.boolean().default(true),

  // BE-26 (T8): admin va moliya uchun 2FA (TOTP). Yoqilganda sirlar kaliti majburiy — aks holda hamma admin
  // panelga kira olmay qoladi (birinchi kirishda 500).
  ADMIN_2FA: Joi.string().valid('on', 'off').default('off'),
  TWO_FACTOR_SECRET_KEY: Joi.string().min(32).when('ADMIN_2FA', {
    is: 'on',
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),
  // BE-140 (ega qarori 2026-12-23): sotuvchi va optovik SMS kod bilan kiradi va ro‘yxatdan o‘tadi (identity-service).
  // Sukut yoqiq; off (MVP) — parol bilan, hisobni superadmin ochadi (docs/BE-140-PAROL-BILAN-KIRISH.md).
  SMS_LOGIN: Joi.string()
    .valid('on', 'off', 'true', 'false')
    .allow('')
    .optional(),
  // BE-25 5-tur: sotuvchi JShShIR ini shifrlash kaliti (gateway va finance-service). Berilmasa ariza qabul qilinmaydi (503).
  // Bir marta qo‘yiladi: almashtirilsa eski JShShIR lar ochilmaydi.
  SELF_EMPLOYED_SECRET_KEY: Joi.string().min(32).allow('').optional(),
  // BE-26: prod’da Swagger sukut bo‘yicha yopiq; monitor ko‘rsatkichlari tokeni (gateway `health/ops`)
  SWAGGER_ENABLED: Joi.string().valid('on', 'off', 'true', 'false').optional(),
  MONITOR_TOKEN: Joi.string().min(16).optional(),
  // BE-25 13-tur (FE-23 §10): optovik kabinetidan rekvizit o‘zgarishi so‘rovi (gateway). Admin panelida ko‘rib chiqish
  // oynasi chiqquncha o‘chiq (sukut) — `POST /wholesaler/profile/requisites-change` 501.
  WHOLESALER_REQUISITES_CHANGE_ENABLED: Joi.string()
    .valid('on', 'off', 'true', 'false')
    .optional(),
  // BE-90 (OPR-10): faol offerda o‘zbek va rus skripti majburiy (lead-service va catalog-service). Sukut o‘chiq.
  OFFER_SCRIPTS_REQUIRED: Joi.string()
    .valid('on', 'off', 'true', 'false', '')
    .optional(),
  // BE-110 (SAYT-5): takroriy xarid ulushi, % (catalog-service; ega qarori — 3). 0 — o‘chiq (sukut).
  REPEAT_PURCHASE_SHARE_PERCENT: Joi.number().min(0).less(100).optional(),

  // Integratsiya kalitlari shifri (AES)
  INTEGRATION_CREDENTIAL_SECRET: Joi.string().min(16).required(),

  // Elchi Partner API (elchi-integration servisi) — ixtiyoriy (faqat o'sha
  // servisga kerak; boshqa servislar bularsiz ham ishga tushadi).
  ELCHI_PARTNER_API_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .optional(),
  ELCHI_PARTNER_API_KEY: Joi.string().optional(),
  ELCHI_WEBHOOK_SECRET: Joi.string().min(16).optional(),

  // Notification provider adapterlari (ixtiyoriy)
  EMAIL_WEBHOOK_URL: Joi.string().uri().optional(),
  SMS_WEBHOOK_URL: Joi.string().uri().optional(),
  // BE-71 (EQ-03): SMS provayderi — eskiz | webhook | stub. Shakli shu yerda tekshirilmaydi: xato bo‘lsa faqat
  // notification-service ko‘tarilmaydi (`create-sms-provider.ts`), boshqa servislar ishlayveradi.
  // Deploy oldidan — scripts/validate-production-env.sh.
  SMS_PROVIDER: Joi.string().allow('').optional(),
  ESKIZ_API_URL: Joi.string().allow('').optional(),
  ESKIZ_EMAIL: Joi.string().allow('').optional(),
  ESKIZ_PASSWORD: Joi.string().allow('').optional(),
  ESKIZ_FROM: Joi.string().allow('').optional(),
  ESKIZ_CALLBACK_URL: Joi.string().allow('').optional(),
  // api-gateway (webhook yo‘li) va notification-service (callback manzili) da bir xil
  ESKIZ_CALLBACK_SECRET: Joi.string().allow('').optional(),
  // BE-49: mijoz SMS idagi aloqa telefoni (EQ-05, [taklif]); berilmasa matn telefonsiz
  CUSTOMER_SUPPORT_PHONE: Joi.string()
    .pattern(/^\+998\d{9}$/)
    .allow('')
    .optional(),
  // BE-66: chora SMS i (sahifani to'xtatish, bloklash) — ega tasdiqlaguncha o'chiq (sukut)
  FRAUD_MEASURE_SMS: Joi.string()
    .valid('on', 'off', 'true', 'false')
    .allow('')
    .optional(),

  // BE-136: «Qaytganda xabar bering» (SMS kod va xabar) — api-gateway, identity-service va notification-service da bir
  // xil. Sukut o'chiq: MVP da SMS yo'q.
  BACK_IN_STOCK_SMS_ENABLED: Joi.string()
    .valid('on', 'off', 'true', 'false')
    .allow('')
    .optional(),

  // BE-137: mijoz SMS idagi buyurtma holati havolasi (<url>/<token>) va imzo kaliti — lead-service va
  // notification-service da bir xil. Biri bo'sh yoki yaroqsiz (https emas, 32 belgidan qisqa) — servis to'xtamaydi:
  // SMS havolasiz ketadi. Shakli deploydan oldin tekshiriladi (scripts/validate-production-env.sh).
  ORDER_STATUS_URL: Joi.string().allow('').optional(),
  ORDER_STATUS_SECRET: Joi.string().allow('').optional(),

  // BE-109: mijozga reklama SMS i (takroriy xarid kampaniyasi) — lead-service va notification-service da bir xil. Sukut
  // o'chiq: yurist rozilik matnini tasdiqlagach yoqiladi.
  CUSTOMER_MARKETING_SMS_ENABLED: Joi.string()
    .valid('on', 'off', 'true', 'false')
    .allow('')
    .optional(),

  // BE-15: telefoniya provayderi (EQ-02). URL berilmasa qo'ng'iroq tugmasi o'chiq, natija qo'lda (BE-13 dagidek).
  TELEPHONY_API_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  TELEPHONY_API_TOKEN: Joi.string().allow('').optional(),
  // provayder webhooki imzosi (X-Telephony-Signature, HMAC-SHA256)
  // URL bor, kalit yo'q bo'lsa hamma hodisa 401 bo'lib, qo'ng'iroqlar tugamay qolardi
  TELEPHONY_WEBHOOK_SECRET: Joi.string()
    .min(16)
    .when('TELEPHONY_API_URL', {
      is: Joi.string().uri().required(),
      then: Joi.required(),
      otherwise: Joi.optional().allow(''),
    }),
  // TEL-1: mijozga ko'rinadigan mahalliy raqam; berilmasa provayder o'zi tanlaydi
  TELEPHONY_CALLER_ID: Joi.string()
    .pattern(/^\+998\d{9}$/)
    .allow('')
    .optional(),
  // BE-139: telefoniyasiz vaqtincha rejim — bron davomida operatorga mijozning to'liq raqami. Sukut o'chiq;
  // TELEPHONY_API_URL berilgan bo'lsa e'tiborsiz. Faqat lead-service o'qiydi
  OPERATOR_PHONE_REVEAL: Joi.string()
    .valid('on', 'off', 'true', 'false')
    .allow('')
    .optional(),
  // suhbatdan keyin yozuv shuncha daqiqada kelmasa — «yozuvsiz» (TEL-3) [taklif]
  TELEPHONY_RECORDING_GRACE_MINUTES: Joi.number()
    .integer()
    .min(1)
    .max(1440)
    .default(30),
  // BE-52 (T6): nizoli yozuv nusxasini shifrlash kaliti — 32 bayt (base64 yoki 64 hex). Yo'q bo'lsa nusxa olinmaydi
  // (nizo belgisi va muddat baribir ishlaydi). Qiymat faqat .env/secret da; lead-service va api-gateway ga kerak
  CALL_RECORDING_ENCRYPTION_KEY: Joi.string()
    .pattern(/^(?:[0-9a-fA-F]{64}|[A-Za-z0-9+/]{43}=)$/)
    .allow('')
    .optional(),
  // yopiq bucket (ochiq media bucketidan alohida) [taklif]
  CALL_RECORDING_BUCKET: Joi.string()
    .pattern(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
    .allow('')
    .optional(),
  // BE-32: sotuvchi kartasiga to'lov provayderi (EQ-08). URL berilmasa kartaga avtomatik to'lov o'chiq —
  // moliya qo'lda «To'landi» bosadi (BE-23). O'zgaruvchilar finance-service va api-gateway ga kerak.
  // prod’da faqat https (karta tokeni va Bearer kalit ochiq kanalda ketmasin); http — lokal ko'prik uchun
  // BE-129: stagingda ham http — ichki tarmoqdagi stub (haqiqiy provayder u yerda stagingGuardProblems bilan yopiq)
  PAYOUT_API_URL: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.when('APP_ENV', {
      is: 'staging',
      then: Joi.string()
        .uri({ scheme: ['https', 'http'] })
        .allow('')
        .optional(),
      otherwise: Joi.string()
        .uri({ scheme: ['https'] })
        .allow('')
        .optional(),
    }),
    otherwise: Joi.string()
      .uri({ scheme: ['https', 'http'] })
      .allow('')
      .optional(),
  }),
  PAYOUT_API_TOKEN: Joi.string().allow('').optional(),
  // provayder webhooki imzosi (X-Payout-Signature, HMAC-SHA256); URL bor, kalit yo'q bo'lsa karta ulanmasdi va
  // to'lov natijasi kelmasdi
  PAYOUT_WEBHOOK_SECRET: Joi.string()
    .min(16)
    .when('PAYOUT_API_URL', {
      is: Joi.string().uri().required(),
      then: Joi.required(),
      otherwise: Joi.optional().allow(''),
    }),
  // karta tokenini shifrlash kaliti (bazada va navbatda ochiq token yo'q)
  PAYOUT_SECRET_KEY: Joi.string()
    .min(32)
    .when('PAYOUT_API_URL', {
      is: Joi.string().uri().required(),
      then: Joi.required(),
      otherwise: Joi.optional().allow(''),
    }),
  // karta ulangandan keyin provayder sotuvchini qaytaradigan sahifa (kabinet)
  PAYOUT_RETURN_URL: Joi.string()
    .uri({ scheme: ['https', 'http'] })
    .allow('')
    .optional(),
  // BE-55 (SF-03): admin sahifani to'xtatgan yoki qayta ochganda landing (Storefront) keshini yangilash so'rovi
  // (gateway). URL bo'sh — so'rov yuborilmaydi, landing ISR bilan 2×60 s ichida o'zi yangilanadi. prod'da faqat https.
  LANDING_REVALIDATE_URL: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string()
      .uri({ scheme: ['https'] })
      .allow('')
      .optional(),
    otherwise: Joi.string()
      .uri({ scheme: ['https', 'http'] })
      .allow('')
      .optional(),
  }),
  // `x-revalidate-secret` sarlavhasi; URL berilsa majburiy (aks holda landing so'rovni rad etadi)
  LANDING_REVALIDATE_SECRET: Joi.string()
    .min(32)
    .when('LANDING_REVALIDATE_URL', {
      is: Joi.string().uri().required(),
      then: Joi.required(),
      otherwise: Joi.optional().allow(''),
    }),
  // BE-86 (LID-6): shubhali arizada captcha (lead-service). Provayder — EQ-17 dan keyin; yo'q yoki `off` — captcha
  // so'ralmaydi, shubhali ariza tekshiruvga tushadi. `siteverify` da manzil va kalit majburiy, prod'da faqat https.
  CAPTCHA_PROVIDER: Joi.string().valid('off', 'siteverify', '').optional(),
  CAPTCHA_VERIFY_URL: Joi.when('CAPTCHA_PROVIDER', {
    is: 'siteverify',
    then: Joi.when('NODE_ENV', {
      is: 'production',
      then: Joi.string()
        .uri({ scheme: ['https'] })
        .required(),
      otherwise: Joi.string()
        .uri({ scheme: ['https', 'http'] })
        .required(),
    }),
    otherwise: Joi.string().allow('').optional(),
  }),
  CAPTCHA_SECRET_KEY: Joi.string().when('CAPTCHA_PROVIDER', {
    is: 'siteverify',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  // BE-84 (SOT-10): Telegram bot. Shakli shu yerda tekshirilmaydi: qiymat yo‘q yoki noto‘g‘ri bo‘lsa faqat bot o‘chiq
  // qoladi va notification-service logda aytadi (`telegram-api.ts`), hamma servis yiqilmaydi.
  TELEGRAM_BOT_TOKEN: Joi.string().allow('').optional(),
  TELEGRAM_WEBHOOK_URL: Joi.string().allow('').optional(),
  TELEGRAM_WEBHOOK_SECRET: Joi.string().allow('').optional(),
  TELEGRAM_API_URL: Joi.string().allow('').optional(),

  // C4.2 — xaridor posilka yetkazilgandan keyin necha kun ichida qaytarish
  // so'rovi yubora oladi (O'zbekiston qonuni / Uzum: sifatli tovar — 10 kun).
  RETURN_WINDOW_DAYS: Joi.number().integer().min(1).max(365).default(10),
  // BE-95 (BUY-5, EQ-28): shu og‘irlikdan (gramm) og‘ir lid buyurtmasi ikki posilkaga bo‘linadi; bo‘sh — bo‘linmaydi
  ORDER_SPLIT_WEIGHT_GRAMS: Joi.number()
    .integer()
    .min(1)
    .max(1_000_000)
    .empty('')
    .optional(),
}).custom((env: Record<string, unknown>, helpers) => {
  const problems = stagingGuardProblems(env);
  return problems.length
    ? helpers.message({ custom: problems.join('; ') })
    : env;
});
