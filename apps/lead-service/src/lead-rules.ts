import {
  LEAD_DEVICE_ID_PATTERN,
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
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export type DuplicateDecision =
  | { kind: 'NEW' }
  /** Yangi ariza avvalgisiga qo‘shiladi (MERGED qator), lid birinchi sotuvchida qoladi. */
  | { kind: 'MERGE'; rootId: string }
  /** Avvalgi lid qayta ochiladi va yangi ariza unga qo‘shiladi (10-qoida). */
  | { kind: 'REOPEN_AND_MERGE'; rootId: string };

/**
 * `previous` — shu raqam va mahsulotdagi 30 kun ichidagi eng so‘nggi asosiy lid (birlashtirilmagan).
 * - yo‘q → yangi lid;
 * - «Rad etildi»: 3 kun ichida — qo‘shiladi (qayta ochishni faqat admin qiladi), keyin — yangi lid yangi sotuvchiga (9, 10-qoidalar);
 * - «Aloqa bo‘lmadi» → avtomatik qayta ochiladi (10-qoida);
 * - «Yaroqsiz» → qayta ochiladi [taklif: qoidalarda yo‘q; ariza yo‘qolmasligi uchun, EQ-04 da so‘raladi];
 * - qolgan holatlar (yangi, bron, qayta qo‘ng‘iroq, tasdiqlangan) → qo‘shiladi (9-qoida).
 */
export function duplicateDecision(
  previous: { id: string; status: LeadStatus; rejectedAt: Date | null } | null,
  now: Date,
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
    default:
      return { kind: 'MERGE', rootId: previous.id };
  }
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

/** Lid tarixidagi izoh qismi: qaysi qoida(lar) oshgani. */
export function rateReviewNote(review: {
  ip: boolean;
  device: boolean;
}): string | null {
  const parts = [
    review.ip ? 'bir IP dan ko‘p ariza' : null,
    review.device ? 'bir qurilmadan ko‘p ariza' : null,
  ].filter(Boolean);
  return parts.length ? `tekshiruvga: ${parts.join(' va ')}` : null;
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
