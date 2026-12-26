import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { LateSummaryDto, RemittanceDayDto } from './finance-reconciliation.dto';

/**
 * BE-62 («Moliya hisoblari va Elchi hisobi»): BE-22 ledger hisoblari — turlar bo‘yicha jami, egalar, yozuvlar va
 * MOL-1 tekshiruvi (kechki va jonli) hamda Elchi hisobi — Elchi’dan kutilayotgan pul yosh guruhlari bilan, ledger
 * ko‘prigi, ELCHI balansi, o‘tkazmalar va tarif farqi (Q78). Faqat o‘qish: ledger yozuvlari o‘zgarmaydi.
 * Pul — butun so‘m (JSON raqam); ishora: + — hisob egasiga tegishli, − — hisob egasidan qarz. Kunlar — Toshkent
 * `YYYY-MM-DD`.
 */
export const FINANCE_ACCOUNTS_RPC = {
  /** Hisob turlari jami, egalar sahifasi, oxirgi kechki tekshiruv. */
  OVERVIEW: 'finance.accounts.overview',
  /** Bitta hisob yozuvlari va jonli MOL-1 tekshiruvi. */
  ENTRIES: 'finance.accounts.entries',
  /** Elchi hisobi: kutilayotgan pul, ledger ko‘prigi, ELCHI balansi, o‘tkazmalar. */
  ELCHI: 'finance.elchi-account.summary',
  /** Elchi’dan puli kelmagan posilkalar (yosh guruhi bo‘yicha). */
  ELCHI_PARCELS: 'finance.elchi-account.parcels',
  /** Q78: Elchi tarifi va ledger yashirin yetkazish farqi. */
  ELCHI_TARIFF_GAPS: 'finance.elchi-account.tariff-gaps',
} as const;

/** Ledger hisob turlari (BE-22 `chk_finance_account_type`); tartib — ko‘rsatish tartibi ham. */
export enum FinanceAccountType {
  PLATFORM_SERVICE = 'PLATFORM_SERVICE',
  CALL_CENTER = 'CALL_CENTER',
  WHOLESALER = 'WHOLESALER',
  AFFILIATE = 'AFFILIATE',
  /** BE-81: YaTT operator haqi — egasi operator; qo‘ng‘iroq markazi qatoridan ajraladi. */
  OPERATOR = 'OPERATOR',
  ELCHI = 'ELCHI',
  TAX = 'TAX',
  /** Mijoz naqd puli kliringi — texnik hisob [taklif]; usiz Σ balans 0 bo‘lmaydi. */
  COD_CLEARING = 'COD_CLEARING',
}

/** Ledger yozuvi holati (`chk_finance_entry_state`). */
export enum LedgerEntryState {
  HOLD = 'HOLD',
  AVAILABLE = 'AVAILABLE',
  REVERSED = 'REVERSED',
}

/** Jurnal turi (`chk_finance_journal_kind`). */
export enum LedgerJournalKind {
  ORDER_DELIVERED = 'ORDER_DELIVERED',
  ORDER_REFUSED = 'ORDER_REFUSED',
  ORDER_REVERSAL = 'ORDER_REVERSAL',
  ELCHI_SETTLEMENT = 'ELCHI_SETTLEMENT',
  WITHDRAWAL_PAID = 'WITHDRAWAL_PAID',
  WHOLESALER_PAID = 'WHOLESALER_PAID',
  /** BE-118: pullik saqlash — optovik va kun bo‘yicha bitta jurnal, buyurtmasiz. */
  STORAGE_FEE = 'STORAGE_FEE',
  /** BE-120: optovikka erta to‘lov — so‘rov bo‘yicha bitta jurnal, buyurtmasiz. */
  EARLY_PAYMENT = 'EARLY_PAYMENT',
  /** BE-81: YaTT operator haqi — yetkazilgan buyurtmaga bitta jurnal (CALL_CENTER −, OPERATOR +). */
  OPERATOR_FEE = 'OPERATOR_FEE',
}

/** Yozuv qatori turi (`chk_finance_entry_line_kind`, 19 ta). */
export enum LedgerLineKind {
  WHOLESALER_BASE = 'WHOLESALER_BASE',
  AFFILIATE_FEE = 'AFFILIATE_FEE',
  AFFILIATE_MARKUP = 'AFFILIATE_MARKUP',
  CALL_CENTER_FEE = 'CALL_CENTER_FEE',
  PLATFORM_SERVICE = 'PLATFORM_SERVICE',
  PLATFORM_MARKUP = 'PLATFORM_MARKUP',
  HIDDEN_DELIVERY = 'HIDDEN_DELIVERY',
  REFUSAL_FEE = 'REFUSAL_FEE',
  COD_RECEIVABLE = 'COD_RECEIVABLE',
  ELCHI_KEPT = 'ELCHI_KEPT',
  /** BE-54 (2.5-7): Elchi o‘tkazmasidagi yetkazish yaxlitlash qoldig‘i — PLATFORM_SERVICE +, COD_CLEARING − */
  DELIVERY_ROUNDING = 'DELIVERY_ROUNDING',
  WITHDRAWAL = 'WITHDRAWAL',
  WITHDRAWAL_TAX = 'WITHDRAWAL_TAX',
  WITHDRAWAL_NET = 'WITHDRAWAL_NET',
  WHOLESALER_PAYOUT = 'WHOLESALER_PAYOUT',
  /** BE-118 (OMB-9): saqlash xizmati — WHOLESALER −, PLATFORM_SERVICE + */
  STORAGE_FEE = 'STORAGE_FEE',
  /** BE-120 (MOL-10): erta to‘lov — WHOLESALER −so‘ralgan summa, COD_CLEARING +o‘tkazilgani */
  EARLY_PAYMENT = 'EARLY_PAYMENT',
  /** BE-120: erta to‘lov foizi — PLATFORM_SERVICE + */
  EARLY_PAYMENT_FEE = 'EARLY_PAYMENT_FEE',
  /** BE-81: YaTT operator haqi — CALL_CENTER −, OPERATOR + */
  OPERATOR_FEE = 'OPERATOR_FEE',
}

/**
 * Elchi’dan puli kelmagan posilka yoshi guruhi [taklif]: 0–2 / 3–7 / 8+ kun (kartadagi «7+» 3–7 bilan ustma-ust).
 * Qiymatlar URL da xavfsiz: `8+` so‘rov satrida `"8 "` bo‘lib qolardi.
 */
