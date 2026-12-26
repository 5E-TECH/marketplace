import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdminMarketingConsentDto,
  AdminMarketingConsentQueryDto,
  AdminMarketingConsentRevokeDto,
  CurrentUser,
  JwtUser,
  MARKETING_CONSENT_RPC,
  maskPhone,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';

/**
 * BE-108 [taklif yo‘llar]: raqamning reklama roziligi (holat, matn versiyasi, tarix — TC4) va mijoz so‘rovi bilan
 * bekor qilish. Faqat ADMIN va SUPERADMIN; bekor qilish auditda (ADM-6) va rozilik tarixida.
 */
@ApiTags('admin-marketing-consents')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/marketing-consents')
export class AdminMarketingConsentsController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Raqamning reklama roziligi va tarixi',
    description:
      '`status: null` — rozilik yozuvi yo‘q (reklama yuborilmaydi). Tarixda har berish/bekor qilish: manba, matn ' +
      'versiyasi, lid, vaqt (oxirgi 100 ta).',
  })
  @ApiOkResponse({ type: AdminMarketingConsentDto })
  @ApiBadRequestResponse({ description: 'Telefon formati noto‘g‘ri' })
  get(
    @Query() query: AdminMarketingConsentQueryDto,
  ): Promise<AdminMarketingConsentDto> {
    return sendRpc(
      this.lead,
      { cmd: MARKETING_CONSENT_RPC.ADMIN_GET },
      { phone: query.phone },
    );
  }

  @Post('revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reklama roziligini bekor qilish (mijoz so‘rovi bilan)',
    description:
      'Raqam keyingi kampaniyalarga kirmaydi. Roziligi yo‘q yoki allaqachon bekor qilingan raqam — o‘zgarishsiz holat.',
  })
  @ApiOkResponse({ type: AdminMarketingConsentDto })
  @ApiBadRequestResponse({ description: 'Telefon formati noto‘g‘ri' })
  async revoke(
    @Body() dto: AdminMarketingConsentRevokeDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AdminMarketingConsentDto> {
    const result = await sendRpc<AdminMarketingConsentDto>(
      this.lead,
      { cmd: MARKETING_CONSENT_RPC.ADMIN_REVOKE },
      { phone: dto.phone, note: dto.note ?? null, actorId: admin.sub },
    );
    // audit «best-effort» — bekor qilish rozilik tarixida baribir bor; auditda raqam niqoblangan
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: admin.sub,
        action: 'lead.marketing-consent.revoke',
        entityType: 'MarketingConsent',
        entityId: null,
        meta: { phone: maskPhone(dto.phone), ip: ip || null },
      },
    ).catch(() => undefined);
    return result;
  }
}
