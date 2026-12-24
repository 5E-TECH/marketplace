import {
  Controller,
  Body,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AdminTwoFactorResetDto,
  AdminUserBlockDto,
  AdminUserDto,
  AdminUsersQueryDto,
  AffiliateStreamStatus,
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  OperatorReleaseReason,
  Role,
  Roles,
  RmqClient,
  sendRpc,
  UpdateUserLanguageDto,
  UpdateUserRoleDto,
  UserLanguage,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import {
  releaseClosedAccount,
  releaseRoleChanged,
} from './release-role-changed';

/**
 * C1.29 — Admin foydalanuvchilar boshqaruvi. Global JwtAuthGuard + RolesGuard,
 * shu bois faqat `@Roles(ADMIN, SUPERADMIN)`. block/unblock'da amalni bajaruvchi
 * admin id'si (`actorId`) uzatiladi — identity o'zini-bloklashni rad etadi (409).
 * BE-05: `:id` — musbat BIGINT (`ParseLeadIdPipe`): raqam bo‘lmagan ID 400, bazaga yetib 500 bermaydi.
 */
@ApiTags('admin-users')
@Controller()
export class AdminUsersController {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
  ) {}

  @Get('admin/users')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Foydalanuvchilar (rol/blok/qidiruv + sahifalash)' })
  @ApiOkResponse({
    description:
      '{ items, total, page, limit, totalPages }; items — foydalanuvchi kartasi (AdminUserDto shakli)',
    schema: {
      example: {
        items: [
          {
            id: '42',
            role: 'OPERATOR_LEAD',
            name: 'Dilnoza',
            firstName: null,
            lastName: null,
            phone: '+998901112233',
            email: null,
            avatarUrl: null,
            isActive: true,
            isBlocked: false,
            authVersion: 1,
            totpEnabledAt: null,
            language: 'uz',
            team: {
              id: '3',
              supervisorId: '15',
              supervisorName: 'Sardor Aliyev',
            },
            isDeleted: false,
            createdAt: '2026-11-20T08:00:00.000Z',
            updatedAt: '2026-11-20T08:00:00.000Z',
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
      },
    },
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  list(@Query() query: AdminUsersQueryDto) {
    return sendRpc(
      this.identity,
      { cmd: 'identity.user.admin-list' },
      { query },
    );
  }

  @Get('admin/users/:id')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Foydalanuvchi profili' })
  @ApiOkResponse({ type: AdminUserDto })
  @ApiConflictResponse({ description: 'Foydalanuvchi topilmadi' })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  get(@Param('id', ParseLeadIdPipe) id: string) {
    return sendRpc(
      this.identity,
      { cmd: 'identity.user.admin-get' },
      { userId: id },
    );
  }

  @Patch('admin/users/:id/role')
  @Roles(Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Foydalanuvchi rolini o‘zgartirish',
    description:
      'Yangi rol lid bilan ishlamasa (OPERATOR_LEAD, SUPERVISOR, SUPERADMIN dan boshqa) bronlari navbatga qaytadi, holati «chiqdi».',
  })
  @ApiOkResponse({
    description: 'Yangilangan foydalanuvchi (qisqa ko‘rinish)',
    schema: {
      example: {
        id: '42',
        name: 'Dilnoza',
        phone: '+998901112233',
        email: null,
        role: 'OPERATOR_LEAD',
        isActive: true,
        isBlocked: false,
        createdAt: '2026-11-20T08:00:00.000Z',
        updatedAt: '2026-11-23T09:00:00.000Z',
      },
    },
  })
  @ApiConflictResponse({ description: 'Oxirgi SUPERADMIN himoyalangan' })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async updateRole(
    @CurrentUser() admin: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UpdateUserRoleDto,
    @Ip() ip: string,
  ) {
    const res = await sendRpc(
      this.identity,
      { cmd: 'identity.user.role.update' },
      { actorId: admin.sub, userId: id, dto, ip },
    );
    await releaseRoleChanged(this.lead, {
      userId: id,
      role: dto.role,
      actorId: admin.sub,
    });
    return res;
  }

  /**
   * BE-90 (OPR-10): operator profil tilini admin ham almashtiradi (operator o‘zi — `PATCH /auth/profile`). Keyingi lid
   * kartasidagi offer skripti shu tilda. Audit: `user.language.update` (eski va yangi til).
   */
  @Patch('admin/users/:id/language')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Foydalanuvchi profil tilini almashtirish (uz | ru)',
  })
  @ApiOkResponse({
    description: 'Yangilangan foydalanuvchi (qisqa ko‘rinish) va tili',
    schema: {
      example: {
        id: '42',
        name: 'Dilnoza',
        phone: '+998901112233',
        email: null,
        role: 'OPERATOR_LEAD',
        isActive: true,
        isBlocked: false,
        createdAt: '2026-11-20T08:00:00.000Z',
        updatedAt: '2026-12-19T09:00:00.000Z',
        language: UserLanguage.RU,
      },
    },
  })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  updateLanguage(
    @CurrentUser() admin: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UpdateUserLanguageDto,
    @Ip() ip: string,
  ) {
    return sendRpc(
      this.identity,
      { cmd: 'identity.user.language.update' },
      { actorId: admin.sub, userId: id, language: dto.language, ip },
    );
  }

  @Post('admin/users/:id/block')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Foydalanuvchini bloklash (o‘zini → 409)',
    description:
      'Lid bilan ishlaydigan xodimning (OPERATOR_LEAD, SUPERVISOR, SUPERADMIN) bronlari navbatga qaytadi, holati «chiqdi».',
  })
  @ApiBody({ type: AdminUserBlockDto, required: false })
  @ApiCreatedResponse({
    type: AdminUserDto,
    description:
      'Bloklangan foydalanuvchi; sotuvchi bo‘lsa sahifalari to‘xtaydi',
  })
  @ApiConflictResponse({
    description:
      'O‘zini bloklash, foydalanuvchi topilmadi yoki oxirgi SUPERADMIN himoyalangan',
  })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async block(
    @CurrentUser() admin: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    @Ip() ip: string,
    // BE-55: ixtiyoriy sabab (FE-15) — auditda `meta.reason`, sotuvchi kartasining blok tarixida ko‘rinadi
    @Body() dto?: AdminUserBlockDto,
  ) {
    const res = await sendRpc<{ role?: Role }>(
      this.identity,
      { cmd: 'identity.user.set-blocked' },
      { actorId: admin.sub, userId: id, blocked: true },
    );
    // audit sahifalardan oldin: lead-service xato bersa ham blok auditda qoladi. BE-25 (FE-15 §5): kutiladi —
    // kartadagi `block` (vaqt, kim, sabab) shu yozuvdan, javobdan keyingi karta so‘rovi uni ko‘rsin (xato — yutiladi)
    await this.audit(admin.sub, 'user.block', 'User', id, ip, dto?.reason);
    // BE-27 (BE-11 TC11): bloklangan sotuvchining hamma sahifasi to‘xtaydi — lid qabul qilinmaydi
    await this.affiliateStreams(res, AffiliateStreamStatus.STOPPED);
    await releaseClosedAccount(
      this.lead,
      { userId: id, role: res.role, actorId: admin.sub },
      OperatorReleaseReason.ACCOUNT_BLOCKED,
    );
    return res;
  }

  @Post('admin/users/:id/unblock')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Foydalanuvchini blokdan chiqarish' })
  @ApiCreatedResponse({ type: AdminUserDto })
  @ApiConflictResponse({ description: 'Foydalanuvchi topilmadi' })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async unblock(
    @CurrentUser() admin: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    @Ip() ip: string,
  ) {
    const res = await sendRpc(
      this.identity,
      { cmd: 'identity.user.set-blocked' },
      { actorId: admin.sub, userId: id, blocked: false },
    );
    // audit sahifalardan oldin: lead-service xato bersa ham blok auditda qoladi
    void this.audit(admin.sub, 'user.unblock', 'User', id, ip);
    // BE-27: blokdan chiqsa sahifalari qayta ochiladi (firibgarlik sababli to‘xtatilgani — yo‘q, BE-35)
    await this.affiliateStreams(res, AffiliateStreamStatus.ACTIVE);
    return res;
  }

  /**
   * Sotuvchi (AFFILIATE) bo‘lsa — sahifalar holati lead-service da. Xato yashirilmaydi: blok saqlangan, sahifalar
   * esa ochiq qolsa admin xatoni ko‘rib qayta bosadi (bloklash takrorlansa ham zarari yo‘q).
   */
  private async affiliateStreams(
    user: unknown,
    status: AffiliateStreamStatus,
  ): Promise<void> {
    const u = (user ?? {}) as { id?: string | number; role?: string };
    if (u.role !== Role.AFFILIATE || !u.id) return;
    await sendRpc(
      this.lead,
      { cmd: 'lead.affiliate.streams.set-status' },
      { affiliateId: String(u.id), status },
    );
  }

  /**
   * BE-26: xodimning 2FA sini nolga tushirish (telefon va tiklash kodlari yo‘qolgan) — sessiyalari yopiladi.
   * BE-25 (FE-15 §9): ixtiyoriy `{reason}` — audit `user.2fa.reset` `meta.reason`.
   */
  @Post('admin/users/:id/2fa/reset')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Xodim 2FA sini nolga tushirish (keyingi kirishda qayta ulaydi)',
  })
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: { reset: { type: 'boolean', example: true } },
      example: { reset: true },
    },
  })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  @ApiBody({ type: AdminTwoFactorResetDto, required: false })
  async resetTwoFactor(
    @CurrentUser() admin: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    @Ip() ip: string,
    @Body() dto?: AdminTwoFactorResetDto,
  ) {
    const res = await sendRpc(
      this.identity,
      { cmd: 'identity.2fa.reset' },
      { actorId: admin.sub, userId: id },
    );
    void this.audit(admin.sub, 'user.2fa.reset', 'User', id, ip, dto?.reason);
    return res;
  }

  /**
   * C1.31 — audit sink'ga best-effort yozadi (xatoda amalni buzmaydi). BE-55: sabab bo‘lsa `meta.reason`.
   * Promise hech qachon rad etilmaydi: kutish ham (blok), kutmaslik ham (`void`) mumkin.
   */
  private audit(
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    ip?: string,
    reason?: string,
  ): Promise<void> {
    const meta = reason ? { reason, ip: ip ?? null } : { ip: ip ?? null };
    return sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      { actorId, action, entityType, entityId, meta },
    ).then(
      () => undefined,
      () => undefined,
    );
  }
}
