import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  isLeadBigintId,
  normaliseScanCode,
  parseWholesalerReturnActRef,
  parseWholesalerReturnLineId,
  plainText,
  WHOLESALER_RETURN_CANCEL_REASON_MAX,
  WHOLESALER_RETURN_LINES_MAX,
  WHOLESALER_RETURN_OBJECTION_MAX,
  WHOLESALER_RETURN_PROXY_MAX,
  WHOLESALER_RETURN_REPRESENTATIVE_MAX,
  WHOLESALER_RETURN_SCANS_MAX,
  wholesalerReturnLineId,
  WholesalerReturnLineSource,
} from '@app/common';

/*
 * BE-57: optovikka topshirish RPC kirishlari — servis o‘zi ham tekshiradi (RPC to‘g‘ridan-to‘g‘ri chaqirilishi mumkin;
 * gateway DTO si — birinchi qavat). Xato — 400 `details[{field, error}]`.
 */

export const fieldError = (field: string, error: string) =>
  new BadRequestException({ message: error, details: [{ field, error }] });

export const ACT_NOT_FOUND = 'Akt topilmadi';
const QUANTITY_MAX = 1_000_000;
const SCAN_QUANTITY_MAX = 100_000;
const SCAN_BARCODE_MAX = 100;

/** Akt tuzishdagi qator: kanonik ID (`RCV-12`, `RR-000007`) va manba. */
export interface RequestedLine {
  lineId: string;
  source: WholesalerReturnLineSource;
  sourceId: string;
}

export interface CreateActInput {
  wholesalerId: string;
  actorId: string;
  lines: RequestedLine[];
  /** Kanonik qator ID si → so‘ralgan dona (faqat brak qatorlari). */
  quantities: Map<string, number>;
  /** Manba bo‘yicha ID lar — qulf va o‘qish uchun (o‘sib boruvchi). */
  ids: Record<WholesalerReturnLineSource, string[]>;
}

export function actorIdOf(raw: unknown): string {
  const actorId = String(raw ?? '');
  if (!isLeadBigintId(actorId))
    throw fieldError('actorId', 'Foydalanuvchi ID si noto‘g‘ri');
  return actorId;
}

/** Yo‘ldagi akt (`OT-000001`, `OT-0001`, `1`); noto‘g‘ri yoki yo‘q — 404. */
export function actIdOf(raw: unknown): string {
  const id = parseWholesalerReturnActRef(raw);
  if (!id) throw new NotFoundException(ACT_NOT_FOUND);
  return id;
}

/** Ixtiyoriy matn (bekor qilish sababi): tozalanadi, bo‘sh — null; 500 belgidan ko‘p — 400. */
export function cancelReasonOf(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw fieldError('reason', 'reason — matn');
  const reason = plainText(raw);
  if (reason.length > WHOLESALER_RETURN_CANCEL_REASON_MAX)
    throw fieldError(
      'reason',
      `reason — ${WHOLESALER_RETURN_CANCEL_REASON_MAX} belgigacha`,
    );
  return reason || null;
}

const shown = (raw: unknown) =>
  plainText(typeof raw === 'string' ? raw : (JSON.stringify(raw) ?? ''), 40);

/**
 * Akt tuzish kirishi (R3): `lineIds` 1…200, har biri `RCV-`/`RET-`/`RR-`, kanonik ko‘rinishda takrorsiz; `quantities`
 * ixtiyoriy, ≤ 200, faqat `lineIds` dagi brak qatorlari (`RR-` — doim so‘rovdagi son), takrorsiz, 1…1 000 000.
 */
export function createActInput(input: {
  wholesalerId?: unknown;
  lineIds?: unknown;
  quantities?: unknown;
  actorId?: unknown;
}): CreateActInput {
  const wholesalerId = String(input?.wholesalerId ?? '');
  if (!isLeadBigintId(wholesalerId))
    throw fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
  const actorId = actorIdOf(input?.actorId);

  const rawLines = input?.lineIds;
  if (!Array.isArray(rawLines) || !rawLines.length)
    throw fieldError('lineIds', 'lineIds — kamida bitta qator');
  if (rawLines.length > WHOLESALER_RETURN_LINES_MAX)
    throw fieldError(
      'lineIds',
      `lineIds — ${WHOLESALER_RETURN_LINES_MAX} tagacha`,
    );
  const lines: RequestedLine[] = [];
  const seen = new Set<string>();
  for (const raw of rawLines) {
    const parsed = parseWholesalerReturnLineId(raw);
    if (!parsed)
      throw fieldError('lineIds', `Qator ID si noto‘g‘ri: ${shown(raw)}`);
    const lineId = wholesalerReturnLineId(parsed.source, parsed.sourceId);
    if (seen.has(lineId))
      throw fieldError('lineIds', `Qator takrorlangan: ${lineId}`);
    seen.add(lineId);
    lines.push({ lineId, ...parsed });
  }

  const quantities = new Map<string, number>();
  const rawQuantities = input?.quantities;
  if (rawQuantities !== undefined && rawQuantities !== null) {
    if (!Array.isArray(rawQuantities))
      throw fieldError('quantities', 'quantities — ro‘yxat');
    if (rawQuantities.length > WHOLESALER_RETURN_LINES_MAX)
      throw fieldError(
        'quantities',
        `quantities — ${WHOLESALER_RETURN_LINES_MAX} tagacha`,
      );
    for (const item of rawQuantities as Array<Record<string, unknown>>) {
      const parsed = parseWholesalerReturnLineId(item?.lineId);
      if (!parsed)
        throw fieldError(
          'quantities',
          `quantities — qator ID si noto‘g‘ri: ${shown(item?.lineId)}`,
        );
      const lineId = wholesalerReturnLineId(parsed.source, parsed.sourceId);
      const quantity = item?.quantity;
      if (
        typeof quantity !== 'number' ||
        !Number.isSafeInteger(quantity) ||
        quantity < 1 ||
        quantity > QUANTITY_MAX
      )
        throw fieldError(
          'quantities',
          `quantities — dona 1 dan ${QUANTITY_MAX} gacha butun son: ${lineId}`,
        );
      if (!seen.has(lineId))
        throw fieldError(
          'quantities',
          `quantities — qator lineIds da yo‘q: ${lineId}`,
        );
      if (parsed.source === WholesalerReturnLineSource.LOT_RETURN)
        throw fieldError(
          'quantities',
          `quantities — qaytarib olish qatori so‘rovdagi son bilan topshiriladi: ${lineId}`,
        );
      if (quantities.has(lineId))
        throw fieldError(
          'quantities',
          `quantities — qator takrorlangan: ${lineId}`,
        );
      quantities.set(lineId, quantity);
    }
  }

  const ids = {
    [WholesalerReturnLineSource.INBOUND]: [] as string[],
    [WholesalerReturnLineSource.RETURN]: [] as string[],
    [WholesalerReturnLineSource.LOT_RETURN]: [] as string[],
  };
  for (const line of lines) ids[line.source].push(line.sourceId);
  for (const list of Object.values(ids))
    list.sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
  return { wholesalerId, actorId, lines, quantities, ids };
}

