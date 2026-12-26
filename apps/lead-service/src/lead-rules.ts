import {
  LEAD_DEVICE_ID_PATTERN,
  LeadOrderStatus,
  LeadRejectReason,
  LeadReviewReason,
  LeadStatus,
} from '@app/common';

/**
 * Lid qabul qilish qoidalari (BE-12). Har raqamning manbasi yonida. TZ 5-bo‘lim: «Raqamlar admin panelda
 * o‘zgartiriladi» — BE-48: `contactWindowDays` superadmin sozlamasidan (`contact_window_days`), bu yerda sukut.
 * 9 va 10-qoidalar — ega qarori 2026-12-23 (BE-141): har sotuvchining arizasi o‘z lidi, rad etgan mijozning yangi
 * arizasi darhol yangi lid. `duplicateDecision` faqat shu sotuvchining o‘z lidiga qaraydi; boshqa sotuvchi lidi bilan
 * bog‘lash — `lead-links.ts`.
 */
export const LEAD_RULES = {
  /**
   * 9-qoida: bir raqam, bir mahsulot va bir sotuvchi, 30 kun ichida — yangi lid ochilmaydi. Boshqa sotuvchining
   * tasdiqlangan lidi bilan bog‘lash oynasi ham shu (BE-141).
   */
  duplicateWindowDays: 30,
  /**
   * 10-qoida (BE-141): «Rad etildi» dan keyingi ariza darhol yangi lid. Spam to‘sig‘i [taklif]: bir raqam, mahsulot va
   * sotuvchiga 24 soatda shuncha lid rad etilgan bo‘lsa, keyingi ariza oxirgisiga qo‘shiladi — mijozga takror
   * qo‘ng‘iroq qilinmaydi (admin qayta ocha oladi).
   */
  rejectedDailyMax: 3,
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

/** BE-141: yangi lid ochilishiga sabab bo‘lgan rad etilgan lid (lid tarixidagi havola). */
export interface RejectionLink {
  leadId: string;
  rejectReason: LeadRejectReason | null;
}

export type DuplicateDecision =
  /** `afterOrder` — BE-50: avvalgi lid buyurtmasi yakunlangani uchun yangi lid (lid tarixida havola). */
  /** `afterRejection` — BE-141: avvalgi lid rad etilgani uchun darhol yangi lid (10-qoida; lid tarixida havola). */
  | {
      kind: 'NEW';
      afterOrder?: FinishedOrderLink;
      afterRejection?: RejectionLink;
    }
  /** Shu sotuvchining takror arizasi avvalgi lidiga qo‘shiladi (MERGED qator). */
  | { kind: 'MERGE'; rootId: string }
  /** Avvalgi lid qayta ochiladi va yangi ariza unga qo‘shiladi (10-qoida). */
  | { kind: 'REOPEN_AND_MERGE'; rootId: string };

/** `duplicateDecision` uchun shu sotuvchining avvalgi lidi: holati, buyurtmasi (BE-50) va rad sababi. */
export interface PreviousLeadState {
  id: string;
  status: LeadStatus;
  orderId?: string | null;
  orderStatus?: LeadOrderStatus | null;
  rejectReason?: LeadRejectReason | null;
}

/**
 * `previous` — shu raqam, mahsulot va **shu sotuvchining** 30 kun ichidagi eng so‘nggi asosiy lidi (BE-141, 9-qoida:
 * boshqa sotuvchining lidi bu yerga kelmaydi — ariza doim o‘z sotuvchisiga alohida lid).
 * - yo‘q → yangi lid;
 * - «Rad etildi» → darhol yangi lid (10-qoida, ega qarori 2026-12-23); 24 soatda `rejectedDailyMax` marta rad etilgan
 *   bo‘lsa — qo‘shiladi (spam to‘sig‘i [taklif]);
 * - «Aloqa bo‘lmadi» → avtomatik qayta ochiladi (10-qoida);
 * - «Yaroqsiz» → qayta ochiladi [taklif: qoidalarda yo‘q; ariza yo‘qolmasligi uchun];
 * - «Tasdiqlangan», buyurtmasi yakunlangan (yetkazildi, rad etildi, bekor qilindi) → yangi lid (BE-50;
 *   `finishedOrderNewLead` o‘chiq bo‘lsa — qo‘shiladi);
 * - qolgan holatlar (yangi, bron, qayta qo‘ng‘iroq, buyurtmasi ochiq tasdiqlangan) → qo‘shiladi (9-qoida).
 */
export function duplicateDecision(
  previous: PreviousLeadState | null,
  options: { finishedOrderNewLead: boolean; rejectedToday?: number } = {
    finishedOrderNewLead: LEAD_RULES.finishedOrderNewLead,
  },
): DuplicateDecision {
  if (!previous) return { kind: 'NEW' };
  switch (previous.status) {
    case LeadStatus.REJECTED:
      return (options.rejectedToday ?? 0) >= LEAD_RULES.rejectedDailyMax
        ? { kind: 'MERGE', rootId: previous.id }
        : {
            kind: 'NEW',
            afterRejection: {
              leadId: previous.id,
              rejectReason: previous.rejectReason ?? null,
            },
          };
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

/** BE-141 (10-qoida): rad etilgan liddan keyingi yangi lid va o‘sha lid tarixidagi izohlar. */
export const afterRejectionNote = (leadId: string, reason: string | null) =>
  `Avvalgi lid #${leadId} rad etilgan${reason ? ` («${reason}»)` : ''} — yangi ariza yangi lid (10-qoida)`;
export const rejectedRepeatNote = (newLeadId: string) =>
  `Mijoz yana ariza qoldirdi — yangi lid #${newLeadId} ochildi (10-qoida)`;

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
