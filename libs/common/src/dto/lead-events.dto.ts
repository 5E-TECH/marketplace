import { CheckoutDeliveryDestination } from './cart.dto';
import { LeadSource } from './lead.dto';
import { DeliveryDisplayMode } from '../pricing/price-calculator';

// Lid-sotuv RabbitMQ hodisalari (BE-25 TC4: maydonlar, yuboruvchi va qabul qiluvchi).
// Qoidalar (T02:122): hodisa o‘z tranzaksiyasidagi outbox orqali yuboriladi; qabul qiluvchi
// `eventId` bo‘yicha takrorni tashlab yuboradi. RMQ nuqtadan-nuqtaga: har qabul qiluvchiga alohida emit.
// Buyurtma tomonidagi hodisalar (order.status.changed) — checkout shartnomasi, Dilshod (BE-18).

export const LEAD_EVENTS = {
  /** lead-service → checkout-service. Buyurtma liddan yaratiladi (BE-13 → BE-18). */
  CONFIRMED: 'lead.confirmed',
  /** checkout-service → lead-service. Tovar band qilinmadi; lid yo‘qolmaydi (BE-18 → BE-13). */
  ORDER_CREATE_FAILED: 'order.create-failed',
  /** lead-service → notification-service: rejalashtirilgan qo‘ng‘iroqqa 5 daqiqa qoldi — operatorga panel xabari (8-qoida, BE-66). */
  CALLBACK_REMINDER: 'lead.callback.reminder',
  /** lead-service → finance-service: sotuvchi haqi tekshiruvgacha ushlab turiladi (BE-35, TZ 7). */
  FRAUD_FEE_HOLD: 'fraud.fee.hold',
  /** lead-service → finance-service: ushlab turilgan haq qo‘yib yuboriladi (BE-35). */
  FRAUD_FEE_RELEASE: 'fraud.fee.release',
  /** lead-service → finance-service: sotuvchi bloklandi — ushlab turilgan haq bekor qilinadi (TZ 7, 3-qadam). */
  FRAUD_FEE_CANCEL: 'fraud.fee.cancel',
  /** lead-service → notification-service: sotuvchiga chora (ogohlantirish, sahifa to‘xtatildi, bloklandi) — kabinet xabari (BE-66). */
  FRAUD_MEASURE: 'fraud.measure.applied',
  /** lead-service → notification-service: ushlangan haq muddati (`fee_hold_max_days`) o‘tdi — adminga eslatma (BE-65). */
  FRAUD_FEE_OVERDUE: 'fraud.fee.overdue',
  /** lead-service → notification-service: saytdan buyurtmani SMS havola bilan tasdiqlash (BE-34). */
  SITE_CONFIRM_SMS: 'lead.site.confirm-sms',
  /** lead-service → checkout-service: ochiq buyurtmasi bor raqamdan yangi ariza — «Mijoz qayta so‘ragan» (BE-96). */
  ORDER_REASKED: 'lead.order.reasked',
  /** lead-service → notification-service: ikkinchi muvaffaqiyatsiz urinish — mijozga bir martalik SMS (13-qoida, BE-49). */
  NO_ANSWER_SMS: 'lead.no-answer.sms',
  /** lead-service → notification-service: hafta tugadi, baho kvotasi bajarilmagan operatorlar (TEL-12, BE-89). */
  CALL_REVIEW_QUOTA_SHORTFALL: 'lead.call-review.quota-shortfall',
} as const;

/** BE-34: lidni kim tasdiqladi — operator qo‘ng‘iroqda yoki mijoz SMS havola orqali (faqat asosiy sayt lidi). */
export enum LeadConfirmedVia {
  OPERATOR = 'OPERATOR',
  SMS = 'SMS',
}

/** BE-34: saytdan ko‘p tovarli lidning bitta qatori; narx — saytdagi (tasdiqlangan) narx, bir dona, so‘m. BE-45 — upsell qatori. */
export interface LeadOrderItemEvent {
  productId: string;
  quantity: number;
  salePrice: number;
  /**
   * BE-45: operator qo‘shgan qo‘shimcha tovar (upsell). Narx — tasdiqlangan narx (ustamasiz); sotuvchi haqi
   * platformada qoladi [taklif, EQ-14]. Sayt bo‘lmagan lidda faqat shunday qatorlar qo‘shilishi mumkin.
   */
  upsell?: boolean;
}

/** lead.site.confirm-sms — mijozga SMS: summa, tovarlar, manzil va bir martalik tasdiq havolasi (BE-34). */
export interface SiteConfirmSmsEvent {
  eventId: string;
  leadId: string;
  /** +998XXXXXXXXX */
  phone: string;
  /** Tayyor matn (lead-service yozadi: summa, tovarlar, manzil, havola). */
  text: string;
  /** ISO 8601 — havola shu vaqtgacha amal qiladi. */
  expiresAt: string;
}

/**
 * lead.no-answer.sms — 13-qoida (BE-49): operator mijozga ikki marta bog‘lana olmadi. Matn va yuborish oynasi
 * (09:00–21:00) — notification-service da; bir lidga bitta SMS (`leadId` — idempotent kalit).
 */
export interface LeadNoAnswerSmsEvent {
  eventId: string;
  leadId: string;
  /** +998XXXXXXXXX */
  phone: string;
  /** ISO 8601 — ikkinchi muvaffaqiyatsiz urinish vaqti. */
  at: string;
}

/** fraud.fee.* — lid bo‘yicha (moliya jurnalida `lead_id` bor). CANCEL da `leadIds` — sotuvchining ushlangan hamma lidi. */
export interface FraudFeeEvent {
  eventId: string;
  incidentId: string | null;
  affiliateId: string;
  leadIds: string[];
  reason: string;
  at: string;
}

