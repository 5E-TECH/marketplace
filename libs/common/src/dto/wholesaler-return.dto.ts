import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { toPlainText, toPlainTextOrNull } from '../text/plain-text';
import { IsLeadBigintId, isLeadBigintId } from './lead.dto';

/**
 * BE-57 (OMB-6): brak va qaytarib olinadigan partiyani optovikka OT-akt bilan topshirish (`RETURN_TO_SUPPLIER`).
 * Ombor (admin yoki omborchi) optovik bo‘yicha akt tuzadi: qabuldagi brak (`RCV-`), qaytgan tovarni saralashdagi brak
 * (`RET-`) va partiyani qaytarib olish so‘rovi (`RR-`) qatorlari; vakil kelganda har dona skanerlanadi, qoldiq va brak
 * bitta tranzaksiyada kamayadi. Akt `id` si — `OT-000001` (frontend uni yo‘lga qo‘yadi).
 *
 * Bu fayl `wholesaler-stock.dto` dan hech narsa import qilmaydi: u kabinet akt fayli (`OT-….pdf`) uchun shu yerdagi
 * parserni oladi (commonjs da aylana `require` qiymatni `undefined` qilib qo‘yardi).
 */
export const WHOLESALER_RETURN_RPC = {
  /** inventory: topshirish sahifasi — tayyor qatorlar (optovik bo‘yicha), imzo kutayotgan va topshirilgan aktlar. */
  BOARD: 'inventory.wholesaler-return.board',
  /** inventory: akt tuzish — qatorlar qulf ostida tekshiriladi. */
  ACT_CREATE: 'inventory.wholesaler-return.act-create',
  /** inventory: vakilga topshirish — skanlar, qoldiq va brak kamayishi bitta tranzaksiyada. */
  ACT_HANDOVER: 'inventory.wholesaler-return.act-handover',
  /** inventory: imzo kutayotgan aktni bekor qilish (qatorlar yana tayyor bo‘ladi). */
  ACT_CANCEL: 'inventory.wholesaler-return.act-cancel',
  /** inventory: akt PDF (ombor va optovik kabineti). */
  ACT_PDF: 'inventory.wholesaler-return.act-pdf',
  /** inventory: imzoli skan saqlanishidan oldin — akt topshirilgan va skan hali yo‘q. */
  SIGNED_CHECK: 'inventory.wholesaler-return.signed-check',
  /** inventory: saqlangan imzoli skanni aktga yozish. */
  SIGNED_ATTACH: 'inventory.wholesaler-return.signed-attach',
  /** file: yopiq saqlash (`private/wholesaler-return-acts/<akt>/…`) va o‘chirish. */
  STORE_FILE: 'file.wholesaler-return-act.store',
  REMOVE_FILE: 'file.wholesaler-return-act.remove',
} as const;

/** Akt holati: `AWAITING_SIGNATURE` → `HANDED` yoki `CANCELLED` (ikkalasi yakuniy). */
export enum WholesalerReturnActStatus {
  /** Tuzildi, vakil hali kelmagan (qatorlar band). */
  AWAITING_SIGNATURE = 'AWAITING_SIGNATURE',
  /** Vakilga topshirildi — qoldiq va brak kamaydi. */
  HANDED = 'HANDED',
  /** Bekor qilindi [taklif — xavfsizlik klapani]; qatorlar yana tayyor. */
  CANCELLED = 'CANCELLED',
}

/** Akt qatorlarini band qiladigan holatlar (yangi aktga kirmaydi). */
export const WHOLESALER_RETURN_ALLOCATING_STATUSES: readonly WholesalerReturnActStatus[] =
  [
    WholesalerReturnActStatus.AWAITING_SIGNATURE,
    WholesalerReturnActStatus.HANDED,
  ];

/**
 * Qator manbai: `INBOUND` — qabuldagi brak, `RETURN` — qaytgan tovardagi brak, `LOT_RETURN` — qaytarib olish so‘rovi
 * (sotuvdagi partiya, brak emas) [taklif — frontend hozir faqat INBOUND|RETURN ni biladi].
 */
export enum WholesalerReturnLineSource {
  INBOUND = 'INBOUND',
  RETURN = 'RETURN',
  LOT_RETURN = 'LOT_RETURN',
}

