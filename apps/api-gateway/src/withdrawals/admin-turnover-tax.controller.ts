import {
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Ip,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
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
import type { Request, Response } from 'express';
import {
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  TURNOVER_TAX_RPC,
  TurnoverTaxQueryDto,
  TurnoverTaxReportDto,
} from '@app/common';
import { auditExport } from '../exports/export-audit';
import {
  API_CLIENT_ONLY_MESSAGE,
  fromApiClient,
} from '../exports/from-api-client';
import { XLSX_CONTENT_TYPE } from '../exports/xlsx';
import { onReconciliationTimeout } from './reconciliation-timeout';
import { tashkentNow } from './tax-withholding-report';
import { turnoverXlsx } from './turnover-tax-report';

export const TURNOVER_EXPORT_ACTION = 'turnover-tax.export';
export const TURNOVER_TIMEOUT_MESSAGE =
  'Soliq hisoboti juda uzoq davom etdi — birozdan so‘ng qayta urinib ko‘ring';
const TIMEOUT_503 = 'Ledger so‘rovi muddatdan oshdi (`RECONCILIATION_TIMEOUT`)';

/**
 * BE-104 (TZ 6.8 MOL-8; ega qarori 2026-12-23): platformaning oylik aylanma solig‘i va yillik tushum kuzatuvi. Faqat
 * FINANCE va SUPERADMIN; fayl berilishidan AVVAL audit, yozilmasa 503 (BE-63 qoidasi).
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Roles(Role.FINANCE, Role.SUPERADMIN)
@Controller('admin/finance/tax/turnover')
export class AdminTurnoverTaxController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Oylik aylanma solig‘i, ushlangan 1%, ledger solishtiruvi va yillik tushum',
    description:
      'Baza — platforma ulushi (`PLATFORM_SERVICE` ledger hisobi), tovar aylanmasi emas; «Yetkazildi» yozilgan kunda tan olinadi, ' +
      'qaytarish qaytarilgan oyda ayiriladi (Toshkent vaqti). Stavka, QQS chegarasi va ogohlantirish foizi — moliya ' +
      'sozlamalarida (`turnover_tax_percent`, `vat_turnover_limit`, `vat_warning_percent`). QQS summasi hisoblanmaydi — ' +
      'faqat `year.vatRequired`. Butun so‘m.',
  })
  @ApiOkResponse({ type: TurnoverTaxReportDto })
  @ApiBadRequestResponse({
    description: '`month` — YYYY-MM emas yoki kelajak oy',
  })
  @ApiForbiddenResponse({ description: 'Faqat FINANCE va SUPERADMIN' })
  @ApiServiceUnavailableResponse({ description: TIMEOUT_503 })
  report(@Query() query: TurnoverTaxQueryDto): Promise<TurnoverTaxReportDto> {
    return this.load(query.month);
  }

  @Get('export')
  @ApiOperation({
    summary: 'Oylik soliq hisoboti (XLSX, vaqtinchalik shakl)',
    description:
      'Raqamlar — `GET /admin/finance/tax/turnover` javobining o‘zi. Yuklash auditda: `turnover-tax.export`; audit ' +
      'yozilmasa fayl berilmaydi.',
  })
  @ApiProduces(XLSX_CONTENT_TYPE)
  @ApiOkResponse({
    description:
      'Fayl: `Content-Disposition: attachment; filename="aylanma-soligi_<YYYY-MM>.xlsx"`',
    content: {
      [XLSX_CONTENT_TYPE]: { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiBadRequestResponse({
    description: '`month` — YYYY-MM emas yoki kelajak oy',
  })
  @ApiForbiddenResponse({
    description:
      'FINANCE yoki SUPERADMIN emas; cookie bilan so‘rovda `Authorization` ham, `X-Requested-With` ham yo‘q',
  })
  @ApiServiceUnavailableResponse({
    description: `Audit yozilmadi (fayl berilmaydi). ${TIMEOUT_503}`,
  })
  async export(
    @Query() query: TurnoverTaxQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!fromApiClient(req))
      throw new ForbiddenException(API_CLIENT_ONLY_MESSAGE);
    const report = await this.load(query.month);
    const body = turnoverXlsx(report, tashkentNow());
    await auditExport(
      this.identity,
      user,
      {
        action: TURNOVER_EXPORT_ACTION,
        entityType: 'TurnoverTax',
        entityId: report.month,
        meta: {
          month: report.month,
          format: 'xlsx',
          closed: report.closed,
          base: report.base,
          ratePercent: report.ratePercent,
          tax: report.tax,
          withheldTax: report.withholding.tax,
          yearRevenue: report.year.revenue,
          vatRequired: report.year.vatRequired,
          ledgerOk: report.reconciliation.ok,
          role: user.role,
        },
      },
      ip,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(body, {
      type: XLSX_CONTENT_TYPE,
      disposition: `attachment; filename="aylanma-soligi_${report.month}.xlsx"`,
      length: body.length,
    });
  }

  private load(month: string): Promise<TurnoverTaxReportDto> {
    return sendRpc<TurnoverTaxReportDto>(
      this.finance,
      { cmd: TURNOVER_TAX_RPC.REPORT },
      { month },
    ).catch(onReconciliationTimeout(TURNOVER_TIMEOUT_MESSAGE));
  }
}