export enum ElchiAgeBucket {
  D0_2 = 'D0_2',
  D3_7 = 'D3_7',
  D8_PLUS = 'D8_PLUS',
}

/**
 * Posilka holati: NOT_REPORTED — Elchi hali xabar bermagan (o‘tkazma qatori yo‘q), PARTIAL — ochiq qisman o‘tkazma,
 * PENDING — o‘tkazma qatori bor, puli hali kelmagan.
 */
export enum ElchiParcelState {
  NOT_REPORTED = 'NOT_REPORTED',
  PENDING = 'PENDING',
  PARTIAL = 'PARTIAL',
}

/** Q78 tarif farqi holati: MATCHED — o‘tkazma keldi (haqiqiy farq), OPEN — kelmagan (taxminiy farq). */
export enum ElchiTariffGapState {
  MATCHED = 'MATCHED',
  OPEN = 'OPEN',
}

/** Egasi bor hisob turlari (`chk_finance_account_owner`): optovik, sotuvchi, YaTT operator; qolganlari — bitta tizim hisobi. */
export const FINANCE_OWNER_ACCOUNT_TYPES: readonly FinanceAccountType[] = [
  FinanceAccountType.WHOLESALER,
  FinanceAccountType.AFFILIATE,
  FinanceAccountType.OPERATOR,
];

export function isOwnerAccountType(type: unknown): boolean {
  return FINANCE_OWNER_ACCOUNT_TYPES.includes(type as FinanceAccountType);
}

/**
 * Tizim hisobi (egasi yo‘q) uchun yo‘ldagi `ownerId` o‘rni [taklif]: URL da xavfsiz va hech qachon haqiqiy ID emas
 * (bo‘sh segment yo‘lni buzardi). JSON javobda tizim hisobining `ownerId` si doim null.
 */
export const SYSTEM_OWNER = '-';

export const FINANCE_ACCOUNT_TYPE_INVALID = 'Hisob turi noto‘g‘ri';
export const FINANCE_ACCOUNT_OWNER_INVALID =
  'ownerId: tizim hisobi uchun «-», optovik, sotuvchi va operator uchun raqam';

const ACCOUNT_TYPES = Object.values(FinanceAccountType) as string[];
const OWNER_ID = /^\d{1,19}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Yo‘ldagi `{type}/{ownerId}` → bazadagi `owner_id`: WHOLESALER/AFFILIATE/OPERATOR — raqam (1–19 ta), o‘zi qaytadi; tizim
 * hisoblari — faqat `SYSTEM_OWNER` («-»), `''` qaytadi. Aks holda 400 (gateway handlerida ham, finance’da ham).
 */
export function parseAccountOwner(type: unknown, ownerId: unknown): string {
  if (typeof type !== 'string' || !ACCOUNT_TYPES.includes(type))
    throw new BadRequestException(FINANCE_ACCOUNT_TYPE_INVALID);
  const owner = typeof ownerId === 'string' ? ownerId : '';
  if (isOwnerAccountType(type)) {
    if (OWNER_ID.test(owner)) return owner;
  } else if (owner === SYSTEM_OWNER) return '';
  throw new BadRequestException(FINANCE_ACCOUNT_OWNER_INVALID);
}

export interface ElchiAgeBucketRange {
  readonly bucket: ElchiAgeBucket;
  readonly minDays: number;
  /** Oxirgi guruhda null (yuqori chegara yo‘q). */
  readonly maxDays: number | null;
}

/**
 * Yosh guruhlari chegaralari (kun, ikkala chegara kiradi) [taklif]. D3_7.minDays = finance `LATE_AFTER_DAYS` + 1:
 * D3_7 ∪ D8_PLUS — aynan sverkadagi kechikkanlar (`GET …/reconciliation/late`).
 */
export const ELCHI_AGE_BUCKETS: readonly ElchiAgeBucketRange[] = [
  { bucket: ElchiAgeBucket.D0_2, minDays: 0, maxDays: 2 },
  { bucket: ElchiAgeBucket.D3_7, minDays: 3, maxDays: 7 },
  { bucket: ElchiAgeBucket.D8_PLUS, minDays: 8, maxDays: null },
];

/** Yosh (Toshkent kalendar kuni) → guruh: ≤ 2 (manfiy ham — soat farqi) D0_2, ≤ 7 D3_7, qolgani D8_PLUS. */
export function elchiAgeBucket(ageDays: number): ElchiAgeBucket {
  const range =
    ELCHI_AGE_BUCKETS.find((b) => b.maxDays === null || ageDays <= b.maxDays) ??
    ELCHI_AGE_BUCKETS[ELCHI_AGE_BUCKETS.length - 1];
  return range.bucket;
}

/** Sahifadagi qatorlar: default va eng ko‘pi (repo qoidasi, `limit ≤ 100`). */
export const FINANCE_ACCOUNTS_DEFAULT_LIMIT = 20;
export const FINANCE_ACCOUNTS_MAX_LIMIT = 100;

// ------------------------------------------------------------------ so‘rovlar

/**
 * Sahifalash: `page` ≥ 1 (default 1), `limit` 1..100 (default 20) — default qiymatlarni finance qo‘yadi; offset xavfsiz
 * butun son bo‘lmasa finance 400 «page juda katta» beradi.
 */
