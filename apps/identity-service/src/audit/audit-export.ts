import { csvCell, maskPhone } from '@app/common';

/** Audit CSV ustunlari (BE-79, ADM-6): ekrandagi ustunlar va `meta` tafsiloti. */
export const AUDIT_CSV_HEADER = [
  'ID',
  'Sana va vaqt (Toshkent)',
  'Kim',
  'Kim ID si',
  'Amal',
  'Ob’ekt turi',
  'Ob’ekt ID si',
  'Tafsilot',
];

/** Eksport bo‘lagi hajmi (yozuv). */
export const AUDIT_EXPORT_CHUNK = 1_000;

/**
 * Matndagi telefon raqami (O‘zbekiston: `+998 90 123 45 67`, `998901234567`, `90 123-45-67`, `901234567`) — atrofida
 * boshqa raqam yo‘q bo‘lsa. Sana (`2026-12-19`), vaqt tamg‘asi va IP manzil bunga tushmaydi.
 */
const PHONE_IN_TEXT =
  /(?<!\d)(?:\+?998[\s()-]*)?\d{2}[\s()-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)/g;
/** Kaliti telefonni bildiradigan maydon (`phone`, `phoneE164`, `targetPhone` …) — qiymati to‘liq yashiriladi. */
const PHONE_KEY = /phone/i;

const maskText = (text: string): string =>
  text.replace(
    PHONE_IN_TEXT,
    (match) => maskPhone(match.replace(/\D/g, '')) ?? '****',
  );

function maskValue(value: unknown, phoneKey = false): unknown {
  if (typeof value === 'string')
    return phoneKey ? (maskPhone(value.trim()) ?? '') : maskText(value);
  if (typeof value === 'number' && phoneKey) return maskPhone(String(value));
  if (Array.isArray(value)) return value.map((v) => maskValue(v, phoneKey));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, v]) => [
        key,
        maskValue(v, phoneKey || PHONE_KEY.test(key)),
      ]),
    );
  return value;
}

/**
 * Audit `meta` — JSON matn, mijoz (yoki xodim) telefoni niqoblangan: telefon maydoni — oxirgi 4 raqam, matn ichidagi
 * raqam ham (izoh, sabab). Fayl tizimdan tashqariga chiqadi — to‘liq raqam yozilmaydi (TZ: mijoz raqami niqoblangan).
 */
export function auditMetaText(meta: unknown): string {
  if (meta === null || meta === undefined) return '';
  return JSON.stringify(maskValue(meta));
}

/** Toshkent vaqti: `YYYY-MM-DD HH:MM:SS`. */
export function tashkentStamp(value: Date | string): string {
  return new Date(value).toLocaleString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
}

export interface AuditCsvItem {
  id: string;
  createdAt: Date | string;
  actorId: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  meta: unknown;
}

/** Bitta audit yozuvi — CSV qatori (matn kataklari formula sifatida ochilmaydi, `csvCell`). */
export function auditCsvLine(
  item: AuditCsvItem,
  actorName: string | null,
): string {
  return [
    String(item.id),
    tashkentStamp(item.createdAt),
    actorName ?? '',
    item.actorId ? String(item.actorId) : '',
    item.action,
    item.entityType ?? '',
    item.entityId ?? '',
    auditMetaText(item.meta),
  ]
    .map(csvCell)
    .join(';');
}
