import {
  Body,
  Controller,
  Get,
  Inject,
  Ip,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import {
  AdminWholesalersQueryDto,
  CreateWholesalerDto,
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UpdateWholesalerDto,
  WholesalerActItemDto,
  WholesalerAttentionDefectNotReturnedDto,
  WholesalerAttentionOutOfStockDto,
  WholesalerAttentionSettlementReadyDto,
  WholesalerAttentionShipmentDefectDto,
  WholesalerDto,
  WholesalerPageDto,
  WholesalerRecord,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import {
  WHOLESALER_ACTS_EXAMPLE,
  WHOLESALER_ATTENTION_EXAMPLE,
} from './admin-m1.examples';
import { WholesalerAttentionService } from './wholesaler-attention.service';
import {
  adminWholesaler,
  adminWholesalers,
} from '../wholesaler-cabinet/wholesaler-views';
import {
  pickFields,
  seesFullView,
  WAREHOUSE_WHOLESALER_FIELDS,
} from './warehouse-view';

/**
 * BE-07 (OPT-1, FE-25): optovikni admin kiritadi — foydalanuvchisiz, rekvizitlar va komissiya shartnomasi bilan.
 * Har amal audit jurnaliga yoziladi (ADM-6).
 */
@ApiTags('admin-wholesalers')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/wholesalers')
export class AdminWholesalersController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly attentions: WholesalerAttentionService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Optovikni kiritish (foydalanuvchisiz)' })
  @ApiCreatedResponse({ type: WholesalerDto })
  async create(
    @Body() dto: CreateWholesalerDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const wholesaler = await adminWholesaler(
      this.identity,
      await sendRpc<WholesalerRecord>(
        this.catalog,
        { cmd: 'catalog.wholesaler.admin-create' },
        dto,
      ),
    );
    this.audit(admin.sub, 'wholesaler.create', wholesaler.id, ip, {
      after: wholesaler,
    });
    return wholesaler;
  }

  @Get()
  // BE-25 (FE-16, OMB-1): omborchi arizasiz postavkada optovikni tanlaydi
  @Roles(Role.ADMIN, Role.WAREHOUSE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Optoviklar ro‘yxati (nom yoki STIR bo‘yicha qidiruv)',
    description:
      'Omborchiga faqat `id`, `name`, `status`, `tin`, `contractNumber`, `contractDate` — bank rekvizitlari, telefon va kabinet egasisiz. ' +
      'Admin javobida `cabinet` (identity dan, sahifaga bitta so‘rov; javob bermasa — null) va `statusChangedBy` (ism). ' +
      'BE-25 13-tur: `bankChangeRequest`, `requisitesChangeRequest` — kabinetdan so‘ralgan, tekshiruvdagi (`PENDING`) ' +
      'bank va rekvizit o‘zgarishi; kalitlar doim, yo‘q — null (omborchiga chiqmaydi).',
  })
  @ApiOkResponse({ type: WholesalerPageDto })
  async list(
    @Query() query: AdminWholesalersQueryDto,
    @CurrentUser() user: JwtUser,
  ) {
    const page = await sendRpc<
      Omit<WholesalerPageDto, 'items'> & { items: WholesalerRecord[] }
    >(this.catalog, { cmd: 'catalog.wholesaler.admin-list' }, query);
    if (!seesFullView(user))
      return pickFields(page, WAREHOUSE_WHOLESALER_FIELDS);
    return {
      ...page,
      items: await adminWholesalers(this.identity, page.items, {
        cabinet: true,
      }),
    };
  }

  // `:id` dan oldin — aks holda «attention» optovik ID si deb olinadi
  @Get('attention')
  @ApiOperation({
    summary: '«Diqqat talab qiladi» (FE-25) [taklif]',
    description:
      'Hamma optoviklar bo‘yicha: qabulda farq chiqqan postavka (`SHIPMENT_DEFECT`), sotuvdagi mahsulot qoldig‘i 0 ' +
      '(`OUT_OF_STOCK`, eng yaqin kelayotgan postavka bilan), optovikka qaytarilmagan brak (`DEFECT_NOT_RETURNED`; ' +
      'qaytarish operatsiyasi hali yo‘q — faqat o‘sadi), «Tayyor» akt-sverka — optovik qabul qilmagan va e’tirozi ' +
      'yo‘q (`SETTLEMENT_READY`). Tartib: shu to‘rt tur ketma-ket.',
  })
  @ApiExtraModels(
    WholesalerAttentionShipmentDefectDto,
    WholesalerAttentionOutOfStockDto,
    WholesalerAttentionDefectNotReturnedDto,
    WholesalerAttentionSettlementReadyDto,
  )
  @ApiOkResponse({
    schema: {
      type: 'array',
      items: {
        oneOf: [
          { $ref: getSchemaPath(WholesalerAttentionShipmentDefectDto) },
          { $ref: getSchemaPath(WholesalerAttentionOutOfStockDto) },
          { $ref: getSchemaPath(WholesalerAttentionDefectNotReturnedDto) },
          { $ref: getSchemaPath(WholesalerAttentionSettlementReadyDto) },
        ],
        discriminator: {
          propertyName: 'kind',
          mapping: {
            SHIPMENT_DEFECT: getSchemaPath(
              WholesalerAttentionShipmentDefectDto,
            ),
            OUT_OF_STOCK: getSchemaPath(WholesalerAttentionOutOfStockDto),
            DEFECT_NOT_RETURNED: getSchemaPath(
              WholesalerAttentionDefectNotReturnedDto,
            ),
            SETTLEMENT_READY: getSchemaPath(
              WholesalerAttentionSettlementReadyDto,
            ),
          },
        },
      },
      example: WHOLESALER_ATTENTION_EXAMPLE,
    },
  })
  attention() {
    return this.attentions.attention();
  }

  @Get(':id/acts')
  @ApiOperation({
    summary:
      'Optovik aktlari (FE-25): brak akti, qabul (farq) akti, akt-sverka',
    description:
      'Yangisi tepada. Brak akti raqami `BA-<buyurtma>` [taklif]; `sentAt` hozir doim null — aktni optovikka ' +
      'yuborish ega qarorini kutadi.',
  })
  @ApiOkResponse({
    type: [WholesalerActItemDto],
    schema: {
      type: 'array',
      items: { $ref: getSchemaPath(WholesalerActItemDto) },
      example: WHOLESALER_ACTS_EXAMPLE,
    },
  })
  @ApiNotFoundResponse({ description: 'Optovik topilmadi' })
  acts(@Param('id', ParseLeadIdPipe) id: string) {
    return this.attentions.acts(id);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Optovik',
    description:
      '`cabinet` — identity dan (javob bermasa null), `statusChangedBy` — holatni o‘zgartirgan foydalanuvchi ismi. ' +
      'BE-25 13-tur (FE-25 §8): `bankChangeRequest`, `requisitesChangeRequest` — faqat tekshiruvdagi (`PENDING`) so‘rov ' +
      '(«Ko‘rib chiqish» havolasi; rad etilgan yoki tasdiqlangani — null); qaror — `POST {id}/bank-change|requisites-change/{requestId}/review`.',
  })
  @ApiOkResponse({ type: WholesalerDto })
  async get(@Param('id') id: string): Promise<WholesalerDto> {
    return adminWholesaler(
      this.identity,
      await sendRpc<WholesalerRecord>(
        this.catalog,
        { cmd: 'catalog.wholesaler.admin-get' },
        { id },
      ),
      { cabinet: true },
    );
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Optovik rekvizitlari va shartnomasini tahrirlash',
    description:
      'Holat o‘zgarsa — `statusChangedAt`, `statusChangedBy` (shu admin). `SUSPENDED` ga o‘tishda `reason` majburiy ' +
      '(400 `details[reason]`), u `suspendReason` ga yoziladi; `ACTIVE` ga qaytishda tozalanadi. Holat o‘zgarmasa ' +
      '`reason` e’tiborsiz. `directorName: ""` — o‘chiradi.',
  })
  @ApiOkResponse({ type: WholesalerDto })
  @ApiBadRequestResponse({
    description: 'Validatsiya; to‘xtatishda sabab yo‘q — `details[reason]`',
  })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateWholesalerDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<WholesalerDto> {
    const wholesaler = await sendRpc<WholesalerRecord>(
      this.catalog,
      { cmd: 'catalog.wholesaler.admin-update' },
      { id, dto, actorId: admin.sub },
    );
    this.audit(admin.sub, 'wholesaler.update', id, ip, { changes: dto });
    return adminWholesaler(this.identity, wholesaler);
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
        entityType: 'Wholesaler',
        entityId,
        meta: { ...meta, ip: ip ?? null },
      },
    ).catch(() => undefined);
  }
}
