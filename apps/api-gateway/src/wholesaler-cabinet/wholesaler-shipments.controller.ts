import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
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
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  CurrentUser,
  INBOUND_RPC,
  InboundShipmentDto,
  InboundShipmentPageDto,
  InboundShipmentQueryDto,
  JwtUser,
  ProductStatus,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  tashkentDate,
  WHOLESALER_CABINET_RPC,
  WholesalerShipmentCancelDto,
  WholesalerShipmentDeclareDto,
  WholesalerShipmentUpdateDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { LabelDocument, labelPdf } from '../orders/label-pdf';
import { ownWholesaler } from './own-wholesaler';
import { cabinetShipments } from './wholesaler-views';

/** Postavkaga yaroqli mahsulot holati: tasdiqlangan yoki qoldig‘i tugagan sotuvdagi (BE-25, FE-23 §6.4). */
const SHIPPABLE: ReadonlySet<ProductStatus> = new Set([
  ProductStatus.ACTIVE,
  ProductStatus.OUT_OF_STOCK,
]);

/**
 * BE-30 (OMB-1, OPT-4): optovik postavka arizasini o‘zi yuboradi (omborda DECLARED — TC5), holatini va qabul aktini
 * panelda ko‘radi (TC3). Faqat tasdiqlangan optovik va admin tasdiqlagan o‘z mahsulotlari; boshqa optovik
 * postavkasi — 404 (borligi oshkor qilinmaydi). Qabulda farq yoki brak bo‘lsa optovik kabinetiga xabar boradi (BE-47).
 *
 * BE-25 (FE-23 §6): «Jo‘natdim», qabulgacha bekor qilish va jo‘natilmagan arizani tahrirlash; kelish sanasi bugundan
 * (Toshkent) oldin bo‘lmaydi; qoldig‘i tugagan mahsulotga ham postavka. Ro‘yxat va kartada (§6.6) `declaredByRole`,
 * xodimning qisqa ismi (`receivedByName`, `inTransitByName`) va `actAt`.
 */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/shipments')
