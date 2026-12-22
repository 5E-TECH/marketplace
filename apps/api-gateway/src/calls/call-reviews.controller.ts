import {
  Body,
  Controller,
  Get,
  Inject,
  Ip,
  Logger,
  Param,
  Post,
  Put,
  Query,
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
  AuthErrorResponseDto,
  CALL_REVIEW_RPC,
  CallReviewDto,
  CallReviewListQueryDto,
  CallReviewPageDto,
  CallReviewQuotaDto,
  CallReviewQuotaQueryDto,
  CallReviewTemplateDto,
  CreateCallReviewDto,
  CurrentUser,
  JwtUser,
  OperatorCallReviewListQueryDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SetCallReviewTemplateDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

/** Baholaydiganlar va kvotani ko‘radiganlar (TZ TEL-12: nazoratchi; admin va superadmin — nazorat uchun). */
const REVIEWER_ROLES = [Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN] as const;

/** Admin auditi (ADM-6): yozilmasa ham asosiy amal bekor qilinmaydi — xato logga. */
function audit(
  identity: ClientProxy,
  logger: Logger,
  entry: {
    actorId: string;
    action: string;
    entityType: string;
    entityId: string;
    meta: Record<string, unknown>;
  },
): void {
  void sendRpc(identity, { cmd: 'identity.audit.log' }, entry).catch(
    (error: Error) =>
      logger.error(
        `Audit yozilmadi (${entry.action}, ${entry.entityType} ${entry.entityId}): ${error?.message}`,
      ),
  );
}

/**
 * BE-89 (TZ TEL-12): baholash varaqasi shabloni — admin kiritadi va o‘zgartiradi (ega qarori 2026-12-22). Har saqlash
 * yangi versiya; eski baholar eski versiya bilan qoladi. Har o‘zgarish auditda (`call_review.template.update`).
 */
@ApiTags('call-reviews')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/call-review-template')
export class AdminCallReviewTemplateController {
  private readonly logger = new Logger(AdminCallReviewTemplateController.name);

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('versions')
  @ApiOperation({
    summary: 'Varaqa versiyalari (yangisi birinchi)',
    description:
      'Birinchisi — hozirgi (`current: true`). Hali kiritilmagan — bo‘sh ro‘yxat.',
  })
  @ApiOkResponse({ type: [CallReviewTemplateDto] })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  versions(): Promise<CallReviewTemplateDto[]> {
    return sendRpc(this.lead, { cmd: CALL_REVIEW_RPC.TEMPLATE_VERSIONS }, {});
  }

  @Put()
  @ApiOperation({
    summary: 'Varaqani saqlash (yangi versiya)',
    description:
      'Mezonlar: kalit, nom, og‘irlik (1–100), eng yuqori ball (1–10); 1–20 ta, kalit takrorlanmaydi. Oldingi versiya va ' +
      'unga yozilgan baholar o‘zgarmaydi.',
  })
  @ApiOkResponse({ type: CallReviewTemplateDto })
  @ApiBadRequestResponse({
    description: 'Mezonlar noto‘g‘ri yoki kalit takrorlangan',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async set(
    @Body() dto: SetCallReviewTemplateDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<CallReviewTemplateDto> {
    const saved = await sendRpc<CallReviewTemplateDto>(
      this.lead,
      { cmd: CALL_REVIEW_RPC.TEMPLATE_SET },
      { dto, actorId: admin.sub },
    );
    audit(this.identity, this.logger, {
      actorId: admin.sub,
      action: 'call_review.template.update',
      entityType: 'CallReviewTemplate',
      entityId: saved.id,
      meta: {
        version: saved.version,
        criteria: saved.criteria,
        ip: ip ?? null,
      },
    });
    return saved;
  }
}

/**
 * BE-89: baholar, varaqa va haftalik kvota. Ro‘yxat va kvota — nazoratchi, admin, superadmin; bitta baho — operator
 * ham, lekin faqat o‘ziniki (boshqasi 403 — lead-service tekshiradi).
 */
@ApiTags('call-reviews')
@ApiBearerAuth()
@Controller('call-reviews')
export class CallReviewsController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  @Get('template')
  @Roles(...REVIEWER_ROLES)
  @ApiOperation({
    summary: 'Hozirgi baholash varaqasi',
    description:
      '`id` ni bahoga `templateId` qilib yuboring — varaqa o‘zgargan bo‘lsa 409.',
  })
  @ApiOkResponse({ type: CallReviewTemplateDto })
  @ApiNotFoundResponse({
    description: 'CALL_REVIEW_TEMPLATE_MISSING — varaqa hali kiritilmagan',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  template(): Promise<CallReviewTemplateDto> {
    return sendRpc(this.lead, { cmd: CALL_REVIEW_RPC.TEMPLATE_GET }, {});
  }

  @Get('quota')
  @Roles(...REVIEWER_ROLES)
  @ApiOperation({
    summary: 'Haftalik kvota: har operatorga kamida 5 baho (TEL-12)',
    description:
      'Toshkent haftasi (dushanba–yakshanba). Shu haftada suhbat bo‘lgan qo‘ng‘irog‘i yoki bahosi bor operatorlar; ' +
      'hafta tugagan va kvota bajarilmagan — `warning: true` (hafta yakunida nazoratchi va adminga panel xabari ham).',
  })
  @ApiOkResponse({ type: CallReviewQuotaDto })
  @ApiBadRequestResponse({ description: 'week — YYYY-MM-DD emas' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  quota(@Query() query: CallReviewQuotaQueryDto): Promise<CallReviewQuotaDto> {
    return sendRpc(this.lead, { cmd: CALL_REVIEW_RPC.QUOTA }, { query });
  }

  @Get()
  @Roles(...REVIEWER_ROLES)
  @ApiOperation({
    summary: 'Baholar ro‘yxati (yangisi birinchi)',
    description: 'Operator va hafta (Toshkent) bo‘yicha.',
  })
  @ApiOkResponse({ type: CallReviewPageDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  list(@Query() query: CallReviewListQueryDto): Promise<CallReviewPageDto> {
    return sendRpc(this.lead, { cmd: CALL_REVIEW_RPC.LIST }, { query });
  }

  @Get(':id')
  @Roles(Role.OPERATOR_LEAD, ...REVIEWER_ROLES)
  @ApiOperation({
    summary: 'Bitta baho (varaqa versiyasi va mezon ballari bilan)',
    description: 'Operator — faqat o‘z bahosi.',
  })
  @ApiOkResponse({ type: CallReviewDto })
  @ApiForbiddenResponse({ description: 'Boshqa operatorning bahosi' })
  @ApiNotFoundResponse({ description: 'Baho topilmadi' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  get(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() user: JwtUser,
  ): Promise<CallReviewDto> {
    return sendRpc(
      this.lead,
      { cmd: CALL_REVIEW_RPC.GET },
      { id, actor: { userId: user.sub, role: user.role } },
    );
  }
}

/** BE-89: nazoratchi qo‘ng‘iroq yozuvini varaqa bo‘yicha baholaydi (bir qo‘ng‘iroq — bitta baho). Auditda. */
@ApiTags('call-reviews')
@ApiBearerAuth()
@Roles(...REVIEWER_ROLES)
@Controller('calls')
export class CallReviewCreateController {
  private readonly logger = new Logger(CallReviewCreateController.name);

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Post(':id/review')
  @ApiOperation({
    summary: 'Qo‘ng‘iroqni baholash',
    description:
      'Hozirgi varaqaning har mezoniga ball (0–maxScore) va izoh. Faqat suhbat bo‘lgan, yozuvi saqlangan qo‘ng‘iroq; ' +
      'o‘z qo‘ng‘irog‘i baholanmaydi. Umumiy ball 0–100 — operator reytingiga (`GET /operator/stats` → `qualityScore`).',
  })
  @ApiCreatedResponse({ type: CallReviewDto })
  @ApiBadRequestResponse({
    description:
      'Ball mezonlarga mos emas (yetishmaydi, ortiqcha yoki chegaradan tashqari)',
  })
  @ApiForbiddenResponse({ description: 'O‘z qo‘ng‘irog‘ini baholash' })
  @ApiNotFoundResponse({ description: 'Qo‘ng‘iroq topilmadi' })
  @ApiConflictResponse({
    description:
      'CALL_REVIEW_EXISTS — allaqachon baholangan; CALL_NOT_REVIEWABLE — suhbat yoki yozuv yo‘q; ' +
      'CALL_REVIEW_TEMPLATE_MISSING — varaqa yo‘q; CALL_REVIEW_TEMPLATE_CHANGED — varaqa o‘zgargan',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  async create(
    @Param('id', ParseLeadIdPipe) callId: string,
    @Body() dto: CreateCallReviewDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<CallReviewDto> {
    const review = await sendRpc<CallReviewDto>(
      this.lead,
      { cmd: CALL_REVIEW_RPC.CREATE },
      { callId, actorId: user.sub, dto },
    );
    audit(this.identity, this.logger, {
      actorId: user.sub,
      action: 'call.review.create',
      entityType: 'Call',
      entityId: callId,
      meta: {
        reviewId: review.id,
        operatorId: review.operatorId,
        templateVersion: review.templateVersion,
        total: review.total,
        ip: ip ?? null,
      },
    });
    return review;
  }
}

/** BE-89: operator (va qo‘ng‘iroq qiladigan nazoratchi) o‘z baholarini ko‘radi — ID tokendan. */
@ApiTags('call-reviews')
@ApiBearerAuth()
@Roles(Role.OPERATOR_LEAD, Role.SUPERVISOR)
@Controller('operator/call-reviews')
export class OperatorCallReviewsController {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  @Get()
  @ApiOperation({
    summary: 'Mening qo‘ng‘iroq baholarim (yangisi birinchi)',
    description: 'Faqat o‘z baholari; hafta (Toshkent) bo‘yicha filtr.',
  })
  @ApiOkResponse({ type: CallReviewPageDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  list(
    @Query() query: OperatorCallReviewListQueryDto,
    @CurrentUser('sub') operatorId: string,
  ): Promise<CallReviewPageDto> {
    return sendRpc(
      this.lead,
      { cmd: CALL_REVIEW_RPC.LIST },
      { query, ownerId: operatorId },
    );
  }
}
