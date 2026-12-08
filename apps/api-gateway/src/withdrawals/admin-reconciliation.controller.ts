import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Ip,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  AwaitingDayDto,
  AwaitingItemsQueryDto,
  CurrentUser,
  ELCHI_CHECK_RPC,
  ElchiCheckItemDto,
  ElchiCheckItemPageDto,
  ElchiCheckItemsQueryDto,
  ElchiCheckQueryDto,
  ElchiCheckRunDto,
  ErrorCode,
  FINANCE_RECONCILIATION_RPC,
  JwtUser,
  LateSummaryDto,
  RemittanceDayDto,
  RemittanceDaysQueryDto,
  RemittanceExportFile,
  RemittanceExportQueryDto,
  RemittanceItemDto,
  RemittanceItemPageDto,
  RemittanceItemsQueryDto,
  ResolveRemittanceDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UserNamesClient,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { labelPdf } from '../orders/label-pdf';
import { withResolverName, withResolverNames } from './resolver-names';

/**
 * Cookie bilan kelgan GET ni boshqa sayt ham (`<img>`, havola) yubora oladi — global guard GET da CSRF sarlavhasini
 * so‘ramaydi. Eksport PDF quradi va auditga yoziladi, shuning uchun faqat API mijozidan: `Authorization` yoki
 * frontend httpClient yuboradigan `X-Requested-With: XMLHttpRequest` (boshqa sayt uni preflight siz qo‘ya olmaydi).
 */
function fromApiClient(req: Request): boolean {
  const requestedWith = req.headers?.['x-requested-with'];
  return (
    !!req.headers?.authorization ||
    String(requestedWith ?? '').toLowerCase() === 'xmlhttprequest'
  );
}

/** FE-19 review (F4): sverka o‘qishi moliyada umumiy muddatdan (8 s) oshganda foydalanuvchiga ko‘rinadigan matn. */
export const RECONCILIATION_TIMEOUT_MESSAGE =
  'Sverka so‘rovi juda uzoq davom etdi — davrni qisqartirib qayta urinib ko‘ring';

/** Swagger: sverka o‘qish yo‘llaridagi 503 (F4). */
const TIMEOUT_RESPONSE = {
  description:
    'errorCode RECONCILIATION_TIMEOUT — so‘rov muddatdan (8 s) oshdi: davrni qisqartirib qayta urinib ko‘ring',
};

/**
 * F4: moliya o‘qish muddati tugagani (503, `errorCode` RECONCILIATION_TIMEOUT). `sendRpc` 5xx matnini «Ichki xato»
 * ga almashtiradi, lekin `errorCode` ni saqlaydi — shu bo‘yicha aniqlanadi.
 */
function isReconciliationTimeout(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  const response = error.getResponse();
  return (
    typeof response === 'object' &&
    response !== null &&
    (response as { errorCode?: unknown }).errorCode ===
      ErrorCode.RECONCILIATION_TIMEOUT
  );
}

