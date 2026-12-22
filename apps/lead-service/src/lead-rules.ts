import {
  LEAD_DEVICE_ID_PATTERN,
  LeadOrderStatus,
  LeadReviewReason,
  LeadStatus,
} from '@app/common';

/**
 * Lid qabul qilish qoidalari (BE-12). Har raqamning manbasi yonida. TZ 5-bo‘lim: «Raqamlar admin panelda
 * o‘zgartiriladi» — BE-48: `contactWindowDays` superadmin sozlamasidan (`contact_window_days`), bu yerda sukut.
 * 9 va 10-qoidalar «Taklif — tasdiqlash kerak» (EQ-04): javob kelsa faqat `duplicateDecision` o‘zgaradi.
 */
export const LEAD_RULES = {
  /** 9-qoida: bir raqam va bir mahsulot, 30 kun ichida — yangi lid ochilmaydi. */
  duplicateWindowDays: 30,
  /** 10-qoida: «Rad etildi» — 3 kundan keyingi yangi ariza yangi lid ochadi; 3 kun ichida faqat admin ochadi. */
  rejectedReopenDays: 3,
  /** 2-qoida: «Aloqa bo‘lmadi» — 6 urinish yoki 3 kun. */
  contactWindowDays: 3,
  /** BE-12 kartasi: bir IP dan 10 daqiqada 5 tadan ortiq → tekshiruvga. */
  ipWindowMinutes: 10,
  ipMaxLeads: 5,
  /** BE-53 (LID-5): bir qurilmadan ham — EQ-17 javobigacha IP qoidasi bilan bir xil [taklif]. */
  deviceWindowMinutes: 10,
  deviceMaxLeads: 5,
  /** 7-bo‘lim «Ketma-ket rad etuvchi mijoz»: bir raqam 2 marta rad etgan → qora ro‘yxat. */
  blacklistRejections: 2,
  /**
   * BE-50 (9-qoida, EQ-04 [taklif]): buyurtmasi yakunlangan tasdiqlangan liddan keyingi ariza — yangi lid. Sozlama
   * `finished_order_new_lead` (BE-48 lid qoidalari) — 0 bo‘lsa eski tartib (avvalgi lidga qo‘shiladi).
   */
  finishedOrderNewLead: true,
  /**
   * BE-49 (13-qoida, ega qarori 2026-12-22): ikkinchi muvaffaqiyatsiz urinishdan keyin mijozga bir martalik SMS.
   * Sozlama `no_answer_sms` (BE-48 lid qoidalari) — sukutda o‘chiq, ega yoqmaguncha SMS ketmaydi.
   */
  noAnswerSms: false,
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * BE-50: yakunlangan buyurtma holatlari va ularning nomi (checkout «Buyurtmalar» ekranidagi bilan bir xil).
 * - Yetkazildi va keyingi holatlar (mijoz posilkani oldi): `DELIVERED`, `REMITTED`, `RETURN_REQUESTED`, `SETTLED`;
 * - mijoz posilkani olmadi va qaytish: `REFUSED`, `RETURNING`, `RETURNED_GRADED`;
 * - bekor qilindi: `CANCELLED`.
 * Qolganlari — ochiq (`CONFIRMED`, `PICKING`, `PACKED`, `HANDED_TO_ELCHI`, `IN_TRANSIT`): BE-96 «Mijoz qayta so‘ragan»
 * (`PROBLEM_ORDER_RULES.signalOpen`) bilan aynan to‘ldiruvchi — har ariza yo yangi lid (operator), yo nazoratchi
 * signali bilan qoladi.
 */
export const FINISHED_ORDER_LABELS: Readonly<
  Partial<Record<LeadOrderStatus, string>>
> = Object.freeze({
  [LeadOrderStatus.DELIVERED]: 'Yetkazildi',
  [LeadOrderStatus.REMITTED]: 'Pul o‘tkazildi',
  [LeadOrderStatus.RETURN_REQUESTED]: 'Qaytarish so‘raldi',
  [LeadOrderStatus.SETTLED]: 'Yopildi',
  [LeadOrderStatus.REFUSED]: 'Rad etildi',
  [LeadOrderStatus.RETURNING]: 'Qaytmoqda',
  [LeadOrderStatus.RETURNED_GRADED]: 'Qaytib keldi',
  [LeadOrderStatus.CANCELLED]: 'Bekor qilindi',
});

export const FINISHED_ORDER_STATUSES = Object.freeze(
  Object.keys(FINISHED_ORDER_LABELS) as LeadOrderStatus[],
);

/** Buyurtma yakunlanganmi; holati hali kelmagan (null) — yangi buyurtma, ochiq (BE-96 bilan bir xil). */
export const isOrderFinished = (
  status: LeadOrderStatus | null | undefined,
): status is LeadOrderStatus =>
  !!status && FINISHED_ORDER_STATUSES.includes(status);

/** BE-50: yangi lid ochilishiga sabab bo‘lgan avvalgi lid va uning yakunlangan buyurtmasi (lid tarixidagi havola). */
export interface FinishedOrderLink {
  leadId: string;
  orderId: string | null;
  orderStatus: LeadOrderStatus;
}

export type DuplicateDecision =
  /** `afterOrder` — BE-50: avvalgi lid buyurtmasi yakunlangani uchun yangi lid (lid tarixida havola). */
  | { kind: 'NEW'; afterOrder?: FinishedOrderLink }
  /** Yangi ariza avvalgisiga qo‘shiladi (MERGED qator), lid birinchi sotuvchida qoladi. */
  | { kind: 'MERGE'; rootId: string }
  /** Avvalgi lid qayta ochiladi va yangi ariza unga qo‘shiladi (10-qoida). */
  | { kind: 'REOPEN_AND_MERGE'; rootId: string };

/** `duplicateDecision` uchun avvalgi lid: holati, rad vaqti (10-qoida) va buyurtmasi (BE-50). */
export interface PreviousLeadState {
  id: string;
  status: LeadStatus;
  rejectedAt: Date | null;
  orderId?: string | null;
  orderStatus?: LeadOrderStatus | null;
}

/**
 * `previous` — shu raqam va mahsulotdagi 30 kun ichidagi eng so‘nggi asosiy lid (birlashtirilmagan).
 * - yo‘q → yangi lid;
 * - «Rad etildi»: 3 kun ichida — qo‘shiladi (qayta ochishni faqat admin qiladi), keyin — yangi lid yangi sotuvchiga (9, 10-qoidalar);
 * - «Aloqa bo‘lmadi» → avtomatik qayta ochiladi (10-qoida);
 * - «Yaroqsiz» → qayta ochiladi [taklif: qoidalarda yo‘q; ariza yo‘qolmasligi uchun, EQ-04 da so‘raladi];
 * - «Tasdiqlangan», buyurtmasi yakunlangan (yetkazildi, rad etildi, bekor qilindi) → yangi lid yangi sotuvchiga
 *   (BE-50, EQ-04 [taklif]; `finishedOrderNewLead` o‘chiq bo‘lsa — qo‘shiladi);
 * - qolgan holatlar (yangi, bron, qayta qo‘ng‘iroq, buyurtmasi ochiq tasdiqlangan) → qo‘shiladi (9-qoida).
 */
export function duplicateDecision(
  previous: PreviousLeadState | null,
  now: Date,
  options: { finishedOrderNewLead: boolean } = {
    finishedOrderNewLead: LEAD_RULES.finishedOrderNewLead,
  },
): DuplicateDecision {
  if (!previous) return { kind: 'NEW' };
  switch (previous.status) {
    case LeadStatus.REJECTED: {
      const at = previous.rejectedAt?.getTime() ?? 0;
      return now.getTime() - at < LEAD_RULES.rejectedReopenDays * DAY_MS
        ? { kind: 'MERGE', rootId: previous.id }
        : { kind: 'NEW' };
    }
    case LeadStatus.NO_CONTACT:
    case LeadStatus.INVALID:
      return { kind: 'REOPEN_AND_MERGE', rootId: previous.id };
    case LeadStatus.CONFIRMED:
      return options.finishedOrderNewLead &&
        isOrderFinished(previous.orderStatus)
        ? {
            kind: 'NEW',
            afterOrder: {
              leadId: previous.id,
              orderId: previous.orderId ?? null,
              orderStatus: previous.orderStatus,
            },
          }
        : { kind: 'MERGE', rootId: previous.id };
    default:
      return { kind: 'MERGE', rootId: previous.id };
  }
}

/** BE-50: yangi lid tarixidagi izoh — qaysi avvalgi lid va buyurtma holati. */
export function afterOrderNote(link: FinishedOrderLink): string {
  return `Avvalgi lid #${link.leadId} buyurtmasi yakunlangan (${FINISHED_ORDER_LABELS[link.orderStatus]}) — yangi ariza yangi lid (9-qoida)`;
}

/** BE-50: avvalgi lid tarixidagi izoh — qaysi yangi lid ochildi. */
export function repeatLeadNote(
  link: FinishedOrderLink,
  newLeadId: string,
): string {
  return `Mijoz yana ariza qoldirdi — yangi lid #${newLeadId} ochildi: buyurtma yakunlangan (${FINISHED_ORDER_LABELS[link.orderStatus]}), 9-qoida`;
}

export const duplicateWindowStart = (now: Date) =>
  new Date(now.getTime() - LEAD_RULES.duplicateWindowDays * DAY_MS);

/** 2-qoida: aloqa oynasi oxiri. `days` — kuchga kirgan sozlama (BE-48, `contact_window_days`); sukut — `LEAD_RULES`. */
export const contactDeadline = (
  now: Date,
  days: number = LEAD_RULES.contactWindowDays,
) => new Date(now.getTime() + days * DAY_MS);

/** BE-12 bir IP oralig‘i boshi. `minutes` — kuchga kirgan sozlama (BE-65, `spam_ip_window_minutes`); sukut — `LEAD_RULES`. */
export const ipWindowStart = (
  now: Date,
  minutes: number = LEAD_RULES.ipWindowMinutes,
) => new Date(now.getTime() - minutes * 60 * 1000);

/** BE-53 bir qurilma oralig‘i boshi. `minutes` — kuchga kirgan sozlama (`spam_device_window_minutes`). */
export const deviceWindowStart = (
  now: Date,
  minutes: number = LEAD_RULES.deviceWindowMinutes,
) => new Date(now.getTime() - minutes * 60 * 1000);

/**
 * BE-53: ariza qurilmasi — formatga mos `deviceId` (bo‘shliqsiz), aks holda null. Gateway noto‘g‘ri qiymatni 400 bilan
 * qaytaradi; bu yerda RPC ga boshqa yo‘l bilan kelgan qiymat bazaga yozilmasligi va qoidani buzmasligi uchun.
 */
export function leadDeviceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return LEAD_DEVICE_ID_PATTERN.test(id) ? id : null;
}

