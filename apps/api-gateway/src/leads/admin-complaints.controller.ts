import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CloseComplaintDto,
  ComplaintDto,
  ComplaintErrorCode,
  ComplaintMeasure,
  ComplaintPageDto,
  ComplaintQueryDto,
  ComplaintSource,
  ComplaintStatus,
  CreateComplaintDto,
  CurrentUser,
  JwtUser,
  LEAD_COMPLAINT_RPC,
  OperatorReleaseReason,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { writeAudit } from '../admin/audit-write';
import { deleteCreative } from '../admin/creative-delete';
import { releaseClosedAccount } from '../admin/release-role-changed';
import { ParseLeadIdPipe } from './lead-id.pipe';

/**
 * BE-67: mijoz shikoyatlari (TZ 7 «Aldovli reklama»; №109, №178). Operator lid kartasidan (yoki buyurtma bo‘yicha),
 * nazoratchi va admin yozadi; ro‘yxat, ko‘rish va izoh bilan yopish — faqat ADMIN va SUPERADMIN (TZ 3: admin —
 * «firibgarlik nazorati»). Mijoz raqami niqoblangan. Yopish va har chora auditda (`writeAudit`, BE-27). Eski
 * `support/tickets` (xaridor yo‘li) ishlatilmaydi.
 */