export class FinanceAccountsPagingQueryDto {
  @ApiPropertyOptional({
    example: 1,
    default: 1,
    minimum: 1,
    description: 'Sahifa (1 dan)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    example: FINANCE_ACCOUNTS_DEFAULT_LIMIT,
    default: FINANCE_ACCOUNTS_DEFAULT_LIMIT,
    minimum: 1,
    maximum: FINANCE_ACCOUNTS_MAX_LIMIT,
    description: 'Sahifadagi qatorlar soni',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(FINANCE_ACCOUNTS_MAX_LIMIT)
  limit?: number;
}

/** `GET /admin/finance/accounts`. FE havolasi `/finance/accounts?sotuvchi=42` → `?type=AFFILIATE&ownerId=42`. */
export class FinanceAccountsQueryDto extends FinanceAccountsPagingQueryDto {
  @ApiPropertyOptional({
    enum: FinanceAccountType,
    example: FinanceAccountType.AFFILIATE,
    description:
      'Hisob turi; WHOLESALER, AFFILIATE yoki OPERATOR bo‘lsa javobda egalar sahifasi (`owners`) ham keladi',
  })
  @IsOptional()
  @IsEnum(FinanceAccountType)
  type?: FinanceAccountType;

  @ApiPropertyOptional({
    example: '42',
    description:
      'Optovik, sotuvchi yoki operator ID si (aniq); faqat type=WHOLESALER, AFFILIATE yoki OPERATOR bilan — aks holda 400 «ownerId faqat WHOLESALER, AFFILIATE yoki OPERATOR bilan»',
  })
  @IsOptional()
  @Matches(OWNER_ID)
  ownerId?: string;
}

/** `GET /admin/finance/accounts/{type}/{ownerId}/entries`: filtrlar, tartib — `createdAt` kamayishi, keyin `id`. */
export class FinanceAccountEntriesQueryDto extends FinanceAccountsPagingQueryDto {
  @ApiPropertyOptional({
    enum: LedgerEntryState,
    example: LedgerEntryState.HOLD,
    description: 'Yozuv holati',
  })
  @IsOptional()
  @IsEnum(LedgerEntryState)
  state?: LedgerEntryState;

  @ApiPropertyOptional({
    enum: LedgerJournalKind,
    example: LedgerJournalKind.ORDER_DELIVERED,
    description: 'Jurnal turi',
  })
  @IsOptional()
  @IsEnum(LedgerJournalKind)
  journalKind?: LedgerJournalKind;

  @ApiPropertyOptional({
    example: '2027-01-01',
    description:
      'Yozuv yaratilgan Toshkent kuni, kiradi [taklif: ishlov vaqti — indeks bo‘yicha]; 2000-01-01 dan oldin emas, from ≤ to',
  })
  @IsOptional()
  @Matches(DAY)
  from?: string;

  @ApiPropertyOptional({
    example: '2027-01-17',
    description: 'Yozuv yaratilgan Toshkent kuni, kiradi',
  })
  @IsOptional()
  @Matches(DAY)
  to?: string;

  @ApiPropertyOptional({
    example: 'L-1183',
    description:
      'Aniq qidiruv: buyurtma ID si yoki raqami (buyurtmaning hamma jurnallari — yetkazildi, hisob-kitob, qaytarish) yoki faqat WITHDRAWAL_PAID / WHOLESALER_PAID / STORAGE_FEE / EARLY_PAYMENT manbasi (`withdrawal:15`, `settlement:7`, `early-payment:12`)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  search?: string;
}

/** `GET /admin/finance/elchi-account`: faqat o‘tkazmalar oynasi; kutilayotgan pul — hamma yoshdagi posilkalar. */
export class ElchiAccountQueryDto {
  @ApiPropertyOptional({
    example: '2026-12-19',
    description:
      'O‘tkazmalar oynasi boshi (Toshkent kuni, kiradi); default — to − 29 kun [taklif]; davr 366 kundan oshmasin',
  })
  @IsOptional()
  @Matches(DAY)
  from?: string;

  @ApiPropertyOptional({
    example: '2027-01-17',
    description:
      'O‘tkazmalar oynasi oxiri (Toshkent kuni, kiradi); default — bugun',
  })
  @IsOptional()
  @Matches(DAY)
  to?: string;
}

/** `GET /admin/finance/elchi-account/parcels` [taklif]: puli kelmagan posilkalar, eng eskisi birinchi. */
export class ElchiParcelsQueryDto extends FinanceAccountsPagingQueryDto {
  @ApiPropertyOptional({
    enum: ElchiAgeBucket,
    example: ElchiAgeBucket.D3_7,
    description:
      'Yosh guruhi: D0_2 — 0–2 kun, D3_7 — 3–7 kun, D8_PLUS — 8 kun va ko‘p',
  })
  @IsOptional()
  @IsEnum(ElchiAgeBucket)
  bucket?: ElchiAgeBucket;

  @ApiPropertyOptional({
    example: 'L-1183',
    description: 'Buyurtma ID si, raqami yoki trek (aniq, sverkadagi kabi)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  search?: string;
}

/** `GET /admin/finance/elchi-account/tariff-gaps` [taklif] (Q78): yetkazilgan kun oynasi, eng yangisi birinchi. */
export class ElchiTariffGapsQueryDto extends FinanceAccountsPagingQueryDto {
  @ApiPropertyOptional({
    example: '2026-12-19',
    description:
      'Yetkazilgan Toshkent kuni, kiradi; default — to − 29 kun [taklif]; davr 366 kundan oshmasin',
  })
  @IsOptional()
  @Matches(DAY)
  from?: string;

  @ApiPropertyOptional({
    example: '2027-01-17',
    description: 'Yetkazilgan Toshkent kuni, kiradi; default — bugun',
  })
  @IsOptional()
  @Matches(DAY)
  to?: string;

  @ApiPropertyOptional({
    enum: ElchiTariffGapState,
    example: ElchiTariffGapState.OPEN,
    description: 'MATCHED — o‘tkazma keldi, OPEN — hali kelmagan',
  })
  @IsOptional()
  @IsEnum(ElchiTariffGapState)
  state?: ElchiTariffGapState;

  @ApiPropertyOptional({
    example: 'L-1184',
    description: 'Buyurtma ID si yoki raqami (aniq)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  search?: string;
}

// ------------------------------------------------------------------ hisoblar

export class FinanceAccountTypeTotalDto {
  @ApiProperty({
    enum: FinanceAccountType,
    example: FinanceAccountType.WHOLESALER,
  })
  type: FinanceAccountType;

  @ApiProperty({
    example: true,
    description:
      'Egasi bor tur (WHOLESALER, AFFILIATE): hisoblar ega bo‘yicha — `owners` sahifasi; qolganlari — bitta tizim hisobi',
  })
  ownerScoped: boolean;

  @ApiProperty({
    example: false,
    description:
      'Texnik hisob — faqat COD_CLEARING («Mijoz puli (kliring)») [taklif]; FE uni alohida ko‘rsatishi yoki yashirishi mumkin',
  })
  technical: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description:
      'Tizim hisobi ID si; egasi bor turda yoki hisob hali yaratilmagan bo‘lsa null',
  })
  accountId: string | null;

  @ApiProperty({ example: 1, description: 'Shu turdagi hisoblar soni' })
  accountCount: number;

  @ApiProperty({
    example: 140000,
    description:
      'HOLD qoldig‘i (kesh `hold_balance` yig‘indisi), so‘m; + — hisob egasiga tegishli, − — undan qarz',
  })
  hold: number;

  @ApiProperty({ example: 0, description: 'AVAILABLE qoldig‘i (kesh), so‘m' })
  available: number;

  @ApiProperty({
    example: 140000,
    description: 'Balans = hold + available, so‘m',
  })
  balance: number;

  @ApiProperty({
    example: 0,
    description:
      'Qaytarish bilan bekor qilingan asl yozuvlar (REVERSED) yig‘indisi, asl ishorasi bilan (= −Σ ko‘zgu yozuvlar), so‘m; `balance` ga kirmaydi — ma’lumot uchun',
  })
  reversed: number;

  @ApiProperty({
    example: 0,
    description:
      'Lid haqi ushlab turilgan (fee_hold HELD/CANCELLED) sotuvchi HOLD yozuvlari, so‘m — `hold` ning bir qismi, ochilmasligi mumkin; AFFILIATE dan boshqa turlarda 0',
  })
  feeHeld: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: null,
    description:
      'Oxirgi kechki tekshiruvda shu tur hisoblari farqlari yig‘indisi, so‘m; tekshiruv hali bo‘lmagan bo‘lsa null',
  })
  nightlyDiff: number | null;
}

export class FinanceAccountTotalsDto {
  @ApiProperty({ example: 65000, description: 'Σ HOLD (hamma hisoblar), so‘m' })
  hold: number;

  @ApiProperty({
    example: -65000,
    description: 'Σ AVAILABLE (hamma hisoblar), so‘m',
  })
  available: number;

  @ApiProperty({
    example: 0,
    description:
      'Σ balans (hamma hisoblar), so‘m — har jurnal yig‘indisi 0, shuning uchun 0',
  })
  balance: number;

  @ApiProperty({
    example: 0,
    description: 'Σ reversed (hamma hisoblar), so‘m — 0 bo‘lishi kerak',
  })
  reversed: number;

  @ApiProperty({
    example: true,
    description:
      'Jonli tekshiruv: Σ balance = 0 va Σ reversed = 0; false — keshda siljish bor',
  })
  zeroSum: boolean;
}

/** Kechki tekshiruvdagi farqi bor hisob (`balance_check.details.accounts`). */
export class FinanceAccountDiffDto {
  @ApiProperty({ example: '3' }) accountId: string;
  @ApiProperty({
    enum: FinanceAccountType,
    example: FinanceAccountType.CALL_CENTER,
  })
  type: FinanceAccountType;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'Optovik yoki sotuvchi ID si; tizim hisobida null',
  })
  ownerId: string | null;

  @ApiProperty({ example: 5, description: 'Kesh HOLD qoldig‘i, so‘m' })
  hold: number;

  @ApiProperty({ example: 0, description: 'Σ HOLD yozuvlar, so‘m' })
  holdSum: number;

  @ApiProperty({ example: 24000, description: 'Kesh AVAILABLE qoldig‘i, so‘m' })
  available: number;

  @ApiProperty({ example: 24000, description: 'Σ AVAILABLE yozuvlar, so‘m' })
  availableSum: number;

  @ApiProperty({
    example: 0,
    description: 'Σ REVERSED yozuvlar (asl + ko‘zgu), so‘m — 0 bo‘lishi kerak',
  })
  reversedSum: number;

  @ApiProperty({
    example: 5,
    description:
      '|hold − holdSum| + |available − availableSum| + |reversedSum|, so‘m',
  })
  diff: number;
}

/** Oxirgi kechki balans tekshiruvi (MOL-1; har kuni 03:00 Toshkent). */
export class FinanceBalanceCheckDto {
  @ApiProperty({ example: '12', description: 'Tekshiruv ID si' })
  id: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-16T22:00:00.000Z',
  })
  startedAt: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2027-01-16T22:00:03.000Z',
  })
  finishedAt: Date | null;

  @ApiProperty({
    example: true,
    description:
      'Farq yo‘q: hisob keshi = yozuvlar yig‘indisi, har jurnal 0, yetkazildi jurnalida sotuv summasi mos',
  })
  ok: boolean;

  @ApiProperty({
    example: 0,
    description:
      'Umumiy mutlaq farq, so‘m (hisoblar, jurnallar va sotuv summasi farqlari)',
  })
  diffAbsTotal: number;

  @ApiProperty({
    example: false,
    description:
      'Eskirgan: tekshiruv tugaganiga 26 soatdan oshgan [taklif] — kechki tekshiruv ishlamay qolgan bo‘lishi mumkin',
  })
  stale: boolean;

  @ApiProperty({ example: 0, description: 'Farqi bor hisoblar soni' })
  accountDiffCount: number;

  @ApiProperty({
    type: [FinanceAccountDiffDto],
    description:
      'Farqi bor hisoblar — ko‘pi bilan 100 ta, farq kamayishi tartibida',
  })
  accountDiffs: FinanceAccountDiffDto[];

  @ApiProperty({
    example: 0,
    description:
      'Yig‘indisi 0 bo‘lmagan jurnallar soni — hisob farqisiz `ok: false` ni izohlaydi',
  })
  unbalancedJournalCount: number;

  @ApiProperty({
    example: 0,
    description:
      'Yetkazildi jurnalida sotuv summasi qatorlar yig‘indisiga mos kelmaganlar soni',
  })
  grossMismatchCount: number;

  @ApiProperty({
    example: 3,
    description:
      'Tekshiruv paytida yopilmagan Elchi o‘tkazma qatorlari — faqat ma’lumot, `ok` ga ta’sir qilmaydi',
  })
  openRemittanceCount: number;
}

