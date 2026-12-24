import {
  CallbackReminderEvent,
  FraudActionType,
  FraudFeeOverdueEvent,
  FraudMeasureEvent,
  isLeadBigintId,
} from '@app/common';

// BE-66 (TZ 6.12, 7-bo‘lim; 5-bo‘lim 8-qoida): lid-sotuv hodisalaridan xabar matnlari [taklif]. Mijoz ismi, raqami va
// manzili yo‘q — faqat lid raqami, sahifa kodi va admin yozgan sabab.

/** Sotuvchiga xabar yuboriladigan choralar (admin qarori yoki admin to‘xtatishi). */
export const SELLER_MEASURES = [
  FraudActionType.WARN,
  FraudActionType.STOP_STREAM,
  FraudActionType.BLOCK_AFFILIATE,
] as const;
export type SellerMeasure = (typeof SELLER_MEASURES)[number];

/** Ega tasdiqlasa SMS ham ketadigan choralar [taklif]: sahifani to‘xtatish va bloklash (`FRAUD_MEASURE_SMS=on`). */
export const SMS_MEASURES: readonly SellerMeasure[] = [
  FraudActionType.STOP_STREAM,
  FraudActionType.BLOCK_AFFILIATE,
];

const REASON_MAX = 1000;
const STREAM_CODE = /^[A-Za-z0-9_-]{1,32}$/;

export const isSellerMeasure = (value: unknown): value is SellerMeasure =>
  (SELLER_MEASURES as readonly unknown[]).includes(value);

/** Sahifa kodi — faqat xavfsiz belgilar (matnga qo‘yiladi); boshqasi — kodsiz matn. */
export function streamCodeOf(value: unknown): string | null {
  const code = typeof value === 'string' ? value.trim() : '';
  return STREAM_CODE.test(code) ? code : null;
}

export interface MeasureMessage {
  /** Kabinet xabari sarlavhasi. */
  title: string;
  /** Kabinet xabari matni: chora va sabab. */
  body: string;
  /** SMS matni (qisqa, sababsiz — sabab kabinetda); SMS bo‘lmaydigan chorada null. */
  sms: string | null;
}

/** Sotuvchiga chora xabari: tur (ogohlantirish, sahifani to‘xtatish, bloklash) va sabab. */
export function fraudMeasureMessage(
  event: Pick<FraudMeasureEvent, 'action' | 'reason' | 'streamCode'>,
): MeasureMessage | null {
  if (!isSellerMeasure(event.action)) return null;
  const reason = String(event.reason ?? '')
    .trim()
    .slice(0, REASON_MAX);
  const because = reason ? ` Sabab: ${reason}` : '';
  const dot = reason && !/[.!?]$/.test(reason) ? '.' : '';
  const code = streamCodeOf(event.streamCode);
  switch (event.action) {
    case FraudActionType.WARN:
      return {
        title: 'Ogohlantirish',
        body: `${code ? `Sahifa ${code} bo‘yicha sizga` : 'Sizga'} ogohlantirish berildi.${because}${dot} Takrorlansa sahifa to‘xtatilishi mumkin.`,
        sms: null,
      };
    case FraudActionType.STOP_STREAM:
      return {
        title: 'Sahifa to‘xtatildi',
        body: `${code ? `Sahifa ${code}` : 'Sahifangiz'} to‘xtatildi — yangi buyurtma qabul qilinmaydi.${because}${dot}`,
        sms: `Elchi: ${code ? `sahifa ${code}` : 'sahifangiz'} to‘xtatildi, yangi buyurtma qabul qilinmaydi. Sabab — kabinetda.`,
      };
    case FraudActionType.BLOCK_AFFILIATE:
      return {
        title: 'Hisobingiz bloklandi',
        body: `Hisobingiz bloklandi, hamma sahifalaringiz to‘xtatildi.${because}${dot} Savol bo‘lsa — qo‘llab-quvvatlashga yozing.`,
        sms: 'Elchi: hisobingiz bloklandi, sahifalaringiz to‘xtatildi. Savol bo‘lsa — qo‘llab-quvvatlashga yozing.',
      };
  }
}

