import {
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Ip,
  Param,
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
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  AdminWithdrawalReceiptFile,
  CurrentUser,
  FINANCE_BALANCE_MOVEMENT_RPC,
  JwtUser,
  OPERATOR_BONUS_RPC,
  OperatorBonusReportDto,
  OperatorBonusReportQueryDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { auditExport } from '../exports/export-audit';
import {
  API_CLIENT_ONLY_MESSAGE,
  fromApiClient,
} from '../exports/from-api-client';
import { operatorBonusPdf } from '../leads/operator-bonus-pdf';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { tashkentNow } from './tax-withholding-report';

/** BE-51 CSV bilan bir xil audit harakati — format `meta.format` da. */
export const OPERATOR_BONUS_EXPORT_ACTION = 'finance.operator-bonus.export';
export const WITHDRAWAL_RECEIPT_ACTION = 'finance.withdrawal-receipt.download';

/**
 * BE-124 (TZ 2.5-5, 5-bo‘lim 14-qoida, 8-bo‘lim, MOL-5; №284, №278): moliya hujjatlari — operator bonus vedomosti
 * (PDF; CSV — BE-51 `GET /admin/finance/operator-bonuses/csv`) va to‘langan pul yechish kvitansiyasi (PDF). Faqat
 * FINANCE va SUPERADMIN [taklif]. Har yuklash fayl berilishidan AVVAL auditga yoziladi, yozilmasa — 503; cookie bilan
 * kelgan GET da `Authorization` yoki `X-Requested-With` bo‘lmasa — 403 (boshqa saytdan havola orqali yuklatilmaydi).
 */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Roles(Role.FINANCE, Role.SUPERADMIN)
@Controller('admin/finance')
export class AdminFinanceDocumentsController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('operator-bonuses/pdf')
  @ApiOperation({
    summary: 'Operator bonus vedomosti (PDF) — BE-51 oylik hisobotidan',
    description:
      'Qatorlar va «Jami» — `GET /admin/finance/operator-bonuses` javobining `items` va `totals` i (qayta hisoblanmaydi). ' +
      'A4 albom, DejaVu shrift, har qatorda «Imzo» katagi. Yuklash auditda: `finance.operator-bonus.export` ' +
      '(`format: pdf`); audit yozilmasa fayl berilmaydi.',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description:
      'PDF: `Content-Disposition: attachment; filename="operator-bonus_<YYYY-MM>.pdf"`',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiBadRequestResponse({ description: '`month` — YYYY-MM emas' })
  @ApiForbiddenResponse({
    description:
      'FINANCE yoki SUPERADMIN emas; cookie bilan so‘rovda `Authorization` ham, `X-Requested-With` ham yo‘q',
  })
  @ApiServiceUnavailableResponse({
    description: 'Audit yozilmadi (fayl berilmaydi)',
  })
  async bonusPdf(
    @Query() query: OperatorBonusReportQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!fromApiClient(req))
      throw new ForbiddenException(API_CLIENT_ONLY_MESSAGE);
    const report = await sendRpc<OperatorBonusReportDto>(
      this.lead,
      { cmd: OPERATOR_BONUS_RPC.REPORT },
      { query: { month: query.month } },
    );
    const pdf = await operatorBonusPdf(report, tashkentNow());
    await auditExport(
      this.identity,
      user,
      {
        action: OPERATOR_BONUS_EXPORT_ACTION,
        entityType: 'OperatorBonusReport',
        entityId: report.month,
        meta: {
          month: report.month,
          format: 'pdf',
          operators: report.items.length,
          total: report.totals.total,
          closed: report.closed,
          role: user.role,
        },
      },
      ip,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(pdf, {
      type: 'application/pdf',
      disposition: `attachment; filename="operator-bonus_${report.month}.pdf"`,
      length: pdf.length,
    });
  }

  @Get('withdrawals/:id/receipt')
  @ApiOperation({
    summary: 'To‘langan pul yechish kvitansiyasi (PDF) — moliya uchun',
    description:
      'Sotuvchi kabinetidagi kvitansiyaning o‘zi (`GET /affiliate/withdrawals/{id}/receipt`): to‘langan summa, ushlangan ' +
      '1% soliq, kartaga o‘tgani, to‘lov sanasi, karta — faqat oxirgi 4 raqam. Summalar pul yechish yozuvidan. Faqat ' +
      '`PAID` so‘rov; boshqasi yoki yo‘q — 404. Yuklash auditda: `finance.withdrawal-receipt.download`.',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description:
      'PDF: `Content-Disposition: attachment; filename="kvitansiya_<id>.pdf"`',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiNotFoundResponse({ description: 'Kvitansiya topilmadi' })
  @ApiForbiddenResponse({
    description:
      'FINANCE yoki SUPERADMIN emas; cookie bilan so‘rovda `Authorization` ham, `X-Requested-With` ham yo‘q',
  })
  @ApiServiceUnavailableResponse({
    description: 'Audit yozilmadi (fayl berilmaydi)',
  })
  async receipt(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!fromApiClient(req))
      throw new ForbiddenException(API_CLIENT_ONLY_MESSAGE);
    const file = await sendRpc<AdminWithdrawalReceiptFile>(
      this.finance,
      { cmd: FINANCE_BALANCE_MOVEMENT_RPC.ADMIN_RECEIPT },
      { id },
    );
    await auditExport(
      this.identity,
      user,
      {
        action: WITHDRAWAL_RECEIPT_ACTION,
        entityType: 'WithdrawalRequest',
        entityId: file.withdrawalId,
        meta: {
          ownerType: file.ownerType,
          affiliateId: file.affiliateId,
          amount: file.amount,
          taxAmount: file.taxAmount,
          netAmount: file.netAmount,
          role: user.role,
        },
      },
      ip,
    );
    const body = Buffer.from(file.base64, 'base64');
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(body, {
      type: 'application/pdf',
      disposition: `attachment; filename="${file.fileName}"`,
      length: body.length,
    });
  }
}