/** Bitta hisob: egalar sahifasi qatori va yozuvlar sarlavhasi. */
export class FinanceAccountDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: '7',
    description:
      'Hisob ID si; hisob hali yaratilmagan bo‘lsa (yozuvi yo‘q ega) null [taklif: 200, nollar]',
  })
  accountId: string | null;

  @ApiProperty({
    enum: FinanceAccountType,
    example: FinanceAccountType.AFFILIATE,
  })
  type: FinanceAccountType;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '42',
    description: 'Optovik yoki sotuvchi ID si; tizim hisobida null',
  })
  ownerId: string | null;

  @ApiProperty({ example: 65000, description: 'HOLD qoldig‘i (kesh), so‘m' })
  hold: number;

  @ApiProperty({
    example: 65000,
    description: 'AVAILABLE qoldig‘i (kesh), so‘m',
  })
  available: number;

  @ApiProperty({
    example: 130000,
    description: 'Balans = hold + available, so‘m',
  })
  balance: number;

  @ApiProperty({
    example: 65000,
    description:
      'Qaytarish bilan bekor qilingan asl yozuvlar yig‘indisi, asl ishorasi bilan, so‘m; `balance` ga kirmaydi',
  })
  reversed: number;

  @ApiProperty({
    example: 65000,
    description:
      'Lid haqi ushlab turilgan (fee_hold HELD/CANCELLED) HOLD yozuvlari, so‘m; AFFILIATE dan boshqa turlarda 0',
  })
  feeHeld: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0,
    description:
      'Oxirgi kechki tekshiruvdagi farq, so‘m: ro‘yxatda bo‘lsa — farqi; ro‘yxatda yo‘q va hisob tekshiruvdan oldin yaratilgan — 0; tekshiruv yo‘q yoki hisob undan yangi — null',
  })
  nightlyDiff: number | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2027-01-12T10:00:01.000Z',
    description:
      'Hisob yaratilgan vaqt (birinchi yozuvi bilan); hisob yo‘q — null',
  })
  createdAt: Date | null;
}

