import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  Ip,
  NotFoundException,
  Param,
  Patch,
  Post,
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
  AdRuleDto,
  AdRuleListDto,
  AuthErrorResponseDto,
  BannedGoodsDto,
  BannedGoodsListDto,
  BannedItemDto,
  BannedItemListDto,
  CreateAdRuleDto,
  CreateBannedGoodsDto,
  CurrentUser,
  JwtUser,
  ModerationChangeReasonDto,
  ModerationCheckItemDto,
  ModerationChecklistDto,
  ModerationCheckScope,
  ModerationListDeletedDto,
  MODERATION_RULES_RPC,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  shortPersonName,
  UpdateAdRuleDto,
  UpdateBannedGoodsDto,
  UserNamesClient,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

const ENTITY = 'ModerationList';
const iso = (value: Date | string | null | undefined) =>
  value ? new Date(value).toISOString() : null;

/**
 * BE-25 (FE-45 §1–§2): admin «Taqiqlangan» sahifasi so‘ragan yo‘llar — taqiqlangan tovarlar va reklama qoidalari.
 * Ma’lumot va qoidalar BE-64 niki (`admin/moderation/banned`, `admin/moderation/checklist` bilan bitta jadval); bu yerda
 * frontend nomlari, har o‘zgarishga sabab va audit `ModerationList`. Faqat ADMIN va SUPERADMIN.
 */
@ApiTags('admin-products')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
@ApiForbiddenResponse({ type: AuthErrorResponseDto })
@Controller('admin/moderation')
export class AdminModerationListsController {
  private readonly names: UserNamesClient;

  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {
    this.names = new UserNamesClient(this.identity);
  }

  // ------------------------------------------------------------------ taqiqlangan tovarlar (§1)