/** Bir aktda eng ko‘p qator (`lineIds`) va optovik guruhida tayyor qator (R10). */
export const WHOLESALER_RETURN_LINES_MAX = 200;
/** Sahifadagi tayyor qatorlar jami, aktlar va oxirgi 30 kunda topshirilganlar (R10) [taklif]. */
export const WHOLESALER_RETURN_READY_TOTAL_MAX = 2000;
export const WHOLESALER_RETURN_ACTS_MAX = 100;
export const WHOLESALER_RETURN_HANDED_MAX = 50;
export const WHOLESALER_RETURN_HANDED_DAYS = 30;
/** Matn chegaralari. */
export const WHOLESALER_RETURN_REPRESENTATIVE_MAX = 120;
export const WHOLESALER_RETURN_PROXY_MAX = 60;
export const WHOLESALER_RETURN_OBJECTION_MAX = 1000;
export const WHOLESALER_RETURN_CANCEL_REASON_MAX = 500;
/** Sahifadagi qator izohi (postavka yoki posilka izohi) — qisqartiriladi. */
export const WHOLESALER_RETURN_NOTE_MAX = 300;
export const WHOLESALER_RETURN_SCANS_MAX = 1000;

/** Akt raqami: `OT-000001` (inventory `wholesaler_return_act.id`; 6 xonadan uzuni o‘z holicha). */
export const wholesalerReturnActNumber = (actId: string) =>
  `OT-${String(actId).padStart(6, '0')}`;

/** Akt PDF fayli: `optovikka-topshirish-akti_OT-000001.pdf` (ombor va optovik kabineti — bir xil). */
export const wholesalerReturnActFileName = (number: string) =>
  `optovikka-topshirish-akti_${number}.pdf`;

/**
 * Imzoli akt skani — yopiq papka (bucket siyosatida ochiq emas; `INBOUND_DISPUTE_FILE_FOLDER` kabi). Kalit akt bo‘yicha:
 * skan faqat topshirilgan aktga yuklanadi.
 */
export const WHOLESALER_RETURN_ACT_FILE_FOLDER =
  'private/wholesaler-return-acts';
/** `private/wholesaler-return-acts/<akt ID>/<uuid>.<pdf|jpg|png>`; 1-guruh — akt ID si (file-service `get` ro‘yxatida ham). */
export const WHOLESALER_RETURN_ACT_FILE_KEY =
  /^private\/wholesaler-return-acts\/([1-9]\d{0,18})\/[0-9a-f-]{36}\.(?:pdf|jpg|png)$/;
/** Imzoli skan fayl nomi — eng ko‘p belgi (`signed_file_name`). */
export const WHOLESALER_RETURN_SIGNED_FILE_NAME_MAX = 255;

/** Imzoli skan RPC xabarlari (frontend `message` ni ko‘rsatadi). */
export const WHOLESALER_RETURN_SIGNED_MESSAGES = {
  NOT_HANDED: 'Akt hali topshirilmagan',
  ALREADY_SIGNED: 'Imzolangan akt allaqachon yuklangan',
  FILE_INVALID: 'Fayl ma’lumoti noto‘g‘ri',
  /** 503 — `deadline` o‘tgan (navbatda kechikkan buyruq yozilmaydi, gateway faylni o‘chiradi). */
  LATE: 'So‘rov kech yetib keldi — qayta yuboring',
} as const;

/**
 * Yo‘ldagi akt: `OT-000001`, `ot-1`, `OT-0001` yoki `1` → `'1'`; boshqasi — null (404 «Akt topilmadi»: frontend
 * mocklari `OT-0001` ishlatadi — ikkalasi ham ishlaydi).
 */
export function parseWholesalerReturnActRef(raw: unknown): string | null {
  const match = /^(?:OT-)?0*([1-9]\d{0,18})$/i.exec(String(raw ?? '').trim());
  const id = match?.[1];
  return id && isLeadBigintId(id) ? id : null;
}

const LINE_PREFIX: Record<WholesalerReturnLineSource, string> = {
  [WholesalerReturnLineSource.INBOUND]: 'RCV',
  [WholesalerReturnLineSource.RETURN]: 'RET',
  [WholesalerReturnLineSource.LOT_RETURN]: 'RR',
};

/**
 * Qator ID si — kabinetdagi brak ro‘yxati (`/wholesaler/stock/defects`) bilan bir xil: `RCV-<postavka qatori>`,
 * `RET-<saralash yozuvi>`, so‘rovda — uning raqami `RR-000007` (`lotReturnRequestNumber` bilan bir xil ko‘rinish).
 */
