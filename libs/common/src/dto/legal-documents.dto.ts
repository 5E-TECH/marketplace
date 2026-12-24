import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, Matches } from 'class-validator';
import { LedgerJournalKind, LedgerLineKind } from './finance-accounts.dto';
import { IsLeadBigintId } from './lead.dto';
import { TAX_MONTH_INVALID, TAX_MONTH_PATTERN } from './tax-withholding.dto';
import { IsSalesDay } from './wholesaler-sales.dto';
import { WholesalerSettlementStatus } from './wholesaler-settlement.dto';

/**
 * BE-125 (TZ 8 «Komissiya shartnomasi», «Fiskal chek»; MOL-1, ELC-4, ELC-5; №272, №273, №325): yuridik va soliq
 * hujjatlari ma’lumoti. Hamma summa ledgerdan (BIGINT, butun so‘m), SQL da yig‘iladi. Hujjat shakli vaqtinchalik
 * [taklif]: yurist va soliq maslahatchisi javobidan (EQ-10, EQ-31) keyin faqat gateway shabloni almashadi.
 */
export const LEGAL_DOCUMENTS_RPC = {
  /** { month } → ElchiActDto */
  ELCHI_ACT: 'finance.legal.elchi-act',
  /** { wholesalerId, from, to } → CommissionReportDto (nomlar bo‘sh — gateway katalogdan to‘ldiradi) */
  COMMISSION_REPORT: 'finance.legal.commission-report',
  /** EsfPeriodInput → EsfSummary */
  ESF_SUMMARY: 'finance.legal.esf-summary',
  /** EsfPeriodInput & { after } → EsfChunk */
  ESF_CHUNK: 'finance.legal.esf-chunk',
} as const;

export enum EsfExportFormat {
  CSV = 'csv',
  JSON = 'json',
}

/** ESF ma’lumoti qatori: sotuv yoki (akt muzlatilgandan keyingi) qaytarish — manfiy summa bilan. */
export enum EsfRowKind {
  SALE = 'SALE',
  RETURN = 'RETURN',
}

/** Hujjat nega hali yakuniy emas — bo‘sh ro‘yxat: davr yopiq, hamma akt muzlatilgan. */
export enum LegalProvisionalReason {
  /** Davr (yoki oy) hali tugamagan. */
  PERIOD_NOT_ENDED = 'PERIOD_NOT_ENDED',
  /**
   * Davrdagi oxirgi hafta hali ochiq: akti tuzilmagan yoki unga hali akt qo‘shilishi mumkin (dushanbalik hisob-kitob
   * o‘tkazib yuborilgan yoki puli keyin kelgan sotuv bor, bank fayli esa olinmagan).
   */
  LAST_WEEK_OPEN = 'LAST_WEEK_OPEN',
  /** Bank fayli olinmagan (READY) akt bor: qatorlari va qarzi hali o‘zgarishi mumkin. */
  READY_ACTS = 'READY_ACTS',
  /** Qaytarish muddati (EQ-10) sozlanmagan — haftalik aktlar umuman tuzilmaydi. */
  RETURN_WINDOW_NOT_SET = 'RETURN_WINDOW_NOT_SET',
}

// ------------------------------------------------------------------ so‘rovlar

export class ElchiActQueryDto {
  @ApiProperty({
    example: '2026-12',
    description:
      'Oy (Toshkent vaqti): ledgerga shu oyda yozilgan yozuvlar. Kelajak oy — 400',
  })
  @Matches(TAX_MONTH_PATTERN, { message: TAX_MONTH_INVALID })
  month!: string;
}

export class LegalPeriodQueryDto {
  @ApiProperty({
    example: '2026-12-01',
    description: 'Davr boshi — Toshkent kuni (kiradi)',
  })
  @IsSalesDay('from')
  from!: string;

  @ApiProperty({
    example: '2026-12-31',
    description:
      'Davr oxiri — Toshkent kuni (kiradi); `from ≤ to`, ko‘pi bilan 366 kun. Bu aktlar davri (sotuv sanasi emas): ' +
      'haftalik akt oxirgi kuni (yakshanba) tushgan davrga kiradi',
  })
  @IsSalesDay('to')
  to!: string;
}

