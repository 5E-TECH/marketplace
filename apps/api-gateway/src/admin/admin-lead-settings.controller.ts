import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Param,
  ParseEnumPipe,
  Post,
  Put,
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
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  CancelLeadRuleSettingDto,
  CurrentUser,
  JwtUser,
  LEAD_RULE_SETTING_AUDIT,
  LEAD_RULE_SETTINGS_RPC,
  LeadRuleSettingCancelResultDto,
  LeadRuleSettingKey,
  LeadRuleSettingSetResultDto,
  LeadRuleSettingStateDto,
  Role,
  Roles,
  RmqClient,
  sendRpc,
  UpdateLeadRuleSettingDto,
} from '@app/common';
import { writeAudit } from './audit-write';

/**
 * BE-48 (TZ 5-bo‘lim «Raqamlar admin panelda o‘zgartiriladi», 1–8-qoidalar; ADM-2; 3-bo‘lim jadvali — faqat superadmin):
 * lid qoidalari va qo‘ng‘iroq vaqti. Admin ko‘radi, superadmin kuchga kirish vaqti va izoh bilan o‘zgartiradi. Shartnoma —
 * FE-14 taklifi (`docs/api-taklif/fe-14-sozlamalar.md` 4-bo‘lim), BE-27 moliya sozlamalari naqshi. Har o‘zgarish auditda:
 * kim, qachon, eski, yangi qiymat, kuchga kirish vaqti va izoh (`entityType=LeadSetting`, `entityId=<kalit>`).
 */
@ApiTags('admin-settings')
@ApiBearerAuth()
@Controller('admin/settings/leads')
export class AdminLeadSettingsController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Lid qoidalari va qo‘ng‘iroq vaqti: amaldagi, rejalashtirilgan va oldingi qiymatlar, chegaralar',
  })
  @ApiOkResponse({ type: [LeadRuleSettingStateDto] })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  list(): Promise<LeadRuleSettingStateDto[]> {
    return sendRpc(this.lead, { cmd: LEAD_RULE_SETTINGS_RPC.LIST }, {});
  }

  @Put(':key')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Yangi qiymat (kuchga kirish vaqti bilan); izoh majburiy — auditga',
    description:
      'Yangi qiymat kuchga kirgandan keyingi bron, urinish va arizaga qo‘llanadi; mavjud bronlar va rejalangan ' +
      'qo‘ng‘iroqlar o‘zgarmaydi. Chegaradan tashqari qiymat — 400, xabar kalit nomi bilan boshlanadi ' +
      '(`details[].field` — kalit). Qo‘ng‘iroq oynasi: boshi oxiridan oldin (shu vaqtdan va keyingi rejalashtirilganlarda).',
  })
  @ApiParam({ name: 'key', enum: LeadRuleSettingKey })
  @ApiOkResponse({ type: LeadRuleSettingSetResultDto })
  @ApiBadRequestResponse({
    description:
      'Qiymat chegaradan tashqari, oyna boshi oxiridan keyin, vaqt o‘tmishda yoki izoh yo‘q',
  })
  @ApiConflictResponse({ description: 'Shu vaqtga allaqachon kiritilgan' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async set(
    @CurrentUser() user: JwtUser,
    @Param('key', new ParseEnumPipe(LeadRuleSettingKey))
    key: LeadRuleSettingKey,
    @Body() dto: UpdateLeadRuleSettingDto,
    @Ip() ip: string,
  ): Promise<LeadRuleSettingSetResultDto> {
    const result = await sendRpc<LeadRuleSettingSetResultDto>(
      this.lead,
      { cmd: LEAD_RULE_SETTINGS_RPC.SET },
      {
        key,
        value: dto.value,
        effectiveFrom: dto.effectiveFrom,
        actorId: user.sub,
        comment: dto.comment,
      },
    );
    // TC6: kim (actor), qachon (yozuv vaqti), eski va yangi qiymat, kuchga kirish va izoh
    await this.audit(user.sub, LEAD_RULE_SETTING_AUDIT.UPDATE, key, ip, {
      before: result.before,
      after: result.after,
      effectiveFrom: result.effectiveFrom,
      comment: dto.comment,
    });
    return result;
  }

  @Post(':key/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Hali kuchga kirmagan rejalashtirilgan qiymatni bekor qilish; izoh majburiy — auditga',
  })
  @ApiParam({ name: 'key', enum: LeadRuleSettingKey })
  @ApiOkResponse({ type: LeadRuleSettingCancelResultDto })
  @ApiBadRequestResponse({
    description:
      'Bekor qilinsa qo‘ng‘iroq oynasi boshi oxiridan keyin qoladi yoki izoh yo‘q',
  })
  @ApiNotFoundResponse({
    description:
      'Rejalashtirilgan qiymat topilmadi yoki allaqachon kuchga kirgan',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async cancel(
    @CurrentUser() user: JwtUser,
    @Param('key', new ParseEnumPipe(LeadRuleSettingKey))
    key: LeadRuleSettingKey,
    @Body() dto: CancelLeadRuleSettingDto,
    @Ip() ip: string,
  ): Promise<LeadRuleSettingCancelResultDto> {
    const cancelled = await sendRpc<LeadRuleSettingCancelResultDto>(
      this.lead,
      { cmd: LEAD_RULE_SETTINGS_RPC.CANCEL },
      {
        key,
        effectiveFrom: dto.effectiveFrom,
        actorId: user.sub,
        comment: dto.comment,
      },
    );
    // bekor qilingan (eski) va o‘sha vaqtda endi amal qiladigan (yangi) qiymat
    await this.audit(user.sub, LEAD_RULE_SETTING_AUDIT.CANCEL, key, ip, {
      before: cancelled.value,
      after: cancelled.restoredValue,
      effectiveFrom: cancelled.effectiveFrom,
      comment: dto.comment,
    });
    return cancelled;
  }

  /** Audit — sozlama saqlangandan keyin, kutib (BE-27 `writeAudit`: bir marta qayta urinish, xato logda). */
  private audit(
    actorId: string,
    action: string,
    key: string,
    ip: string | undefined,
    meta: Record<string, unknown>,
  ): Promise<boolean> {
    return writeAudit(this.identity, {
      actorId,
      action,
      entityType: LEAD_RULE_SETTING_AUDIT.ENTITY,
      entityId: key,
      meta,
      ip,
    });
  }
}
