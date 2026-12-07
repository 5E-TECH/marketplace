import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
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
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  CurrentUser,
  INBOUND_DISPUTE_FILES_MAX,
  INBOUND_DISPUTE_MESSAGES,
  INBOUND_DISPUTE_RPC,
  INBOUND_DISPUTE_TEXT_MAX,
  INBOUND_DISPUTE_WINDOW_DAYS,
  InboundDisputeFileRecord,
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
  ShipmentDisputeDto,
  SignedLinkDto,
  tashkentDate,
  WHOLESALER_CABINET_RPC,
  WholesalerShipmentCancelDto,
  WholesalerShipmentDeclareDto,
  WholesalerShipmentDisputeCreateDto,
  WholesalerShipmentUpdateDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { LabelDocument, labelPdf } from '../orders/label-pdf';
import {
  checkDisputeUploads,
  discardDisputeFiles,
  disputeRpcDeadline,
  DisputeUploadInterceptor,
  isRejected,
  storeDisputeFiles,
} from './dispute-uploads';
import { ownWholesaler } from './own-wholesaler';
import { SignedLinkService } from './signed-link';
import { cabinetDispute, cabinetShipments } from './wholesaler-views';
import { WHOLESALER_SHIPMENT_DISPUTE_EXAMPLE } from './wholesaler.examples';

/** Postavkaga yaroqli mahsulot holati: tasdiqlangan yoki qoldig‘i tugagan sotuvdagi (BE-25, FE-23 §6.4). */
const SHIPPABLE: ReadonlySet<ProductStatus> = new Set([
  ProductStatus.ACTIVE,
  ProductStatus.OUT_OF_STOCK,
]);

/** E’tiroz — optovikning o‘z da’vosi: superadmin «nomidan kirish» rejimida yuborilmaydi (o‘qish va havola — mumkin). */
export const DISPUTE_IMPERSONATION_MESSAGE =
  'Impersonation rejimida e’tiroz yuborilmaydi';

