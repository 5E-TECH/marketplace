import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Param,
  ParseEnumPipe,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  ElchiAccountDto,
  ElchiAccountQueryDto,
  ElchiParcelPageDto,
  ElchiParcelsQueryDto,
  ElchiTariffGapPageDto,
  ElchiTariffGapsQueryDto,
  FINANCE_ACCOUNT_TYPE_INVALID,
  FINANCE_ACCOUNTS_RPC,
  FinanceAccountEntriesQueryDto,
  FinanceAccountEntryPageDto,
  FinanceAccountsDto,
  FinanceAccountsQueryDto,
  FinanceAccountType,
  parseAccountOwner,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SYSTEM_OWNER,
} from '@app/common';
import {
  onReconciliationTimeout,
  RECONCILIATION_TIMEOUT_MESSAGE,
  RECONCILIATION_TIMEOUT_RETRY_MESSAGE,
} from '../withdrawals/reconciliation-timeout';

/** Hisoblar va yozuvlar o‘qishi moliyada 8 s dan oshdi — qisqartiradigan davr yo‘q. */
export const ACCOUNTS_TIMEOUT_MESSAGE =
  'Hisoblar so‘rovi juda uzoq davom etdi — birozdan so‘ng qayta urinib ko‘ring';

/** Swagger: davri yo‘q o‘qishlardagi 503 (hisoblar, yozuvlar, posilkalar). */
const TIMEOUT_RESPONSE = {
  description:
    'errorCode RECONCILIATION_TIMEOUT — so‘rov muddatdan (8 s) oshdi: birozdan so‘ng qayta urinib ko‘ring',
};

/** Swagger: davr bo‘yicha o‘qishlardagi 503 (Elchi hisobi o‘tkazmalari, tarif farqi). */
const PERIOD_TIMEOUT_RESPONSE = {
  description:
    'errorCode RECONCILIATION_TIMEOUT — so‘rov muddatdan (8 s) oshdi: davrni qisqartirib qayta urinib ko‘ring',
};

/** Yo‘ldagi hisob turi: enum emas — 400 o‘zbekcha matn bilan (Nest sukuti inglizcha). */
const accountTypePipe = new ParseEnumPipe(FinanceAccountType, {
  exceptionFactory: () => new BadRequestException(FINANCE_ACCOUNT_TYPE_INVALID),
});

