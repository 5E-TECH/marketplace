import {
  Body,
  Controller,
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
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  BroadcastDto,
  BroadcastPreviewDto,
  BroadcastPreviewResultDto,
  BroadcastSendDto,
  BroadcastsPageDto,
  BroadcastsQueryDto,
  CurrentUser,
  JwtUser,
  NotificationTemplateDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UpdateNotificationTemplateDto,
} from '@app/common';

/**
 * C6.8 — xabar shablonlari va ommaviy xabar. Shablonni ADMIN ham tahrirlaydi;
 * ommaviy xabarni faqat SUPERADMIN ko'radi va yuboradi (kuchli qurol —
 * qaytarib bo'lmaydi). Har o'zgartiruvchi amal auditga yoziladi.
 * BE-87 (ADM-7): ommaviy xabar — sotuvchilar segmentiga, offer bilan.
 */
@ApiTags('admin-notifications')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
@ApiForbiddenResponse({ type: AuthErrorResponseDto })
@Controller('admin')
export class AdminNotificationsController {
  constructor(
    @Inject(RmqClient.NOTIFICATION) private readonly notifications: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('notifications/templates')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Avtomatik xabar shablonlari' })
  @ApiOkResponse({ type: [NotificationTemplateDto] })
  templates() {
    return sendRpc(
      this.notifications,
      { cmd: 'notification.admin.templates.list' },
      {},
    );
  }

  @Patch('notifications/templates/:key')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Shablonni tahrirlash',
    description:
      'Faqat shablon `variables` ro‘yxatidagi `{nomi}` o‘zgaruvchilari; ' +
      'boshqasi 400. Keyingi xabardan boshlab ishlatiladi.',
  })
  @ApiOkResponse({ type: NotificationTemplateDto })
  @ApiNotFoundResponse({ type: AuthErrorResponseDto })
  async updateTemplate(
    @Param('key') key: string,
    @Body() dto: UpdateNotificationTemplateDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc(
      this.notifications,
      { cmd: 'notification.admin.templates.update' },
      { key, dto, actorId: admin.sub },
    );
    this.audit(
      admin.sub,
      'notification.template.update',
      'NotificationTemplate',
      key,
      ip,
      dto,
    );
    return result;
  }

  @Post('notifications/templates/:key/reset')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Shablonni standart matnga qaytarish' })
  @ApiOkResponse({ type: NotificationTemplateDto })
  @ApiNotFoundResponse({ type: AuthErrorResponseDto })
  async resetTemplate(
    @Param('key') key: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc(
      this.notifications,
      { cmd: 'notification.admin.templates.reset' },
      { key },
    );
    this.audit(
      admin.sub,
      'notification.template.reset',
      'NotificationTemplate',
      key,
      ip,
      {},
    );
    return result;
  }

  @Post('broadcast/preview')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Ommaviy xabarni oldindan ko‘rish (sotuvchilar segmenti)',
    description:
      'BE-87: segmentdagi sotuvchilar sonini (`recipientsCount`) va `previewToken` ni qaytaradi. Hech narsa ' +
      'yuborilmaydi. Segment: `activeDays` (oxirgi N kunda lid), `categoryId` (kategoriya offeriga sahifa), ' +
      '`quality` (OK/LOW/NOT_RATED), `registeredFrom`/`registeredTo` — VA bilan. SMS tanlangan va hozir ' +
      '18:00–09:00 (Toshkent) bo‘lsa — `smsDeferredUntil`. Offer sotuvchilarga ochiq bo‘lmasa yoki kategoriya ' +
      'topilmasa — 400/404.',
  })
  @ApiOkResponse({ type: BroadcastPreviewResultDto })
  @ApiBadRequestResponse({ type: AuthErrorResponseDto })
  @ApiNotFoundResponse({ type: AuthErrorResponseDto })
  preview(@Body() dto: BroadcastPreviewDto) {
    return sendRpc(
      this.notifications,
      { cmd: 'notification.admin.broadcast.preview' },
      { dto },
    );
  }

  @Post('broadcast')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Ommaviy xabar yuborish (faqat SUPERADMIN)',
    description:
      'Faqat `preview` bergan token bilan: tokensiz yoki noto‘g‘ri shakldagi token — 400; xabar, segment, offer ' +
      'yoki segmentdagi sotuvchilar soni o‘zgargan bo‘lsa 409 (qayta ko‘rib chiqing). Bir xil token ikkinchi marta ' +
      'yubormaydi (`idempotent: true`); bir xabar bir sotuvchiga bir marta. Kabinet xabari doim; SMS 18:00–09:00 ' +
      '(Toshkent) da ertasi 09:00 ga suriladi. Yuborish fonda — holati `GET /admin/broadcasts` da.',
  })
  @ApiAcceptedResponse({ type: BroadcastDto })
  @ApiBadRequestResponse({ type: AuthErrorResponseDto })
  @ApiConflictResponse({ type: AuthErrorResponseDto })
  async send(
    @Body() dto: BroadcastSendDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc<BroadcastDto>(
      this.notifications,
      { cmd: 'notification.admin.broadcast.send' },
      { dto, actorId: admin.sub },
    );
    if (!result.idempotent) {
      this.audit(
        admin.sub,
        'notification.broadcast.send',
        'Broadcast',
        result.id,
        ip,
        {
          segment: result.segment ?? dto.segment ?? {},
          offerId: result.offer?.id ?? null,
          channels: dto.channels ?? [],
          title: dto.title,
          recipientsCount: result.recipientsCount,
        },
      );
    }
    return result;
  }

  @Get('broadcasts')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Ommaviy xabarlar tarixi va yuborish holati' })
  @ApiOkResponse({ type: BroadcastsPageDto })
  broadcasts(@Query() query: BroadcastsQueryDto) {
    return sendRpc(
      this.notifications,
      { cmd: 'notification.admin.broadcasts.list' },
      { query },
    );
  }

  private audit(
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    ip: string,
    meta: object,
  ) {
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId,
        action,
        entityType,
        entityId,
        meta: { ...meta, ip: ip || null },
      },
    ).catch(() => undefined);
  }
}