export function wholesalerReturnLineId(
  source: WholesalerReturnLineSource,
  sourceId: string,
): string {
  return source === WholesalerReturnLineSource.LOT_RETURN
    ? `RR-${String(sourceId).padStart(6, '0')}`
    : `${LINE_PREFIX[source]}-${sourceId}`;
}

/** `RCV-12`, `RET-5`, `RR-000007` (`RR-7` ham, katta-kichik harf farqsiz) → manba va ID; boshqasi — null. */
export function parseWholesalerReturnLineId(
  raw: unknown,
): { source: WholesalerReturnLineSource; sourceId: string } | null {
  if (typeof raw !== 'string') return null;
  const match = /^(RCV|RET|RR)-0*([1-9]\d{0,18})$/i.exec(raw.trim());
  if (!match || !isLeadBigintId(match[2])) return null;
  const prefix = match[1].toUpperCase();
  const source = (
    Object.keys(LINE_PREFIX) as WholesalerReturnLineSource[]
  ).find((key) => LINE_PREFIX[key] === prefix)!;
  return { source, sourceId: match[2] };
}

/** Skan kodi — frontend `handoverRules.normalize` bilan bir xil: bo‘shliqlarsiz, katta harf. */
export const normaliseScanCode = (raw: unknown): string =>
  String(raw ?? '')
    .replace(/\s+/g, '')
    .toUpperCase();

/** Katalog optovikni bermasa — `Optovik #15` (gateway nom qo‘yadi). */
export const wholesalerFallbackName = (wholesalerId: string) =>
  `Optovik #${wholesalerId}`;

// ---------------------------------------------------------------- so‘rovlar

export class WholesalerReturnActQuantityDto {
  @ApiProperty({
    example: 'RCV-12',
    description: 'Brak qatori (`lineIds` dan)',
  })
  @IsString({ message: 'lineId — matn bo‘lsin' })
  @MaxLength(32, { message: 'lineId — 32 belgigacha' })
  lineId: string;

  @ApiProperty({ example: 2, minimum: 1, maximum: 1_000_000 })
  @IsInt({ message: 'quantity — butun son' })
  @Min(1, { message: 'quantity — kamida 1' })
  @Max(1_000_000, { message: 'quantity — juda katta' })
  quantity: number;
}

export class WholesalerReturnActCreateDto {
  @ApiProperty({ example: '15', description: 'Optovik (komitent)' })
  @IsLeadBigintId('wholesalerId')
  wholesalerId: string;

  @ApiProperty({
    type: [String],
    example: ['RCV-12', 'RET-5', 'RR-000007'],
    description: `Tayyor qatorlar (sahifadagi \`lines[].id\`), 1…${WHOLESALER_RETURN_LINES_MAX}, takrorsiz`,
  })
  @IsArray({ message: 'lineIds — ro‘yxat' })
  @ArrayMinSize(1, { message: 'lineIds — kamida bitta qator' })
  @ArrayMaxSize(WHOLESALER_RETURN_LINES_MAX, {
    message: `lineIds — ${WHOLESALER_RETURN_LINES_MAX} tagacha`,
  })
  @ArrayUnique({ message: 'lineIds — qatorlar takrorlanmasin' })
  @IsString({ each: true, message: 'lineIds — har biri matn' })
  @MaxLength(32, { each: true, message: 'lineIds — har biri 32 belgigacha' })
  lineIds: string[];

  @ApiPropertyOptional({
    type: [WholesalerReturnActQuantityDto],
    description:
      'Ixtiyoriy: brak qatorining bir qismi (berilmasa — qatorning hammasi). Faqat `RCV-`/`RET-` qatorlar; `RR-` — doim so‘rovdagi son',
  })
  @IsOptional()
  @IsArray({ message: 'quantities — ro‘yxat' })
  @ArrayMaxSize(WHOLESALER_RETURN_LINES_MAX, {
    message: `quantities — ${WHOLESALER_RETURN_LINES_MAX} tagacha`,
  })
  @ValidateNested({ each: true })
  @Type(() => WholesalerReturnActQuantityDto)
  quantities?: WholesalerReturnActQuantityDto[];
}

