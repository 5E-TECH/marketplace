import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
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
  CurrentUser,
  ELCHI_CHECK_RPC,
  ElchiCheckItemDto,
  ElchiCheckItemPageDto,
  ElchiCheckItemsQueryDto,
  ElchiCheckQueryDto,
  ElchiCheckRunDto,
  FINANCE_RECONCILIATION_RPC,
  JwtUser,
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
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { labelPdf } from '../orders/label-pdf';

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

/**
 * BE-46 (FE-19, ELC-4, DZ-07 «Elchi sverkasi»): kunlar, posilkalar va farqni izoh bilan yopish.
 * Ko‘rish — FINANCE, ADMIN, SUPERADMIN; yopish — FINANCE va SUPERADMIN [taklif]. Yopish audit jurnaliga yoziladi
 * (TZ 3: pul o‘zgarishi — kim, qachon, nima uchun).
 *
 * TC3 (ega qarori 2026-11-24, savollar-M1 39-savol: «Avtomatik so‘rov») — Elchi fayli o‘rniga kunlik avtomatik
 * tekshiruv: tizim Elchi partner API sidan posilka holati va pulini oladi, farqlilari `elchi-check` ro‘yxatida.
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Controller('admin/finance/reconciliation')
export class AdminReconciliationController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('days')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Elchi o‘tkazmasi kunlari: holat va kun jami (yangisi birinchi)',
  })
  @ApiOkResponse({ type: [RemittanceDayDto] })
  days(@Query() query: RemittanceDaysQueryDto): Promise<RemittanceDayDto[]> {
    return sendRpc(
      this.finance,
      { cmd: FINANCE_RECONCILIATION_RPC.DAYS },
      { from: query.from, to: query.to },
    );
  }

  @Get('items')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Posilkalar: kun, holat (Farq bor, Hal qilindi, Mos, Kutilmoqda), buyurtma bo‘yicha qidiruv',
  })
  @ApiOkResponse({ type: RemittanceItemPageDto })
  items(
    @Query() query: RemittanceItemsQueryDto,
  ): Promise<RemittanceItemPageDto> {
    return sendRpc(
      this.finance,
      { cmd: FINANCE_RECONCILIATION_RPC.ITEMS },
      { query },
    );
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
  @ApiServiceUnavailableResponse({
    description:
      'Audit yozilmadi yoki boshqa PDF tayyorlanmoqda — birozdan so‘ng qayta urinish',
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
    // Moliya 4xx qaytarsa (kun, format, chegara) — fayl ham, audit ham yo‘q.
    const file = await sendRpc<RemittanceExportFile>(
      this.finance,
      { cmd: FINANCE_RECONCILIATION_RPC.EXPORT },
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
    return item;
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
  elchiCheckItems(
    @Query() query: ElchiCheckItemsQueryDto,
  ): Promise<ElchiCheckItemPageDto> {
    return sendRpc(this.finance, { cmd: ELCHI_CHECK_RPC.ITEMS }, { query });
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
    return item;
  }
}
