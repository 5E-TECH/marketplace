// libs/common — barcha servislar uchun umumiy kod (barrel export).

// Config
export * from './config/config.module';
export * from './config/env.validation';
export * from './config/staging-guard'; // BE-129

// Enums & konstantalar
export * from './enums';
export * from './constants/error-codes';

// Interfeyslar
export * from './interfaces/api-response.interface';
export * from './interfaces/elchi-shipment.interface';

// Database
export * from './database/base.entity';
export * from './database/numeric.transformer';
export * from './database/money.transformer';
export * from './database/returning-rows';
export * from './database/typeorm.util';

// DTO
export * from './dto/auth.dto';
export * from './dto/affiliate-auth.dto';
export * from './dto/two-factor.dto';
export * from './dto/seller.dto';
export * from './dto/category.dto';
export * from './dto/banner.dto';
export * from './dto/product.dto';
export * from './dto/storefront.dto';
export * from './dto/cart.dto';
export * from './dto/order-events.dto';
export * from './dto/lead-order.dto';
export * from './dto/fulfillment.dto';
export * from './dto/product-variant.dto';
export * from './dto/file.dto';
export * from './dto/creative.dto';
export * from './dto/inventory.dto';
export * from './dto/notification.dto';
export * from './dto/admin-shop.dto';
export * from './dto/platform-metrics.dto';
export * from './dto/metrics-gates.dto'; // BE-123
export * from './dto/admin-user.dto';
export * from './dto/admin-order.dto';
export * from './dto/admin-notification.dto';
export * from './dto/admin-audit.dto';
export * from './dto/admin-team.dto';
export * from './dto/admin-settings.dto';
export * from './dto/payment.dto';
export * from './dto/support.dto';
export * from './dto/elchi-webhook.dto';
export * from './dto/cod-daily-check.dto';
export * from './dto/balance-check.dto';
export * from './dto/elchi-webhook.normalize';
export * from './dto/geo.dto';
export * from './dto/order-tracking.dto';
export * from './dto/return-request.dto';
export * from './dto/admin-operations.dto';
export * from './dto/lead.dto';
export * from './dto/lead-captcha-fields'; // BE-86
export * from './dto/lead-affiliate.dto';
export * from './dto/tiktok-events.dto'; // BE-111
export * from './dto/lead-operator.dto';
export * from './dto/lead-phone-reveal.dto'; // BE-139
export * from './dto/lead-upsell.dto';
export * from './dto/lead-events.dto';
export * from './dto/lead-fraud.dto';
export * from './dto/affiliate-measures.dto';
// BE-55: admin sotuvchilar, sahifalarni to‘xtatish, operatorlar jamoasi
export * from './dto/admin-stream.dto';
export * from './dto/admin-seller.dto';
export * from './dto/admin-seller-card.dto';
export * from './dto/admin-seller-rpc.dto';
export * from './dto/operator-team.dto';
export * from './dto/lead-admin.dto';
export * from './dto/lead-attempt-call.dto';
export * from './dto/lead-telephony.dto';
export * from './dto/phone-number.dto'; // BE-93
export * from './dto/call-recording-retention.dto'; // BE-52
export * from './dto/call-review.dto'; // BE-89
export * from './dto/affiliate-income.dto';
export * from './dto/repeat-purchase.dto'; // BE-110
export * from './dto/withdrawal.dto';
export * from './dto/payout-card.dto';
// BE-25 / FE-07: sotuvchi balans harakatlari va kvitansiya (finance)
export * from './dto/balance-movement.dto';
export * from './dto/self-employed.dto';
export * from './dto/finance-settings.dto';
export * from './dto/ops.dto';
export * from './dto/wholesaler-settlement.dto';
export * from './dto/settlement-response.dto';
// BE-25 (FE-25): optoviklar «Diqqat talab qiladi» va aktlar ro‘yxati
export * from './dto/wholesaler-attention.dto';
export * from './dto/finance-reconciliation.dto';
// BE-62: moliya hisoblari va Elchi hisobi
export * from './dto/finance-accounts.dto';
// BE-63: 1% soliq reestri va daromad ma’lumotnomasi
export * from './dto/tax-withholding.dto';
export * from './dto/turnover-tax.dto'; // BE-104
export * from './dto/legal-documents.dto'; // BE-125: Elchi oylik akti, komissioner hisoboti, ESF ma’lumoti
// BE-25 14-tur (FE-19): posilka tavsifi — birinchi tovar « +N» (checkout va finance bir qoida)
export * from './dto/product-label';
export * from './dto/elchi-check.dto';
// BE-142: yuborishlar jurnali
export * from './dto/integration-deliveries.dto';
// BE-142: pul izi va posilka navbati
export * from './dto/order-trail.dto';
export * from './dto/parcel-queue.dto';
export * from './dto/user-names.dto';
// BE-25 (FE-15 §5–§7, §9): admin — xodim sessiyalari, kirishlar tarixi, parolni tiklash
export * from './dto/admin-user-security.dto';