@ApiTags('admin-complaints')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/complaints')
export class AdminComplaintsController {
  private readonly logger = new Logger(AdminComplaintsController.name);

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
  ) {}

  @Post()
  @Roles(Role.OPERATOR_LEAD, Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Shikoyat yozish (operator lid kartasidan, nazoratchi, admin)',
    description:
      'Lid (`leadId`) yoki liddan yaratilgan buyurtma (`orderId`) — bittasi. Sotuvchi, sahifa va mahsulot liddan olinadi ' +
      '(sotuvchisiz lid — 409 COMPLAINT_NO_AFFILIATE). Kreativ ixtiyoriy — lid mahsulotiniki bo‘lsin (aks holda 400). ' +
      'Manba rolga qarab: operator — OPERATOR_CALL, nazoratchi — SUPERVISOR, admin — `source` (sukut SUPERVISOR; sayt ' +
      'aloqa formasidan kelganini SITE_FORM bilan kiritadi). Sotuvchi bo‘yicha 30 kunda 3 ta shikoyat — firibgarlik ' +
      'markazida MISLEADING_AD hodisasi (signal) [taklif].',
  })
  @ApiCreatedResponse({ type: ComplaintDto })
  @ApiBadRequestResponse({
    description:
      'Matn yo‘q, leadId/orderId ikkalasi yoki hech biri, kreativ boshqa mahsulotniki',
  })
  @ApiNotFoundResponse({ description: 'Lid yoki buyurtma topilmadi' })
  @ApiConflictResponse({ description: 'COMPLAINT_NO_AFFILIATE' })
  @ApiForbiddenResponse({ description: 'Sotuvchi, ombor, moliya va boshqalar' })
  create(
    @CurrentUser() user: JwtUser,
    @Body() dto: CreateComplaintDto,
  ): Promise<ComplaintDto> {
    return sendRpc(
      this.lead,
      { cmd: LEAD_COMPLAINT_RPC.CREATE },
      {
        actorId: user.sub,
        source: sourceOf(user.role, dto.source),
        leadId: dto.leadId,
        orderId: dto.orderId,
        creativeId: dto.creativeId,
        text: dto.text,
      },
    );
  }

  @Get()
  @ApiOperation({
    summary:
      'Shikoyatlar ro‘yxati: holat, sotuvchi, tasdiqlangani va sana bo‘yicha',
    description:
      'Yangi birinchi. Har qatorda sotuvchi, sahifa (oqim), kreativ va choralar; mijoz raqami niqoblangan (****4567). ' +
      'Sayt formasidan kelgani (`SITE_FORM`, BE-137) lidsiz yoki sotuvchisiz bo‘lishi mumkin — `leadId`, `affiliateId`, ' +
      '`productId`, `createdBy` null; `verified: false` — kim yuborgani tasdiqlanmagan.',
  })
  @ApiOkResponse({ type: ComplaintPageDto })
  list(@Query() query: ComplaintQueryDto): Promise<ComplaintPageDto> {
    return sendRpc(this.lead, { cmd: LEAD_COMPLAINT_RPC.LIST }, { query });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Shikoyat (mijoz raqami niqoblangan)' })
  @ApiOkResponse({ type: ComplaintDto })
  @ApiNotFoundResponse({ description: 'Shikoyat topilmadi' })
  get(@Param('id', ParseLeadIdPipe) id: string): Promise<ComplaintDto> {
    return sendRpc(this.lead, { cmd: LEAD_COMPLAINT_RPC.GET }, { id });
  }

  @Post(':id/review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '«Ko‘rilmoqda»: yangi shikoyatni ko‘rib chiqishga olish',
  })
  @ApiOkResponse({ type: ComplaintDto })
  @ApiNotFoundResponse({ description: 'Shikoyat topilmadi' })
  @ApiConflictResponse({
    description:
      'COMPLAINT_STATUS_CONFLICT — allaqachon ko‘rilmoqda yoki yopilgan',
  })
  review(
    @CurrentUser('sub') actorId: string,
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<ComplaintDto> {
    return sendRpc(
      this.lead,
      { cmd: LEAD_COMPLAINT_RPC.REVIEW },
      { id, actorId },
    );
  }

  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Izoh bilan yopish va chora',
    description:
      'Izoh majburiy (izohsiz — 400, hech narsa o‘zgarmaydi). Choralar (bir nechtasi birga, bo‘sh — chorasiz): ' +
      'REMOVE_CREATIVE — kreativ o‘chiriladi va offerdan chiqadi (avval katalogda; o‘chmasa shikoyat yopilmaydi); ' +
      'MISLEADING_AD — firibgarlik markazida hodisa ochiq qoladi (keyingi jazo o‘sha yerda); BLOCK_AFFILIATE — sahifalar ' +
      'to‘xtaydi, ushlangan haq bekor qilinadi, keyin akkaunt bloklanadi (identity; xato bo‘lsa 502). Har chora sotuvchining ' +
      'firibgarlik tarixida (`GET /admin/fraud/actions?affiliateId=`), yopish va choralar auditda.',
  })
  @ApiOkResponse({ type: ComplaintDto })
  @ApiBadRequestResponse({
    description:
      'Izoh yo‘q; COMPLAINT_MEASURE_NOT_APPLICABLE — kreativsiz shikoyatda «Kreativni o‘chirish» yoki sotuvchisiz ' +
      'shikoyatda istalgan chora (BE-137)',
  })
  @ApiNotFoundResponse({ description: 'Shikoyat topilmadi' })
  @ApiConflictResponse({
    description: 'COMPLAINT_STATUS_CONFLICT — allaqachon yopilgan',
  })
  @ApiBadGatewayResponse({
    description:
      'Kreativ o‘chirilmadi (shikoyat ochiq qoladi) yoki shikoyat yopildi, lekin akkaunt bloklanmadi',
  })
  async close(
    @CurrentUser('sub') actorId: string,
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: CloseComplaintDto,
    @Ip() ip: string,
  ): Promise<ComplaintDto> {
    const measures = dto.measures ?? [];
    const reason = `Mijoz shikoyati #${id}: ${dto.comment}`;
    // Kreativ avval o‘chiriladi: o‘chmasa shikoyat ochiq qoladi va tarixda bo‘lmagan chora yozilmaydi
    if (measures.includes(ComplaintMeasure.REMOVE_CREATIVE))
      await this.removeCreative(id, actorId, reason, ip);
    const result = await sendRpc<ComplaintDto>(
      this.lead,
      { cmd: LEAD_COMPLAINT_RPC.CLOSE },
      { id, actorId, comment: dto.comment, measures },
    );
    await writeAudit(this.identity, {
      actorId,
      action: 'complaint.close',
      entityType: 'Complaint',
      entityId: id,
      ip,
      meta: {
        comment: result.closeComment,
        measures: result.measures,
        affiliateId: result.affiliateId,
        streamId: result.stream?.id ?? null,
        leadId: result.leadId,
        creativeId: result.creativeId,
        fraudIncidentId: result.fraudIncidentId,
      },
    });
    // BE-137: sotuvchisiz shikoyatda bu chorani lead-service 400 bilan rad etadi
    if (
      measures.includes(ComplaintMeasure.BLOCK_AFFILIATE) &&
      result.affiliateId
    ) {
      let blockedRole: Role | undefined;
      try {
        const user = await sendRpc<{ role?: Role }>(
          this.identity,
          { cmd: 'identity.user.set-blocked' },
          { actorId, userId: result.affiliateId, blocked: true },
        );
        blockedRole = user.role;
      } catch {
        throw new BadGatewayException(
          'Shikoyat yopildi, sahifalar to‘xtatildi va chora tarixga yozildi, lekin akkaunt bloklanmadi — «Foydalanuvchilar» bo‘limida bloklang',
        );
      }
      await writeAudit(this.identity, {
        actorId,
        action: 'user.block',
        entityType: 'User',
        entityId: result.affiliateId,
        ip,
        meta: { reason, complaintId: id },
      });
      // sahifalari bor eski sotuvchi endi lid bilan ishlaydigan xodim bo‘lishi mumkin
      await releaseClosedAccount(
        this.lead,
        { userId: result.affiliateId, role: blockedRole, actorId },
        OperatorReleaseReason.ACCOUNT_BLOCKED,
      );
    }
    return result;
  }

  /**
   * TC2: kreativ katalogda o‘chadi (offerdan chiqadi) va fayli o‘chiriladi — admin kreativlar bo‘limidagi bilan bir yo‘l;
   * mahsulot auditida `creative.delete`. Katalog 404 — kreativ allaqachon o‘chirilgan (offerda yo‘q): yopish davom etadi;
   * katalog ishlamasa — 502, shikoyat ochiq qoladi va chora tarixga yozilmaydi.
   */
  private async removeCreative(
    id: string,
    actorId: string,
    reason: string,
    ip: string,
  ): Promise<void> {
    const current = await sendRpc<ComplaintDto>(
      this.lead,
      { cmd: LEAD_COMPLAINT_RPC.GET },
      { id },
    );
    if (current.status === ComplaintStatus.CLOSED)
      throw new ConflictException({
        message: 'Shikoyat allaqachon yopilgan',
        errorCode: ComplaintErrorCode.COMPLAINT_STATUS_CONFLICT,
      });
    if (!current.creativeId || !current.productId)
      throw new BadRequestException({
        message: 'Shikoyatda kreativ yo‘q — «Kreativni o‘chirish» mumkin emas',
        errorCode: ComplaintErrorCode.COMPLAINT_MEASURE_NOT_APPLICABLE,
      });
    try {
      const deleted = await deleteCreative(
        this.catalog,
        this.files,
        { productId: current.productId, creativeId: current.creativeId },
        this.logger,
      );
      await writeAudit(this.identity, {
        actorId,
        action: 'creative.delete',
        entityType: 'Product',
        entityId: current.productId,
        ip,
        meta: {
          creativeId: deleted.id,
          type: deleted.type ?? null,
          reason,
          complaintId: id,
        },
      });
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 500;
      if (status === 404) return;
      if (status < 500) throw error;
      throw new BadGatewayException(
        'Kreativ o‘chirilmadi (katalog javob bermadi) — shikoyat yopilmadi, qayta urinib ko‘ring',
      );
    }
  }
}

/** Manba rolga qarab: operator va nazoratchi o‘zinikini tanlamaydi; admin — berilgani yoki SUPERVISOR. */
function sourceOf(role: Role, requested?: ComplaintSource): ComplaintSource {
  if (role === Role.OPERATOR_LEAD) return ComplaintSource.OPERATOR_CALL;
  if (role === Role.SUPERVISOR) return ComplaintSource.SUPERVISOR;
  return requested ?? ComplaintSource.SUPERVISOR;
}