/** Egalar sahifasi: balans kamayishi, keyin hisob ID si bo‘yicha [taklif]; noma’lum ega — `total: 0`. */
export class FinanceAccountPageDto {
  @ApiProperty({ type: [FinanceAccountDto] }) items: FinanceAccountDto[];
  @ApiProperty({ example: 1 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

export class FinanceAccountsDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-17T06:00:00.000Z',
  })
  generatedAt: Date;

  @ApiProperty({
    type: [FinanceAccountTypeTotalDto],
    description:
      'Har tur bo‘yicha jami — doim 8 qator, `FinanceAccountType` tartibida; hisobi yo‘q turda nollar',
  })
  types: FinanceAccountTypeTotalDto[];

  @ApiProperty({ type: FinanceAccountTotalsDto })
  totals: FinanceAccountTotalsDto;

  @ApiProperty({
    type: FinanceBalanceCheckDto,
    nullable: true,
    description: 'Oxirgi kechki balans tekshiruvi; hali bo‘lmagan bo‘lsa null',
  })
  check: FinanceBalanceCheckDto | null;

  @ApiProperty({
    type: FinanceAccountPageDto,
    nullable: true,
    description:
      'Egalar sahifasi — faqat type=WHOLESALER, AFFILIATE yoki OPERATOR so‘ralganda; aks holda null',
  })
  owners: FinanceAccountPageDto | null;
}

/** Jonli MOL-1 tekshiruvi — butun hisob bo‘yicha (filtrlarsiz), yozuvlar bilan bir snapshotda. */
export class FinanceAccountVerificationDto {
  @ApiProperty({
    example: 4,
    description: 'Hisobdagi hamma yozuvlar soni (filtrlarsiz)',
  })
  entries: number;

  @ApiProperty({
    example: 65000,
    description:
      'Σ HOLD yozuvlar, so‘m — `account.hold` ga teng bo‘lishi kerak',
  })
  holdSum: number;

  @ApiProperty({
    example: 65000,
    description:
      'Σ AVAILABLE yozuvlar, so‘m — `account.available` ga teng bo‘lishi kerak',
  })
  availableSum: number;

  @ApiProperty({
    example: 0,
    description: 'Σ REVERSED yozuvlar (asl + ko‘zgu), so‘m — 0 bo‘lishi kerak',
  })
  reversedSum: number;

  @ApiProperty({
    example: 130000,
    description:
      'Σ hamma yozuvlar, so‘m — `account.balance` ga teng bo‘lishi kerak',
  })
  entriesSum: number;

  @ApiProperty({
    example: 0,
    description:
      '|hold − holdSum| + |available − availableSum| + |reversedSum|, so‘m',
  })
  diff: number;

  @ApiProperty({ example: true, description: 'diff = 0' })
  ok: boolean;
}

export class FinanceAccountEntryDto {
  @ApiProperty({ example: '17', description: 'Yozuv ID si' })
  id: string;

  @ApiProperty({ example: '5' }) journalId: string;
  @ApiProperty({
    enum: LedgerJournalKind,
    example: LedgerJournalKind.ORDER_DELIVERED,
  })
  journalKind: LedgerJournalKind;

  @ApiProperty({
    enum: LedgerLineKind,
    example: LedgerLineKind.AFFILIATE_FEE,
  })
  lineKind: LedgerLineKind;

  @ApiProperty({ enum: LedgerEntryState, example: LedgerEntryState.AVAILABLE })
  state: LedgerEntryState;

  @ApiProperty({
    example: 65000,
    description:
      'Summa ishorasi bilan, so‘m: + — hisob egasiga, − — undan; ko‘zgu (qaytarish) yozuvi — aslining minusi',
  })
  amount: number;

  @ApiProperty({
    example: 0,
    description:
      'Buyurtmadagi tovar qatori tartibi (0 dan); buyurtmaga bir marta yoziladigan qatorlarda 0',
  })
  itemSeq: number;