// So'rov konteksti / kuzatuv
export * from './context/request-context';
export * from './middleware/request-id.middleware';
export * from './interceptors/http-logger.interceptor';
export * from './logging/app-logger'; // BE-73
export * from './logging/redact'; // BE-73

// Javob qobig'i / xato
export * from './interceptors/transform.interceptor';
export * from './filters/all-exceptions.filter';
export * from './filters/rpc-http-exception.filter';
export * from './exceptions/business.exception';

// Auth: dekoratorlar, guard'lar, modul
export * from './decorators/public.decorator';
export * from './decorators/roles.decorator';
export * from './decorators/current-user.decorator';
export * from './guards/jwt-auth.guard';
export * from './guards/roles.guard';
export * from './guards/self.guard';
export * from './auth/common-auth.module';
export * from './auth/auth-cookies';

// Xavfsizlik yordamchilari
export * from './security/hmac.util';
export * from './security/crypto.util';
export * from './security/pinfl.util';
export * from './security/payout-token.util';
export * from './security/totp.util';
export * from './security/ssrf.util';
export * from './security/redact-url';
export * from './security/recording-cipher'; // BE-52
export * from './files/recording-store'; // BE-52

// Messaging
export * from './messaging/reliable-rmq.server';
export * from './messaging/rmq.util';
export * from './messaging/request-id.serializer'; // BE-73
export * from './messaging/rpc.util';
export * from './identity/user-names.client';
export * from './identity/person-name';
export * from './identity/mask-phone';
export * from './health/service-health.module';

// Idempotency / Outbox / Activity-log
export * from './idempotency/idempotency-record.entity';
export * from './idempotency/idempotency.service';
export * from './outbox/outbox-event.entity';
export * from './outbox/outbox-request-id'; // BE-73
export * from './outbox/outbox.service';
export * from './outbox/outbox-sql';
export * from './outbox/processed-event';
export * from './scheduling/leader-lock';
export * from './scheduling/sms-quiet-hours'; // BE-87, BE-109
export * from './activity-log/activity-log.entity';
export * from './activity-log/activity-log.service';
// BE-39: S1 va S3 sinovi hisoboti
export * from './dto/lead-report.dto';
export * from './dto/delivery-test.dto'; // BE-102