/**
 * BE-30 (OMB-1, OPT-4): optovik postavka arizasini o‘zi yuboradi (omborda DECLARED — TC5), holatini va qabul aktini
 * panelda ko‘radi (TC3). Faqat tasdiqlangan optovik va admin tasdiqlagan o‘z mahsulotlari; boshqa optovik
 * postavkasi — 404 (borligi oshkor qilinmaydi). Qabulda farq yoki brak bo‘lsa optovik kabinetiga xabar boradi (BE-47).
 *
 * BE-25 (FE-23 §6): «Jo‘natdim», qabulgacha bekor qilish va jo‘natilmagan arizani tahrirlash; kelish sanasi bugundan
 * (Toshkent) oldin bo‘lmaydi; qoldig‘i tugagan mahsulotga ham postavka. Ro‘yxat va kartada (§6.6) `declaredByRole`,
 * xodimning qisqa ismi (`receivedByName`, `inTransitByName`) va `actAt`.
 *
 * BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz (matn va 0…5 fayl) — kartada `dispute` (javob muallifi faqat qisqa
 * ism) va `disputeUntil`; ikkala tomon fayllari — 10 daqiqalik imzolangan havola bilan.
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
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
    private readonly links: SignedLinkService,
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

  @Post(':id/disputes')
  // bir IP (mobil operator NAT i) ortida bir necha optovik bo‘lishi mumkin; har so‘rov 50 MB gacha [taklif]
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Qabul aktiga e’tiroz (FE-23 §6.5)',
    description:
      `Faqat \`RECEIVED\` yoki \`DISCREPANCY\` (akt bor), bitta aktga bitta e’tiroz, akt tuzilganidan ` +
      `${INBOUND_DISPUTE_WINDOW_DAYS} kun ichida (kartada \`disputeUntil\`) [taklif]. Optovik holati tekshirilmaydi ` +
      '(to‘xtatilgan ham yuboradi). Tekshiruv tartibi: postavka (boshqa optovikniki ham — 404) → akt (409) → takror ' +
      `(409) → muddat (409) → matn (1…${INBOUND_DISPUTE_TEXT_MAX}, bo‘shliqlar qirqiladi — 400 \`details[text]\`) → ` +
      'fayllar: yuklangan tartibda, tur fayl tarkibidan (nom va MIME emas) — bo‘sh `FILE_REQUIRED`, 10 MB dan katta ' +
      '`FILE_TOO_LARGE`, boshqa tur `FILE_TYPE_INVALID` (hammasi 400, nom `message` da). Fayllar yopiq saqlanadi. ' +
      'Superadmin «nomidan kirish» — 403. Javobni admin beradi — kartada `dispute.answer`. Audit ' +
      '`inventory.inbound.dispute`. Bir daqiqada 10 tadan ortiq — 429.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: {
          type: 'string',
          minLength: 1,
          maxLength: INBOUND_DISPUTE_TEXT_MAX,
          example:
            'Qopqoqlar sanalmagan: 2 quti ichida 12 tadan emas, 10 tadan.',
        },
        files: {
          type: 'array',
          maxItems: INBOUND_DISPUTE_FILES_MAX,
          description:
            'Har faylni `files` nomi bilan qo‘shing (`files[]` emas): JPG, PNG yoki PDF, har biri 10 MB gacha',
          items: { type: 'string', format: 'binary' },
        },
      },
    },
  })
  @ApiCreatedResponse({
    type: ShipmentDisputeDto,
    example: WHOLESALER_SHIPMENT_DISPUTE_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      'Matn bo‘sh yoki uzun (`details[text]`); 5 tadan ko‘p fayl yoki `files` dan boshqa maydon (`details[files]`); ' +
      'fayl bo‘sh (`FILE_REQUIRED`), 10 MB dan katta (`FILE_TOO_LARGE`), JPG/PNG/PDF emas (`FILE_TYPE_INVALID`); ' +
      'ortiqcha maydon (`property X should not exist`); noto‘g‘ri ID',
  })
  @ApiForbiddenResponse({
    description: 'Optovik yozuvi yo‘q; superadmin «nomidan kirish» rejimi',
  })
  @ApiNotFoundResponse({
    description: 'Postavka yo‘q yoki boshqa optovikniki',
  })
  @ApiConflictResponse({
    description:
      'Akt yo‘q (qabul qilinmagan yoki bekor), e’tiroz allaqachon yuborilgan yoki muddati o‘tgan',
  })
  @UseInterceptors(DisputeUploadInterceptor)
  async dispute(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: WholesalerShipmentDisputeCreateDto,
    @UploadedFiles() uploads: Express.Multer.File[] | undefined,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<ShipmentDisputeDto> {
    if (user.impersonatedBy)
      throw new ForbiddenException(DISPUTE_IMPERSONATION_MESSAGE);
    // [taklif] holat tekshirilmaydi: akt omborda turgan tovarga, to‘xtatilgan optovik ham e’tiroz bildiradi
    const wholesaler = await ownWholesaler(this.catalog, user);
    const text = dto?.text;
    // fayllar saqlanishidan oldin: postavka, akt, takror, muddat, matn — xatoda file-service ga hech narsa yozilmaydi
    await sendRpc(
      this.inventory,
      { cmd: INBOUND_DISPUTE_RPC.CHECK },
      { shipmentId: id, wholesalerId: wholesaler.id, text },
    );
    const stored = await storeDisputeFiles(
      this.files,
      id,
      checkDisputeUploads(uploads),
    );
    let dispute: ShipmentDisputeDto;
    try {
      dispute = await sendRpc<ShipmentDisputeDto>(
        this.inventory,
        { cmd: INBOUND_DISPUTE_RPC.CREATE },
        {
          shipmentId: id,
          wholesalerId: wholesaler.id,
          actorId: user.sub,
          text,
          files: stored,
          deadline: disputeRpcDeadline(),
        },
      );
    } catch (error) {
      if (isRejected(error)) await discardDisputeFiles(this.files, stored);
      // javob kelmadi (500, 504) — e’tiroz yozilgan bo‘lishi mumkin: fayllar qoladi, holat auditda
      else
        this.audit(user, 'inventory.inbound.dispute', id, {
          wholesalerId: wholesaler.id,
          files: stored.length,
          unknown: true,
          ip: ip ?? null,
        });
      throw error;
    }
    this.audit(user, 'inventory.inbound.dispute', id, {
      wholesalerId: wholesaler.id,
      disputeId: dispute.id,
      number: dispute.number,
      files: stored.length,
      ip: ip ?? null,
    });
    // yangi e’tirozda javob yo‘q — ism so‘ralmaydi
    return cabinetDispute(dispute, new Map())!;
  }

  @Post(':id/dispute/files/:fileId/link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'E’tiroz faylini ochish — 10 daqiqalik imzolangan havola (FE-23 §6.5)',
    description:
      'O‘z postavkasidagi e’tirozning fayli — o‘zi yuborgani ham, admin javobiniki ham (`dispute.attachments[].id`, ' +
      '`dispute.answer.attachments[].id`). Boshqa optovikning postavkasi, boshqa postavkaning fayli yoki yo‘q fayl — ' +
      '404 «Fayl topilmadi». Optovik holati tekshirilmaydi; superadmin «nomidan kirish» rejimida ham ochiladi (o‘qish). ' +
      'Havola `GET /signed-files/{token}` — kirishsiz, keshlanmaydi.',
  })
  @ApiOkResponse({ type: SignedLinkDto })
  @ApiBadRequestResponse({ description: 'Noto‘g‘ri ID' })
  @ApiForbiddenResponse({ description: 'Optovik yozuvi yo‘q' })
  @ApiNotFoundResponse({
    description: 'Fayl topilmadi (boshqa postavka yoki optovikniki ham)',
  })
  async disputeFileLink(
    @Param('id', ParseLeadIdPipe) id: string,
    @Param('fileId', ParseLeadIdPipe) fileId: string,
    @CurrentUser() user: JwtUser,
  ): Promise<SignedLinkDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    // ombor fayl → e’tiroz → postavka va optovikni bitta so‘rovda tekshiradi: begona — 404 (borligi oshkor qilinmaydi)
    const file = await sendRpc<InboundDisputeFileRecord>(
      this.inventory,
      { cmd: INBOUND_DISPUTE_RPC.FILE_GET },
      { fileId, shipmentId: id, wholesalerId: wholesaler.id },
    );
    if (
      String(file.shipmentId) !== id ||
      String(file.wholesalerId) !== wholesaler.id
    )
      throw new NotFoundException(INBOUND_DISPUTE_MESSAGES.FILE_NOT_FOUND);
    return this.links.sign({ t: 'dispute-file', id: String(file.id) });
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
  @ApiOperation({
    summary: 'Postavka kartasi',
    description:
      'BE-25 13-tur (§6.5): `dispute` — qabul aktiga e’tiroz (yo‘q — null): `createdBy`, `createdByName` — null, javob ' +
      'muallifi `{id: null, name: «Nodira K.», role}` (identity javob bermasa `name` ham null). `disputeUntil` — ' +
      'e’tiroz muddati (akt yo‘q — null).',
  })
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