export class CommissionReportQueryDto extends LegalPeriodQueryDto {
  @ApiProperty({ example: '501', description: 'Optovik (komitent) ID si' })
  @IsLeadBigintId('wholesalerId')
  wholesalerId!: string;
}

export class EsfExportQueryDto extends LegalPeriodQueryDto {
  @ApiPropertyOptional({
    example: '501',
    description: 'Optovik ID si; berilmasa — hamma optovik',
  })
  @IsOptional()
  @IsLeadBigintId('wholesalerId')
  wholesalerId?: string;

  @ApiPropertyOptional({ enum: EsfExportFormat, default: EsfExportFormat.CSV })
  @IsOptional()
  @IsEnum(EsfExportFormat, { message: 'format: csv yoki json' })
  format?: EsfExportFormat;
}

// ------------------------------------------------------------------ Elchi akt-sverkasi

export class ElchiActLineDto {
  @ApiProperty({ enum: LedgerJournalKind }) journalKind!: LedgerJournalKind;
  @ApiProperty({ enum: LedgerLineKind }) lineKind!: LedgerLineKind;
  @ApiProperty({ example: 12, description: 'Buyurtmalar soni' })
  orders!: number;

  @ApiProperty({
    example: 132000,
    description: 'Ledgerdagi ishora bilan: + platforma qarzi, − Elchi oldi',
  })
  amount!: number;
}

export class ElchiActDayDto {
  @ApiProperty({ example: '2026-12-14' }) day!: string;
  @ApiProperty() accrued!: number;
  @ApiProperty() withheld!: number;
  @ApiProperty() cancelled!: number;
}

export class ElchiActReturnedKeptDto {
  @ApiProperty() orders!: number;
  @ApiProperty() amount!: number;
}

export class ElchiActLedgerCheckDto {
  @ApiProperty({ description: 'ELCHI hisobi keshi (hold + available), hozir' })
  accountBalance!: number;

  @ApiProperty({ description: 'ELCHI hisobining hamma yozuvlari yig‘indisi' })
  entriesSum!: number;

  @ApiProperty({
    description:
      'Kesh = yozuvlar yig‘indisi (MOL-1) va boshlang‘ich qoldiq + harakatlar = yakuniy qoldiq',
  })
  ok!: boolean;
}

export class ElchiActDto {
  @ApiProperty({ example: '2026-12' }) month!: string;
  @ApiProperty({ example: '2026-12-01' }) from!: string;
  @ApiProperty({ example: '2026-12-31' }) to!: string;

  @ApiProperty({ description: 'Oy tugagan — akt raqamlari o‘zgarmaydi' })
  closed!: boolean;

  @ApiProperty({
    description:
      'Oy boshidagi qoldiq: + platforma Elchi’ga qarzdor, − ortiqcha ushlangan',
  })
  opening!: number;

  @ApiProperty({
    description:
      'Hisoblandi: yashirin yetkazish va rad to‘lovi (ORDER_DELIVERED, ORDER_REFUSED)',
  })
  accrued!: number;

  @ApiProperty({
    description: 'Elchi o‘tkazmadan ushlab qoldi (ELCHI_SETTLEMENT)',
  })
  withheld!: number;

  @ApiProperty({
    description: 'Qaytarish bilan bekor qilindi (ORDER_REVERSAL)',
  })
  cancelled!: number;

  @ApiProperty({
    description:
      'Oy oxiridagi qoldiq = opening + accrued − withheld − cancelled',
  })
  closing!: number;

  @ApiProperty({
    description: 'Oylik kredit aylanmasi: shu oy musbat yozuvlari yig‘indisi',
  })
  creditTurnover!: number;

  @ApiProperty({
    description:
      'Oylik debet aylanmasi: shu oy manfiy yozuvlari yig‘indisi (musbat son)',
  })
  debitTurnover!: number;