/**
 * BE-62 («Moliya hisoblari va Elchi hisobi», FE `/finance/accounts` va `/finance/elchi-account`): BE-22 ledger
 * hisoblari — turlar bo‘yicha jami, egalar, yozuvlar, kechki va jonli MOL-1 tekshiruvi; Elchi hisobi — Elchi’dan
 * kutilayotgan pul yosh guruhlari bilan, ledger ko‘prigi, ELCHI balansi, o‘tkazmalar va tarif farqi (Q78).
 * Faqat o‘qish: ledger yozuvlari o‘zgarmaydi. Har so‘rov moliyada bitta snapshot (REPEATABLE READ, 8 s).
 *
 * Rollar — klass darajasida: faqat FINANCE va SUPERADMIN (TC5). ADMIN ataylab yo‘q (boshqa moliya o‘qishlaridan
 * farqli) — AFFILIATE, WAREHOUSE, ADMIN va qolganlar 403 «Bu amal uchun ruxsat yetarli emas».
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Roles(Role.FINANCE, Role.SUPERADMIN)
@ApiForbiddenResponse({
  description:
    'FINANCE va SUPERADMIN dan boshqa rol (ADMIN ham) — «Bu amal uchun ruxsat yetarli emas»',
})
@Controller('admin/finance')
export class AdminFinanceAccountsController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
  ) {}

  /**
   * Moliya o‘qishi: muddat tugasa (503, `errorCode` RECONCILIATION_TIMEOUT) — foydalanuvchiga tushunarli matn
   * (`errorCode` qoladi); boshqa xatolar (400 va h.k.) o‘zgarishsiz.
   */
  private read<T>(cmd: string, data: unknown, message: string): Promise<T> {
    return sendRpc<T>(this.finance, { cmd }, data).catch(
      onReconciliationTimeout(message),
    );
  }

  @Get('accounts')
  @ApiOperation({
    summary:
      'Moliya hisoblari: turlar bo‘yicha jami, egalar sahifasi va oxirgi kechki tekshiruv',
    description:
      'Har tur bo‘yicha jami — doim 8 qator `FinanceAccountType` tartibida (hisobi yo‘q turda nollar). `hold`, `available`, `balance` (= hold + available) — hisob keshidan; ' +
      '`reversed` — qaytarish bilan bekor qilingan asl yozuvlar, asl ishorasi bilan; balansga kirmaydi («qaytarish bilan bekor qilingan daromad») [taklif]. ' +
      '`feeHeld` — sotuvchi hisobida lid to‘lovi ushlangan (HELD/CANCELLED) HOLD yozuvlar — bo‘shamaydi. ' +
      'COD_CLEARING — mijoz puli kliringi, texnik hisob (`technical: true`) [taklif]: usiz Σ balans 0 bo‘lmaydi. `totals.zeroSum` — jonli: Σ balans = 0 va Σ reversed = 0. ' +
      '`check` — oxirgi kechki (03:00) MOL-1 tekshiruvi, hali bo‘lmagan bo‘lsa null; `stale` — 26 soatdan eski [taklif]. `nightlyDiff` — shu tekshiruvdagi farq: ro‘yxatda bo‘lmagan eski hisobda 0, tekshiruv bo‘lmasa yoki hisob undan keyin ochilgan bo‘lsa null. ' +
      '`owners` — faqat type=WHOLESALER, AFFILIATE yoki OPERATOR bilan: egalar sahifasi, balans kamayishi bo‘yicha [taklif]; `ownerId` — aniq filtr, noma’lum ega — `total: 0`. Ega ismi yo‘q — frontend o‘zi topadi [taklif]. ' +
      'FE havolasi `/finance/accounts?sotuvchi=42` → `?type=AFFILIATE&ownerId=42`, qator bosilsa — `accounts/{type}/{ownerId}/entries`.',
  })
  @ApiOkResponse({ type: FinanceAccountsDto })
  @ApiBadRequestResponse({
    description:
      '`type` noto‘g‘ri; `ownerId` raqam emas yoki WHOLESALER/AFFILIATE/OPERATOR siz («ownerId faqat WHOLESALER, AFFILIATE yoki OPERATOR bilan»); `page`/`limit` chegaradan tashqari; noma’lum parametr',
  })
  @ApiServiceUnavailableResponse(TIMEOUT_RESPONSE)
  accounts(
    @Query() query: FinanceAccountsQueryDto,
  ): Promise<FinanceAccountsDto> {
    return this.read(
      FINANCE_ACCOUNTS_RPC.OVERVIEW,
      { query },
      ACCOUNTS_TIMEOUT_MESSAGE,
    );
  }

  @Get('accounts/:type/:ownerId/entries')
  @ApiOperation({
    summary: 'Hisob yozuvlari va jonli MOL-1 tekshiruvi',
    description:
      'Yo‘l: optovik/sotuvchi hisobida `ownerId` — ega ID si (raqam), tizim hisobida — «-» [taklif] (masalan `accounts/AFFILIATE/42/entries`, `accounts/ELCHI/-/entries`); javobda tizim hisobining `ownerId` si null. ' +
      '`verification` — jonli MOL-1: butun hisob bo‘yicha (filtrlarsiz), yozuvlar bilan bir snapshotda — Σ HOLD = hold, Σ AVAILABLE = available, Σ REVERSED (ko‘zgu yozuvlar bilan) = 0, Σ hammasi = balans; `diff` > 0 — kesh siljigan. ' +
      'Yozuvlar: yaratilgan vaqt kamayishi, keyin ID. Filtrlar: `state`, `journalKind`, `from`/`to` — yozuv yaratilgan Toshkent kuni, kiradi [taklif: ishlov vaqti — indeks bo‘yicha]; ' +
      '`search` — aniq: buyurtma ID si yoki raqami (buyurtmaning hamma jurnallari — yetkazildi, hisob-kitob, qaytarish) yoki faqat WITHDRAWAL_PAID / WHOLESALER_PAID / STORAGE_FEE / EARLY_PAYMENT manbasi (`withdrawal:15`, `settlement:7`, `early-payment:12`). `total` — filtrlangan yozuvlar soni. ' +
      'Ko‘zgu yozuv (qaytarish) — asl summaning teskarisi, `reversesEntryId` bilan. `orderNumber`/`leadId` jurnalda bo‘lmasa — o‘sha buyurtmaning boshqa jurnallaridan. `feeHoldStatus` — faqat AFFILIATE: lid to‘lovi ushlangan — HOLD yozuv bo‘shamaydi. ' +
      'Hali yozuvi yo‘q ega — 200: nollar, `accountId: null`, bo‘sh sahifa, `verification.ok: true` [taklif].',
  })
  @ApiParam({
    name: 'type',
    enum: FinanceAccountType,
    example: FinanceAccountType.AFFILIATE,
    description: 'Hisob turi',
  })
  @ApiParam({
    name: 'ownerId',
    example: '42',
    description: `WHOLESALER/AFFILIATE — ega ID si (1–19 raqam); boshqa turlar (tizim hisobi) — «${SYSTEM_OWNER}» [taklif]`,
  })
  @ApiOkResponse({ type: FinanceAccountEntryPageDto })
  @ApiBadRequestResponse({
    description:
      '«Hisob turi noto‘g‘ri»; `ownerId` tizim hisobi uchun «-» emas yoki optovik/sotuvchi uchun raqam emas; `from`/`to` YYYY-MM-DD emas yoki `from > to`; `state`/`journalKind` noto‘g‘ri; `search` 64 belgidan uzun; noma’lum parametr',
  })
  @ApiServiceUnavailableResponse(TIMEOUT_RESPONSE)
  entries(
    @Param('type', accountTypePipe) type: FinanceAccountType,
    @Param('ownerId') ownerId: string,
    @Query() query: FinanceAccountEntriesQueryDto,
  ): Promise<FinanceAccountEntryPageDto> {
    // Moliyaga bormasdan 400 (moliya ham xuddi shunday tekshiradi); yo‘ldagi qiymat o‘zgarishsiz uzatiladi.
    parseAccountOwner(type, ownerId);
    return this.read(
      FINANCE_ACCOUNTS_RPC.ENTRIES,
      { type, ownerId, query },
      ACCOUNTS_TIMEOUT_MESSAGE,
    );
  }

  @Get('elchi-account')
  @ApiOperation({
    summary:
      'Elchi hisobi: Elchi’dan kutilayotgan pul (yosh guruhlari), ledger ko‘prigi, ELCHI balansi, o‘tkazmalar',
    description:
      '`awaiting` — «Elchi’dan kutilayotgan»: yetkazilgan, puli to‘liq kelmagan, qaytarilmagan posilkalar qoldig‘i (kutilgan − o‘tkazilgan), hamma yoshda — sverka qoidasi bilan bir xil. ' +
      'Yosh — bugun (Toshkent) − yakunlangan kun; guruhlar 0–2 / 3–7 / 8+ kun [taklif] (kartadagi «7+» 3–7 bilan ustma-ust). `late` = D3_7 + D8_PLUS — aynan `GET …/reconciliation/late`. ' +
      '`notYetDue` — bugun yakunlangan, Elchi qatori hali yo‘q (sverka kuni — ertaga, hali sverkada yo‘q). ' +
      '`ledger` — ko‘prik: ledger tomoni (−COD_CLEARING HOLD − ELCHI HIDDEN_DELIVERY HOLD) sverka qismlari bilan; `unexplained` doim 0 bo‘lishi kerak (0 emas — kesh siljishi yoki taxta anomaliyasi). Ochiq farq (MISMATCH) va hal qilinganlar HOLD da qoladi — yopish pul harakati emas. ' +
      '`balance` — ELCHI hisobi: + — platforma Elchi’ga qarz (yashirin yetkazish, rad to‘lovi — Elchi hali ushlamagan). ' +
      '`transfers` — o‘tkazma kunlari (`reconciliation/days` bilan bir xil, yangisi birinchi): `from`..`to` oynasi, default — oxirgi 30 kun [taklif], 366 kundan oshmasin.',
  })
  @ApiOkResponse({ type: ElchiAccountDto })
  @ApiBadRequestResponse({
    description:
      '`from`/`to` YYYY-MM-DD emas, `from > to` yoki davr 366 kundan oshgan; noma’lum parametr',
  })
  @ApiServiceUnavailableResponse(PERIOD_TIMEOUT_RESPONSE)
  elchiAccount(@Query() query: ElchiAccountQueryDto): Promise<ElchiAccountDto> {
    return this.read(
      FINANCE_ACCOUNTS_RPC.ELCHI,
      { query },
      RECONCILIATION_TIMEOUT_MESSAGE,
    );
  }

  @Get('elchi-account/parcels')
  @ApiOperation({
    summary:
      'Elchi’dan puli kelmagan posilkalar: yosh guruhi bo‘yicha, eskisi birinchi [taklif]',
    description:
      'Qatorlar — `elchi-account` dagi `awaiting` posilkalari (qoldiq > 0). Holat: NOT_REPORTED — Elchi hali xabar bermagan, PENDING — o‘tkazma qatori bor, puli kelmagan, PARTIAL — ochiq qisman o‘tkazma. ' +
      '`ageDays` — yosh (≥ 0), `sverkaDay` — sverkadagi kun (havola uchun), `lateDays` — sverkadagi kechikish (kechikmagan bo‘lsa null). ' +
      'Qidiruv — buyurtma ID si, raqami yoki trek (aniq, sverkadagi kabi). Alohida yo‘l: sahifa almashganda jami qayta hisoblanmaydi.',
  })
  @ApiOkResponse({ type: ElchiParcelPageDto })
  @ApiBadRequestResponse({
    description:
      '`bucket` noto‘g‘ri (D0_2, D3_7, D8_PLUS); `search` 64 belgidan uzun; sahifa juda katta; noma’lum parametr',
  })
  @ApiServiceUnavailableResponse(TIMEOUT_RESPONSE)
  elchiParcels(
    @Query() query: ElchiParcelsQueryDto,
  ): Promise<ElchiParcelPageDto> {
    return this.read(
      FINANCE_ACCOUNTS_RPC.ELCHI_PARCELS,
      { query },
      RECONCILIATION_TIMEOUT_RETRY_MESSAGE,
    );
  }

  @Get('elchi-account/tariff-gaps')
  @ApiOperation({
    summary:
      'Q78: Elchi tarifi va ledger yashirin yetkazish farqi (faqat ko‘rsatiladi) [taklif]',
    description:
      'Elchi tovar pulidan ushlagani (tarif − ko‘rinadigan yetkazish) ledgerdagi yashirin yetkazishdan (HIDDEN_DELIVERY) farq qilsa — qator; `gap` > 0 — hech qaysi hisobga yozilmagan naqd pul. ' +
      'MATCHED — o‘tkazma keldi (`actualGap` = olingan − kutilgan), OPEN — hali kelmagan (`projectedGap` — taxminiy). Qaytarilgan buyurtma faqat puli kelgan bo‘lsa. ' +
      '`projectionMismatchCount` — MATCHED da haqiqiy farq taxminiydan farqli («olingan ≥ kutilgan» qoidasi kamomadni yashiradi). Tarif yoki buyurtma fakti yo‘q — `gap: null` (`unknownCount`). ' +
      'Ortiqcha summa hech qaysi hisobga yozilmaydi — faqat ko‘rsatiladi; qayerga yozish ega qarori. Ledger yozuvlari o‘zgarmaydi. ' +
      'Oyna — yetkazilgan Toshkent kuni: default oxirgi 30 kun [taklif], 366 kundan oshmasin; yangisi birinchi.',
  })
  @ApiOkResponse({ type: ElchiTariffGapPageDto })
  @ApiBadRequestResponse({
    description:
      '`from`/`to` YYYY-MM-DD emas, `from > to` yoki davr 366 kundan oshgan; `state` noto‘g‘ri; `search` 64 belgidan uzun; noma’lum parametr',
  })
  @ApiServiceUnavailableResponse(PERIOD_TIMEOUT_RESPONSE)
  elchiTariffGaps(
    @Query() query: ElchiTariffGapsQueryDto,
  ): Promise<ElchiTariffGapPageDto> {
    return this.read(
      FINANCE_ACCOUNTS_RPC.ELCHI_TARIFF_GAPS,
      { query },
      RECONCILIATION_TIMEOUT_MESSAGE,
    );
  }
}
