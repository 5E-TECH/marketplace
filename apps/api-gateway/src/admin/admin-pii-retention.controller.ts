import { Body, Controller, Get, Inject, Ip, Put } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  PII_RETENTION_AUDIT,
  PII_RETENTION_ENTITY,
  PII_RETENTION_RPC,
  PiiRetentionSetResult,
  PiiRetentionSettingDto,
  Role,
  Roles,
  RmqClient,
  sendRpc,
  UpdatePiiRetentionDto,
} from '@app/common';
import { writeAudit } from './audit-write';

/**
 * BE-127 (TZ T8 «Shaxsiy ma’lumot»): muddati o‘tgan lid va buyurtmalarda mijoz ismi, telefoni va manzilini niqoblash
 * sozlamasi. Sukut: o‘chiq, muddatlar bo‘sh (ega qarori 2026-12-22 — EQ-35 gacha hech bir yozuv o‘zgarmaydi).
 */
@ApiTags('admin-settings')
@ApiBearerAuth()
@Controller('admin/settings/pii-retention')
export class AdminPiiRetentionController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Shaxsiy ma’lumotni saqlash muddati va niqoblash holati',
  })
  @ApiOkResponse({ type: PiiRetentionSettingDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  get(): Promise<PiiRetentionSettingDto> {
    return sendRpc(this.lead, { cmd: PII_RETENTION_RPC.GET }, {});
  }

  @Put()
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Niqoblashni yoqish/o‘chirish va muddatlar (superadmin)',
    description:
      'DIQQAT: niqoblangan ism, telefon va manzil tiklanmaydi. Yoqilgandan keyin jarayon har kecha (Toshkent 03:40 va ' +
      '04:10) muddati o‘tgan yozuvlarni niqoblaydi; nizoli buyurtma muddati uzayadi, summa va statistika o‘zgarmaydi. ' +
      'O‘chirilsa — keyingi partiyadan oldin to‘xtaydi. To‘rttala maydon ham yuboriladi; asos (`comment`) auditga yoziladi.',
  })
  @ApiOkResponse({ type: PiiRetentionSettingDto })
  @ApiBadRequestResponse({
    description:
      'Muddat chegaradan tashqari, yoqish uchun muddat yo‘q yoki asos yo‘q',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async set(
    @Body() dto: UpdatePiiRetentionDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<PiiRetentionSettingDto> {
    const { before, after } = await sendRpc<PiiRetentionSetResult>(
      this.lead,
      { cmd: PII_RETENTION_RPC.SET },
      {
        enabled: dto.enabled,
        leadRetentionDays: dto.leadRetentionDays,
        orderRetentionDays: dto.orderRetentionDays,
        comment: dto.comment,
        actorId: String(user.sub),
      },
    );
    await writeAudit(this.identity, {
      actorId: String(user.sub),
      action: PII_RETENTION_AUDIT.UPDATE,
      entityType: PII_RETENTION_ENTITY,
      entityId: 'setting',
      ip,
      meta: {
        before: valuesOf(before),
        after: valuesOf(after),
        comment: dto.comment,
      },
    });
    return after;
  }
}

const valuesOf = (s: PiiRetentionSettingDto) => ({
  enabled: s.enabled,
  leadRetentionDays: s.leadRetentionDays,
  orderRetentionDays: s.orderRetentionDays,
});