  @ApiProperty({ example: 40 }) entries!: number;
  @ApiProperty({ type: [ElchiActLineDto] }) lines!: ElchiActLineDto[];
  @ApiProperty({
    type: [ElchiActDayDto],
    description: 'Faqat yozuv bor kunlar',
  })
  days!: ElchiActDayDto[];

  @ApiProperty({
    type: ElchiActReturnedKeptDto,
    description:
      'Yakuniy qoldiq ichida: Elchi ushlagan, buyurtmasi esa qaytarilgan yashirin yetkazish (BE-62 ochiq savoli)',
  })
  returnedKept!: ElchiActReturnedKeptDto;

  @ApiProperty({
    description:
      'Ma’lumot uchun, aktga kirmaydi: shu oy yetkazish yaxlitlash qoldig‘i (BE-54, PLATFORM_SERVICE)',
  })
  deliveryRounding!: number;

  @ApiProperty({ type: ElchiActLedgerCheckDto })
  ledger!: ElchiActLedgerCheckDto;
  @ApiProperty({ type: String, nullable: true }) payerName!: string | null;
  @ApiProperty({ type: String, nullable: true }) payerTin!: string | null;
}

// ------------------------------------------------------------------ komissioner hisoboti

/** Sotuv va bazaviy narx farqi tarkibi — ledger qatorlari (soliqqa tortiladigan qismini maslahatchi tanlaydi, EQ-31). */
export class SaleSplitDto {
  @ApiProperty({ description: 'Sotuvchi haqi va ustama ulushi (AFFILIATE)' })
  affiliate!: number;

  @ApiProperty({ description: 'Qo‘ng‘iroq markazi haqi' }) callCenter!: number;
  @ApiProperty({ description: 'Elchi — yashirin yetkazish' }) elchi!: number;
  @ApiProperty({ description: 'Platforma xizmati va ustama ulushi' })
  platform!: number;
}

export class CommissionReportActDto {
  @ApiProperty({ example: '12' }) id!: string;
  @ApiProperty({ example: 'AS-000012' }) number!: string;
  @ApiProperty({ example: '2026-12-07' }) periodStart!: string;
  @ApiProperty({ example: '2026-12-13' }) periodEnd!: string;
  @ApiProperty({ enum: WholesalerSettlementStatus })
  status!: WholesalerSettlementStatus;

  @ApiProperty({ example: 3 }) items!: number;
  @ApiProperty({ example: 420000, description: 'Akt-sverka «Tovarlar jami»' })
  totalAmount!: number;

  @ApiProperty({
    example: 0,
    description: 'BE-118: aktdan ushlanadigan saqlash xizmati',
  })
  storageAmount!: number;

  @ApiProperty({
    example: 0,
    description: 'BE-120: aktdan ayriladigan erta to‘lovlar',
  })
  earlyPaymentAmount!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Oldingi qarz (qaytarishlar, yopilmagan saqlash haqi va erta to‘lov); READY aktda hali noma’lum — `null`',
  })
  debtDeducted!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'O‘tkaziladigan summa; READY aktda hali noma’lum — `null`',
  })
  payable!: number | null;

  @ApiProperty({ type: String, nullable: true, example: '2026-12-15' })
  paidOn!: string | null;
}

export class CommissionReportProductDto {
  @ApiProperty({ type: String, nullable: true, example: '88' })
  productId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Katalogdan; javob bermasa — `null`',
  })
  productName!: string | null;

  @ApiProperty({ example: 3 }) quantity!: number;
  @ApiProperty({ example: 420000, description: 'Bazaviy narx × soni' })
  base!: number;

  @ApiProperty({ example: 753000, description: 'Sotuv narxi × soni' })
  sale!: number;
}

export class CommissionReportReturnDto {
  @ApiProperty({ example: 'AS-000012', description: 'Tovar kirgan akt' })
  actNumber!: string;

  @ApiProperty({ example: 'L-1183' }) orderNumber!: string;
  @ApiProperty({ type: String, nullable: true }) productId!: string | null;
  @ApiProperty({ type: String, nullable: true }) productName!: string | null;
  @ApiProperty({ example: 1 }) quantity!: number;
  @ApiProperty({ example: 140000 }) base!: number;
  @ApiProperty({ example: 251000 }) sale!: number;
  @ApiProperty({ example: '2026-12-20' }) returnedOn!: string;
}

