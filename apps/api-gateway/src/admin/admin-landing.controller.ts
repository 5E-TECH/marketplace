import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdminLandingPageDto,
  AdminLandingQueryDto,
  AdminLandingVersionDto,
  CurrentUser,
  JwtUser,
  LANDING_BUILDER_RPC,
  RejectLandingDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

/**
 * BE-116 (TZ LID-7, ADM-1): sotuvchi landinglari moderatsiyasi — admin va superadmin. Tasdiq va rad auditda
 * (`lead.landing.approve`, `lead.landing.reject`). BAD mahsulot belgisi (`productIsBad`) — davolash va’dalari qoidasi
 * (EQ-10) qaror qilinguncha moderator qo‘lda tekshiradi.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/landings')
export class AdminLandingController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Landing versiyalari (sukut — moderatsiya navbati)',
    description:
      '`status` sukut bo‘yicha PENDING — eng oldin yuborilgani tepada; boshqa holatlar — yangisi tepada. Sahifa ' +
      '(`limit` ≤ 100).',
  })
  @ApiOkResponse({ type: AdminLandingPageDto })
  list(@Query() query: AdminLandingQueryDto): Promise<AdminLandingPageDto> {
    return sendRpc(
      this.lead,
      { cmd: LANDING_BUILDER_RPC.ADMIN_LIST },
      { query },
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'Landing versiyasi: bloklar, sahifa va mahsulot' })
  @ApiOkResponse({ type: AdminLandingVersionDto })
  @ApiNotFoundResponse({ description: 'Landing versiyasi topilmadi' })
  get(
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<AdminLandingVersionDto> {
    return sendRpc(this.lead, { cmd: LANDING_BUILDER_RPC.ADMIN_GET }, { id });
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Tasdiqlash — ochiq sahifada shu versiya ko‘rinadi',
  })
  @ApiOkResponse({ type: AdminLandingVersionDto })
  @ApiConflictResponse({ description: 'Versiya moderatsiyada emas' })
  async approve(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<AdminLandingVersionDto> {
    const version = await sendRpc<AdminLandingVersionDto>(
      this.lead,
      { cmd: LANDING_BUILDER_RPC.APPROVE },
      { id, actorId: user.sub },
    );
    this.audit(user.sub, 'lead.landing.approve', version, ip, null);
    return version;
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rad etish (sabab sotuvchiga ko‘rinadi)',
    description:
      'Sotuvchi tuzatib yangi versiya yuboradi; ochiq sahifada oldingi tasdiqlangan versiya qoladi.',
  })
  @ApiOkResponse({ type: AdminLandingVersionDto })
  @ApiConflictResponse({ description: 'Versiya moderatsiyada emas' })
  async reject(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: RejectLandingDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<AdminLandingVersionDto> {
    const version = await sendRpc<AdminLandingVersionDto>(
      this.lead,
      { cmd: LANDING_BUILDER_RPC.REJECT },
      { id, reason: dto.reason, actorId: user.sub },
    );
    this.audit(user.sub, 'lead.landing.reject', version, ip, dto.reason);
    return version;
  }

  private audit(
    actorId: string,
    action: string,
    version: AdminLandingVersionDto,
    ip: string | undefined,
    reason: string | null,
  ): void {
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId,
        action,
        entityType: 'LandingVersion',
        entityId: version.id,
        meta: {
          streamId: version.streamId,
          streamCode: version.streamCode,
          version: version.version,
          affiliateId: version.affiliateId,
          reason,
          ip: ip ?? null,
        },
      },
    ).catch(() => undefined);
  }
}
