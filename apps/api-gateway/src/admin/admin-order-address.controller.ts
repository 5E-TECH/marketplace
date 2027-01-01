import { Body, Controller, Inject, Ip, Param, Patch } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  ORDER_ADDRESS_RPC,
  OrderAddressUpdateDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UpdateOrderAddressDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import {
  OrderDetailRpc,
  orderViewer,
  withLeadContext,
  withPriceApproval,
  withSmsJournal,
} from '../orders/order-view';

/** Elchi yangilashi (8 s) va navbat — standart RPC kutishidan uzunroq [taklif]. */
const ADDRESS_RPC_TIMEOUT_MS = 15_000;

/**
 * BE-143 (FE-74 §2, FE-26): buyurtma manzilini Elchi’ga topshirilgunga qadar tuzatish. Nazoratchi va admin,
 * sabab majburiy, audit `order.address.update` (eski va yangi manzil, sabab).
 */
@ApiTags('admin-orders')
@ApiExtraModels(OrderAddressUpdateDto)
@Controller()
export class AdminOrderAddressController {
  constructor(
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  @Patch('admin/orders/:id/address')
  @Roles(Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Buyurtma manzilini tuzatish (Elchi’ga topshirilgunga qadar)',
    description:
      'Viloyat, tuman va ko‘cha; sabab majburiy. Holat: tasdiqlangan, yig‘ilayotgan yoki qadoqlangan. ' +
      'Posilka Elchi’ga yuborilmagan — navbatdagi so‘rov yangilanadi; Elchi’da yaratilgan — Elchi’da ham yangilanadi ' +
      '(Elchi rad etsa bizda ham o‘zgarmaydi); rad etilgan — yangi manzil bilan qayta yuboriladi. ' +
      'Ochiq «Manzil noto‘g‘ri» belgisi «Hal qilindi» bilan yopiladi.',
  })
  @ApiOkResponse({
    description:
      'Buyurtma kartasi (`GET admin/orders/{id}` bilan bir xil) va `addressUpdate` — nima qilingani.',
    schema: {
      type: 'object',
      properties: {
        addressUpdate: { $ref: getSchemaPath(OrderAddressUpdateDto) },
      },
      additionalProperties: true,
    },
  })
  @ApiBadRequestResponse({
    description: 'Maydon xatosi yoki viloyat/tuman Elchi ro‘yxatida yo‘q',
  })
  @ApiNotFoundResponse({ description: 'Buyurtma topilmadi' })
  @ApiConflictResponse({
    description:
      'INVALID_STATE — topshirilgan; yetkazish turini o‘zgartirish; posilka hozir yuborilmoqda yoki bekor qilingan; ' +
      'Elchi o‘zgartirishni rad etdi (`details[0].code`)',
  })
  @ApiServiceUnavailableResponse({
    description: 'Elchi yoki navbat javob bermadi — manzil o‘zgarmadi',
  })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async update(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UpdateOrderAddressDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc<OrderAddressUpdateDto>(
      this.checkout,
      { cmd: ORDER_ADDRESS_RPC.UPDATE },
      {
        orderId: id,
        regionSoato: dto.regionSoato,
        districtSoato: dto.districtSoato,
        addressLine: dto.addressLine,
        whereDeliver: dto.whereDeliver ?? null,
        reason: dto.reason,
        actor: { id: user.sub, role: user.role },
      },
      ADDRESS_RPC_TIMEOUT_MS,
    );
    if (result.changed) this.audit(user.sub, id, ip, dto.reason, result);
    const order = await sendRpc<OrderDetailRpc>(
      this.checkout,
      { cmd: 'checkout.admin.order-get' },
      { orderId: id, viewer: orderViewer(user) },
    );
    const [withLead, approval] = await Promise.all([
      withLeadContext(this.lead, order, user),
      withPriceApproval(this.catalog, order),
    ]);
    const detail = await withSmsJournal(this.notifications, id, {
      ...withLead,
      pricing: approval.pricing,
    });
    return { ...detail, addressUpdate: result };
  }

  private audit(
    actorId: string,
    orderId: string,
    ip: string,
    reason: string,
    result: OrderAddressUpdateDto,
  ) {
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId,
        action: 'order.address.update',
        entityType: 'SalesOrder',
        entityId: orderId,
        meta: {
          reason,
          before: result.previous,
          after: result.current,
          parcels: result.parcels,
          ip: ip || null,
        },
      },
    ).catch(() => undefined);
  }
}
