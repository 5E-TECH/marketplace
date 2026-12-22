import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Ip,
  Param,
  Put,
  Query,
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
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  LEAD_DISTRIBUTION_AUDIT,
  LEAD_DISTRIBUTION_RPC,
  LeadDistributionSettingsDto,
  LeadDistributionSettingsSetResult,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SellerOwnOperatorDto,
  SetSellerOwnOperatorDto,
  UpdateLeadDistributionSettingsDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { writeAudit } from './audit-write';

/**
 * BE-82 (TZ 5-bo‘lim 16-qoida): taqsimlash sozlamalari — SELECTED → umumiy navbat muddati [taklif: 10 daqiqa] va OWN
 * rejimi bayrog‘i (EQ-23 gacha o‘chiq); sotuvchining o‘z operatorlari (BE-80 gacha superadmin biriktiradi). Admin
 * ko‘radi, superadmin o‘zgartiradi; har o‘zgarish auditda (`entityType=LeadDistribution`).
 */
@ApiTags('admin-settings')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
@ApiForbiddenResponse({ type: AuthErrorResponseDto })
@Controller('admin')
export class AdminLeadDistributionController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('settings/lead-distribution')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Lid taqsimlash sozlamalari (16-qoida)' })
  @ApiOkResponse({ type: LeadDistributionSettingsDto })
  getSettings(): Promise<LeadDistributionSettingsDto> {
    return sendRpc(this.lead, { cmd: LEAD_DISTRIBUTION_RPC.SETTINGS_GET }, {});
  }

  @Put('settings/lead-distribution')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'SELECTED muddati va OWN rejimini o‘zgartirish',
    description:
      'Berilgan maydon o‘zgaradi. Muddat navbatdagi lidlarga darhol qo‘llanadi. OWN o‘chirilsa OWN sahifa lidlari ' +
      'hamma operatorga beriladi.',
  })
  @ApiOkResponse({ type: LeadDistributionSettingsDto })
  @ApiBadRequestResponse({ description: 'Muddat chegaradan tashqari' })
  async setSettings(
    @CurrentUser() user: JwtUser,
    @Body() dto: UpdateLeadDistributionSettingsDto,
    @Ip() ip: string,
  ): Promise<LeadDistributionSettingsDto> {
    const result = await sendRpc<LeadDistributionSettingsSetResult>(
      this.lead,
      { cmd: LEAD_DISTRIBUTION_RPC.SETTINGS_SET },
      {
        selectedFallbackMinutes: dto.selectedFallbackMinutes,
        ownModeEnabled: dto.ownModeEnabled,
        actorId: user.sub,
      },
    );
    await this.audit(
      user.sub,
      LEAD_DISTRIBUTION_AUDIT.SETTINGS_UPDATE,
      'settings',
      ip,
      {
        before: result.before,
        after: result.after,
      },
    );
    return result.after;
  }

  @Get('lead-distribution/own-operators')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Sotuvchilarning o‘z operatorlari (OWN, EQ-23)' })
  @ApiQuery({ name: 'affiliateId', required: false, type: String })
  @ApiOkResponse({ type: [SellerOwnOperatorDto] })
  listOwn(
    @Query('affiliateId') affiliateId?: string,
  ): Promise<SellerOwnOperatorDto[]> {
    return sendRpc(
      this.lead,
      { cmd: LEAD_DISTRIBUTION_RPC.OWN_LIST },
      { affiliateId },
    );
  }

  @Put('lead-distribution/own-operators/:operatorId')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Operatorni sotuvchiga biriktirish (BE-80 gacha)',
    description:
      'Biriktirilgan operator faqat o‘z sotuvchisi sahifalaridan lid oladi; boshqa sotuvchilar tanlovidan chiqariladi.',
  })
  @ApiOkResponse({ type: SellerOwnOperatorDto })
  @ApiBadRequestResponse({ description: 'Faol operator yoki sotuvchi emas' })
  @ApiConflictResponse({ description: 'Boshqa sotuvchiga biriktirilgan' })
  async setOwn(
    @CurrentUser() user: JwtUser,
    @Param('operatorId', ParseLeadIdPipe) operatorId: string,
    @Body() dto: SetSellerOwnOperatorDto,
    @Ip() ip: string,
  ): Promise<SellerOwnOperatorDto> {
    const row = await sendRpc<SellerOwnOperatorDto>(
      this.lead,
      { cmd: LEAD_DISTRIBUTION_RPC.OWN_SET },
      { operatorId, affiliateId: dto.affiliateId, actorId: user.sub },
    );
    await this.audit(
      user.sub,
      LEAD_DISTRIBUTION_AUDIT.OWN_SET,
      operatorId,
      ip,
      {
        affiliateId: row.affiliateId,
      },
    );
    return row;
  }

  @Delete('lead-distribution/own-operators/:operatorId')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({ summary: 'Biriktirishni olib tashlash' })
  @ApiOkResponse({ description: '{ operatorId }' })
  @ApiNotFoundResponse({ description: 'Operator biriktirilmagan' })
  async removeOwn(
    @CurrentUser() user: JwtUser,
    @Param('operatorId', ParseLeadIdPipe) operatorId: string,
    @Ip() ip: string,
  ): Promise<{ operatorId: string }> {
    const result = await sendRpc<{ operatorId: string }>(
      this.lead,
      { cmd: LEAD_DISTRIBUTION_RPC.OWN_REMOVE },
      { operatorId },
    );
    await this.audit(
      user.sub,
      LEAD_DISTRIBUTION_AUDIT.OWN_REMOVE,
      operatorId,
      ip,
      {},
    );
    return result;
  }

  private audit(
    actorId: string,
    action: string,
    entityId: string,
    ip: string | undefined,
    meta: Record<string, unknown>,
  ): Promise<boolean> {
    return writeAudit(this.identity, {
      actorId,
      action,
      entityType: LEAD_DISTRIBUTION_AUDIT.ENTITY,
      entityId,
      meta,
      ip,
    });
  }
}
