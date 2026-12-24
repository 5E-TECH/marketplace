import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  AuthErrorResponseDto,
  BalanceFile,
  CreateWithdrawalDto,
  CurrentUser,
  OPERATOR_FEE_RPC as RPC,
  OperatorBalanceDto,
  OperatorMovementPageDto,
  OperatorMovementQueryDto,
  OperatorPayee,
  OperatorWithdrawalInput,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WithdrawalDto,
  WithdrawalPageDto,
  WithdrawalQueryDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { labelPdf } from '../orders/label-pdf';

/**
 * BE-81: YaTT operator hisobi — yetkazilgan buyurtmalar haqi va pul yechish (sotuvchi kabinetidagi kabi). Operator ID si
 * tokendan (`sub`). Tasdiqlanmagan yoki tasdig‘i qaytarilgan operatorga yopiq (403 `OPERATOR_NOT_APPROVED`, BE-80) —
 * qoldig‘ini moliya chiqaradi; shtatdagi operatorda bunday hisob yo‘q — 403.
 */
@ApiTags('operator-finance')
@ApiBearerAuth()
@Roles(Role.OPERATOR_LEAD)
@ApiForbiddenResponse({
  description:
    'Shtatdagi operator — hisob yo‘q; OPERATOR_NOT_APPROVED — YaTT arizasi tasdiqlanmagan',
  type: AuthErrorResponseDto,
})
@Controller('operator')
export class OperatorFinanceController {
  constructor(
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('balance')
  @ApiOperation({
    summary: 'Hisobim: ushlab turilgan, mavjud, yechish mumkin va hozirgi haq',
    description:
      'Haq yetkazilgan buyurtma uchun: avval `hold`, Elchi pulni o‘tkazgach `available`; qaytarilsa ayiriladi. ' +
      '`blockReason` bo‘sh bo‘lmasa so‘rov tugmasi yopiq.',
  })
  @ApiOkResponse({ type: OperatorBalanceDto })
  async balance(
    @CurrentUser('sub') operatorId: string,
  ): Promise<OperatorBalanceDto> {
    await this.freelancer(operatorId);
    return sendRpc(this.finance, { cmd: RPC.BALANCE }, { operatorId });
  }

  @Get('balance/movements')
  @ApiOperation({
    summary:
      'Hisob harakatlari: haq, qaytarish, pul yechish (yangisi birinchi)',
    description: '`from`/`to` — Toshkent kuni (ikkalasi ham kiradi).',
  })
  @ApiOkResponse({ type: OperatorMovementPageDto })
  @ApiBadRequestResponse({
    description: 'VALIDATION_ERROR: holat yoki sana noto‘g‘ri; from > to',
  })
  async movements(
    @CurrentUser('sub') operatorId: string,
    @Query() query: OperatorMovementQueryDto,
  ): Promise<OperatorMovementPageDto> {
    await this.freelancer(operatorId);
    return sendRpc(this.finance, { cmd: RPC.MOVEMENTS }, { operatorId, query });
  }

  @Post('withdrawals')
  @ApiOperation({
    summary: 'Pul yechish so‘rovi',
    description:
      'Sotuvchidagi oqim: kuniga 1 ta, eng kam summa — `minAmount`; 5 mln dan katta — ikki tasdiq. Pulni moliya tasdiqlangan ' +
      'arizadagi YaTT ga qo‘lda o‘tkazadi. Soliq — `taxPercent` [taklif, EQ-23].',
  })
  @ApiCreatedResponse({ type: WithdrawalDto })
  @ApiBadRequestResponse({
    description:
      '`WITHDRAWAL_BELOW_MIN`, `WITHDRAWAL_DAILY_LIMIT`, `WITHDRAWAL_OVER_AVAILABLE`; `VALIDATION_ERROR` — summa butun musbat ' +
      'son emas',
    type: AuthErrorResponseDto,
  })
  async create(
    @CurrentUser('sub') operatorId: string,
    @Body() dto: CreateWithdrawalDto,
  ): Promise<WithdrawalDto> {
    const input: OperatorWithdrawalInput = {
      payee: await this.freelancer(operatorId),
      amount: dto.amount,
    };
    return sendRpc(this.finance, { cmd: RPC.WITHDRAWAL_CREATE }, input);
  }

  @Get('withdrawals')
  @ApiOperation({ summary: 'Mening so‘rovlarim (yangilari birinchi)' })
  @ApiOkResponse({ type: WithdrawalPageDto })
  async list(
    @CurrentUser('sub') operatorId: string,
    @Query() query: WithdrawalQueryDto,
  ): Promise<WithdrawalPageDto> {
    await this.freelancer(operatorId);
    return sendRpc(
      this.finance,
      { cmd: RPC.WITHDRAWAL_LIST },
      { operatorId, query },
    );
  }

  @Get('withdrawals/:id/receipt')
  @ApiOperation({
    summary: 'To‘langan so‘rov kvitansiyasi (PDF)',
    description: 'Faqat o‘z `PAID` so‘rovi, boshqasi — 404.',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ description: 'PDF, `kvitansiya_<id>.pdf`' })
  @ApiNotFoundResponse({ description: 'Kvitansiya topilmadi' })
  async receipt(
    @CurrentUser('sub') operatorId: string,
    @Param('id', ParseLeadIdPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.freelancer(operatorId);
    const file = await sendRpc<BalanceFile>(
      this.finance,
      { cmd: RPC.RECEIPT },
      { operatorId, id },
    );
    return labelPdf(res, file);
  }

  /** Tasdiqlangan YaTT operator (va uning to‘lov ma’lumoti); shtatdagi operator — 403. */
  private async freelancer(operatorId: string): Promise<OperatorPayee> {
    const payee = await sendRpc<OperatorPayee>(
      this.identity,
      { cmd: RPC.PAYEE },
      { operatorId },
    );
    if (!payee.active)
      throw new ForbiddenException(
        'Bu hisob faqat YaTT operatorda — shtatdagi operator ish haqini oylik bilan oladi',
      );
    return payee;
  }
}