/**
 * fraud.measure.applied — sotuvchiga xabar uchun (6.12; matn notification-service da, BE-66). `action` — WARN,
 * STOP_STREAM yoki BLOCK_AFFILIATE (`FraudActionType`).
 */
export interface FraudMeasureEvent {
  eventId: string;
  incidentId: string | null;
  affiliateId: string;
  streamId: string | null;
  /** BE-66: sahifa kodi (xabar matnida); eski hodisalarda yo‘q — matn kodsiz. */
  streamCode?: string | null;
  action: string;
  reason: string;
  at: string;
}

/** BE-65: muddati o‘tgan bitta ushlangan haq (lid bo‘yicha). Mijoz ma’lumoti yo‘q. */
export interface FraudFeeOverdueHold {
  leadId: string;
  affiliateId: string;
  incidentId: string | null;
  /** ISO 8601 — haq ushlangan vaqt. */
  heldAt: string;
  /** Ushlanganiga to‘liq kun. */
  days: number;
}

/**
 * fraud.fee.overdue — ushlangan haq `fee_hold_max_days` dan oshdi (BE-65, EQ-17 [taklif]). `mode`:
 * - `REMIND` — sozlama `fee_hold_auto_release = 0` (sukut): adminga eslatma, qarorni admin qiladi;
 * - `RELEASED` — `fee_hold_auto_release = 1`: haq avtomatik qo‘yib yuborildi (`fraud.fee.release` alohida ketgan).
 * Har ushlash bir marta (`lead.fraud_hold_overdue`); bir tekshiruvdagi hammasi bitta hodisada (≤ 100 ta).
 */
export interface FraudFeeOverdueEvent {
  eventId: string;
  mode: 'REMIND' | 'RELEASED';
  maxDays: number;
  holds: FraudFeeOverdueHold[];
  at: string;
}

/** lead.callback.reminder — operatorga panel xabari: rejalashtirilgan qayta qo‘ng‘iroqqa 5 daqiqa qoldi (8-qoida, BE-66). */
export interface CallbackReminderEvent {
  eventId: string;
  leadId: string;
  /** Qayta qo‘ng‘iroq egasi (operator). */
  operatorId: string;
  /** ISO 8601 — rejalashtirilgan qo‘ng‘iroq vaqti. */
  callbackAt: string;
}

/** lead.confirmed — operator manzil tasdiqlagan liddan buyurtma yaratish uchun hamma ma’lumot. */
export interface LeadConfirmedEvent {
  eventId: string;
  leadId: string;
  source: LeadSource;
  streamId: string | null;
  affiliateId: string | null;
  productId: string;
  quantity: number;
  /** Mijozga aytilgan tovar narxi, so‘m (sahifadagi narx). */
  salePrice: number;
  customerName: string;
  /** +998XXXXXXXXX */
  customerPhone: string;
  /** SOATO (EQ-06). Elchi ID ga moslash — BE-20. */
  regionSoato: string;
  districtSoato: string;
  /** Buyurtmada `delivery_address` bo‘ladi (faqat ko‘cha/uy, telefonsiz). */
  addressLine: string;
  whereDeliver: CheckoutDeliveryDestination;
  /** «Tasdiqlandi» ni yozgan operator; mijoz SMS havola bilan tasdiqlasa — null (BE-34). */
  confirmedBy: string | null;
  /** BE-34: yo‘q bo‘lsa — OPERATOR. */
  confirmedVia?: LeadConfirmedVia;
  /**
   * BE-34: saytdan ko‘p tovarli lid — hamma qatorlar; birinchisi `productId`/`quantity`/`salePrice` bilan bir xil.
   * BE-45: operator qo‘shimcha tovar qo‘shgan lid (har qanday manba) — birinchisi lid tovari, qolganlari `upsell`.
   * Yo‘q bo‘lsa — bitta tovar (eski shakl).
   */
  items?: LeadOrderItemEvent[];
  /** Manzilni tasdiqlagan operator (BE-38); odatda shu operator. */
  addressConfirmedBy: string | null;
  /** ISO 8601 */
  confirmedAt: string;
  /**
   * BE-102: yetkazish rejimi sinovidagi lid — sahifa rejimi; buyurtma narx nusxasi (lid tovari) shu rejimda
   * (NRX-10). Yo‘q — mahsulotning sukut rejimi.
   */
  deliveryMode?: DeliveryDisplayMode;
}

export enum OrderCreateFailedReason {
  /** Tovar band qilinmadi: qoldiq yo‘q yoki oxirgi dona boshqa buyurtmaga ketdi (TC9). */
  OUT_OF_STOCK = 'OUT_OF_STOCK',
  /** Offer sotuvdan olingan yoki narxi tasdiqlanmagan (BE-18) [taklif]. */
  OFFER_UNAVAILABLE = 'OFFER_UNAVAILABLE',
  /** Sahifa narxi tasdiqlangan narxdan past — lid kelgandan keyin narx oshgan (BE-18) [taklif]. */
  PRICE_CHANGED = 'PRICE_CHANGED',
  /** Hodisa ma’lumoti to‘liq emas yoki noto‘g‘ri (BE-18) [taklif]. */
  INVALID_ORDER = 'INVALID_ORDER',
}

/** order.create-failed — lid «qoldiq yo‘q» belgisi bilan navbatga qaytadi (BE-13 TC8). */
export interface OrderCreateFailedEvent {
  eventId: string;
  leadId: string;
  reason: OrderCreateFailedReason;
  /** ISO 8601 */
  at: string;
}