  @ApiProperty({ type: String, nullable: true, example: '88' })
  productId: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 1,
    description: 'Tovar soni; COD, to‘lov va ko‘zgu yozuvlarida null',
  })
  quantity: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '501',
    description: 'Buyurtma ID si; pul yechish va optovik o‘tkazmasida null',
  })
  orderId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'L-1183',
    description:
      'Buyurtma raqami; jurnalda bo‘lmasa — shu buyurtmaning boshqa jurnallaridan; pul yechish va optovik o‘tkazmasida null',
  })
  orderNumber: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '9001',
    description:
      'Lid ID si; jurnalda bo‘lmasa — shu buyurtmaning boshqa jurnallaridan; pul yechish va optovik o‘tkazmasida null',
  })
  leadId: string | null;

  @ApiProperty({
    example: '501',
    description:
      'Jurnal manbasi: buyurtma ID si, qaytarish so‘rovi ID si, `withdrawal:<id>` yoki `settlement:<id>`',
  })
  referenceId: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'Ko‘zgu yozuvida — bekor qilingan asl yozuv ID si',
  })
  reversesEntryId: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-12T10:00:00.000Z',
    description:
      'Jurnalning biznes vaqti (yetkazildi, rad etildi, qaytarildi; hisob-kitob va to‘lovlarda — yozilgan vaqt)',
  })
  occurredAt: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-12T10:00:01.000Z',
    description: 'Yozuv yaratilgan vaqt (kun filtri shu bo‘yicha)',
  })
  createdAt: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2027-01-16T06:00:00.000Z',
    description: 'HOLD → AVAILABLE o‘tgan vaqt',
  })
  availableAt: Date | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: null,
    description: 'Qaytarish bilan bekor qilingan vaqt',
  })
  reversedAt: Date | null;

  @ApiProperty({
    enum: ['HELD', 'CANCELLED'],
    type: String,
    nullable: true,
    example: null,
    description:
      'Faqat AFFILIATE: lid haqi ushlab turilgan (fee_hold HELD/CANCELLED) — HOLD nega ochilmasligini izohlaydi; aks holda null',
  })
  feeHoldStatus: 'HELD' | 'CANCELLED' | null;
}

export class FinanceAccountEntryPageDto {
  @ApiProperty({ type: FinanceAccountDto }) account: FinanceAccountDto;
  @ApiProperty({ type: FinanceAccountVerificationDto })
  verification: FinanceAccountVerificationDto;

  @ApiProperty({
    type: [FinanceAccountEntryDto],
    description: 'Yozuvlar: yaratilgan vaqt kamayishi, keyin ID bo‘yicha',
  })
  items: FinanceAccountEntryDto[];

  @ApiProperty({ example: 4, description: 'Filtrlangan yozuvlar soni' })
  total: number;

  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

// ------------------------------------------------------------------ Elchi hisobi

export class ElchiMoneyCountDto {
  @ApiProperty({ example: 1, description: 'Posilkalar (buyurtmalar) soni' })
  count: number;

  @ApiProperty({ example: 251000, description: 'Summa, so‘m' })
  amount: number;
}

/** Ochiq farq (MISMATCH) yoki hal qilingan qatorlar — puli HOLD da qoladi (hal qilish pul ko‘chirmaydi). */
export class ElchiStuckDto {
  @ApiProperty({ example: 1, description: 'Posilkalar (buyurtmalar) soni' })
  count: number;

  @ApiProperty({
    example: 251000,
    description: 'Σ kutilgan o‘tkazma (tizim hisobi), so‘m',
  })
  expected: number;

  @ApiProperty({ example: 200000, description: 'Σ Elchi o‘tkazgani, so‘m' })
  paid: number;
}

export class ElchiAgeBucketDto {
  @ApiProperty({ enum: ElchiAgeBucket, example: ElchiAgeBucket.D3_7 })
  bucket: ElchiAgeBucket;

  @ApiProperty({ example: 3, description: 'Eng kam yosh, kun (kiradi)' })
  minDays: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 7,
    description: 'Eng ko‘p yosh, kun (kiradi); oxirgi guruhda null',
  })
  maxDays: number | null;

  @ApiProperty({
    example: true,
    description:
      'Kechikkan guruh (yetkazilganiga 2 kundan oshgan) — `late` ga kiradi',
  })
  late: boolean;

  @ApiProperty({ example: 3, description: 'Posilkalar soni' })
  count: number;

  @ApiProperty({
    example: 653000,
    description: 'Qoldiq (kutilgan − o‘tkazilgan), so‘m',
  })
  amount: number;
}

/** «Elchi’dan kutilayotgan» — sverka bilan bir xil qoidalar (yetkazilgan, puli ochilmagan, qaytarilmagan). */
export class ElchiAwaitingDto {
  @ApiProperty({ example: 5, description: 'Puli to‘liq kelmagan posilkalar' })
  count: number;

  @ApiProperty({
    example: 1155000,
    description:
      'Σ qoldiq (kutilgan − o‘tkazilgan), hamma yoshdagi posilkalar, so‘m',
  })
  amount: number;

  @ApiProperty({
    type: [ElchiAgeBucketDto],
    description: 'Yosh guruhlari — doim 3 ta: D0_2, D3_7, D8_PLUS [taklif]',
  })
  buckets: ElchiAgeBucketDto[];

  @ApiProperty({
    type: LateSummaryDto,
    description:
      'Kechikkanlar = D3_7 + D8_PLUS — `GET …/reconciliation/late` bilan aynan bir xil',
  })
  late: LateSummaryDto;

  @ApiProperty({
    type: ElchiMoneyCountDto,
    description:
      'Bugun yakunlangan, Elchi hali xabar bermagan posilkalar: sverka kuni ertaga, sverkada hali yo‘q (D0_2 ga kiradi)',
  })
  notYetDue: ElchiMoneyCountDto;
}

/**
 * Ledger ↔ sverka ko‘prigi (qabul mezoni 2): ledger tomoni sverkadan mustaqil hisoblanadi va
 * expected = outstanding + partialPaid + mismatch.expected + resolved.expected + other; qoldig‘i — `unexplained`.
 */
export class ElchiLedgerBridgeDto {
  @ApiProperty({
    example: 1768000,
    description: 'Mijoz puli HOLD da: −COD_CLEARING.hold, so‘m',
  })
  codHold: number;

  @ApiProperty({
    example: 11000,
    description: 'ELCHI hisobidagi HIDDEN_DELIVERY HOLD yozuvlari, so‘m',
  })
  hiddenDeliveryHold: number;

  @ApiProperty({
    example: 1757000,
    description:
      'Ledger bo‘yicha Elchi’dan kutilgan: codHold − hiddenDeliveryHold, so‘m',
  })
  expected: number;

  @ApiProperty({
    example: 7,
    description:
      'Nomzod buyurtmalar (yetkazilgan, puli ochilmagan, qaytarilmagan)',
  })
  orders: number;

  @ApiProperty({
    example: 1155000,
    description: 'Elchi’dan kutilayotgan qoldiq = `awaiting.amount`, so‘m',
  })
  outstanding: number;

