import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { Response } from 'express';
import { randomUUID } from 'crypto';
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
  ApiProduces,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AdminLotReturnRequestPageDto,
  AdminLotReturnRequestQueryDto,
  AdminShipmentDisputeAnswerCreateDto,
  AdminShipmentDisputeDto,
  AdminShipmentDisputePageDto,
  AdminShipmentDisputeQueryDto,
  AdminStockAdjustDto,
  AdminStockInboundDto,
  AdminStockMovementsPageDto,
  AdminStockMovementsQueryDto,
  AdminStockPageDto,
  AdminStockQueryDto,
  AdminStaleLotPageDto,
  AdminStaleLotsQueryDto,
  AuthErrorResponseDto,
  CurrentUser,
  DeclareInboundDto,
  INBOUND_DISPUTE_ANSWER_MAX,
  INBOUND_DISPUTE_FILES_MAX,
  INBOUND_DISPUTE_MESSAGES,
  INBOUND_DISPUTE_RPC,
  InboundDisputeFileRecord,
  INBOUND_RPC,
  InboundShipmentDto,
  InboundShipmentPageDto,
  InboundShipmentQueryDto,
  LotsQueryDto,
  ReceiveInboundDto,
  StockLotDto,
  JwtUser,
  LOT_RETURN_REQUEST_RPC,
  Role,
  Roles,
  RmqClient,
  sendRpc,
  SignedLinkDto,
  STALE_LOT_DAYS,
  STALE_LOTS_RPC,
  StaleLotsNotifyResultDto,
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
} from '../wholesaler-cabinet/dispute-uploads';
import { SignedLinkService } from '../wholesaler-cabinet/signed-link';
import {
  withDisputeNames,
  withLotNames,
  withReturnRequestNames,
  withShipmentNames,
  withStaleLotNames,
} from './inbound-names';

/** inventory `stockResult`: amal, HQ qoldiq qatori va undan keyingi qoldiq (takror kalit — o‘sha javob). */
const stockResultExample = (
  operation: 'INBOUND' | 'ADJUST',
  onHand: number,
) => ({
  schema: { example: { operation, stockId: '31', onHand, reserved: 4 } },
});

import {
  ADMIN_SHIPMENT_DISPUTE_ANSWERED_EXAMPLE,
  ADMIN_SHIPMENT_DISPUTES_PAGE_EXAMPLE,
  ADMIN_STOCK_MOVEMENTS_EXAMPLE,
} from './admin-m1.examples';

@ApiTags('admin-inventory')
@ApiBearerAuth()
// TZ 3: qoldiqni ko‘rish — omborchi va admin (BE-05)
@Roles(Role.ADMIN, Role.WAREHOUSE, Role.SUPERADMIN)
@Controller('admin/inventory')
export class AdminInventoryController {
  private readonly logger = new Logger(AdminInventoryController.name);

  constructor(
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
    private readonly links: SignedLinkService,
  ) {}

  private names(shipments: InboundShipmentDto[]) {
    return withShipmentNames(
      { catalog: this.catalog, identity: this.identity },
      shipments,
    );
  }

  /** BE-25 (FE-16): nomlar va «muddat kuzatiladi» belgisi bilan. */
  private async named(
    shipment: InboundShipmentDto,
  ): Promise<InboundShipmentDto> {
    const [result] = await this.names([shipment]);
    return result;
  }

  @Post('inbound')
  @ApiOperation({
    summary: 'HQ omborga kirim (omborchi) — BE-16; to‘liq qabul akti BE-17 da',
  })
  @ApiCreatedResponse(stockResultExample('INBOUND', 120))
  async inbound(
    @Body() dto: AdminStockInboundDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc(
      this.inventory,
      { cmd: 'inventory.hq.inbound' },
      {
        variantId: dto.variantId,
        quantity: dto.quantity,
        reason: dto.reason,
        actorId: user.sub,
        idempotencyKey: dto.idempotencyKey ?? randomUUID(),
      },
    );
    this.audit(user.sub, 'inventory.hq.inbound', dto.variantId, ip, { ...dto });
    return result;
  }

