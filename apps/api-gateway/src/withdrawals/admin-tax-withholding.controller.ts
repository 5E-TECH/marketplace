import {
  Controller,
  Get,
  Inject,
  Ip,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  CurrentUser,
  JwtUser,
  pinflKey,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  TAX_WITHHOLDING_RPC,
  TaxWithholdingExportFormat,
  TaxWithholdingExportQueryDto,
  TaxWithholdingQueryDto,
  TaxWithholdingRegistryDto,
  TaxWithholdingRegistryResult,
} from '@app/common';
import { auditExport } from '../exports/export-audit';
import { XLSX_CONTENT_TYPE } from '../exports/xlsx';
import {
  registryCsv,
  registryDto,
  registryTable,
  registryXlsx,
  tashkentNow,
} from './tax-withholding-report';

export const TAX_EXPORT_ACTION = 'tax-withholding.export';

/**
 * BE-63 (TZ 8, 6.8 MOL-8, №277, №279; ega qarori 2026-12-22): platforma soliq agenti — oylik 1% reestri. Faqat
 * FINANCE va SUPERADMIN (klass darajasida; ADMIN ataylab yo‘q). JSON da JShShIR niqoblangan; CSV/XLSX da to‘liq —
 * fayl berilishidan AVVAL auditga yoziladi, yozilmasa 503 (BE-25 5-tur, BE-79 eksport qoidasi).
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Roles(Role.FINANCE, Role.SUPERADMIN)
@Controller('admin/finance/tax')
export class AdminTaxWithholdingController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly config: ConfigService,
  ) {}

  @Get('withholding')
  @ApiOperation({
    summary:
      'Oylik 1% soliq reestri: har sotuvchi (JShShIR) bo‘yicha to‘langan va ushlangan',
    description:
      'Faqat «To‘landi» (PAID) pul yechishlar — rad etilgan, kartaga o‘tmagan va teskari yozilganlar kirmaydi. Oy — to‘lov ' +
      'jurnali vaqti (Toshkent). `ledger` — TAX hisobidagi oy yozuvlari bilan solishtiruv (`ok` = reestr jami teng). ' +
      'JShShIR — niqob; to‘liq raqam faqat eksportda.',
  })
  @ApiOkResponse({ type: TaxWithholdingRegistryDto })
  @ApiBadRequestResponse({ description: 'month: YYYY-MM' })
  @ApiForbiddenResponse({ description: 'Faqat FINANCE va SUPERADMIN' })
  async registry(
    @Query() query: TaxWithholdingQueryDto,
  ): Promise<TaxWithholdingRegistryDto> {
    return registryDto(await this.load(query.month));
  }

  @Get('withholding/export')
  @ApiOperation({
    summary:
      'Reestr fayli (CSV yoki XLSX) — to‘liq JShShIR bilan; har yuklash auditda',
    description:
      'Ustunlar: №, sotuvchi ID, F.I.Sh., JShShIR, to‘lovlar soni, to‘langan summa, ushlangan 1%, kartaga o‘tkazilgan, ' +
      'to‘lov sanalari, kim (sotuvchi yoki YaTT operator — BE-81), YaTT STIR i; oxirida «Jami». CSV — UTF-8 BOM, «;». Audit (`tax-withholding.export`) yozilmasa — 503.',
  })
  @ApiProduces('text/csv', XLSX_CONTENT_TYPE)
  @ApiOkResponse({
    description:
      'Fayl: `Content-Disposition: attachment; filename="soliq-reestri_<YYYY-MM>.<csv|xlsx>"`',
  })
  @ApiBadRequestResponse({ description: 'month: YYYY-MM; format: csv | xlsx' })
  @ApiForbiddenResponse({ description: 'Faqat FINANCE va SUPERADMIN' })
  @ApiServiceUnavailableResponse({
    description: 'Audit yozilmadi yoki JShShIR kaliti sozlanmagan',
  })
  async export(
    @Query() query: TaxWithholdingExportQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const key = pinflKey(this.config);
    const format = query.format ?? TaxWithholdingExportFormat.XLSX;
    const data = await this.load(query.month);
    const table = registryTable(data, key);
    const body =
      format === TaxWithholdingExportFormat.CSV
        ? registryCsv(table)
        : registryXlsx(data, table, tashkentNow());
    await auditExport(
      this.identity,
      user,
      {
        action: TAX_EXPORT_ACTION,
        entityType: 'TaxWithholding',
        entityId: data.month,
        meta: {
          month: data.month,
          format,
          rows: data.rows.length,
          sellers: data.totals.sellers,
          operators: data.totals.operators,
          payments: data.totals.payments,
          gross: data.totals.gross,
          tax: data.totals.tax,
          pinflRevealed: table.revealed,
          pinflUnreadable: table.unreadable,
          ledgerOk: data.ledger.ok,
          role: user.role,
        },
      },
      ip,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(body, {
      type:
        format === TaxWithholdingExportFormat.CSV
          ? 'text/csv; charset=utf-8'
          : XLSX_CONTENT_TYPE,
      disposition: `attachment; filename="soliq-reestri_${data.month}.${format}"`,
      length: body.length,
    });
  }

  private load(month: string): Promise<TaxWithholdingRegistryResult> {
    return sendRpc(
      this.finance,
      { cmd: TAX_WITHHOLDING_RPC.REGISTRY },
      { month },
    );
  }
}