  @Get('banned-goods')
  @ApiOperation({
    summary: 'Taqiqlangan tovarlar (FE-45 §1)',
    description: 'Faol yozuvlar, qo‘shilgan vaqti bo‘yicha.',
  })
  @ApiOkResponse({ type: BannedGoodsListDto })
  async listBannedGoods(): Promise<BannedGoodsListDto> {
    const { items } = await sendRpc<BannedItemListDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.BANNED_LIST },
      { query: {} },
    );
    const sorted = [...items].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
        Number(a.id) - Number(b.id),
    );
    return { items: await this.bannedViews(sorted) };
  }

  @Post('banned-goods')
  @ApiOperation({
    summary: 'Taqiqlangan tovar qo‘shish (FE-45 §1)',
    description:
      '`reason` — nega taqiqlanganligi (yozuvga va auditga). Toifa berilsa, shu va ichki toifalardagi mahsulot moderatsiyada belgi bilan chiqadi.',
  })
  @ApiCreatedResponse({ type: BannedGoodsDto })
  @ApiBadRequestResponse({
    description: 'VALIDATION_ERROR — name, basis, scope, reason',
  })
  @ApiNotFoundResponse({ description: 'Toifa topilmadi' })
  @ApiConflictResponse({
    description: 'Shu nomli (yoki shu toifali) faol yozuv bor',
  })
  async createBannedGoods(
    @Body() dto: CreateBannedGoodsDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<BannedGoodsDto> {
    const item = await this.categoryAware(
      sendRpc<BannedItemDto>(
        this.catalog,
        { cmd: MODERATION_RULES_RPC.BANNED_CREATE },
        {
          dto: {
            name: dto.name,
            reason: dto.reason,
            sourceDocument: dto.basis,
            scope: dto.scope ?? null,
            categoryId: dto.categoryId ?? null,
          },
          actorId: admin.sub,
        },
      ),
    );
    const [view] = await this.bannedViews([item]);
    this.audit(admin.sub, 'moderation.banned.create', item.id, ip, {
      name: item.name,
      categoryId: item.categoryId,
      reason: dto.reason,
      after: view,
    });
    return view;
  }

  @Patch('banned-goods/:id')
  @ApiOperation({
    summary: 'Taqiqlangan tovarni tahrirlash (FE-45 §1)',
    description: '`reason` majburiy — auditga.',
  })
  @ApiOkResponse({ type: BannedGoodsDto })
  @ApiBadRequestResponse({ description: 'VALIDATION_ERROR' })
  @ApiNotFoundResponse({ description: 'Yozuv yoki toifa topilmadi' })
  @ApiConflictResponse({
    description: 'O‘chirilgan yozuv; shu nomli boshqa faol yozuv bor',
  })
  async updateBannedGoods(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UpdateBannedGoodsDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<BannedGoodsDto> {
    const before = await this.bannedById(id);
    const item = await this.categoryAware(
      sendRpc<BannedItemDto>(
        this.catalog,
        { cmd: MODERATION_RULES_RPC.BANNED_UPDATE },
        {
          id,
          dto: {
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.basis !== undefined ? { sourceDocument: dto.basis } : {}),
            ...(dto.scope !== undefined ? { scope: dto.scope } : {}),
            ...(dto.categoryId !== undefined
              ? { categoryId: dto.categoryId }
              : {}),
          },
          actorId: admin.sub,
        },
      ),
    );
    const [view] = await this.bannedViews([item]);
    this.audit(admin.sub, 'moderation.banned.update', item.id, ip, {
      name: item.name,
      categoryId: item.categoryId,
      reason: dto.reason,
      before,
      after: view,
    });
    return view;
  }

  @Delete('banned-goods/:id')
  @ApiOperation({
    summary: 'Taqiqlangan tovarni o‘chirish (FE-45 §1)',
    description:
      'Tana `{ reason }`. Yumshoq o‘chirish: yozuv tarixda qoladi (`GET /admin/moderation/banned?includeDeleted=true`).',
  })
  @ApiOkResponse({ type: ModerationListDeletedDto })
  @ApiNotFoundResponse({ description: 'Yozuv topilmadi' })
  @ApiConflictResponse({ description: 'Yozuv allaqachon o‘chirilgan' })
  async deleteBannedGoods(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: ModerationChangeReasonDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<ModerationListDeletedDto> {
    const item = await sendRpc<BannedItemDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.BANNED_DELETE },
      { id, actorId: admin.sub },
    );
    this.audit(admin.sub, 'moderation.banned.delete', item.id, ip, {
      name: item.name,
      categoryId: item.categoryId,
      reason: dto.reason,
    });
    return { deleted: true };
  }

  // ------------------------------------------------------------------ reklama qoidalari (§2)

  @Get('ad-rules')
  @ApiOperation({
    summary: 'Reklama qoidalari — moderatsiya tekshiruv bandlari (FE-45 §2)',
    description:
      'Faol qoidalar, `position` bo‘yicha. Tizim qoidasi — `code` bilan (hozir `NOT_MEDICINE`).',
  })
  @ApiOkResponse({ type: AdRuleListDto })
  async listAdRules(): Promise<AdRuleListDto> {
    const { items } = await sendRpc<ModerationChecklistDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.CHECKLIST_LIST },
      {},
    );
    return { items: await this.ruleViews(items) };
  }

  @Post('ad-rules')
  @ApiOperation({
    summary: 'Reklama qoidasi qo‘shish (FE-45 §2)',
    description: '`reason` — auditga.',
  })
  @ApiCreatedResponse({ type: AdRuleDto })
  @ApiBadRequestResponse({
    description: 'VALIDATION_ERROR — title, description, places, reason',
  })
  async createAdRule(
    @Body() dto: CreateAdRuleDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AdRuleDto> {
    const item = await sendRpc<ModerationCheckItemDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.CHECKLIST_CREATE },
      {
        dto: {
          title: dto.title,
          description: dto.description ?? null,
          scope: dto.badOnly
            ? ModerationCheckScope.BAD
            : ModerationCheckScope.ALL,
          places: dto.places,
          sortOrder: await this.nextPosition(),
        },
        actorId: admin.sub,
      },
    );
    const [view] = await this.ruleViews([item]);
    this.audit(admin.sub, 'moderation.adRule.create', item.id, ip, {
      title: item.title,
      reason: dto.reason,
      after: view,
    });
    return view;
  }

  @Patch('ad-rules/:id')
  @ApiOperation({
    summary: 'Reklama qoidasini tahrirlash (FE-45 §2)',
    description:
      '`reason` majburiy — auditga. Tizim qoidasining `badOnly` i o‘zgarmaydi va `places` ida `PRODUCT` qoladi (409).',
  })
  @ApiOkResponse({ type: AdRuleDto })
  @ApiNotFoundResponse({ description: 'Qoida topilmadi' })
  @ApiConflictResponse({
    description:
      'O‘chirilgan qoida; tizim qoidasining doirasi yoki `places` idan `PRODUCT` ni olish',
  })
  async updateAdRule(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UpdateAdRuleDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AdRuleDto> {
    const before = await this.ruleById(id);
    const item = await sendRpc<ModerationCheckItemDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.CHECKLIST_UPDATE },
      {
        id,
        dto: {
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description }
            : {}),
          ...(dto.places !== undefined ? { places: dto.places } : {}),
          ...(dto.badOnly !== undefined
            ? {
                scope: dto.badOnly
                  ? ModerationCheckScope.BAD
                  : ModerationCheckScope.ALL,
              }
            : {}),
        },
        actorId: admin.sub,
      },
    );
    const [view] = await this.ruleViews([item]);
    this.audit(admin.sub, 'moderation.adRule.update', item.id, ip, {
      title: item.title,
      reason: dto.reason,
      before,
      after: view,
    });
    return view;
  }

  @Delete('ad-rules/:id')
  @ApiOperation({
    summary: 'Reklama qoidasini o‘chirish (FE-45 §2)',
    description: 'Tana `{ reason }`. Tizim qoidasi o‘chirilmaydi (409).',
  })
  @ApiOkResponse({ type: ModerationListDeletedDto })
  @ApiNotFoundResponse({ description: 'Qoida topilmadi' })
  @ApiConflictResponse({
    description: 'Tizim qoidasi yoki allaqachon o‘chirilgan',
  })
  async deleteAdRule(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: ModerationChangeReasonDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<ModerationListDeletedDto> {
    const item = await sendRpc<ModerationCheckItemDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.CHECKLIST_DELETE },
      { id, actorId: admin.sub },
    );
    this.audit(admin.sub, 'moderation.adRule.delete', item.id, ip, {
      title: item.title,
      reason: dto.reason,
    });
    return { deleted: true };
  }

  // ------------------------------------------------------------------ yordamchilar

  /** BE-64 toifa topilmasa 400 beradi; FE-45 shartnomasida — 404. */
  private async categoryAware<T>(call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (error) {
      if (
        error instanceof HttpException &&
        error.getStatus() === HttpStatus.BAD_REQUEST &&
        /Toifa topilmadi/.test(error.message)
      )
        throw new NotFoundException('Toifa topilmadi');
      throw error;
    }
  }

  private async bannedById(id: string): Promise<BannedGoodsDto | null> {
    const { items } = await sendRpc<BannedItemListDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.BANNED_LIST },
      { query: {} },
    );
    const found = items.find((item) => item.id === id);
    return found ? (await this.bannedViews([found]))[0] : null;
  }

  private async ruleById(id: string): Promise<AdRuleDto | null> {
    const { items } = await sendRpc<ModerationChecklistDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.CHECKLIST_LIST },
      {},
    );
    const found = items.find((item) => item.id === id);
    return found ? (await this.ruleViews([found]))[0] : null;
  }

  /** Yangi qoida ro‘yxat oxiriga [taklif] (BE-64 sukuti — 0, ya’ni boshiga). */
  private async nextPosition(): Promise<number> {
    const { items } = await sendRpc<ModerationChecklistDto>(
      this.catalog,
      { cmd: MODERATION_RULES_RPC.CHECKLIST_LIST },
      {},
    );
    return Math.min(
      1000,
      Math.max(-1, ...items.map((item) => item.sortOrder)) + 1,
    );
  }

  private async bannedViews(items: BannedItemDto[]): Promise<BannedGoodsDto[]> {
    const names = await this.names.lookup(items.map((item) => item.createdBy));
    return items.map((item) => {
      const name = item.createdBy ? names.get(item.createdBy)?.name : undefined;
      return {
        id: item.id,
        name: item.name,
        scope: item.scope ?? null,
        basis: item.sourceDocument,
        categoryId: item.categoryId,
        categoryName: item.categoryName,
        createdAt: iso(item.createdAt)!,
        createdBy: item.createdBy ?? null,
        createdByName: name ? shortPersonName(name) : null,
        updatedAt: iso(item.updatedAt),
      };
    });
  }

  private async ruleViews(
    items: ModerationCheckItemDto[],
  ): Promise<AdRuleDto[]> {
    const names = await this.names.lookup(items.map((item) => item.createdBy));
    return items.map((item) => {
      const name = item.createdBy ? names.get(item.createdBy)?.name : undefined;
      return {
        id: item.id,
        code: item.code,
        title: item.title,
        description: item.description,
        places: item.places,
        badOnly: item.scope === ModerationCheckScope.BAD,
        position: item.sortOrder,
        createdAt: iso(item.createdAt)!,
        createdByName: name ? shortPersonName(name) : null,
        updatedAt: iso(item.updatedAt),
      };
    });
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
        entityType: ENTITY,
        entityId,
        meta: { ...meta, ip: ip || null },
      },
    ).catch(() => undefined);
  }
}