/**
 * Tekshiruv sababi (BE-12, BE-53). `ipLeads`/`deviceLeads` — oraliqdagi oldingi arizalar soni; chegaradan oshgani
 * (`>= max`, ya’ni shu ariza `max + 1`-chi) tekshiruvga. Ikkalasi oshsa — IP_RATE: eski qoida ustun, lid avvalgidek
 * ko‘rinadi; qurilma ham oshgani lid tarixida va firibgarlik markazida alohida yoziladi [taklif].
 */
export function rateReview(input: {
  ipLeads: number;
  ipMaxLeads: number;
  /** null — qurilma ID si yo‘q: qurilma qoidasi qo‘llanmaydi (TC2). */
  deviceLeads: number | null;
  deviceMaxLeads: number;
}): {
  ip: boolean;
  device: boolean;
  reason: LeadReviewReason | null;
} {
  const ip = input.ipLeads >= input.ipMaxLeads;
  const device =
    input.deviceLeads !== null && input.deviceLeads >= input.deviceMaxLeads;
  return {
    ip,
    device,
    reason: ip
      ? LeadReviewReason.IP_RATE
      : device
        ? LeadReviewReason.DEVICE_RATE
        : null,
  };
}

/**
 * Lid tarixidagi izoh qismi: qaysi qoida(lar) oshgani. `captchaPassed` (BE-86) — mijoz captcha’dan o‘tgan, ariza
 * tekshiruvga emas, navbatga tushadi.
 */
