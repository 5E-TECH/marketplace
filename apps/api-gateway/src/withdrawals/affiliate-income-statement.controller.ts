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
  openPinfl,
  pinflKey,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  TAX_WITHHOLDING_RPC,
  TaxIncomeStatementQueryDto,
  TaxIncomeStatementResult,
} from '@app/common';
import { auditExport } from '../exports/export-audit';
import { statementPdf, tashkentNow } from './tax-withholding-report';

export const TAX_STATEMENT_ACTION = 'tax-withholding.statement';

/**
 * BE-63 (TC6): sotuvchining daromad va ushlangan 1% soliq ma’lumotnomasi (PDF). Sotuvchi ID si faqat tokendan (`sub`) —
 * boshqa sotuvchinikini olib bo‘lmaydi. To‘liq JShShIR PDF da — fayl berilishidan avval auditga yoziladi (503).
 */
@ApiTags('affiliate')
@Roles(Role.AFFILIATE)
@ApiBearerAuth()
@Controller('affiliate')
export class AffiliateIncomeStatementController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly config: ConfigService,
  ) {}

  @Get('income-statement')
  @ApiOperation({
    summary:
      'Daromad ma’lumotnomasi (PDF): yil bo‘yicha oyma-oy to‘langan va ushlangan 1%',
    description:
      'Faqat o‘z «To‘landi» pul yechishlari (rad etilgan va qaytganlar kirmaydi). `year` berilmasa — joriy yil ' +
      '(Toshkent). To‘lov bo‘lmasa ham PDF (nollar bilan).',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description:
      'PDF, `Content-Disposition: attachment; filename="daromad-malumotnomasi_<yil>.pdf"`',
  })
  @ApiBadRequestResponse({ description: 'year: YYYY' })
  @ApiServiceUnavailableResponse({ description: 'Audit yozilmadi' })
  async statement(
    @Query() query: TaxIncomeStatementQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const data = await sendRpc<TaxIncomeStatementResult>(
      this.finance,
      { cmd: TAX_WITHHOLDING_RPC.STATEMENT },
      { affiliateId: user.sub, year: query.year },
    );
    const pinfl = data.pinflSealed
      ? openPinfl(data.pinflSealed, pinflKey(this.config))
      : null;
    const pdf = await statementPdf(data, pinfl, tashkentNow());
    await auditExport(
      this.identity,
      user,
      {
        action: TAX_STATEMENT_ACTION,
        entityType: 'TaxWithholding',
        entityId: data.affiliateId,
        meta: {
          affiliateId: data.affiliateId,
          year: data.year,
          payments: data.totals.payments,
          tax: data.totals.tax,
          pinflRevealed: !!pinfl,
        },
      },
      ip,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(pdf, {
      type: 'application/pdf',
      disposition: `attachment; filename="daromad-malumotnomasi_${data.year}.pdf"`,
      length: pdf.length,
    });
  }
}
