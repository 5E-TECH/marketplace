import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  Optional,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  BankFileQueryDto,
  CurrentUser,
  FINANCE_SETTLEMENT_RPC,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  RunSettlementDto,
  sendRpc,
  SettlementRunResultDto,
  SettlementSettingsDto,
  SettlementSettingsValues,
  UpdateSettlementSettingsDto,
  WholesalerSettlementDto,
  WholesalerSettlementPageDto,
  WholesalerSettlementQueryDto,
  SETTLEMENT_PAID_EVENT,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { LabelDocument, labelPdf } from '../orders/label-pdf';
import { writeAudit } from '../admin/audit-write';

/** Hisob-kitob sozlamalari maydonlari — auditda faqat so‘rovda berilganlari (eski va yangi). */
const SETTLEMENT_SETTING_FIELDS = [
  'returnWindowDays',
  'payerName',
  'payerTin',
  'payerAccount',
  'payerMfo',
  'payerBankName',
  'paymentPurposeCode',
] as const satisfies ReadonlyArray<keyof SettlementSettingsValues>;

/**
 * Moliya: optovik bilan haftalik hisob-kitob va akt-sverka (BE-33; MOL-7). Aktlar har dushanba 09:00 avtomatik;
 * «To‘landi» va qo‘lda ishga tushirish — FINANCE va SUPERADMIN (BE-05); ko‘rish — ADMIN ham.
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Controller('admin/finance/settlements')
export class AdminSettlementsController {
  private readonly logger = new Logger(AdminSettlementsController.name);

  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    // BE-27 (ADM-6): hisob-kitob sozlamalari auditi
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    // BE-47: optovikka «Pul o‘tkazildi» (SMS va kabinet)
    @Optional()
    @Inject(RmqClient.NOTIFICATION)
    private readonly notification?: ClientProxy,
  ) {}

  @Get()
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Optovik aktlari (holat, optovik, davr filtri)' })
  @ApiOkResponse({ type: WholesalerSettlementPageDto })
  list(
    @Query() query: WholesalerSettlementQueryDto,
  ): Promise<WholesalerSettlementPageDto> {
    return sendRpc(
      this.finance,
      { cmd: FINANCE_SETTLEMENT_RPC.LIST },
      { query },
    );
  }

  @Get('bank-file')
  // BE-05: bank fayli davr aktlarini muzlatadi — to‘lov qadami, TZ 3: moliya
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Bank to‘lov topshiriqnomasi fayli (davrning to‘lovga tayyor aktlari)',
    description:
      'Davrning tayyor aktlari muzlatiladi: qaytgan tovar chiqadi, oldingi qaytarishlar qarzi ushlanadi, summa saqlanadi; qayta yuklab olishda summa o‘zgarmaydi (rekvizitlar va sana — joriy). Format bank tanlangach aniqlanadi (BE-33 TC3); hozir 16 ustunli CSV — to‘lov topshiriqnomasining majburiy rekvizitlari. To‘lovchi yoki optovik rekviziti yetishmasa — 409, qaysi biri ekani xabarda.',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description:
      'CSV fayl (UTF-8 BOM, «;»): `bank-topshiriqnoma_<sana>.csv`, har akt — bitta qator',
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiNotFoundResponse({ description: 'Bu davrda to‘lanadigan akt yo‘q' })
  async bankFile(
    @Query() query: BankFileQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await sendRpc<LabelDocument>(
      this.finance,
      { cmd: FINANCE_SETTLEMENT_RPC.BANK_FILE },
      { periodEnd: query.periodEnd },
    );
    return labelPdf(res, file);
  }

  @Post('run')
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Hisob-kitobni qo‘lda ishga tushirish (cron har dushanba 09:00)',
    description:
      'Takror ishga tushirish xavfsiz: bir tovar qatori bir marta aktga kiradi.',
  })
  @ApiOkResponse({ type: SettlementRunResultDto })
  run(@Body() dto: RunSettlementDto): Promise<SettlementRunResultDto> {
    return sendRpc(
      this.finance,
      { cmd: FINANCE_SETTLEMENT_RPC.RUN },
      { asOf: dto.asOf },
    );
  }

  /** BE-33 (QA): qaytarish muddati (EQ-10) va to‘lovchi rekvizitlari (EQ-05) — bank fayli shulardan. */
  @Get('settings')
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Hisob-kitob sozlamalari: qaytarish muddati, to‘lovchi rekvizitlari',
  })
  @ApiOkResponse({ type: SettlementSettingsDto })
  settings(): Promise<SettlementSettingsDto> {
    return sendRpc(
      this.finance,
      { cmd: FINANCE_SETTLEMENT_RPC.SETTINGS_GET },
      {},
    );
  }

  @Put('settings')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Hisob-kitob sozlamalarini o‘zgartirish (superadmin) [taklif]',
    description:
      'Berilgan maydonlar tarixga yoziladi (kim, qachon); berilmagani o‘zgarmaydi. Izoh (`comment`) majburiy va kamida bitta maydon kerak (aks holda 400). Audit (BE-27, ADM-6): `finance.settlement-settings.update`, `entityType=SettlementSettings` — berilgan maydonlarning eski (`before`) va yangi (`after`) qiymati, izoh. Bank fayli to‘lovchining nomi, STIR i, hisob raqami, bank nomi, MFO si va to‘lov maqsadi kodisiz chiqmaydi (409).',
  })
  @ApiOkResponse({ type: SettlementSettingsDto })
  @ApiBadRequestResponse({
    description:
      'Qiymat noto‘g‘ri, o‘zgartiriladigan maydon yo‘q yoki izoh yo‘q (izoh majburiy, kamida 3 belgi)',
  })
  async updateSettings(
    @Body() dto: UpdateSettlementSettingsDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<SettlementSettingsDto> {
    // BE-27: izoh faqat auditga — moliyaga ketmaydi
    const { comment, ...settings } = dto;
    const fields = SETTLEMENT_SETTING_FIELDS.filter(
      (field) => settings[field] !== undefined,
    );
    if (!fields.length)
      throw new BadRequestException(
        'O‘zgartiriladigan sozlama berilmagan (kamida bitta maydon kerak)',
      );
    const before = await sendRpc<SettlementSettingsDto>(
      this.finance,
      { cmd: FINANCE_SETTLEMENT_RPC.SETTINGS_GET },
      {},
    );
    const after = await sendRpc<SettlementSettingsDto>(
      this.finance,
      { cmd: FINANCE_SETTLEMENT_RPC.SETTINGS_UPDATE },
      { dto: settings, changedBy: user.sub },
    );
    const pick = (source: SettlementSettingsDto) =>
      Object.fromEntries(fields.map((field) => [field, source[field] ?? null]));
    // BE-27 (QA 2026-12-16): rekvizitlar bank fayliga ketadi — kim, qachon, eski, yangi va izoh auditda
    await writeAudit(this.identity, {
      actorId: user.sub,
      action: 'finance.settlement-settings.update',
      entityType: 'SettlementSettings',
      entityId: 'settlement',
      meta: { before: pick(before), after: pick(after), comment },
      ip,
    });
    return after;
  }

  @Get(':id')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Akt va uning tovar qatorlari' })
  @ApiOkResponse({ type: WholesalerSettlementDto })
  @ApiNotFoundResponse({ description: 'Akt topilmadi' })
  get(
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<WholesalerSettlementDto> {
    return sendRpc(this.finance, { cmd: FINANCE_SETTLEMENT_RPC.GET }, { id });
  }

  @Get(':id/act.pdf')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Akt-sverka PDF' })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'PDF fayl: `akt-sverka_<akt raqami>_<davr oxiri>.pdf`',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiNotFoundResponse({ description: 'Akt topilmadi' })
  async actPdf(
    @Param('id', ParseLeadIdPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await sendRpc<LabelDocument>(
      this.finance,
      { cmd: FINANCE_SETTLEMENT_RPC.ACT_PDF },
      { id },
    );
    return labelPdf(res, file);
  }

  @Post(':id/paid')
  @Roles(Role.FINANCE, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '«To‘landi»: moliya bankda o‘tkazdi',
    description:
      'Faqat bank faylidan keyin (EXPORTED); ledgerga aynan fayldagi summa (WHOLESALER_PAID). Keyin qaytgan tovar qarzi keyingi aktdan ushlanadi. Takror — o‘sha natija.',
  })
  @ApiOkResponse({ type: WholesalerSettlementDto })
  @ApiNotFoundResponse({ description: 'Akt topilmadi' })
  @ApiConflictResponse({
    description:
      'INVALID_STATE: akt bank fayliga chiqmagan (READY, NETTED, VOID)',
  })
  async paid(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser('sub') paidBy: string,
  ): Promise<WholesalerSettlementDto> {
    const result = await sendRpc<WholesalerSettlementDto>(
      this.finance,
      { cmd: FINANCE_SETTLEMENT_RPC.PAID },
      { id, paidBy },
    );
    // BE-47 (TC3): optovikka «Pul o‘tkazildi» — takror bosilsa ham bitta xabar (notification `dedupeKey`). BE-24 dagi
    // sotuvchi «pul o‘tkazildi» kabi gateway’dan, outbox’siz [taklif]: yuborilmasa — log; «To‘landi» ni qayta bosish
    // xabarni qayta yuboradi (holat idempotent)
    if (this.notification)
      this.notification
        .emit(SETTLEMENT_PAID_EVENT, {
          settlementId: String(result.id),
          number: result.number,
          wholesalerId: String(result.wholesalerId),
          amount: result.exportedTotal ?? result.totalAmount,
          periodStart: result.periodStart,
          periodEnd: result.periodEnd,
        })
        .subscribe({
          error: (error: Error) =>
            this.logger.warn(
              `Optovikka «Pul o‘tkazildi» xabari yuborilmadi: ${error.message}`,
            ),
        });
    return result;
  }
}