/** Topshirish kirishi (§3, R12): matnlar tozalangan, skanlar kod bo‘yicha yig‘ilgan. */
export interface HandoverActInput {
  id: string;
  actorId: string;
  representative: string;
  proxyNo: string | null;
  objection: string | null;
  /** Normallashtirilgan skan kodi → jami dona (birinchi uchragan tartibda). */
  scans: Map<string, number>;
}

/** Ixtiyoriy matn: tozalanadi, bo‘sh — null; matn emas yoki uzun — 400. */
function optionalTextOf(raw: unknown, field: string, max: number) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw fieldError(field, `${field} — matn`);
  const text = plainText(raw);
  if (text.length > max)
    throw fieldError(field, `${field} — ${max} belgigacha`);
  return text || null;
}

/**
 * Topshirish kirishi: vakil F.I.Sh. tozalangandan keyin 1…120 (faqat boshqaruv belgilari — bo‘sh, 400
 * details[representative]); ishonchnoma ≤ 60 va e’tiroz ≤ 1000 (bo‘sh — null); skanlar 1…1000, kod 1…100 belgi
 * (normallashtirilgandan keyin bo‘sh bo‘lmasin), dona 1…100 000; bir kod bir necha marta kelsa — qo‘shiladi.
 */
export function handoverActInput(input: {
  id?: unknown;
  representative?: unknown;
  proxyNo?: unknown;
  objection?: unknown;
  scans?: unknown;
  actorId?: unknown;
}): HandoverActInput {
  const id = actIdOf(input?.id);
  const actorId = actorIdOf(input?.actorId);
  const rawRepresentative = input?.representative;
  const representative =
    typeof rawRepresentative === 'string' ? plainText(rawRepresentative) : '';
  if (!representative)
    throw fieldError(
      'representative',
      'representative — vakil F.I.Sh. ni yozing',
    );
  if (representative.length > WHOLESALER_RETURN_REPRESENTATIVE_MAX)
    throw fieldError(
      'representative',
      `representative — ${WHOLESALER_RETURN_REPRESENTATIVE_MAX} belgigacha`,
    );
  const proxyNo = optionalTextOf(
    input?.proxyNo,
    'proxyNo',
    WHOLESALER_RETURN_PROXY_MAX,
  );
  const objection = optionalTextOf(
    input?.objection,
    'objection',
    WHOLESALER_RETURN_OBJECTION_MAX,
  );

  const rawScans = input?.scans;
  if (!Array.isArray(rawScans) || !rawScans.length)
    throw fieldError('scans', 'scans — kamida bitta skan');
  if (rawScans.length > WHOLESALER_RETURN_SCANS_MAX)
    throw fieldError('scans', `scans — ${WHOLESALER_RETURN_SCANS_MAX} tagacha`);
  const scans = new Map<string, number>();
  for (const item of rawScans as Array<Record<string, unknown>>) {
    const barcode = item?.barcode;
    if (typeof barcode !== 'string' || barcode.length > SCAN_BARCODE_MAX)
      throw fieldError(
        'scans',
        `scans — barcode 1…${SCAN_BARCODE_MAX} belgili matn`,
      );
    const code = normaliseScanCode(barcode);
    if (!code) throw fieldError('scans', 'scans — barcode bo‘sh');
    const quantity = item?.quantity;
    if (
      typeof quantity !== 'number' ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > SCAN_QUANTITY_MAX
    )
      throw fieldError(
        'scans',
        `scans — dona 1 dan ${SCAN_QUANTITY_MAX} gacha butun son: ${shown(code)}`,
      );
    scans.set(code, (scans.get(code) ?? 0) + quantity);
  }
  return { id, actorId, representative, proxyNo, objection, scans };
}