const TASHKENT = 'Asia/Tashkent';
const tashkentDay = (date: Date) =>
  date.toLocaleDateString('en-CA', { timeZone: TASHKENT });

/** Qo‘ng‘iroq vaqti Toshkent bo‘yicha: bugun — «14:35», boshqa kun — «19.12 14:35». */
export function callbackTime(at: Date, now: Date = new Date()): string {
  const time = at.toLocaleTimeString('en-GB', {
    timeZone: TASHKENT,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (tashkentDay(at) === tashkentDay(now)) return time;
  const [, month, day] = tashkentDay(at).split('-');
  return `${day}.${month} ${time}`;
}

/** Operatorga panel xabari: lid raqami va qayta qo‘ng‘iroq vaqti (8-qoida: 5 daqiqa oldin). */
export function callbackReminderMessage(
  event: Pick<CallbackReminderEvent, 'leadId' | 'callbackAt'>,
  now: Date = new Date(),
): { title: string; body: string } {
  const at = new Date(String(event.callbackAt ?? ''));
  return {
    title: 'Qayta qo‘ng‘iroq vaqti yaqin',
    body: Number.isNaN(at.getTime())
      ? `Lid #${event.leadId}: rejalashtirilgan qayta qo‘ng‘iroq vaqti yaqinlashdi.`
      : `Lid #${event.leadId}: ${callbackTime(at, now)} da mijozga qayta qo‘ng‘iroq qilish kerak.`,
  };
}

/** Xabar matnida ko‘pi bilan shuncha lid raqami (qolgani — «yana N ta»). */
const OVERDUE_LIST = 10;

/**
 * BE-65 (TC3; EQ-17 [taklif]): admin va superadminga — ushlangan haq `fee_hold_max_days` dan oshdi. REMIND — qaror
 * kerak (haq o‘zi qaytmaydi), RELEASED — sozlama bo‘yicha avtomatik qo‘yib yuborildi. Faqat lid raqamlari va kunlar;
 * mijoz ma’lumoti yo‘q. Noto‘g‘ri hodisa — null.
 */
export function feeOverdueMessage(
  event: Pick<FraudFeeOverdueEvent, 'mode' | 'maxDays' | 'holds'>,
): { title: string; body: string; leadIds: string[] } | null {
  if (event.mode !== 'REMIND' && event.mode !== 'RELEASED') return null;
  const maxDays = Number(event.maxDays);
  if (!Number.isSafeInteger(maxDays) || maxDays < 1) return null;
  const leadIds = (Array.isArray(event.holds) ? event.holds : [])
    .map((hold) => String(hold?.leadId ?? ''))
    .filter((id) => isLeadBigintId(id));
  if (!leadIds.length) return null;
  const shown = leadIds
    .slice(0, OVERDUE_LIST)
    .map((id) => `#${id}`)
    .join(', ');
  const more =
    leadIds.length > OVERDUE_LIST
      ? ` va yana ${leadIds.length - OVERDUE_LIST} ta`
      : '';
  return event.mode === 'REMIND'
    ? {
        title: 'Ushlangan haq muddati o‘tdi',
        body: `${leadIds.length} ta lid bo‘yicha sotuvchi haqi ${maxDays} kundan ortiq ushlab turilibdi — qaror kerak (Firibgarlik markazi): ${shown}${more}.`,
        leadIds,
      }
    : {
        title: 'Ushlangan haq avtomatik qo‘yib yuborildi',
        body: `${leadIds.length} ta lid bo‘yicha sotuvchi haqi ${maxDays} kun o‘tgani uchun avtomatik qo‘yib yuborildi: ${shown}${more}.`,
        leadIds,
      };
}