// BE-04: migratsiya CLI va servis bazasi ta’rifi
export * from './database/migrate-cli';
// BE-25 13-tur (FE-23 §10): optovik rekvizit/bank so‘rovi va kirish raqamini almashtirish
export * from './dto/wholesaler-change-request.dto';
// BE-07: optovik (admin kiritadi)
export * from './dto/wholesaler.dto';
export * from './dto/wholesaler-cabinet.dto';
export * from './dto/warehouse-inbound.dto';
// BE-25 (FE-18 §3–§4): Elchi’dan qabul akti, saralanganlar, brak aktlari va rasmlari
export * from './dto/warehouse-return-receipt.dto';
export * from './dto/warehouse-graded-returns.dto';
// BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz (admin DTO lari — postavka holati bilan, alohida faylda)
export * from './dto/inbound-dispute.dto';
export * from './dto/admin-inbound-dispute.dto';
export * from './files/document-signature';
// CSV katagi (formula in’yeksiyasidan himoya) — eksportlar bir qoida bilan
export * from './files/csv';
// BE-25 (FE-23 §8, §9): optovik qoldiq sahifasi — partiyalar, brak, brak akti
export * from './dto/wholesaler-stock.dto';
// BE-25 (FE-23 §9): partiyani qaytarib olish so‘rovi
export * from './dto/lot-return-request.dto';
// BE-57 (OMB-6): brak va qaytarib olinadigan partiyani optovikka OT-akt bilan topshirish
export * from './dto/wholesaler-return.dto';
// BE-57 (R12): erkin matnni saqlash va PDF uchun tozalash
export * from './text/plain-text';
// BE-25 (FE-23 §7): optovik mahsulot kartasi — sotuv (davr)
export * from './dto/wholesaler-sales.dto';
// BE-99 (OPT-5): optovik sotuv tahlili — viloyatlar, rad sabablari, haftalik dinamika
export * from './dto/wholesaler-analytics.dto';
// BE-79: hisobot eksportlari — rahbariyat paneli, audit, operatorlar KPI, optovik sotuvi
export * from './dto/report-export.dto';
// BE-25 (FE-23 §7): optovik mahsulot kartasi — qaytganlar
export * from './dto/wholesaler-product-returns.dto';
export * from './dto/wholesaler-money.dto'; // BE-133
export * from './dto/wholesaler-orders.dto';
// BE-09: narx kalkulyatori (sof hisob)
export * from './pricing';
export * from './dto/pricing.dto';
// BE-100: bazaviy narxni o‘zgartirish so‘rovi (OPT-6)
export * from './dto/base-price-change.dto';
// BE-98: 90 kun sotilmagan tovar — optovikka haftalik ro‘yxat (OMB-8)
export * from './dto/stale-lots.dto';
export * from './dto/storage-fee.dto'; // BE-118
export * from './dto/early-payment.dto'; // BE-120
export * from './dto/order-sms.dto';
export * from './dto/sms-delivery.dto'; // BE-71
export * from './dto/return-photo.dto';
// PDF: Unicode shrift (kirill, ʻ/ʼ) — hamma PDF generatorlar
export * from './pdf/pdf-fonts';
// BE-36: bir nechta nusxa uchun umumiy so‘rov chegarasi (Redis)
export * from './rate-limit';
// BE-64: taqiqlangan tovarlar, tekshiruv ro‘yxati (catalog) va qora ro‘yxatni boshqarish (lead)
export * from './dto/moderation-rules.dto';
// BE-25 (FE-45 §1–§2): taqiqlangan tovarlar va reklama qoidalari — frontend shakli
export * from './dto/moderation-lists.dto';
export * from './dto/lead-blacklist.dto';
export * from './dto/marketing-consent-fields'; // BE-108
export * from './dto/marketing-consent.dto'; // BE-108
// BE-48: lid qoidalari va qo‘ng‘iroq vaqti sozlamalari (lead)
export * from './dto/lead-rule-settings.dto';
// BE-82: lid taqsimlash rejimlari (16-qoida) — sahifa ↔ operator
export * from './dto/lead-distribution.dto';
export * from './dto/fraud-settings.dto'; // BE-65
export * from './dto/operator-bonus.dto'; // BE-51
// BE-67: mijoz shikoyatlari (lead)
export * from './dto/complaint.dto';
// BE-96: muammoli buyurtmalar — nazoratchiga kunlik ro‘yxat (checkout)
export * from './dto/problem-orders.dto';
// BE-101: Elchi quvvat prognozi — viloyatlar bo‘yicha kunlik posilka soni (checkout)
export * from './dto/elchi-forecast.dto';
// BE-59: ombor SKU va yacheykalari — skan, ko‘chirish, yorliq (OMB-2)
export * from './dto/warehouse-sku.dto';
// BE-78 (DZ-11): operatorga masofadan ishlash ruxsati
export * from './dto/operator-remote-access.dto';
export * from './dto/academy.dto'; // BE-85 (SOT-11): sotuvchilar akademiyasi
// BE-88 (OPR-9): operator smena jadvali va ish vaqti hisobi (lead)
export * from './dto/operator-shift.dto';
export * from './dto/pii-retention.dto'; // BE-127: shaxsiy ma’lumotni saqlash muddati
export * from './security/pii-mask'; // BE-127
// BE-107 (SAYT-3): mijoz kabineti — telefon va SMS kod bilan kirish, buyurtmalar tarixi
export * from './dto/customer-cabinet.dto';
export * from './security/customer-token.util';
// BE-84 (SOT-10): Telegram bot — ulash, xabar turlari
export * from './dto/telegram-bot.dto';
// BE-136 (SAYT-1, SAYT-2): sayt to‘plamlari va «Qaytganda xabar bering» obunasi
export * from './dto/collection.dto';
export * from './dto/back-in-stock.dto';
export * from './config/back-in-stock';
// BE-137 (SF-18, SF-19): tokenli buyurtma holati va saytdan shikoyat
export * from './dto/order-status.dto';
export * from './dto/site-complaint.dto';
export * from './security/order-status-token.util';
// BE-109
export * from './config/env-flag';
export * from './config/customer-marketing';
export * from './dto/repeat-campaign.dto';
export * from './dto/customer-marketing.dto';
// BE-140: SMS o‘chiq rejim — hisobni superadmin ochadi, parol bilan kirish
export * from './dto/user-account.dto';
// BE-80: YaTT operator — o‘zi ro‘yxatdan o‘tadi, admin tasdiqlaydi
export * from './dto/operator-application.dto';
// BE-81: YaTT operator haqi — hisob va pul yechish
export * from './dto/operator-fee.dto';