/**
 * BE-46 (FE-19, ELC-4, DZ-07 «Elchi sverkasi»): kunlar, posilkalar va farqni izoh bilan yopish.
 * Ko‘rish — FINANCE, ADMIN, SUPERADMIN; yopish — FINANCE va SUPERADMIN [taklif]. Yopish audit jurnaliga yoziladi
 * (TZ 3: pul o‘zgarishi — kim, qachon, nima uchun).
 *
 * TC3 (ega qarori 2026-11-24, savollar-M1 39-savol: «Avtomatik so‘rov») — Elchi fayli o‘rniga kunlik avtomatik
 * tekshiruv: tizim Elchi partner API sidan posilka holati va pulini oladi, farqlilari `elchi-check` ro‘yxatida.
 *
 * FE-19 §3–4 (BE-25 14-tur): o‘tkazmasi hali kelmagan (kutilayotgan) kunlar va kechikkanlar jami; yopilgan farqda
 * yopgan xodimning ismi (`resolution.byName`, identity).
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Controller('admin/finance/reconciliation')
export class AdminReconciliationController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {
    this.names = new UserNamesClient(this.identity);
  }

  /** FE-19 §2 (R9): farqni yopgan xodim ismi — identity (1,5 s, javob bo‘lmasa null). */
  private readonly names: UserNamesClient;

  /**
   * F4: sverka o‘qishi (kunlar, posilkalar, kutilayotganlar, kechikkanlar, eksport) — moliya muddati tugasa 503
   * foydalanuvchiga tushunarli matn bilan (`errorCode` RECONCILIATION_TIMEOUT qoladi); boshqa xatolar o‘zgarishsiz
   * (eksport bandligi — 409 o‘z matni bilan).
   */
  private read<T>(cmd: string, data: unknown): Promise<T> {
    return sendRpc<T>(this.finance, { cmd }, data).catch((error: unknown) => {
      if (isReconciliationTimeout(error))
        throw new ServiceUnavailableException({
          message: RECONCILIATION_TIMEOUT_MESSAGE,
          errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
        });
      throw error;
    });
  }

  @Get('days')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Elchi o‘tkazmasi kunlari: holat va kun jami (yangisi birinchi)',
  })
  @ApiOkResponse({ type: [RemittanceDayDto] })
  @ApiServiceUnavailableResponse(TIMEOUT_RESPONSE)
  days(@Query() query: RemittanceDaysQueryDto): Promise<RemittanceDayDto[]> {
    return this.read(FINANCE_RECONCILIATION_RPC.DAYS, {
      from: query.from,
      to: query.to,
    });
  }

  @Get('items')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Posilkalar: kun, holat (Farq bor, Hal qilindi, Mos, Kutilmoqda), buyurtma bo‘yicha qidiruv',
    description:
      'Tablar: DIFF (ochiq farq), PARTIAL (ochiq qisman o‘tkazma), LATE (kechikkan), RESOLVED, MATCHED, PENDING. Kun berilsa — o‘tkazmaga kirmagan yetkazilganlar ham (`awaiting-<orderId>`). ' +
      'Yopilgan farqda `resolution.byName` — yopgan xodim ismi (identity; topilmasa yoki javob bo‘lmasa — null).',
  })
  @ApiOkResponse({ type: RemittanceItemPageDto })
  @ApiServiceUnavailableResponse(TIMEOUT_RESPONSE)
  async items(
    @Query() query: RemittanceItemsQueryDto,
  ): Promise<RemittanceItemPageDto> {
    const page = await this.read<RemittanceItemPageDto>(
      FINANCE_RECONCILIATION_RPC.ITEMS,
      { query },
    );
    return { ...page, items: await withResolverNames(this.names, page.items) };
  }

  @Get('awaiting')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Kutilayotgan kunlar: yakunlangan, lekin Elchi o‘tkazmasiga hali kirmagan posilkalar (yangisi birinchi)',
    description:
      'Kun — kutilgan o‘tkazma kuni (Toshkent) = yakunlangan kun + 1; faqat bugungacha va `days` ro‘yxatida yo‘q kunlar (o‘tkazma kunida bu posilkalar kun ichida «Kutilmoqda»). ' +
      'Yetkazilgan va rad etilgan (rad to‘lovi yozilgan) buyurtmalar; qaytarilgan (ORDER_REVERSAL) kirmaydi. Summalar — tizim hisobi: `collected`/`elchiFee` biror yetkazilganda fakt bo‘lmasa null. ' +
      '`missed` — kun o‘tdi, o‘tkazma kelmadi. Elchi rad to‘lovini ushlamagan rad etilgan posilka kun `days` ga chiqmaguncha shu yerda qoladi [taklif]. Bo‘sh bo‘lsa — `[]` (404 yo‘q).',
  })
  @ApiOkResponse({ type: [AwaitingDayDto] })
  @ApiBadRequestResponse({
    description:
      '`from`/`to` YYYY-MM-DD emas, `from > to` yoki davr 366 kundan oshgan',
  })
  @ApiServiceUnavailableResponse(TIMEOUT_RESPONSE)
  awaiting(@Query() query: RemittanceDaysQueryDto): Promise<AwaitingDayDto[]> {
    return this.read(FINANCE_RECONCILIATION_RPC.AWAITING, {
      from: query.from,
      to: query.to,
    });
  }

  @Get('awaiting/items')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Kutilayotgan kun posilkalari (yakunlangan vaqti bo‘yicha, eskisi birinchi)',
    description:
      '`awaiting` dagi qoida bilan: kun bugungacha va `days` ro‘yxatida yo‘q, aks holda bo‘sh sahifa (404 yo‘q). ' +
      'Har qator `PENDING`, yopib bo‘lmaydi (`id` = `awaiting-<orderId>`); Elchi ustunlari o‘rnida tizim kutgani, `marketPaidAmount`, `diff`, `receivedAt`, `elchiStatus` — null. Qidiruv — buyurtma ID si, raqami yoki trek (aniq).',
  })
  @ApiOkResponse({ type: RemittanceItemPageDto })
  @ApiBadRequestResponse({
    description: '`day` YYYY-MM-DD emas yoki sahifa juda katta',
  })
  @ApiServiceUnavailableResponse(TIMEOUT_RESPONSE)
  awaitingItems(
    @Query() query: AwaitingItemsQueryDto,
  ): Promise<RemittanceItemPageDto> {
    return this.read(FINANCE_RECONCILIATION_RPC.AWAITING_ITEMS, { query });
  }

  @Get('late')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Kechikkanlar jami: yetkazilganiga 2 kundan oshgan, puli to‘liq kelmagan posilkalar (hamma kunlar)',
    description:
      'Yetkazilgan buyurtma; ochiq qisman o‘tkazma yoki o‘tkazma kutilmoqda (o‘tkazma kunida ham, kutilayotgan kunda ham); qoldiq (kutilgan − o‘tkazilgan) > 0; yakunlanganidan beri ≥ 3 Toshkent kalendar kuni. ' +
      'Farq (MISMATCH), hal qilingan, mos va rad etilgan — kechikkan emas. Sana chegarasi yo‘q. Doim 200 (`count` 0 bo‘lsa ham).',
  })
  @ApiOkResponse({ type: LateSummaryDto })
  @ApiServiceUnavailableResponse(TIMEOUT_RESPONSE)
  late(): Promise<LateSummaryDto> {
    return this.read(FINANCE_RECONCILIATION_RPC.LATE, {});
  }

  @Get('days/:day/export')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Kun eksporti: CSV yoki PDF — posilkalar, kun jami, farqlar va izohlar',
    description:
      'Qatorlar — sverka ekrani shu kun ko‘rsatgani: o‘tkazma kuni — kun posilkalari (o‘tkazmaga kirmagan yetkazilganlar ham), kutilayotgan kun — kutilayotgan posilkalar, ma’lumotsiz kun — bo‘sh bo‘limlar (404 yo‘q). ' +
      'CSV: UTF-8 BOM, «;», CRLF; matn kataklari formula sifatida ochilmaydi. PDF: A4 albom. Chegara (posilkalar + farqlar): CSV 10 000, PDF 1 000 qator — oshsa 400. ' +
      'Mijoz ismi va telefoni yo‘q; izohlardagi telefon raqamlari yashiriladi, farqni yopgan xodim — «Ism F.». ' +
      'Fayl tayyorlangani auditga yoziladi (`finance.reconciliation.export`); audit yozilmasa — 503, fayl berilmaydi. ' +
      'FINANCE ham yuklaydi [taklif: TZ «eksport faqat admin» — ega savoli].',
  })
  @ApiParam({
    name: 'day',
    example: '2027-01-13',
    description: 'Toshkent kuni (o‘tkazma kuni yoki kutilayotgan kun)',
  })
  @ApiProduces('text/csv', 'application/pdf')
  @ApiOkResponse({
    description: 'Fayl: `sverka_<kun>.csv` yoki `sverka_<kun>.pdf`',
    content: {
      'text/csv': { schema: { type: 'string', format: 'binary' } },
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Kun, format yoki qismlar noto‘g‘ri; kelajakdagi kun; qatorlar chegaradan ko‘p',
  })
  @ApiForbiddenResponse({
    description:
      'Cookie bilan so‘rovda `Authorization` ham, `X-Requested-With` ham yo‘q',
  })
  @ApiConflictResponse({
    description:
      'Eksport band — boshqa PDF tayyorlanmoqda (bir vaqtda bitta), birozdan so‘ng qayta urinish',
  })
  @ApiServiceUnavailableResponse({
    description:
      'Audit yozilmadi (fayl berilmaydi) yoki errorCode RECONCILIATION_TIMEOUT — kun o‘qilishi va fayl tayyorlanishi muddatdan oshdi; birozdan so‘ng qayta urinish',
  })
  async exportDay(
    @Param('day') day: string,
    @Query() query: RemittanceExportQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!fromApiClient(req))
      throw new ForbiddenException(
        'Eksport faqat panel orqali: X-Requested-With sarlavhasi kerak',
      );
    // Moliya xato qaytarsa (kun, format, chegara — 400; PDF band — 409; muddat — 503) — fayl ham, audit ham yo‘q.
    const file = await this.read<RemittanceExportFile>(
      FINANCE_RECONCILIATION_RPC.EXPORT,
      { day, format: query.format, parts: query.parts },
    );
    try {
      await sendRpc(
        this.identity,
        { cmd: 'identity.audit.log' },
        {
          actorId: user.sub,
          action: 'finance.reconciliation.export',
          entityType: 'RemittanceDay',
          entityId: day,
          meta: {
            day,
            format: query.format,
            parts: query.parts,
            rows: file.rows,
            ip: ip || null,
          },
        },
      );
    } catch {
      throw new ServiceUnavailableException(
        'Audit yozilmadi — eksport hozir ochilmaydi, qayta urinib ko‘ring',
      );
    }
    res.setHeader('Cache-Control', 'private, no-store');
    return labelPdf(res, file);
  }

  @Post('items/:id/resolve')
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '«Hal qilindi deb yopish» — izoh majburiy',
    description:
      'Buyurtmaning ochiq farqi yopiladi; pul harakati yo‘q — yozuvlar HOLD da qoladi [taklif]. Keyin yangi o‘tkazma kelsa, farq yana ochiladi.',
  })
  @ApiOkResponse({ type: RemittanceItemDto })
  @ApiNotFoundResponse({ description: 'O‘tkazma qatori topilmadi' })
  @ApiConflictResponse({
    description: 'Farq yo‘q yoki allaqachon hal qilingan',
  })
  async resolve(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: ResolveRemittanceDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<RemittanceItemDto> {
    const item = await sendRpc<RemittanceItemDto>(
      this.finance,
      { cmd: FINANCE_RECONCILIATION_RPC.RESOLVE },
      { id, comment: dto.comment, userId: user.sub },
    );
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: user.sub,
        action: 'finance.reconciliation.resolve',
        entityType: 'RemittanceItem',
        entityId: id,
        meta: {
          orderId: item.orderId,
          diff: item.diff,
          comment: dto.comment,
          ip: ip ?? null,
        },
      },
    ).catch(() => undefined);
    return withResolverName(this.names, item);
  }

  // ------------------------------------------------------------------ BE-46 TC3: Elchi bilan avtomatik tekshiruv

  @Get('elchi-check')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Elchi bilan avtomatik tekshiruv: kunning oxirgi tekshiruvi (sonlar)',
    description:
      'Har kuni 10:00 (Toshkent) [taklif] tizim Elchi’ga topshirilgan posilkalarning holati va pulini Elchi partner API sidan oladi va o‘zidagi bilan solishtiradi. Mos posilkalar faqat sanaladi, farqlilari — `elchi-check/items`. `finishedAt` null — tekshiruv ishlamoqda.',
  })
  @ApiOkResponse({ type: ElchiCheckRunDto })
  @ApiNotFoundResponse({
    description: 'Bu kun (yoki umuman) tekshiruv bo‘lmagan',
  })
  elchiCheck(@Query() query: ElchiCheckQueryDto): Promise<ElchiCheckRunDto> {
    return sendRpc(
      this.finance,
      { cmd: ELCHI_CHECK_RPC.GET },
      { date: query.date },
    );
  }

  @Get('elchi-check/items')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Elchi tekshiruvi farqlari: holat yoki pul farqi (DIFF), yopilgan (RESOLVED), Elchi’dan o‘qib bo‘lmagan (FAILED)',
    description:
      'Sabablar: NOT_FOUND — Elchi posilkani topmadi; STATUS — holat zid (masalan, Elchi «to‘landi», bizda «yetkazildi» — xabar kelmagan); UNKNOWN_STATUS; ORDER_REF — Elchi posilkasi boshqa buyurtmaga bog‘langan; NO_REMITTANCE — Elchi pul o‘tkazganini aytadi, moliyada yozuv yo‘q; COLLECTED — mijozdan yig‘ilgan summa farq qiladi; FEE — Elchi haqi; MARKET_PAID — o‘tkazilgan summa.',
  })
  @ApiOkResponse({ type: ElchiCheckItemPageDto })
  async elchiCheckItems(
    @Query() query: ElchiCheckItemsQueryDto,
  ): Promise<ElchiCheckItemPageDto> {
    const page = await sendRpc<ElchiCheckItemPageDto>(
      this.finance,
      { cmd: ELCHI_CHECK_RPC.ITEMS },
      { query },
    );
    return { ...page, items: await withResolverNames(this.names, page.items) };
  }

  @Post('elchi-check/run')
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Elchi tekshiruvini hozir ishga tushirish',
    description:
      'Tekshiruv fonda ishlaydi (posilkalar ko‘p bo‘lsa — daqiqalar); natija `GET elchi-check` da (`finishedAt` to‘lgach).',
  })
  @ApiAcceptedResponse({ schema: { example: { accepted: true } } })
  @ApiConflictResponse({ description: 'Tekshiruv hozir ishlamoqda' })
  async elchiCheckRun(
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<{ accepted: true }> {
    const result = await sendRpc<{ accepted: true }>(
      this.finance,
      { cmd: ELCHI_CHECK_RPC.RUN },
      { userId: user.sub },
    );
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: user.sub,
        action: 'finance.elchi-check.run',
        entityType: 'ElchiCheck',
        entityId: null,
        meta: { ip: ip ?? null },
      },
    ).catch(() => undefined);
    return result;
  }

  @Post('elchi-check/items/:id/resolve')
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Elchi tekshiruvi farqini izoh bilan yopish',
    description:
      'Pul harakati yo‘q. Keyingi tekshiruvda xuddi shu farq bo‘lsa — izoh ko‘chadi (yopiq qoladi); farq o‘zgarsa — yana ochiladi.',
  })
  @ApiOkResponse({ type: ElchiCheckItemDto })
  @ApiNotFoundResponse({ description: 'Tekshiruv qatori topilmadi' })
  @ApiConflictResponse({
    description:
      'Farq yo‘q, allaqachon yopilgan yoki posilka keyin qayta tekshirilgan',
  })
  async elchiCheckResolve(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: ResolveRemittanceDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<ElchiCheckItemDto> {
    const item = await sendRpc<ElchiCheckItemDto>(
      this.finance,
      { cmd: ELCHI_CHECK_RPC.RESOLVE },
      { id, comment: dto.comment, userId: user.sub },
    );
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: user.sub,
        action: 'finance.elchi-check.resolve',
        entityType: 'ElchiCheckItem',
        entityId: id,
        meta: {
          orderId: item.orderId,
          reasons: item.reasons,
          comment: dto.comment,
          ip: ip ?? null,
        },
      },
    ).catch(() => undefined);
    return withResolverName(this.names, item);
  }
}
