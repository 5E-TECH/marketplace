import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CreateEarlyPaymentDto,
  CurrentUser,
  EARLY_PAYMENT_RPC,
  EarlyPaymentDto,
  EarlyPaymentQueryDto,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WholesalerEarlyPaymentsDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { writeAudit } from '../admin/audit-write';
import { ownWholesaler } from './own-wholesaler';

/** BE-120 (TZ 6.8 MOL-10): optovik — haftalik aktdan oldin pulini foiz evaziga so‘raydi. Optovik ID si faqat JWT dan. */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/early-payments')
export class WholesalerEarlyPaymentsController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Erta to‘lov shartlari va o‘z so‘rovlarim',
    description:
      '`terms.enabled` false — platforma foiz yoki limitni kiritmagan, bo‘lim yashiriladi. So‘rash mumkin bo‘lgan summa — ' +
      '`terms.maxAmount`; `blockReason` — nega mumkin emasligi.',
  })
  @ApiOkResponse({ type: WholesalerEarlyPaymentsDto })
  @ApiForbiddenResponse({ description: 'Optovik yozuvi yo‘q' })
  async list(
    @Query() query: EarlyPaymentQueryDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerEarlyPaymentsDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    return sendRpc(
      this.finance,
      { cmd: EARLY_PAYMENT_RPC.MINE },
      { query, wholesalerId: String(wholesaler.id) },
    );
  }

  @Post()
  @ApiOperation({
    summary: 'Erta to‘lov so‘rash',
    description:
      'Foiz hozirgi sozlamadan olinadi va so‘rovga muhrlanadi (`feePercent`, `feeAmount`, `netAmount`). So‘ralgan `amount` ' +
      'keyingi haftalik aktdan ayriladi. Moliya ko‘rib chiqmagan so‘rov bitta bo‘ladi.',
  })
  @ApiCreatedResponse({ type: EarlyPaymentDto })
  @ApiBadRequestResponse({
    description:
      '`errorCode`: EARLY_PAYMENT_DISABLED, EARLY_PAYMENT_REQUEST_OPEN, EARLY_PAYMENT_OVER_LIMIT, ' +
      'EARLY_PAYMENT_OVER_AVAILABLE, EARLY_PAYMENT_TOO_SMALL',
  })
  @ApiForbiddenResponse({
    description: 'Optovik tasdiqlanmagan yoki bloklangan',
  })
  async create(
    @Body() dto: CreateEarlyPaymentDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip?: string,
  ): Promise<EarlyPaymentDto> {
    const wholesaler = await ownWholesaler(this.catalog, user, {
      active: true,
    });
    const result = await sendRpc<EarlyPaymentDto>(
      this.finance,
      { cmd: EARLY_PAYMENT_RPC.CREATE },
      {
        wholesalerId: String(wholesaler.id),
        userId: user.sub,
        amount: dto.amount,
      },
    );
    await this.audit(user, 'early-payment.request', result, ip);
    return result;
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'So‘rovni bekor qilish (moliya tasdiqlaguncha)',
    description: 'Band summa bo‘shaydi. Takror — o‘sha natija.',
  })
  @ApiOkResponse({ type: EarlyPaymentDto })
  @ApiNotFoundResponse({
    description: 'So‘rov topilmadi (boshqa optovikniki ham)',
  })
  @ApiConflictResponse({
    description: 'INVALID_STATE: tasdiqlangan yoki yopilgan',
  })
  async cancel(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() user: JwtUser,
    @Ip() ip?: string,
  ): Promise<EarlyPaymentDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    const result = await sendRpc<EarlyPaymentDto>(
      this.finance,
      { cmd: EARLY_PAYMENT_RPC.CANCEL },
      { id, wholesalerId: String(wholesaler.id), userId: user.sub },
    );
    await this.audit(user, 'early-payment.cancel', result, ip);
    return result;
  }

  private audit(
    user: JwtUser,
    action: string,
    p: EarlyPaymentDto,
    ip: string | undefined,
  ): Promise<boolean> {
    return writeAudit(this.identity, {
      actorId: user.sub,
      action,
      entityType: 'EarlyPayment',
      entityId: p.id,
      meta: {
        number: p.number,
        wholesalerId: p.wholesalerId,
        amount: p.amount,
        feePercent: p.feePercent,
        feeAmount: p.feeAmount,
        after: p.status,
      },
      ip,
    });
  }
}