export class WholesalerReturnScanDto {
  @ApiProperty({
    example: '4780012345678',
    description: 'Skanerlangan kod (bo‘shliqlar olib tashlanadi, katta harf)',
  })
  @IsString({ message: 'barcode — matn bo‘lsin' })
  @MinLength(1, { message: 'barcode — bo‘sh' })
  @MaxLength(100, { message: 'barcode — 100 belgigacha' })
  barcode: string;

  @ApiProperty({ example: 3, minimum: 1, maximum: 100_000 })
  @IsInt({ message: 'quantity — butun son' })
  @Min(1, { message: 'quantity — kamida 1' })
  @Max(100_000, { message: 'quantity — juda katta' })
  quantity: number;
}

export class WholesalerReturnActHandoverDto {
  @ApiProperty({
    example: 'Karimov Akmal',
    maxLength: WHOLESALER_RETURN_REPRESENTATIVE_MAX,
    description: 'Optovik vakili F.I.Sh. (boshqaruv belgilari olib tashlanadi)',
  })
  @Transform(toPlainText)
  @IsString({ message: 'representative — matn' })
  @MinLength(1, { message: 'representative — vakil F.I.Sh. ni yozing' })
  @MaxLength(WHOLESALER_RETURN_REPRESENTATIVE_MAX, {
    message: `representative — ${WHOLESALER_RETURN_REPRESENTATIVE_MAX} belgigacha`,
  })
  representative: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: '17/12',
    maxLength: WHOLESALER_RETURN_PROXY_MAX,
    description: 'Ishonchnoma raqami; bo‘sh — null',
  })
  @IsOptional()
  @Transform(toPlainTextOrNull)
  @IsString({ message: 'proxyNo — matn' })
  @MaxLength(WHOLESALER_RETURN_PROXY_MAX, {
    message: `proxyNo — ${WHOLESALER_RETURN_PROXY_MAX} belgigacha`,
  })
  proxyNo?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: '1 ta qutining burchagi ezilgan',
    maxLength: WHOLESALER_RETURN_OBJECTION_MAX,
    description: 'Vakil e’tirozi (aktga yoziladi); bo‘sh — null',
  })
  @IsOptional()
  @Transform(toPlainTextOrNull)
  @IsString({ message: 'objection — matn' })
  @MaxLength(WHOLESALER_RETURN_OBJECTION_MAX, {
    message: `objection — ${WHOLESALER_RETURN_OBJECTION_MAX} belgigacha`,
  })
  objection?: string | null;

  @ApiProperty({
    type: [WholesalerReturnScanDto],
    description: `Skanlar (kod → dona), 1…${WHOLESALER_RETURN_SCANS_MAX}; aktdagi son bilan aynan mos bo‘lishi shart`,
  })
  @IsArray({ message: 'scans — ro‘yxat' })
  @ArrayMinSize(1, { message: 'scans — kamida bitta skan' })
  @ArrayMaxSize(WHOLESALER_RETURN_SCANS_MAX, {
    message: `scans — ${WHOLESALER_RETURN_SCANS_MAX} tagacha`,
  })
  @ValidateNested({ each: true })
  @Type(() => WholesalerReturnScanDto)
  scans: WholesalerReturnScanDto[];
}

export class WholesalerReturnActCancelDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'Vakil kelmadi, akt qayta tuziladi',
    maxLength: WHOLESALER_RETURN_CANCEL_REASON_MAX,
  })
  @IsOptional()
  @Transform(toPlainTextOrNull)
  @IsString({ message: 'reason — matn' })
  @MaxLength(WHOLESALER_RETURN_CANCEL_REASON_MAX, {
    message: `reason — ${WHOLESALER_RETURN_CANCEL_REASON_MAX} belgigacha`,
  })
  reason?: string | null;
}

// ---------------------------------------------------------------- javoblar

const DATE_TIME = {
  type: String,
  format: 'date-time',
  example: '2026-12-18T09:15:00.000Z',
} as const;
const NULLABLE_DATE_TIME = { ...DATE_TIME, nullable: true } as const;