export function rateReviewNote(
  review: { ip: boolean; device: boolean },
  captchaPassed = false,
): string | null {
  const parts = [
    review.ip ? 'bir IP dan ko‘p ariza' : null,
    review.device ? 'bir qurilmadan ko‘p ariza' : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return `${captchaPassed ? 'captcha’dan o‘tdi' : 'tekshiruvga'}: ${parts.join(' va ')}`;
}

/** Yashirin maydon to‘ldirilganmi: bo‘sh satr yoki yo‘q — odam; boshqa har qanday qiymat — bot (BE-12 TC4). */
export const isHoneypotFilled = (value: unknown) =>
  value !== undefined && value !== null && value !== '';

/**
 * Operator kodi (LID-2: «O‘zbekiston operator kodi bilan bo‘lmasa qabul qilinmaydi»). Ro‘yxat sozlamadan
 * (`LEAD_PHONE_OPERATOR_CODES`, vergul bilan) — kodlar ega tasdiqlaydi; berilmasa faqat +998 va 9 raqam tekshiriladi.
 */
export function phoneOperatorAllowed(
  phoneE164: string,
  allowedCodes: string[],
): boolean {
  if (allowedCodes.length === 0) return true;
  return allowedCodes.includes(phoneE164.slice(4, 6));
}
