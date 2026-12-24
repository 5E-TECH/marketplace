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
  CancelFraudSettingDto,
  CurrentUser,
  FRAUD_SETTING_AUDIT,
  FRAUD_SETTINGS_RPC,
  FraudSettingCancelResultDto,
  FraudSettingKey,
  FraudSettingSetResultDto,
  FraudSettingStateDto,
  JwtUser,
  Role,
  Roles,
  RmqClient,
  sendRpc,
  UpdateFraudSettingDto,
} from '@app/common';
import { writeAudit } from './audit-write';

/**
 * BE-65 (TZ 7-bo‘lim, 6.10 ADM-4; 3-bo‘lim jadvali — sozlamalarni faqat superadmin o‘zgartiradi): firibgarlik qoidalari
 * raqamlari. Admin ko‘radi, superadmin kuchga kirish vaqti va izoh bilan o‘zgartiradi yoki rejalashtirilganini bekor
 * qiladi. Shartnoma — FE-21 taklifi (`docs/api-taklif/fe-21-sozlamalar.md`), BE-48 / BE-27 sozlama naqshi. Har
 * o‘zgarish auditda: kim, qachon, eski va yangi qiymat, kuchga kirish vaqti, izoh (`entityType=FraudSetting`,
 * `entityId=<kalit>`). Ochiq hodisalar va qo‘llangan choralar o‘zgarmaydi — yangi qiymat keyingi tekshiruvdan.
 */
@ApiTags('admin-settings')
@ApiBearerAuth()
@Controller('admin/settings/fraud')
export class AdminFraudSettingsController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Firibgarlik qoidalari: amaldagi, rejalashtirilgan va oldingi qiymatlar, chegaralar',
    description:
      'Har kalit: `value` (hozir amaldagi), `current`, `scheduled` (eng yaqini birinchi), `history` (≤ 20), `group`, ' +
      '`unit`, `min`, `max`, `defaultValue`. Birinchi 9 kalit — FE-21 ekranidagilar; qolganlari BE-65 detektorlari ' +
      '(bir manzil, bir qurilma, soxta tasdiq) va 30 kunlik ushlangan haq.',
  })
  @ApiOkResponse({ type: [FraudSettingStateDto] })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  list(): Promise<FraudSettingStateDto[]> {
    return sendRpc(this.lead, { cmd: FRAUD_SETTINGS_RPC.LIST }, {});
  }

  @Put(':key')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Yangi qiymat (kuchga kirish vaqti bilan); izoh majburiy — auditga',
    description:
      'Yangi qiymat keyingi avtomatik tekshiruvdan (va lid qabulida — bir IP, qora ro‘yxat) qo‘llanadi; ochiq ' +
      'hodisalar va qo‘llangan choralar o‘zgarmaydi. Chegaradan tashqari qiymat — 400, xabar kalit nomi bilan ' +
      'boshlanadi (`details[].field` — kalit). O‘tgan vaqt — 400; shu kalitga shu vaqtga ikkinchi qiymat — 409.',
  })
  @ApiParam({ name: 'key', enum: FraudSettingKey })
  @ApiOkResponse({ type: FraudSettingSetResultDto })
  @ApiBadRequestResponse({
    description: 'Qiymat chegaradan tashqari, vaqt o‘tmishda yoki izoh yo‘q',
  })
  @ApiConflictResponse({ description: 'Shu vaqtga allaqachon kiritilgan' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async set(
    @CurrentUser() user: JwtUser,
    @Param('key', new ParseEnumPipe(FraudSettingKey))
    key: FraudSettingKey,
    @Body() dto: UpdateFraudSettingDto,
    @Ip() ip: string,
  ): Promise<FraudSettingSetResultDto> {
    const result = await sendRpc<FraudSettingSetResultDto>(
      this.lead,
      { cmd: FRAUD_SETTINGS_RPC.SET },
      {
        key,
        value: dto.value,
        effectiveFrom: dto.effectiveFrom,
        actorId: user.sub,
        comment: dto.comment,
      },
    );
    // TC2: kim (actor), qachon (yozuv vaqti), eski va yangi qiymat, kuchga kirish va izoh
    await this.audit(user.sub, FRAUD_SETTING_AUDIT.UPDATE, key, ip, {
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
  @ApiParam({ name: 'key', enum: FraudSettingKey })
  @ApiOkResponse({ type: FraudSettingCancelResultDto })
  @ApiBadRequestResponse({ description: 'Izoh yo‘q yoki vaqt noto‘g‘ri' })
  @ApiNotFoundResponse({
    description:
      'Rejalashtirilgan qiymat topilmadi yoki allaqachon kuchga kirgan',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async cancel(
    @CurrentUser() user: JwtUser,
    @Param('key', new ParseEnumPipe(FraudSettingKey))
    key: FraudSettingKey,
    @Body() dto: CancelFraudSettingDto,
    @Ip() ip: string,
  ): Promise<FraudSettingCancelResultDto> {
    const cancelled = await sendRpc<FraudSettingCancelResultDto>(
      this.lead,
      { cmd: FRAUD_SETTINGS_RPC.CANCEL },
      {
        key,
        effectiveFrom: dto.effectiveFrom,
        actorId: user.sub,
        comment: dto.comment,
      },
    );
    // bekor qilingan (eski) va o‘sha vaqtda endi amal qiladigan (yangi) qiymat
    await this.audit(user.sub, FRAUD_SETTING_AUDIT.CANCEL, key, ip, {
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
      entityType: FRAUD_SETTING_AUDIT.ENTITY,
      entityId: key,
      meta,
      ip,
    });
  }
}