  @ApiProperty({
    type: ElchiMoneyCountDto,
    description:
      'Ochiq qisman/kutilmoqda qatorlarida allaqachon kelgan pul (puli hali HOLD da)',
  })
  partialPaid: ElchiMoneyCountDto;

  @ApiProperty({
    type: ElchiStuckDto,
    description: 'Ochiq farq (MISMATCH) — puli HOLD da qoladi',
  })
  mismatch: ElchiStuckDto;

  @ApiProperty({
    type: ElchiStuckDto,
    description:
      'Hal qilingan farq — hal qilish pul ko‘chirmaydi, HOLD da qoladi',
  })
  resolved: ElchiStuckDto;

  @ApiProperty({
    type: ElchiMoneyCountDto,
    description: 'Boshqa holatlar — doim 0 bo‘lishi kerak (diagnostika)',
  })
  other: ElchiMoneyCountDto;

  @ApiProperty({
    example: 0,
    description:
      'expected − (outstanding + partialPaid.amount + mismatch.expected + resolved.expected + other.amount), so‘m — 0 bo‘lishi SHART; 0 emas — kesh siljishi yoki sverka anomaliyasi',
  })
  unexplained: number;
}

export class ElchiBalanceLineDto {
  @ApiProperty({
    enum: LedgerLineKind,
    example: LedgerLineKind.HIDDEN_DELIVERY,
    description: 'HIDDEN_DELIVERY, REFUSAL_FEE yoki ELCHI_KEPT',
  })
  lineKind: LedgerLineKind;

  @ApiProperty({ enum: LedgerEntryState, example: LedgerEntryState.HOLD })
  state: LedgerEntryState;

  @ApiProperty({
    example: 1,
    description: 'Buyurtmalar (turli jurnallar) soni',
  })
  orders: number;

  @ApiProperty({ example: 11000, description: 'Σ summa, so‘m' })
  amount: number;
}

/** ELCHI hisobi: + — platforma Elchi’ga qarzi (yashirin yetkazish, Elchi hali ushlamagan rad to‘lovlari). */
export class ElchiBalanceDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: '5',
    description: 'ELCHI hisobi ID si; hisob hali yaratilmagan bo‘lsa null',
  })
  accountId: string | null;

  @ApiProperty({ example: 31000, description: 'HOLD qoldig‘i (kesh), so‘m' })
  hold: number;

  @ApiProperty({ example: 0, description: 'AVAILABLE qoldig‘i (kesh), so‘m' })
  available: number;

  @ApiProperty({
    example: 0,
    description:
      'Qaytarish bilan bekor qilingan asl yozuvlar, asl ishorasi bilan, so‘m; `balance` ga kirmaydi',
  })
  reversed: number;

  @ApiProperty({
    example: 31000,
    description: 'Balans = hold + available, so‘m',
  })
  balance: number;

  @ApiProperty({
    type: [ElchiBalanceLineDto],
    description: 'Qator turi va holati bo‘yicha (ko‘zgu yozuvlari kirmaydi)',
  })
  lines: ElchiBalanceLineDto[];

  @ApiProperty({
    example: true,
    description:
      'Σ HOLD qatorlar = hold, Σ AVAILABLE qatorlar = available, Σ REVERSED (ko‘zgu bilan) = 0',
  })
  ok: boolean;
}

export class ElchiTransfersDto {
  @ApiProperty({ example: '2026-12-19', description: 'Toshkent kuni (kiradi)' })
  from: string;

  @ApiProperty({ example: '2027-01-17', description: 'Toshkent kuni (kiradi)' })
  to: string;

  @ApiProperty({
    type: [RemittanceDayDto],
    description:
      'Sverka kunlari (`GET …/reconciliation/days` bilan bir xil), eng yangisi birinchi',
  })
  days: RemittanceDayDto[];
}

export class ElchiAccountDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-17T06:00:00.000Z',
  })
  generatedAt: Date;

  @ApiProperty({ example: '2027-01-17', description: 'Toshkent bugungi kuni' })
  today: string;

  @ApiProperty({
    type: ElchiAwaitingDto,
    description:
      'Elchi’dan kutilayotgan pul (asosiy ko‘rsatkich, sverka bilan bir xil)',
  })
  awaiting: ElchiAwaitingDto;

  @ApiProperty({ type: ElchiLedgerBridgeDto })
  ledger: ElchiLedgerBridgeDto;

  @ApiProperty({ type: ElchiBalanceDto })
  balance: ElchiBalanceDto;

  @ApiProperty({ type: ElchiTransfersDto })
  transfers: ElchiTransfersDto;
}

export class ElchiParcelDto {
  @ApiProperty({ example: '501' }) orderId: string;
  @ApiProperty({ type: String, nullable: true, example: 'L-1183' })
  orderNumber: string | null;

  @ApiProperty({ type: String, nullable: true, example: '55102' })
  shipmentId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Simsiz quloqchin +1',
    description:
      'Posilka tavsifi: birinchi tovar, ko‘p qatorlida « +N»; fakt yo‘q bo‘lsa null',
  })
  productName: string | null;

  @ApiProperty({
    enum: ['CENTER', 'DOOR'],
    type: String,
    nullable: true,
    example: 'CENTER',
    description: 'Yetkazish: markazgacha yoki eshikkacha; noma’lum — null',
  })
  deliveryMode: 'CENTER' | 'DOOR' | null;

  @ApiProperty({
    enum: ElchiParcelState,
    example: ElchiParcelState.NOT_REPORTED,
  })
  state: ElchiParcelState;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description:
      'Sverkadagi o‘tkazma qatori ID si; Elchi hali xabar bermagan bo‘lsa null',
  })
  remittanceItemId: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-12T10:00:00.000Z',
    description: 'Yetkazilgan vaqt (tizimga yozilgan)',
  })
  finishedAt: Date;

  @ApiProperty({
    example: '2027-01-12',
    description: 'Yetkazilgan Toshkent kuni',
  })
  finishedOn: string;

  @ApiProperty({
    example: 5,
    description: 'Yosh: bugun − yetkazilgan kun (Toshkent kalendar kuni, ≥ 0)',
  })
  ageDays: number;

  @ApiProperty({ enum: ElchiAgeBucket, example: ElchiAgeBucket.D3_7 })
  bucket: ElchiAgeBucket;

  @ApiProperty({
    example: '2027-01-13',
    description:
      'Sverkadagi kun (havola uchun): o‘tkazma qatori bor — uning oxirgi kuni, yo‘q — yetkazilgan kun + 1',
  })
  sverkaDay: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 5,
    description:
      'Kechikkan bo‘lsa — sverkadagi `lateDays` (≥ 3); aks holda null',
  })
  lateDays: number | null;

  @ApiProperty({ example: 251000, description: 'Kutilgan o‘tkazma, so‘m' })
  expectedAmount: number;

  @ApiProperty({
    example: 0,
    description: 'Elchi o‘tkazgani, so‘m; xabar bermagan bo‘lsa 0',
  })
  paidAmount: number;

  @ApiProperty({
    example: 251000,
    description: 'Qoldiq (kutilgan − o‘tkazilgan), so‘m; doim > 0',
  })
  remaining: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 291000,
    description: 'Tizim: yig‘ilishi kerak (COD); fakt yo‘q — null',
  })
  systemCollected: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 40000,
    description:
      'Tizim: Elchi haqi (buyurtmaga muhrlangan tarif); fakt yo‘q — null',
  })
  systemElchiFee: number | null;
}