export class WholesalerShipmentsController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Postavka arizasi: tovar, miqdor, kelish sanasi (OMB-1)',
  })
  @ApiCreatedResponse({ type: InboundShipmentDto })
  @ApiForbiddenResponse({
    description: 'Optovik tasdiqlanmagan yoki boshqa optovik mahsuloti',
  })
  async declare(
    @Body() dto: WholesalerShipmentDeclareDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<InboundShipmentDto> {
    const wholesaler = await ownWholesaler(this.catalog, user, {
      active: true,
    });
    await this.checkDeclaration(dto, user);
    const shipment = await sendRpc<InboundShipmentDto>(
      this.inventory,
      { cmd: INBOUND_RPC.DECLARE },
      { ...dto, wholesalerId: wholesaler.id, actorId: user.sub },
    );
    this.audit(user, 'inventory.inbound.declare', shipment.id, {
      wholesalerId: wholesaler.id,
      ip: ip ?? null,
    });
    return shipment;
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Jo‘natilmagan arizani tahrirlash (FE-23 §6.3)',
    description:
      'Faqat `DECLARED`: kelish sanasi, izoh va qatorlar (to‘liq ro‘yxat o‘rniga qo‘yiladi); qoidalar e’lon bilan bir xil. Boshqa holat — 409.',
  })
  @ApiOkResponse({ type: InboundShipmentDto })
  @ApiBadRequestResponse({
    description:
      'Kelish sanasi o‘tgan, mahsulot tasdiqlanmagan yoki qatorlar noto‘g‘ri',
  })
  @ApiConflictResponse({ description: 'Ariza jo‘natilgan yoki yopilgan' })
  async update(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: WholesalerShipmentUpdateDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<InboundShipmentDto> {
    const wholesaler = await ownWholesaler(this.catalog, user, {
      active: true,
    });
    await this.checkDeclaration(dto, user);
    const shipment = await sendRpc<InboundShipmentDto>(
      this.inventory,
      { cmd: INBOUND_RPC.UPDATE },
      { ...dto, id, wholesalerId: wholesaler.id },
    );
    this.audit(user, 'inventory.inbound.update', id, {
      wholesalerId: wholesaler.id,
      ip: ip ?? null,
    });
    return shipment;
  }

  @Post(':id/in-transit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '«Jo‘natdim» — postavka «Yo‘lda» (FE-23 §6.1)',
    description:
      '`DECLARED` → `IN_TRANSIT` (kim va qachon yoziladi); takror bosish xavfsiz. Boshqa holat — 409.',
  })
  @ApiOkResponse({ type: InboundShipmentDto })
  @ApiConflictResponse({ description: 'Postavka qabul qilingan yoki bekor' })
  async inTransit(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<InboundShipmentDto> {
    const wholesaler = await ownWholesaler(this.catalog, user, {
      active: true,
    });
    const shipment = await sendRpc<InboundShipmentDto>(
      this.inventory,
      { cmd: INBOUND_RPC.IN_TRANSIT },
      {
        id,
        wholesalerId: wholesaler.id,
        actorId: user.sub,
        actorRole: user.role,
      },
    );
    this.audit(user, 'inventory.inbound.in-transit', id, {
      wholesalerId: wholesaler.id,
      ip: ip ?? null,
    });
    return shipment;
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Qabulgacha bekor qilish (FE-23 §6.2)',
    description:
      '`DECLARED` yoki `IN_TRANSIT` → `CANCELLED`, sabab majburiy; takror — o‘sha natija. Qabul qilingan — 409.',
  })
  @ApiOkResponse({ type: InboundShipmentDto })
  @ApiBadRequestResponse({ description: 'Sabab yo‘q' })
  @ApiConflictResponse({ description: 'Postavka qabul qilingan' })
  async cancel(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: WholesalerShipmentCancelDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<InboundShipmentDto> {
    const wholesaler = await ownWholesaler(this.catalog, user, {
      active: true,
    });
    const shipment = await sendRpc<InboundShipmentDto>(
      this.inventory,
      { cmd: INBOUND_RPC.CANCEL },
      {
        id,
        wholesalerId: wholesaler.id,
        reason: dto.reason,
        actorId: user.sub,
      },
    );
    this.audit(user, 'inventory.inbound.cancel', id, {
      wholesalerId: wholesaler.id,
      reason: dto.reason,
      ip: ip ?? null,
    });
    return shipment;
  }

  @Get()
  @ApiOperation({
    summary: 'O‘z postavkalarim va holati',
    description:
      '`declaredByRole` — kim kiritgan (`WHOLESALER` — o‘zingiz); xodim qabul qilgan yoki «Yo‘lda» belgilagan bo‘lsa — qisqa ism (`receivedByName`, `inTransitByName`); `actAt` — akt vaqti.',
  })
  @ApiOkResponse({ type: InboundShipmentPageDto })
  async list(
    @Query() query: InboundShipmentQueryDto,
    @CurrentUser() user: JwtUser,
  ): Promise<InboundShipmentPageDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    const page = await sendRpc<InboundShipmentPageDto>(
      this.inventory,
      { cmd: INBOUND_RPC.LIST },
      { ...query, wholesalerId: wholesaler.id },
    );
    return {
      ...page,
      items: await cabinetShipments(this.identity, user.sub, page.items),
    };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Postavka kartasi' })
  @ApiOkResponse({ type: InboundShipmentDto })
  @ApiNotFoundResponse({
    description: 'Postavka yo‘q yoki boshqa optovikniki',
  })
  async get(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() user: JwtUser,
  ): Promise<InboundShipmentDto> {
    const [shipment] = await cabinetShipments(this.identity, user.sub, [
      await this.own(id, user),
    ]);
    return shipment;
  }

  @Get(':id/act.pdf')
  @ApiOperation({
    summary: 'Qabul akti PDF (farq va brak bilan) — qabul qilingandan keyin',
  })
  @ApiProduces('application/pdf')
  @ApiNotFoundResponse({
    description: 'Postavka yo‘q yoki boshqa optovikniki',
  })
  @ApiConflictResponse({ description: 'Postavka hali qabul qilinmagan' })
  async act(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() user: JwtUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const shipment = await this.own(id, user);
    const file = await sendRpc<LabelDocument>(
      this.inventory,
      { cmd: INBOUND_RPC.ACT_PDF },
      { id, wholesalerId: String(shipment.wholesalerId) },
    );
    return labelPdf(res, file);
  }

  /**
   * E’lon va tahrir qoidalari: kelish sanasi bugundan (Toshkent) oldin emas; faqat admin tasdiqlagan (yoki qoldig‘i
   * tugagan sotuvdagi) o‘z mahsuloti — boshqa optovikniki 403, tasdiqlanmagan tovar omborga yuborilmaydi.
   */
  private async checkDeclaration(
    dto: WholesalerShipmentDeclareDto,
    user: JwtUser,
  ): Promise<void> {
    if (dto.expectedAt < tashkentDate(new Date()))
      throw new BadRequestException({
        message: 'Kelish sanasi bugundan oldin bo‘lmaydi',
        details: [
          {
            field: 'expectedAt',
            error: 'Kelish sanasi bugundan oldin bo‘lmaydi',
          },
        ],
      });
    for (const productId of new Set(dto.items.map((item) => item.productId))) {
      const product = await sendRpc<{ status: ProductStatus; name: string }>(
        this.catalog,
        { cmd: WHOLESALER_CABINET_RPC.PRODUCT_GET },
        { ownerUserId: user.sub, productId },
      );
      if (!SHIPPABLE.has(product.status))
        throw new BadRequestException(
          `«${product.name}» hali tasdiqlanmagan (${product.status}) — postavka faqat tasdiqlangan mahsulotga`,
        );
    }
  }

  private audit(
    user: JwtUser,
    action: string,
    entityId: string,
    meta: Record<string, unknown>,
  ): void {
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: user.sub,
        action,
        entityType: 'InboundShipment',
        entityId,
        meta,
      },
    ).catch(() => undefined);
  }

  /**
   * O‘z postavkasi: boshqa optovikniki — 404, yo‘q postavka bilan bir xil javob (amallar ham 404; FE-23 kartasi 403 va
   * 404 ni bir xil ko‘rsatadi). Ombor `wholesalerId` bo‘yicha tekshiradi; bu yerdagisi — ikkinchi qavat.
   */
  private async own(id: string, user: JwtUser): Promise<InboundShipmentDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    const shipment = await sendRpc<InboundShipmentDto>(
      this.inventory,
      { cmd: INBOUND_RPC.GET },
      { id, wholesalerId: wholesaler.id },
    );
    if (String(shipment.wholesalerId) !== wholesaler.id)
      throw new NotFoundException('Postavka topilmadi');
    return shipment;
  }
}