export class WholesalerReturnLineDto {
  @ApiProperty({
    example: 'RCV-12',
    description: '`RCV-…`, `RET-…` yoki `RR-…`',
  })
  id: string;
  @ApiProperty({ enum: WholesalerReturnLineSource })
  source: WholesalerReturnLineSource;
  @ApiProperty({ example: 'Vitamin kompleksi' }) productName: string;
  @ApiProperty({ example: 'VIT-60' }) sku: string;
  @ApiProperty({
    example: '4780012345678',
    description:
      'Skan kodi — shtrix-kod, yo‘q bo‘lsa SKU (bo‘shliqsiz, katta harf); hech qachon null emas',
  })
  barcode: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'PS-000098 · P-2026-11',
    description: 'Partiya: postavka raqami (+ partiya); qaytgan tovarda null',
  })
  lot: string | null;
  @ApiProperty({
    example: 'PS-000098',
    description: 'Asos: `PS-…` (qabul), `BA-…` (brak akti) yoki `RR-…`',
  })
  basis: string;
  @ApiProperty(NULLABLE_DATE_TIME) basisAt: Date | null;
  @ApiProperty({ nullable: true, type: String, example: '1284' })
  orderId: string | null;
  @ApiProperty({ nullable: true, type: String, example: '2 tasi ezilgan' })
  note: string | null;
  @ApiProperty({ example: 3 }) quantity: number;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-20',
    description: 'Olib ketish kuni (`RR-` qatorida, belgilangan bo‘lsa)',
  })
  pickupDate: string | null;
  @ApiProperty({ example: '901' }) variantId: string;
}

export class WholesalerReturnSignedScanDto {
  @ApiProperty({ example: 'OT-000001-imzoli.pdf' }) fileName: string;
  @ApiProperty({ example: 'application/pdf' }) contentType: string;
  @ApiProperty({ example: 182044 }) size: number;
  @ApiProperty(DATE_TIME) uploadedAt: Date;
}

export class WholesalerReturnActDto {
  @ApiProperty({ example: 'OT-000001', description: 'Yo‘lga shu qo‘yiladi' })
  id: string;
  @ApiProperty({ example: 'OT-000001' }) number: string;
  @ApiProperty({ example: '15' }) wholesalerId: string;
  @ApiProperty({
    example: 'Gadget Trade MChJ',
    description: 'Katalogdan; topilmasa `Optovik #<id>`',
  })
  wholesalerName: string;
  @ApiProperty({ enum: WholesalerReturnActStatus })
  status: WholesalerReturnActStatus;
  @ApiProperty(DATE_TIME) createdAt: Date;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Jasur T.',
    description: 'Tuzgan xodim (qisqa ism; topilmasa null)',
  })
  createdBy: string | null;
  @ApiProperty({ example: '61' }) createdById: string;
  @ApiProperty(NULLABLE_DATE_TIME) handedAt: Date | null;
  @ApiProperty({ nullable: true, type: String, example: 'Jasur T.' })
  handedBy: string | null;
  @ApiProperty({ nullable: true, type: String, example: '61' })
  handedById: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'Karimov Akmal' })
  representative: string | null;
  @ApiProperty({ nullable: true, type: String, example: '17/12' })
  proxyNo: string | null;
  @ApiProperty({ nullable: true, type: String, example: null })
  objection: string | null;
  @ApiProperty(NULLABLE_DATE_TIME) cancelledAt: Date | null;
  @ApiProperty({ example: 8, description: 'Jami dona' })
  totalQuantity: number;
  @ApiProperty({ example: 3, description: 'Brak (RCV + RET)' })
  defectQuantity: number;
  @ApiProperty({ example: 5, description: 'Qaytarib olish (RR)' })
  lotReturnQuantity: number;
  @ApiProperty({ type: WholesalerReturnSignedScanDto, nullable: true })
  signedScan: WholesalerReturnSignedScanDto | null;
  @ApiProperty({ type: [WholesalerReturnLineDto] })
  lines: WholesalerReturnLineDto[];
}

export class WholesalerReturnReadyGroupDto {
  @ApiProperty({ example: '15' }) wholesalerId: string;
  @ApiProperty({ example: 'Gadget Trade MChJ' }) wholesalerName: string;
  @ApiProperty({
    type: [WholesalerReturnLineDto],
    description: `Avval qaytarib olish (olib ketish kuni bo‘yicha), keyin brak (eskisi birinchi); ${WHOLESALER_RETURN_LINES_MAX} tagacha`,
  })
  lines: WholesalerReturnLineDto[];
}

/** Keyingi aktga tushadigan tovar — hozir doim bo‘sh ro‘yxat (frontend bloki yashiriladi). */
export class WholesalerReturnUpcomingDto {
  @ApiProperty({ example: 'Vitamin kompleksi' }) productName: string;
  @ApiProperty({ example: 2 }) quantity: number;
  @ApiProperty({ example: 'PS-000101' }) basis: string;
}