export class ElchiParcelPageDto {
  @ApiProperty({ type: [ElchiParcelDto] }) items: ElchiParcelDto[];
  @ApiProperty({ example: 3 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

/**
 * Q78: Elchi o‘z tarifidan tovar pulidan ushlagani (tarif − ko‘rinadigan yetkazish) ledgerdagi yashirin yetkazishdan
 * (HIDDEN_DELIVERY) kam bo‘lsa — farq. Ortiqcha summa hech qaysi hisobga yozilmaydi — faqat ko‘rsatiladi; qayerga
 * yozish ega qarori.
 */
export class ElchiTariffGapDto {
  @ApiProperty({ example: '502' }) orderId: string;
  @ApiProperty({ type: String, nullable: true, example: 'L-1184' })
  orderNumber: string | null;

  @ApiProperty({ type: String, nullable: true, example: '55103' })
  shipmentId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Simsiz quloqchin',
    description: 'Posilka tavsifi; fakt yo‘q bo‘lsa null',
  })
  productName: string | null;

  @ApiProperty({ enum: ElchiTariffGapState, example: ElchiTariffGapState.OPEN })
  state: ElchiTariffGapState;

  @ApiProperty({
    example: false,
    description: 'Qaytarilgan (puli kelgani uchun ro‘yxatda qoladi)',
  })
  returned: boolean;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-12T10:00:00.000Z',
    description: 'Yetkazilgan vaqt',
  })
  finishedAt: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: null,
    description: 'O‘tkazma kelgan vaqt (birinchi mos qator); OPEN da null',
  })
  receivedAt: Date | null;

  @ApiProperty({ example: 262000, description: 'Sotuv summasi (gross), so‘m' })
  gross: number;

  @ApiProperty({
    example: 11000,
    description: 'Ledger: yetkazildi jurnalidagi Σ HIDDEN_DELIVERY, so‘m',
  })
  ledgerHidden: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 292000,
    description: 'Mijozdan olinadigan COD, so‘m; fakt yo‘q — null',
  })
  codAmount: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 40000,
    description: 'Elchi tarifi (buyurtmaga muhrlangan), so‘m; noma’lum — null',
  })
  elchiTariff: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 30000,
    description: 'Mijozga ko‘rinadigan yetkazish = COD − gross, so‘m',
  })
  visibleDelivery: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 10000,
    description:
      'Elchi tovar pulidan ushlaydi = tarif − ko‘rinadigan yetkazish, so‘m',
  })
  elchiKeptFromGoods: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 1000,
    description: 'Taxminiy farq = ledgerHidden − elchiKeptFromGoods, so‘m',
  })
  projectedGap: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: null,
    description:
      'Haqiqiy farq = mos (MATCHED) o‘tkazma qatoridagi diff (kelgan − kutilgan), so‘m; o‘tkazma kelmagan — null',
  })
  actualGap: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 1000,
    description:
      'Farq: MATCHED da actualGap, aks holda projectedGap; > 0 — hech qaysi hisobga yozilmagan naqd. Ortiqcha summa hech qaysi hisobga yozilmaydi — faqat ko‘rsatiladi; qayerga yozish ega qarori',
  })
  gap: number | null;
}

export class ElchiTariffGapSummaryDto {
  @ApiProperty({
    example: 2,
    description: 'Farqi bor buyurtmalar (filtrlarsiz)',
  })
  orders: number;

  @ApiProperty({ example: 2000, description: 'Σ gap, so‘m' })
  gapAmount: number;

  @ApiProperty({
    type: ElchiMoneyCountDto,
    description: 'O‘tkazma kelgan (haqiqiy farq)',
  })
  matched: ElchiMoneyCountDto;

  @ApiProperty({
    type: ElchiMoneyCountDto,
    description: 'O‘tkazma hali kelmagan (taxminiy farq)',
  })
  open: ElchiMoneyCountDto;

  @ApiProperty({
    example: 0,
    description: 'Farqni hisoblab bo‘lmaydi (fakt yoki tarif yo‘q, gap null)',
  })
  unknownCount: number;

  @ApiProperty({
    example: 0,
    description:
      'MATCHED, lekin haqiqiy farq taxminiydan boshqa: «kelgan ≥ kutilgan» qoidasi kamomadni yashirishi mumkin',
  })
  projectionMismatchCount: number;
}

export class ElchiTariffGapPageDto {
  @ApiProperty({ example: '2026-12-19', description: 'Toshkent kuni (kiradi)' })
  from: string;

  @ApiProperty({ example: '2027-01-17', description: 'Toshkent kuni (kiradi)' })
  to: string;

  @ApiProperty({ type: ElchiTariffGapSummaryDto })
  summary: ElchiTariffGapSummaryDto;

  @ApiProperty({
    type: [ElchiTariffGapDto],
    description: 'Yetkazilgan vaqt kamayishi bo‘yicha',
  })
  items: ElchiTariffGapDto[];

  @ApiProperty({ example: 2, description: 'Filtrlangan qatorlar soni' })
  total: number;

  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}
