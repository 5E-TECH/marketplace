import {
  Body,
  Controller,
  Get,
  HttpCode,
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
  AuthErrorResponseDto,
  BASE_PRICE_RPC,
  BasePriceApproveDto,
  BasePriceQueueDto,
  BasePriceRejectDto,
  BasePriceRequestViewDto,
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { PRICE_DECISION_EXAMPLE } from './admin-pricing.examples';
import { writeAudit } from './audit-write';

/**
 * BE-100 (TZ 6.9 OPT-6, 6.13 NRX-6): «Moderatsiya → Bazaviy narx» — optovikning bazaviy narx so‘rovlari. Tasdiq —
 * yangi narx qarori (`POST /admin/products/:id/price-decision` qoidalari: qizil — 400, to‘q sariq — sabab majburiy va
 * superadminga xabar) yangi bazaviy narx bilan; rad — sabab bilan. Narx tasdig‘i kabi ADMIN va SUPERADMIN (TZ 3:
 * «Mahsulot, narx va kreativni tasdiqlash»). Har qaror audit jurnalida (`Product`, mahsulot auditida ko‘rinadi).
 */
@ApiTags('admin-products')
@ApiBearerAuth()
@Controller('admin/moderation/base-prices')
export class AdminBasePricesController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Bazaviy narx navbati: ko‘rib chiqilmagan so‘rovlar',
    description:
      'Eskisi oldin, sahifalashsiz; soni — `GET /admin/moderation/summary` `basePricesPending`. `pricing` — yangi bazaviy ' +
      'narx bilan: tavsiya, chegaralar va sukut tasdiq narxi (`price`: joriy tasdiqlangan, bo‘lmasa yangi tavsiya) ' +
      'rangi; hisoblab bo‘lmasa — null.',
  })
  @ApiOkResponse({ type: BasePriceQueueDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  queue(): Promise<BasePriceQueueDto> {
    return sendRpc(this.catalog, { cmd: BASE_PRICE_RPC.QUEUE }, {});
  }

  @Post(':requestId/approve')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Tasdiqlash: yangi bazaviy narx va yangi narx qarori (NRX-6); `preview: true` — faqat hisob',
    description:
      '`price` berilmasa — joriy tasdiqlangan mijoz narxi saqlanadi (bo‘lmasa — yangi tavsiya) [taklif]. Qizil — 400 ' +
      '(`details[price]` da eng kam narx); to‘q sariq — `reason` majburiy, superadminga xabar. Bazaviy va mijoz narxi ' +
      'bitta tranzaksiyada almashadi — yangi buyurtmalarga; yaratilgan buyurtmalar o‘z narx nusxasini saqlaydi (NRX-10). ' +
      'Javob: `request`, `decision` va qarordan KEYINGI narx hisobi (`GET /admin/products/{id}/pricing` shaklida); ' +
      '`preview: true` da hech narsa yozilmaydi, `decision: null`, hisob — yangi bazaviy narx va shu `price` bilan ' +
      '(qizil ham ko‘rinadi).',
  })
  @ApiOkResponse({
    schema: {
      example: {
        request: {
          id: '12',
          productId: '42',
          status: 'APPROVED',
          currentBasePrice: 140000,
          newBasePrice: 150000,
          reason: 'Yetkazib beruvchi narxi 7% oshdi',
          requestedAt: '2026-12-25T09:00:00.000Z',
          decidedAt: '2026-12-25T11:30:00.000Z',
          decisionNote: null,
        },
        ...PRICE_DECISION_EXAMPLE,
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Qizil narx; to‘q sariq sababsiz; sotuvchi haqi yo‘q; qiymat noto‘g‘ri',
  })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description:
      'So‘rov allaqachon ko‘rib chiqilgan; mahsulot o‘chirilgan; bazaviy narx so‘rovdan keyin o‘zgargan',
  })
  async approve(
    @Param('requestId', ParseLeadIdPipe) requestId: string,
    @Body() dto: BasePriceApproveDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc<{
      request: BasePriceRequestViewDto;
      decision: { id: string; status: string; price: number } | null;
    }>(
      this.catalog,
      { cmd: BASE_PRICE_RPC.APPROVE },
      { requestId, actorId: admin.sub, dto },
    );
    if (result.decision)
      await writeAudit(this.identity, {
        actorId: admin.sub,
        action: 'price.base-change.approve',
        entityType: 'Product',
        entityId: result.request.productId,
        ip,
        meta: {
          requestId: result.request.id,
          basePrice: {
            before: result.request.currentBasePrice,
            after: result.request.newBasePrice,
          },
          price: result.decision.price,
          status: result.decision.status,
          decisionId: result.decision.id,
          reason: dto.reason ?? null,
        },
      });
    return result;
  }

  @Post(':requestId/reject')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Rad etish — sabab majburiy (optovik kabinetida ko‘rinadi)',
    description:
      'Bazaviy va mijoz narxi o‘zgarmaydi; optovikka kabinet xabari.',
  })
  @ApiOkResponse({ type: BasePriceRequestViewDto })
  @ApiBadRequestResponse({ description: 'Sabab yo‘q yoki 3 belgidan qisqa' })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({ description: 'So‘rov allaqachon ko‘rib chiqilgan' })
  async reject(
    @Param('requestId', ParseLeadIdPipe) requestId: string,
    @Body() dto: BasePriceRejectDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<BasePriceRequestViewDto> {
    const result = await sendRpc<BasePriceRequestViewDto>(
      this.catalog,
      { cmd: BASE_PRICE_RPC.REJECT },
      { requestId, actorId: admin.sub, dto },
    );
    await writeAudit(this.identity, {
      actorId: admin.sub,
      action: 'price.base-change.reject',
      entityType: 'Product',
      entityId: result.productId,
      ip,
      meta: {
        requestId: result.id,
        basePrice: {
          current: result.currentBasePrice,
          requested: result.newBasePrice,
        },
        reason: dto.reason,
      },
    });
    return result;
  }
}