export class WholesalerReturnBoardDto {
  @ApiProperty({
    type: [WholesalerReturnReadyGroupDto],
    description: 'Eng eski asosli optovik birinchi; jami 2000 qatorgacha',
  })
  ready: WholesalerReturnReadyGroupDto[];
  @ApiProperty({
    type: [WholesalerReturnActDto],
    description: 'Imzo kutayotgan aktlar, eskisi birinchi (100 tagacha)',
  })
  acts: WholesalerReturnActDto[];
  @ApiProperty({ type: [WholesalerReturnUpcomingDto], example: [] })
  upcoming: WholesalerReturnUpcomingDto[];
  @ApiProperty({
    example: 4,
    description: 'Saralanmagan qaytgan posilkalar (javob bermasa 0)',
  })
  sortingReturns: number;
  @ApiProperty({
    type: [WholesalerReturnActDto],
    description:
      'Oxirgi 30 kunda topshirilganlar, yangisi birinchi (50 tagacha)',
  })
  handed: WholesalerReturnActDto[];
  @ApiProperty({ example: false, description: 'Chegaraga yetib qisqartirildi' })
  truncated: boolean;
}

export class WholesalerReturnSignedResultDto {
  @ApiProperty({ example: 'OT-000001' }) id: string;
  @ApiProperty({ type: WholesalerReturnSignedScanDto })
  signedScan: WholesalerReturnSignedScanDto;
}

// ---------------------------------------------------------------- PDF va imzoli skan (RPC)

/**
 * gateway → inventory: akt PDF. `wholesalerId` berilsa (optovik kabineti) — akt shu optovikniki bo‘lsin; bekor
 * qilingan, boshqaniki yoki yo‘q — 404 «Akt topilmadi» (TC5). Ombor (`wholesalerId` siz) — bekor qilinmagan har akt.
 */
export interface WholesalerReturnActPdfInput {
  id: string;
  wholesalerId?: string | null;
}

/** inventory → gateway: imzoli skan saqlanishi mumkin (akt topshirilgan, skan hali yo‘q) — kalit uchun akt ID si. */
export interface WholesalerReturnSignedCheckResult {
  /** Jadval ID si — fayl kaliti `private/wholesaler-return-acts/<actId>/…`. */
  actId: string;
  /** `OT-000001`. */
  number: string;
}

/** gateway → inventory: file-service saqlagan skan. `deadline` (ms) dan keyin kelgan buyruq yozilmaydi — 503. */
export interface WholesalerReturnSignedAttachInput {
  id: string;
  objectKey: string;
  fileName: string;
  contentType: string;
  size: number;
  actorId: string;
  deadline: number;
}

// ---------------------------------------------------------------- hodisalar (outbox → notification)

/** Akt tuzildi — optovik kabinetiga («vakilingiz ishonchnoma bilan kelsin»). Xodim ismi va vakil kirmaydi. */
export const WHOLESALER_RETURN_ACT_READY_EVENT =
  'inventory.wholesaler-return.act-ready';
/** Akt vakilga topshirildi. */
export const WHOLESALER_RETURN_ACT_HANDED_EVENT =
  'inventory.wholesaler-return.act-handed';
/** Akt bekor qilindi (faqat holat o‘zgarganda). */
export const WHOLESALER_RETURN_ACT_CANCELLED_EVENT =
  'inventory.wholesaler-return.act-cancelled';

interface WholesalerReturnActTotals {
  totalQuantity: number;
  defectQuantity: number;
  lotReturnQuantity: number;
}

export interface WholesalerReturnActReadyEvent extends WholesalerReturnActTotals {
  actId: string;
  /** `OT-000001`. */
  number: string;
  wholesalerId: string;
  /** Eng erta olib ketish kuni (`RR-` qatorlaridan, `YYYY-MM-DD`); yo‘q — null. */
  pickupDate: string | null;
  /** ISO 8601. */
  createdAt: string;
}

export interface WholesalerReturnActHandedEvent extends WholesalerReturnActTotals {
  actId: string;
  number: string;
  wholesalerId: string;
  /** Yopilgan qaytarib olish so‘rovlari (jadval ID lari). */
  requestIds: string[];
  /** ISO 8601. */
  handedAt: string;
}

