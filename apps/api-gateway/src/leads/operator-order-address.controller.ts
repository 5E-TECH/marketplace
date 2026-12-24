import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Param,
  Post,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AddressProblemDto,
  AddressProblemResultDto,
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  OrderViewer,
  PROBLEM_ORDERS_RPC,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from './lead-id.pipe';
import { auditOrderAction } from './order-audit';

/**
 * BE-96 [taklif]: «Manzil noto‘g‘ri» belgisi — muammoli buyurtmalar ro‘yxatiga (nazoratchiga) tushadi. Operator — faqat
 * o‘zi tasdiqlagan buyurtmaga (boshqasi 404); nazoratchi, admin va superadmin — har qandayiga. Faqat yetkazilmagan
 * buyurtma, aks holda 409.
 */
@ApiTags('operator')
@ApiBearerAuth()
@Roles(Role.OPERATOR_LEAD, Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN)
@Controller('operator/orders')
export class OperatorOrderAddressController {
  constructor(
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Post(':id/address-problem')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '«Manzil noto‘g‘ri» belgisi (izoh bilan) — nazoratchi ro‘yxatiga',
  })
  @ApiOkResponse({ type: AddressProblemResultDto })
  @ApiBadRequestResponse({ description: 'Izoh yo‘q' })
  @ApiNotFoundResponse({
    description: 'Buyurtma topilmadi yoki boshqa operatorniki',
  })
  @ApiConflictResponse({
    description:
      'errorCode INVALID_STATE — buyurtma yetkazilgan, rad etilgan yoki yopilgan',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async flag(
    @Param('id', ParseLeadIdPipe) orderId: string,
    @Body() dto: AddressProblemDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<AddressProblemResultDto> {
    const viewer: OrderViewer = {
      kind:
        user.role === Role.SUPERVISOR
          ? 'SUPERVISOR'
          : user.role === Role.ADMIN || user.role === Role.SUPERADMIN
            ? 'ADMIN'
            : 'OPERATOR',
      userId: String(user.sub),
    };
    const result = await sendRpc<AddressProblemResultDto>(
      this.checkout,
      { cmd: PROBLEM_ORDERS_RPC.FLAG_ADDRESS },
      {
        orderId,
        note: dto.note,
        actor: { id: user.sub, role: user.role },
        viewer,
      },
    );
    auditOrderAction(this.identity, user, 'order.address-problem', orderId, {
      note: dto.note,
      ip: ip || null,
    });
    return result;
  }
}
