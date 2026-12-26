import {
  Body,
  Controller,
  Delete,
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
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  BannedItemDto,
  BannedItemListDto,
  BannedItemsQueryDto,
  CreateBannedItemDto,
  CreateModerationCheckItemDto,
  CurrentUser,
  JwtUser,
  MODERATION_RULES_RPC,
  ModerationCheckItemDto,
  ModerationChecklistDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UpdateBannedItemDto,
  UpdateModerationCheckItemDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

/**
 * BE-64 (ADM-1, TZ 8 «Reklama va BAD», EQ-10) [taklif yo‘llar]: taqiqlangan tovar turlari va mahsulot tasdig‘idagi
 * tekshiruv ro‘yxati. Faqat ADMIN va SUPERADMIN; har o‘zgarish auditda (ADM-6, `GET /admin/audit`). O‘chirish yumshoq.
 * Ro‘yxat mazmuni yuristdan (EQ-10) — u kelguncha taqiqlangan ro‘yxat bo‘sh.
 */
@ApiTags('admin-products')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
@ApiForbiddenResponse({ type: AuthErrorResponseDto })
@Controller('admin/moderation')
export class AdminModerationRulesController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  // ------------------------------------------------------------------ taqiqlangan ro‘yxat

  @Get('banned')
  @ApiOperation({
    summary: 'Taqiqlangan tovar turlari',
    description:
      'Nom, sabab, manba hujjati va (bo‘lsa) toifa. `includeDeleted=true` — o‘chirilganlar ham (tarix).',
  })
  @ApiOkResponse({ type: BannedItemListDto })
  listBanned(@Query() query: BannedItemsQueryDto): Promise<BannedItemListDto> {
    return sendRpc(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.BANNED_LIST },
      { query },
    );
  }

  @Post('banned')
  @ApiOperation({
    summary: 'Tovar turini taqiqlanganga qo‘shish (TC1)',
    description:
      'Toifa berilsa — shu toifa va ichki toifalaridagi mahsulot moderatsiyada `banned` belgisi bilan chiqadi (TC4).',
  })
  @ApiCreatedResponse({ type: BannedItemDto })
  @ApiBadRequestResponse({ description: 'Bo‘sh maydon; toifa topilmadi' })
  @ApiConflictResponse({
    description: 'Shu nom yoki toifa bilan faol yozuv allaqachon bor',
  })
  async createBanned(
    @Body() dto: CreateBannedItemDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<BannedItemDto> {
    const item = await sendRpc<BannedItemDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.BANNED_CREATE },
      { dto, actorId: admin.sub },
    );
    this.audit(admin.sub, 'moderation.banned.create', 'BannedItem', item, ip, {
      name: item.name,
      reason: item.reason,
      sourceDocument: item.sourceDocument,
      categoryId: item.categoryId,
    });
    return item;
  }

  @Patch('banned/:id')
  @ApiOperation({ summary: 'Taqiqlangan ro‘yxat yozuvini tahrirlash' })
  @ApiOkResponse({ type: BannedItemDto })
  @ApiNotFoundResponse({ description: 'Yozuv topilmadi' })
  @ApiConflictResponse({
    description:
      'O‘chirilgan yozuv; shu nom yoki toifa bilan boshqa faol yozuv bor',
  })
  async updateBanned(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UpdateBannedItemDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<BannedItemDto> {
    const item = await sendRpc<BannedItemDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.BANNED_UPDATE },
      { id, dto, actorId: admin.sub },
    );
    this.audit(admin.sub, 'moderation.banned.update', 'BannedItem', item, ip, {
      name: item.name,
      changes: dto,
    });
    return item;
  }

  @Delete('banned/:id')
  @ApiOperation({
    summary: 'Taqiqlangan ro‘yxatdan chiqarish (yumshoq o‘chirish)',
    description:
      'Yozuv tarixda qoladi (`includeDeleted=true`); toifa belgisi mahsulotlardan yo‘qoladi.',
  })
  @ApiOkResponse({ type: BannedItemDto })
  @ApiNotFoundResponse({ description: 'Yozuv topilmadi' })
  @ApiConflictResponse({ description: 'Yozuv allaqachon o‘chirilgan' })
  async deleteBanned(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<BannedItemDto> {
    const item = await sendRpc<BannedItemDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.BANNED_DELETE },
      { id, actorId: admin.sub },
    );
    this.audit(admin.sub, 'moderation.banned.delete', 'BannedItem', item, ip, {
      name: item.name,
      categoryId: item.categoryId,
    });
    return item;
  }

  // ------------------------------------------------------------------ tekshiruv ro‘yxati

  @Get('checklist')
  @ApiOperation({
    summary: 'Mahsulot tasdig‘idagi tekshiruv bandlari',
    description:
      '`scope=ALL` — har mahsulotda, `BAD` — BAD mahsulotda (o‘z belgisi yoki toifasi); tasdiqda faqat `places` ida `PRODUCT` ' +
      'bor bandlar majburiy. `code` bor band — tizim bandi («Dori vositasi emas»): o‘chirilmaydi, doirasi o‘zgarmaydi, ' +
      '`places` idan `PRODUCT` olinmaydi.',
  })
  @ApiOkResponse({ type: ModerationChecklistDto })
  checklist(): Promise<ModerationChecklistDto> {
    return sendRpc(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.CHECKLIST_LIST },
      {},
    );
  }

  @Post('checklist')
  @ApiOperation({ summary: 'Tekshiruv bandi qo‘shish (EQ-10 matnidan)' })
  @ApiCreatedResponse({ type: ModerationCheckItemDto })
  async createCheck(
    @Body() dto: CreateModerationCheckItemDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<ModerationCheckItemDto> {
    const item = await sendRpc<ModerationCheckItemDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.CHECKLIST_CREATE },
      { dto, actorId: admin.sub },
    );
    this.audit(
      admin.sub,
      'moderation.checklist.create',
      'ModerationCheckItem',
      item,
      ip,
      { title: item.title, scope: item.scope },
    );
    return item;
  }

  @Patch('checklist/:id')
  @ApiOperation({ summary: 'Tekshiruv bandini tahrirlash' })
  @ApiOkResponse({ type: ModerationCheckItemDto })
  @ApiNotFoundResponse({ description: 'Band topilmadi' })
  @ApiConflictResponse({
    description:
      'O‘chirilgan band; tizim bandining doirasini o‘zgartirish yoki `places` idan `PRODUCT` ni olish',
  })
  async updateCheck(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UpdateModerationCheckItemDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<ModerationCheckItemDto> {
    const item = await sendRpc<ModerationCheckItemDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.CHECKLIST_UPDATE },
      { id, dto, actorId: admin.sub },
    );
    this.audit(
      admin.sub,
      'moderation.checklist.update',
      'ModerationCheckItem',
      item,
      ip,
      { title: item.title, changes: dto },
    );
    return item;
  }

  @Delete('checklist/:id')
  @ApiOperation({ summary: 'Tekshiruv bandini o‘chirish (yumshoq)' })
  @ApiOkResponse({ type: ModerationCheckItemDto })
  @ApiNotFoundResponse({ description: 'Band topilmadi' })
  @ApiConflictResponse({
    description: 'Tizim bandi o‘chirilmaydi; band allaqachon o‘chirilgan',
  })
  async deleteCheck(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<ModerationCheckItemDto> {
    const item = await sendRpc<ModerationCheckItemDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.CHECKLIST_DELETE },
      { id, actorId: admin.sub },
    );
    this.audit(
      admin.sub,
      'moderation.checklist.delete',
      'ModerationCheckItem',
      item,
      ip,
      { title: item.title },
    );
    return item;
  }

  /** Audit «best-effort» (loyiha qoidasi): identity javob bermasa ham amal bajarilgan bo‘lib qoladi. */
  private audit(
    actorId: string,
    action: string,
    entityType: string,
    entity: { id: string },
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
          entityType,
          entityId: entity?.id ?? null,
          meta: { ...meta, ip: ip || null },
        },
      ).catch(() => undefined);
    } catch {
      // audit yozilmadi — asosiy amal to‘xtamaydi
    }
  }
}