export class CommissionReportTotalsDto {
  @ApiProperty({ description: 'Aktlardagi tovar soni' }) quantity!: number;
  @ApiProperty({
    description:
      'Komitentga tegishli (bazaviy) — ledger yozuvlaridan; optovik akt-sverkalari yig‘indisiga teng (TC2)',
  })
  base!: number;

  @ApiProperty() sale!: number;
  @ApiProperty({
    description:
      'sale − base: savdo va bazaviy narx farqi (platforma daromadi emas — tarkibi `split`)',
  })
  saleMinusBase!: number;

  @ApiProperty({ type: SaleSplitDto }) split!: SaleSplitDto;
  @ApiProperty({ description: 'Shu davrda yozilgan qaytarishlar soni (dona)' })
  returnedQuantity!: number;

  @ApiProperty() returnedBase!: number;
  @ApiProperty() returnedSale!: number;
  @ApiProperty({
    description:
      'READY aktda turgan, lekin allaqachon qaytgan tovar (bazaviy) — bank faylida aktdan chiqadi',
  })
  readyReturnedBase!: number;

  @ApiProperty() readyReturnedSale!: number;
  @ApiProperty({ description: 'base − returnedBase − readyReturnedBase' })
  netBase!: number;

  @ApiProperty({ description: 'sale − returnedSale − readyReturnedSale' })
  netSale!: number;
  @ApiProperty({ description: 'BE-118: aktlardagi saqlash xizmati jami' })
  storageAmount!: number;

  @ApiProperty({ description: 'BE-120: aktlardagi erta to‘lovlar jami' })
  earlyPaymentAmount!: number;

  @ApiProperty({ description: 'Muzlatilgan aktlarda ushlangan qarz' })
  debtDeducted!: number;

  @ApiProperty({ description: 'To‘langan aktlar bo‘yicha o‘tkazilgan' })
  paid!: number;

  @ApiProperty({ description: 'Bank faylida, to‘lov kutilmoqda' })
  awaitingPayment!: number;

  @ApiProperty({ description: 'Hali muzlatilmagan (READY) aktlar jami' })
  readyBase!: number;
}

export class CommissionReportNotInActDto {
  @ApiProperty({ description: 'Elchi puli kelmagan (HOLD) qatorlar soni' })
  holdItems!: number;

  @ApiProperty() holdAmount!: number;
  @ApiProperty({
    description:
      'Puli kelgan, lekin aktga hali kirmagan (muddati o‘tmagan, qaytarish so‘rovi yoki xato ochiq)',
  })
  availableItems!: number;

  @ApiProperty() availableAmount!: number;
}

export class CommissionReportLedgerCheckDto {
  @ApiProperty({
    description: 'Akt qatorlariga mos ledger yozuvlari yig‘indisi',
  })
  entriesSum!: number;

  @ApiProperty({ description: 'Optovik akt-sverkalari jami yig‘indisi' })
  actsSum!: number;

  @ApiProperty() ok!: boolean;
}

/** Komitent (optovik): faqat hujjatga kerakli rekvizitlar — bank hisobi chiqmaydi. */
export class LegalPartyDto {
  @ApiProperty({ example: '501' }) id!: string;
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'STIR' })
  tin!: string | null;

  @ApiProperty({ type: String, nullable: true }) contractNumber!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '2026-11-01' })
  contractDate!: string | null;
}