export interface WholesalerReturnActCancelledEvent {
  actId: string;
  number: string;
  wholesalerId: string;
  /** ISO 8601. */
  cancelledAt: string;
}

// ---------------------------------------------------------------- topshirish natijasi va skan xatosi (RPC)

/**
 * Topshirish RPC javobi (R19): akt va shu chaqiruvda holat o‘zgardimi. Takroriy chaqiruv (akt allaqachon `HANDED`) —
 * o‘sha akt, `transitioned: false` (harakat va hodisasiz). Gateway `transitioned` ni audit uchun oladi, javobdan
 * olib tashlaydi.
 */
export interface WholesalerReturnHandoverResult {
  act: WholesalerReturnActDto;
  transitioned: boolean;
}

/** Skan kodidagi son farqi: aktda `expected`, skanerlangan `scanned`. */
export interface WholesalerReturnScanMismatch {
  code: string;
  expected: number;
  scanned: number;
}

/** Skan tekshiruvi natijasi: aktda yo‘q kodlar va son farqlari (kiritilgan / akt tartibida). */
export interface WholesalerReturnScanProblem {
  unknownCodes: string[];
  mismatches: WholesalerReturnScanMismatch[];
}

/** Skan xatosi turi (`extra.scanCheck`): aktda yo‘q kod (`WRONG_ITEM`) yoki son mos emas. */
export enum WholesalerReturnScanCheck {
  UNKNOWN_CODE = 'UNKNOWN_CODE',
  QUANTITY_MISMATCH = 'QUANTITY_MISMATCH',
}

/** `extra` dagi ro‘yxatlar chegarasi (javob va audit cheksiz o‘smasin). */
export const WHOLESALER_RETURN_SCAN_REPORT_MAX = 50;

/**
 * Skan xatosi (409) ning mashina o‘qiydigan qismi — `extra` (RPC filtri faqat oddiy qiymatlarni o‘tkazadi, shuning
 * uchun ro‘yxatlar JSON satr): `{scanCheck, unknownCodes: '["…"]', mismatches: '[{"code","expected","scanned"}]'}`.
 * Gateway `wholesalerReturnScanProblemOf` bilan o‘qib, `…handover-rejected` auditiga yozadi (R19).
 */
export function wholesalerReturnScanErrorExtra(
  problem: WholesalerReturnScanProblem,
): Record<string, string> {
  return {
    scanCheck: problem.unknownCodes.length
      ? WholesalerReturnScanCheck.UNKNOWN_CODE
      : WholesalerReturnScanCheck.QUANTITY_MISMATCH,
    unknownCodes: JSON.stringify(
      problem.unknownCodes.slice(0, WHOLESALER_RETURN_SCAN_REPORT_MAX),
    ),
    mismatches: JSON.stringify(
      problem.mismatches.slice(0, WHOLESALER_RETURN_SCAN_REPORT_MAX),
    ),
  };
}

/** `extra` (yoki xato javobi) dan skan xatosi; boshqa xato — null. Noto‘g‘ri elementlar tashlanadi. */
export function wholesalerReturnScanProblemOf(
  extra: unknown,
): WholesalerReturnScanProblem | null {
  if (!extra || typeof extra !== 'object') return null;
  const raw = extra as Record<string, unknown>;
  if (
    !Object.values(WholesalerReturnScanCheck).includes(
      raw.scanCheck as WholesalerReturnScanCheck,
    )
  )
    return null;
  const list = (value: unknown): unknown[] => {
    try {
      const parsed: unknown =
        typeof value === 'string' ? JSON.parse(value) : null;
      return Array.isArray(parsed)
        ? parsed.slice(0, WHOLESALER_RETURN_SCAN_REPORT_MAX)
        : [];
    } catch {
      return [];
    }
  };
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  return {
    unknownCodes: list(raw.unknownCodes).filter(
      (code): code is string => typeof code === 'string',
    ),
    mismatches: list(raw.mismatches)
      .filter(
        (item): item is WholesalerReturnScanMismatch =>
          !!item &&
          typeof item === 'object' &&
          typeof (item as WholesalerReturnScanMismatch).code === 'string' &&
          count((item as WholesalerReturnScanMismatch).expected) &&
          count((item as WholesalerReturnScanMismatch).scanned),
      )
      .map(({ code, expected, scanned }) => ({ code, expected, scanned })),
  };
}
