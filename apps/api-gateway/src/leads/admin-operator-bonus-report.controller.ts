import {
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Ip,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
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
  OPERATOR_BONUS_RPC,
  OperatorBonusReportDto,
  OperatorBonusReportQueryDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import {
  API_CLIENT_ONLY_MESSAGE,
  fromApiClient,
} from '../exports/from-api-client';

/**
 * BE-51 (TZ 2.5-5 «Operator oylik maosh va sotuv bonusini oladi»; 14-qoida; OPR-7): moliya ish haqi uchun oylik bonus
 * hisobotini oladi — operator, sotuv soni, bonus, bekor qilingan. Faqat FINANCE va SUPERADMIN (operator, nazoratchi,
 * admin — 403). Sof summalar operatorning `GET /operator/stats` (shu oy davri) bilan bir xil hisob.
 */
@ApiTags('admin-finance-operator-bonuses')
@ApiBearerAuth()
@Roles(Role.FINANCE, Role.SUPERADMIN)
@Controller('admin/finance/operator-bonuses')
export class AdminOperatorBonusReportController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Oylik operator bonuslari hisoboti (BE-51)',
    description:
      'Shu oyda (Toshkent vaqti) bonusi yozilgan yoki bekor qilingan har operator: sotuv soni va sotuv bonusi (14-qoida, ' +
      'tasdiqlagan operatorga), upsell bonusi (BE-45), bekor qilinganlar (qaytarish yoki firibgarlik qarori) va jami. ' +
      'Bonus mijoz buyurtmani birinchi marta olgan oyda yoziladi; bekor qilish — bekor qilingan oyda ayiriladi, shuning ' +
      'uchun tugagan oy hisoboti keyin o‘zgarmaydi (`closed: true`). Manfiy jami — keyingi to‘lovdan ushlanadi.',
  })
  @ApiOkResponse({ type: OperatorBonusReportDto })
  @ApiBadRequestResponse({ description: '`month` — YYYY-MM emas' })
  @ApiForbiddenResponse({ description: 'FINANCE yoki SUPERADMIN emas' })
  report(
    @Query() query: OperatorBonusReportQueryDto,
  ): Promise<OperatorBonusReportDto> {
    return sendRpc(
      this.lead,
      { cmd: OPERATOR_BONUS_RPC.REPORT },
      { query: { month: query.month } },
    );
  }

  @Get('csv')
  @ApiOperation({
    summary: 'Xuddi shu hisobot CSV da (UTF-8 BOM, «;») — ish haqi uchun',
    description:
      'Qatorlar JSON dagi `items` bilan bir xil, oxirida «Jami». Yuklab olish auditga yoziladi: ' +
      '`finance.operator-bonus.export` (`entityType=OperatorBonusReport`, `entityId` — oy); audit yozilmasa fayl berilmaydi.',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'CSV fayl: `operator-bonus_<YYYY-MM>.csv`',
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiBadRequestResponse({ description: '`month` — YYYY-MM emas' })
  @ApiForbiddenResponse({
    description:
      'FINANCE yoki SUPERADMIN emas; cookie bilan so‘rovda `Authorization` ham, `X-Requested-With` ham yo‘q',
  })
  @ApiServiceUnavailableResponse({
    description: 'Audit yozilmadi (fayl berilmaydi)',
  })
  async csv(
    @Query() query: OperatorBonusReportQueryDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!fromApiClient(req))
      throw new ForbiddenException(API_CLIENT_ONLY_MESSAGE);
    const file = await sendRpc<{ fileName: string; content: string }>(
      this.lead,
      { cmd: OPERATOR_BONUS_RPC.REPORT_CSV },
      { query: { month: query.month } },
    );
    // moliya eksportlari kabi (sverka kuni): kim, qachon, qaysi oy — audit yozilmasa fayl yo‘q
    try {
      await sendRpc(
        this.identity,
        { cmd: 'identity.audit.log' },
        {
          actorId: user.sub,
          action: 'finance.operator-bonus.export',
          entityType: 'OperatorBonusReport',
          entityId: query.month,
          meta: { month: query.month, format: 'csv', ip: ip || null },
        },
      );
    } catch {
      throw new ServiceUnavailableException(
        'Audit yozilmadi — eksport hozir ochilmaydi, qayta urinib ko‘ring',
      );
    }
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${file.fileName}"`,
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(Buffer.from(file.content, 'utf8'));
  }
}