export class CommissionReportDto {
  @ApiProperty({ type: LegalPartyDto }) wholesaler!: LegalPartyDto;
  @ApiProperty({ example: '2026-12-01' }) from!: string;
  @ApiProperty({ example: '2026-12-31' }) to!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Aktlardagi eng erta yetkazilgan kun',
  })
  deliveredFrom!: string | null;

  @ApiProperty({ type: String, nullable: true }) deliveredTo!: string | null;
  @ApiProperty({
    enum: LegalProvisionalReason,
    isArray: true,
    description: 'Bo‘sh — davr yakuniy; aks holda raqamlar o‘zgarishi mumkin',
  })
  provisional!: LegalProvisionalReason[];

  @ApiProperty({ type: [CommissionReportActDto] })
  acts!: CommissionReportActDto[];

  @ApiProperty({ type: [CommissionReportProductDto] })
  products!: CommissionReportProductDto[];

  @ApiProperty({
    type: [CommissionReportReturnDto],
    description:
      'Shu davrda (qaytarish yozilgan kun) qaytgan, tovari muzlatilgan aktda bo‘lgan qatorlar',
  })
  returns!: CommissionReportReturnDto[];

  @ApiProperty({ type: CommissionReportTotalsDto })
  totals!: CommissionReportTotalsDto;

  @ApiProperty({
    description:
      'Komitentning hali ushlanmagan qarzi (qaytarishlar, saqlash xizmati, erta to‘lov) — hisobot tuzilgan paytda (davr oxirida emas)',
  })
  outstandingDebt!: number;

  @ApiProperty({
    description:
      'BE-118: optovikda saqlash haqi bo‘lgan — `debtDeducted` va `outstandingDebt` faqat qaytarish qarzi emas',
  })
  debtIncludesStorage!: boolean;

  @ApiProperty({
    description:
      'BE-120: optovik aktlarida erta to‘lov ayirilgan — `debtDeducted` va `outstandingDebt` ga uning yopilmagan qismi ham kiradi',
  })
  debtIncludesEarlyPayment!: boolean;

  @ApiProperty({
    example: 0,
    description:
      'BE-120: puli chiqqan, hali muzlatilgan aktda ayirilmagan erta to‘lovlar (hozir); `outstandingDebt` ga kirmaydi',
  })
  earlyPaymentsOpen!: number;

  @ApiProperty({
    type: CommissionReportNotInActDto,
    description: 'Davr oxirigacha yetkazilgan, hech bir aktga kirmagan sotuv',
  })
  notInAct!: CommissionReportNotInActDto;

  @ApiProperty({ type: CommissionReportLedgerCheckDto })
  ledger!: CommissionReportLedgerCheckDto;

  @ApiProperty({ type: String, nullable: true }) payerName!: string | null;
  @ApiProperty({ type: String, nullable: true }) payerTin!: string | null;
}

// ------------------------------------------------------------------ ESF ma’lumoti (gateway ↔ finance)

export interface EsfPeriodInput {
  from: string;
  to: string;
  wholesalerId: string | null;
}

export interface EsfTotals {
  rows: number;
  /** Sotuv − qaytarish (qatorlar ishorasi bilan). */
  base: number;
  sale: number;
}

export interface EsfSummary extends EsfPeriodInput {
  provisional: LegalProvisionalReason[];
  /** Fayldagi qatorlar: sotuv (muzlatilgan aktlar) va qaytarish. */
  totals: EsfTotals;
  sales: EsfTotals;
  returns: EsfTotals;
  /** Faylga kirmagan READY aktlar: qatorlari hali chiqib ketishi mumkin. */
  ready: { acts: number; items: number; amount: number };
  wholesalerIds: string[];
  payerName: string | null;
  payerTin: string | null;
}

export interface EsfRow {
  kind: EsfRowKind;
  actNumber: string;
  actPeriodStart: string;
  actPeriodEnd: string;
  wholesalerId: string;
  orderNumber: string;
  /** Yetkazilgan kun (Toshkent). */
  deliveredOn: string;
  /** Qaytarish yozilgan kun — faqat RETURN qatorida. */
  returnedOn: string | null;
  productId: string | null;
  /** RETURN qatorida soni va summalar manfiy. */
  quantity: number;
  base: number;
  sale: number;
  split: SaleSplitDto;
}

export interface EsfChunk {
  rows: EsfRow[];
  /** Keyingi bo‘lak kursori (`SALE:<id>` / `RETURN:<id>`); `null` — tugadi. */
  nextAfter: string | null;
}