  @Post('adjust')
  @ApiOperation({
    summary:
      'HQ qoldig‘ini tuzatish (inventarizatsiya); band qilingandan kam bo‘lmaydi',
  })
  @ApiCreatedResponse(stockResultExample('ADJUST', 119))
  async adjust(
    @Body() dto: AdminStockAdjustDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc(
      this.inventory,
      { cmd: 'inventory.hq.adjust' },
      {
        variantId: dto.variantId,
        delta: dto.delta,
        reason: dto.reason,
        lotId: dto.lotId,
        goodStock: dto.goodStock,
        actorId: user.sub,
        idempotencyKey: dto.idempotencyKey ?? randomUUID(),
      },
    );
    this.audit(user.sub, 'inventory.hq.adjust', dto.variantId, ip, { ...dto });
    return result;
  }

  private audit(
    actorId: string,
    action: string,
    entityId: string,
    ip: string | undefined,
    meta: Record<string, unknown>,
  ): void {
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId,
        action,
        entityType: 'Stock',
        entityId,
        meta: { ...meta, ip: ip ?? null },
      },
    ).catch(() => undefined);
  }

  /** BE-17 (OMB-1): postavka e’loni optovik nomidan (omborchi, admin, superadmin; optovik kabineti — BE-30). */
  @Post('shipments')
  @ApiOperation({
    summary: 'Postavkani e’lon qilish (optovik nomidan)',
    description:
      'CPA mahsulotlarining yagona varianti; mahsulot shu optovikniki bo‘lishi shart. Holat «E’lon qilindi».',
  })
  @ApiCreatedResponse({ type: InboundShipmentDto })
  @ApiBadRequestResponse({
    description: 'Mahsulot topilmadi yoki boshqa optovikniki',
  })
  async declareShipment(
    @Body() dto: DeclareInboundDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<InboundShipmentDto> {
    const shipment = await sendRpc<InboundShipmentDto>(
      this.inventory,
      { cmd: INBOUND_RPC.DECLARE },
      { ...dto, actorId: user.sub },
    );
    this.audit(user.sub, 'inventory.inbound.declare', shipment.id, ip, {
      wholesalerId: dto.wholesalerId,
      items: dto.items,
    });
    return this.named(shipment);
  }

  @Get('shipments')
  @ApiOperation({
    summary: 'Postavkalar ro‘yxati',
    description:
      'BE-25: bir nechta holat, qidiruv, kelish sanasi, qabul kuni; `counts` — holatlar soni.',
  })
  @ApiOkResponse({ type: InboundShipmentPageDto })
  async shipments(
    @Query() query: InboundShipmentQueryDto,
  ): Promise<InboundShipmentPageDto> {
    const page = await sendRpc<InboundShipmentPageDto>(
      this.inventory,
      { cmd: INBOUND_RPC.LIST },
      query,
    );
    return { ...page, items: await this.names(page.items) };
  }

  @Get('shipments/:id')
  @ApiOperation({
    summary: 'Postavka kartasi',
    description:
      'BE-25 13-tur (FE-23 §6.5): `dispute` — qabul aktiga e’tiroz (yo‘q — null): `createdBy` — yuborgan optovik ' +
      'foydalanuvchisi, `createdByName` va javob muallifi `name` — to‘liq ism (identity javob bermasa null), muallif ' +
      '`id` — xodim ID si. `disputeUntil` — optovik e’tirozi muddati (akt yo‘q — null).',
  })
  @ApiOkResponse({ type: InboundShipmentDto })
  @ApiNotFoundResponse({ description: 'Postavka topilmadi' })
  async shipment(
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<InboundShipmentDto> {
    return this.named(
      await sendRpc<InboundShipmentDto>(
        this.inventory,
        { cmd: INBOUND_RPC.GET },
        { id },
      ),
    );
  }

  @Post('shipments/:id/in-transit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Postavka «Yo‘lda» [taklif — ixtiyoriy]' })
  @ApiOkResponse({ type: InboundShipmentDto })
  @ApiConflictResponse({ description: 'Postavka holati boshqa' })
  async shipmentInTransit(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() user: JwtUser,
  ): Promise<InboundShipmentDto> {
    return this.named(
      await sendRpc<InboundShipmentDto>(
        this.inventory,
        { cmd: INBOUND_RPC.IN_TRANSIT },
        { id, actorId: user.sub, actorRole: user.role },
      ),
    );
  }

  /** OMB-1, OMB-3: qabul — faqat omborchi va superadmin (TZ rollar jadvali). */
  @Post('shipments/:id/receive')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.WAREHOUSE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Postavkani qabul qilish',
    description:
      'Har qator: qabul qilingan va brak soni, partiya, yaroqlilik muddati (BAD, kosmetika, oziq-ovqat), yacheyka. Qoldiqqa yaroqli soni kiradi; muddatga 60 kundan kam qolgan partiya sotilmaydi. Farq yoki brak — «Farq bor» va akt.',
  })
  @ApiOkResponse({ type: InboundShipmentDto })
  async receiveShipment(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: ReceiveInboundDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<InboundShipmentDto> {
    const shipment = await sendRpc<InboundShipmentDto>(
      this.inventory,
      { cmd: INBOUND_RPC.RECEIVE },
      { id, items: dto.items, comment: dto.comment, actorId: user.sub },
    );
    this.audit(user.sub, 'inventory.inbound.receive', id, ip, {
      status: shipment.status,
      items: dto.items,
    });
    return this.named(shipment);
  }

  @Get('shipments/:id/act.pdf')
  @ApiProduces('application/pdf')
  @ApiOperation({ summary: 'Qabul (farq va brak) akti PDF — optovikka qo‘lda' })
  @ApiOkResponse({
    description: 'PDF fayl: `qabul-akti_PS-000014.pdf`',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiConflictResponse({ description: 'Postavka hali qabul qilinmagan' })
  async shipmentAct(
    @Param('id', ParseLeadIdPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const document = await sendRpc<LabelDocument>(
      this.inventory,
      { cmd: INBOUND_RPC.ACT_PDF },
      { id },
    );
    return labelPdf(res, document);
  }

  /** OMB-3: partiyalar — muddat va sotuvdan chiqish sanasi (admin «Muddat» ro‘yxati). */
  @Get('lots')
  @ApiOperation({ summary: 'Yaroqlilik partiyalari' })
  @ApiOkResponse({ type: [StockLotDto] })
  async lots(@Query() query: LotsQueryDto): Promise<StockLotDto[]> {
    return withLotNames(
      this.catalog,
      await sendRpc<StockLotDto[]>(
        this.inventory,
        { cmd: INBOUND_RPC.LOTS },
        query,
      ),
    );
  }

  /** BE-25 (FE-23 §9): optovik kabinetidan partiyani qaytarib olish so‘rovlari; qaror — `AdminLotReturnRequestsController` (BE-57). */
  @Get('lot-return-requests')
  @ApiOperation({
    summary: 'Partiyani qaytarib olish so‘rovlari (optovik kabinetidan)',
    description:
      'Yangisi tepada, sahifalab (`page`, `limit` ≤ 100). `status`, `wholesalerId` — ixtiyoriy filtr. BE-57: kun belgilash va rad etish — `POST …/lot-return-requests/{id}/schedule|reject` (admin, superadmin); `SCHEDULED` so‘rov OT-aktga kiradi (`/warehouse/wholesaler-returns`), vakilga topshirilgach — `DONE`. `pickupDate`, `rejectReason`, `decidedAt` (kun belgilangan yoki rad etilgan vaqt), `actId` (`OT-…`, imzo kutayotgan yoki topshirilgan akt; yo‘q — null). `wholesalerName`, `requestedByName` — katalog va identity dan (javob bermasa null).',
  })
  @ApiOkResponse({ type: AdminLotReturnRequestPageDto })
  @ApiBadRequestResponse({
    description: '`status` yoki `wholesalerId` noto‘g‘ri',
  })
  async lotReturnRequests(
    @Query() query: AdminLotReturnRequestQueryDto,
  ): Promise<AdminLotReturnRequestPageDto> {
    const page = await sendRpc<AdminLotReturnRequestPageDto>(
      this.inventory,
      { cmd: LOT_RETURN_REQUEST_RPC.LIST },
      {
        status: query.status ?? null,
        wholesalerId: query.wholesalerId ?? null,
        page: query.page,
        limit: query.limit,
      },
    );
    return {
      ...page,
      items: await withReturnRequestNames(
        { catalog: this.catalog, identity: this.identity },
        page.items,
      ),
    };
  }

  /** BE-98 (OMB-8): 90 kundan beri sotilmagan partiyalar — hamma optovik, filtr va sahifa bilan. */
  @Get('stale-lots')
  @ApiOperation({
    summary: `${STALE_LOT_DAYS} kundan beri sotilmagan tovar (OMB-8)`,
    description:
      `Optovik kabinetidagi \`GET /wholesaler/stock/stale-lots\` bilan bir hisob, hamma optovik: sotuvdagi qoldiqli partiya, sotuvsiz kunlar ≥ ${STALE_LOT_DAYS} (bugun − max(qabul kuni, SKU ning oxirgi sotuvi), Toshkent kuni) [taklif]. ` +
      'Eng uzoq sotilmagani tepada, sahifalab (`page`, `limit` ≤ 100). `wholesalerId`, `productId` — ixtiyoriy filtr. `returnRequest` — optovikning ochiq qaytarib olish so‘rovi (`GET …/lot-return-requests` da), `notifiedAt` — partiya kirgan oxirgi haftalik xabar. `wholesalerName` — katalogdan (javob bermasa null).',
  })
  @ApiOkResponse({ type: AdminStaleLotPageDto })
  @ApiBadRequestResponse({
    description: '`wholesalerId`, `productId`, `page` yoki `limit` noto‘g‘ri',
  })
  async staleLots(
    @Query() query: AdminStaleLotsQueryDto,
  ): Promise<AdminStaleLotPageDto> {
    const page = await sendRpc<AdminStaleLotPageDto>(
      this.inventory,
      { cmd: STALE_LOTS_RPC.ADMIN_LIST },
      {
        wholesalerId: query.wholesalerId ?? null,
        productId: query.productId ?? null,
        page: query.page,
        limit: query.limit,
      },
    );
    return {
      ...page,
      items: await withStaleLotNames(this.catalog, page.items),
    };
  }

  /** BE-98 (OMB-8): haftalik xabarni hozir ishga tushirish — cron (dushanba 09:00) bilan bir xil ish. */
  @Post('stale-lots/notify')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Sotilmagan tovar haftalik xabarini hozir yuborish',
    description:
      'Har dushanba 09:00 (Toshkent) avtomatik ishlaydigan ish [taklif]: har optovikka shu haftaning sotilmayotgan partiyalari ro‘yxati (kabinet xabari `lot_stale_weekly`; ochiq qaytarib olish so‘rovi bor partiya kirmaydi). ' +
      'Optovikka haftasiga bitta xabar: shu hafta xabar olgan optovik qayta olmaydi — takroriy chaqiriq `wholesalers: 0`. Boshqa nusxa (cron) ishlayotgan bo‘lsa — `ran: false`. Admin va superadmin (omborchi — 403). Audit `inventory.stale-lots.notify`.',
  })
  @ApiOkResponse({ type: StaleLotsNotifyResultDto })
  @ApiForbiddenResponse({ description: 'Omborchi va boshqa rollar' })
  async notifyStaleLots(
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<StaleLotsNotifyResultDto> {
    const result = await sendRpc<StaleLotsNotifyResultDto>(
      this.inventory,
      { cmd: STALE_LOTS_RPC.NOTIFY },
      {},
    );
    this.audit(user.sub, 'inventory.stale-lots.notify', result.weekStart, ip, {
      ...result,
    });
    return result;
  }

  /**
   * BE-25 13-tur (FE-23 §6.5): optovik qabul aktiga e’tirozlari — admin, superadmin va omborchi ko‘radi (javob — faqat
   * admin va superadmin). Hozircha frontend oynasi yo‘q (FE-26 dan keyin) [taklif].
   */
  @Get('shipment-disputes')
  @ApiOperation({
    summary: 'Qabul aktiga e’tirozlar (optovik kabinetidan, FE-23 §6.5)',
    description:
      'Filtrsiz — ochiqlari (`OPEN`) tepada, keyin yangisi; `status` berilsa — yangisi tepada. Sahifalab (`page`, ' +
      '`limit` ≤ 100), `wholesalerId` — ixtiyoriy. Har e’tirozda postavka (`shipmentNumber`, holati, akt payti ' +
      '`actAt`, qatorlar yig‘indisi: e’lon, kelgan — brak bilan birga, brak; yaroqli = kelgan − brak), optovik va ' +
      'fayllar (ID — `…/dispute/files/{fileId}/link` uchun). `wholesalerName`, `createdByName`, javob muallifi ismi — ' +
      'katalog va identity dan, to‘liq (javob bermasa null). Omborchi ham ko‘radi.',
  })
  @ApiOkResponse({
    type: AdminShipmentDisputePageDto,
    example: ADMIN_SHIPMENT_DISPUTES_PAGE_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description: '`status`, `wholesalerId`, `page` yoki `limit` noto‘g‘ri',
  })
  async shipmentDisputes(
    @Query() query: AdminShipmentDisputeQueryDto,
  ): Promise<AdminShipmentDisputePageDto> {
    const page = await sendRpc<AdminShipmentDisputePageDto>(
      this.inventory,
      { cmd: INBOUND_DISPUTE_RPC.LIST },
      {
        status: query.status ?? null,
        wholesalerId: query.wholesalerId ?? null,
        page: query.page,
        limit: query.limit,
      },
    );
    return {
      ...page,
      items: await withDisputeNames(
        { catalog: this.catalog, identity: this.identity },
        page.items,
      ),
    };
  }

  /**
   * BE-25 13-tur (FE-23 §6.5): e’tirozga javob — bitta va yakuniy, faqat admin va superadmin [taklif: omborchi o‘z
   * sanog‘ini o‘zi baholamaydi]. Akt o‘zgarmaydi (`actChanged` doim false; maydon qabul qilinmaydi).
   */
  @Post('shipments/:id/dispute/answer')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Qabul aktiga e’tirozga javob (FE-23 §6.5)',
    description:
      'Faqat ADMIN va SUPERADMIN (omborchi — 403). Tekshiruv tartibi: postavka (404) → e’tiroz (404 «E’tiroz ' +
      'topilmadi») → javob yo‘q (409 «E’tirozga allaqachon javob berilgan») → matn (1…' +
      `${INBOUND_DISPUTE_ANSWER_MAX}, bo‘shliqlar qirqiladi — 400 \`details[text]\`) → fayllar (0…` +
      `${INBOUND_DISPUTE_FILES_MAX}, yuklangan tartibda; tur fayl tarkibidan — bo‘sh \`FILE_REQUIRED\`, 10 MB dan katta ` +
      '`FILE_TOO_LARGE`, boshqa tur `FILE_TYPE_INVALID`; hammasi 400, nom `message` da). Fayllar yopiq saqlanadi. ' +
      'Akt o‘zgarmaydi: `actChanged` doim false, so‘rovda berilsa — 400. Javob optovik kartasida (muallif — qisqa ism) ' +
      'va kabinet xabari bilan boradi. Audit `inventory.inbound.dispute.answer`. Bir daqiqada 30 tadan ortiq — 429.',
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
          maxLength: INBOUND_DISPUTE_ANSWER_MAX,
          example:
            'Video tekshirildi: 2 dona qadog‘i yirtilgan edi, akt to‘g‘ri.',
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
  @ApiOkResponse({
    type: AdminShipmentDisputeDto,
    example: ADMIN_SHIPMENT_DISPUTE_ANSWERED_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description:
      'Matn bo‘sh yoki uzun (`details[text]`); 5 tadan ko‘p fayl yoki `files` dan boshqa maydon (`details[files]`); ' +
      'fayl bo‘sh (`FILE_REQUIRED`), 10 MB dan katta (`FILE_TOO_LARGE`), JPG/PNG/PDF emas (`FILE_TYPE_INVALID`); ' +
      'ortiqcha maydon, masalan `actChanged` (`property X should not exist`); noto‘g‘ri ID',
  })
  @ApiForbiddenResponse({ description: 'Omborchi va boshqa rollar' })
  @ApiNotFoundResponse({ description: 'Postavka yoki e’tiroz topilmadi' })
  @ApiConflictResponse({ description: 'E’tirozga allaqachon javob berilgan' })
  @UseInterceptors(DisputeUploadInterceptor)
  async answerDispute(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: AdminShipmentDisputeAnswerCreateDto,
    @UploadedFiles() uploads: Express.Multer.File[] | undefined,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<AdminShipmentDisputeDto> {
    const text = dto?.text;
    // fayllar saqlanishidan oldin: postavka, e’tiroz, javob yo‘qligi, matn — xatoda file-service ga hech narsa yozilmaydi
    const checked = await sendRpc<{ disputeId: string } | undefined>(
      this.inventory,
      { cmd: INBOUND_DISPUTE_RPC.ANSWER_CHECK },
      { shipmentId: id, text },
    );
    const stored = await storeDisputeFiles(
      this.files,
      id,
      checkDisputeUploads(uploads),
    );
    let answered: AdminShipmentDisputeDto;
    try {
      answered = await sendRpc<AdminShipmentDisputeDto>(
        this.inventory,
        { cmd: INBOUND_DISPUTE_RPC.ANSWER },
        {
          shipmentId: id,
          actorId: user.sub,
          actorRole: user.role,
          text,
          files: stored,
          deadline: disputeRpcDeadline(),
        },
      );
    } catch (error) {
      if (isRejected(error)) await discardDisputeFiles(this.files, stored);
      // javob kelmadi (500, 504) — yozilgan bo‘lishi mumkin: fayllar qoladi, holat auditda
      else
        this.auditDispute(
          user.sub,
          'inventory.inbound.dispute.answer',
          id,
          ip,
          {
            disputeId: checked?.disputeId ?? null,
            files: stored.length,
            unknown: true,
          },
        );
      throw error;
    }
    this.auditDispute(user.sub, 'inventory.inbound.dispute.answer', id, ip, {
      disputeId: answered.id,
      files: stored.length,
    });
    const [result] = await withDisputeNames(
      { catalog: this.catalog, identity: this.identity },
      [answered],
    );
    return result;
  }

  /**
   * BE-25 13-tur (FE-23 §6.5): e’tiroz fayli (optovikniki yoki javobniki) — 10 daqiqalik imzolangan havola. Admin,
   * superadmin va omborchi; audit — best-effort (yozilmasa ham havola beriladi, hujjat havolasi kabi).
   */
  @Post('shipments/:id/dispute/files/:fileId/link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'E’tiroz faylini ochish — 10 daqiqalik imzolangan havola',
    description:
      'Fayl shu postavka e’tiroziga tegishli bo‘lishi shart (optovik yoki xodim tomoni), aks holda 404 «Fayl ' +
      'topilmadi». Havola `GET /signed-files/{token}` — kirishsiz, keshlanmaydi. Audit ' +
      '`inventory.inbound.dispute.file.link` (best-effort).',
  })
  @ApiOkResponse({ type: SignedLinkDto })
  @ApiBadRequestResponse({ description: 'Noto‘g‘ri ID' })
  @ApiNotFoundResponse({ description: 'Fayl topilmadi' })
  async disputeFileLink(
    @Param('id', ParseLeadIdPipe) id: string,
    @Param('fileId', ParseLeadIdPipe) fileId: string,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<SignedLinkDto> {
    const file = await sendRpc<InboundDisputeFileRecord>(
      this.inventory,
      { cmd: INBOUND_DISPUTE_RPC.FILE_GET },
      { fileId, shipmentId: id },
    );
    if (String(file.shipmentId) !== id)
      throw new NotFoundException(INBOUND_DISPUTE_MESSAGES.FILE_NOT_FOUND);
    this.auditDispute(user.sub, 'inventory.inbound.dispute.file.link', id, ip, {
      fileId: String(file.id),
      side: file.side,
    });
    return this.links.sign({ t: 'dispute-file', id: String(file.id) });
  }

  /**
   * E’tiroz auditi — `InboundShipment` bo‘yicha (qoldiq auditidan alohida); fire-and-forget: audit yozilmasa ham amal
   * va havola qaytadi. Matn auditga kirmaydi (bazada o‘zgarmas).
   */
  private auditDispute(
    actorId: string,
    action: string,
    shipmentId: string,
    ip: string | undefined,
    meta: Record<string, unknown>,
  ): void {
    try {
      void sendRpc(
        this.identity,
        { cmd: 'identity.audit.log' },
        {
          actorId,
          action,
          entityType: 'InboundShipment',
          entityId: shipmentId,
          meta: { ...meta, ip: ip ?? null },
        },
      ).catch((error: unknown) =>
        this.logger.warn(
          `${action} (${shipmentId}): audit yozilmadi — ${(error as Error)?.message}`,
        ),
      );
    } catch (error) {
      this.logger.warn(
        `${action} (${shipmentId}): audit yozilmadi — ${(error as Error)?.message}`,
      );
    }
  }

  @Get('stock')
  @ApiOperation({ summary: 'Butun platformadagi sotuvchilar qoldig‘i' })
  @ApiOkResponse({ type: AdminStockPageDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  stock(@Query() query: AdminStockQueryDto) {
    return sendRpc(
      this.inventory,
      { cmd: 'inventory.admin.stock-list' },
      { query },
    );
  }

  @Get('movements')
  @ApiOperation({ summary: 'Butun platformadagi qoldiq harakati jurnali' })
  @ApiOkResponse({
    type: AdminStockMovementsPageDto,
    example: ADMIN_STOCK_MOVEMENTS_EXAMPLE,
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  movements(@Query() query: AdminStockMovementsQueryDto) {
    return sendRpc(
      this.inventory,
      { cmd: 'inventory.admin.movements-list' },
      { query },
    );
  }
}
