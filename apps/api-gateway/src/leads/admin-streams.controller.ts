import {
  Body,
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
  ServiceUnavailableException,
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
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  ADMIN_STREAM_RPC,
  AdminStreamChangeResult,
  AdminStreamDto,
  AdminStreamResumeBodyDto,
  AdminStreamResumeRpc,
  AdminStreamsPageDto,
  AdminStreamsQueryDto,
  AdminStreamStopBodyDto,
  AdminStreamStopRpc,
  AuthErrorResponseDto,
  CurrentUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from './lead-id.pipe';
import { LandingRevalidateService } from './landing-revalidate.service';

/** Qayta ochishda lead identity dan sotuvchi blokini so‘raydi; javob bo‘lmasa sahifa o‘zgarmaydi (503). */
const RESUME_IDENTITY_UNAVAILABLE =
  'Sotuvchi holatini tekshirib bo‘lmadi — sahifa o‘zgarmadi, birozdan so‘ng qayta urinib ko‘ring';

/**
 * BE-55: admin — sotuvchi sahifalari (oqimlar) ro‘yxati, sabab bilan to‘xtatish va qayta ochish. Faqat ADMIN va
 * SUPERADMIN. To‘xtatilgan sahifa landingda «qabul qilinmaydi» (NOT_ACCEPTED), yangi lid — 409 LANDING_NOT_OPEN.
 * Muvaffaqiyatdan keyin: audit (sabab bilan; yozilmasa — faqat log) va landing keshini yangilash so‘rovi (SF-03).
 */
@ApiTags('admin-streams')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/streams')
export class AdminStreamsController {
  private readonly logger = new Logger(AdminStreamsController.name);

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly landing: LandingRevalidateService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Sotuvchi sahifalari: sotuvchi, mahsulot, holat va kod bo‘yicha',
    description:
      'Yangilari oldin, o‘chirilganlar kirmaydi. `stop` — nima sababdan yopiq: ADMIN (to‘xtatgan, sabab), FRAUD (firibgarlik qarori) yoki SELLER_BLOCKED (sotuvchi bloklangan); faol sahifada null.',
  })
  @ApiOkResponse({ type: AdminStreamsPageDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  list(@Query() query: AdminStreamsQueryDto): Promise<AdminStreamsPageDto> {
    return sendRpc(this.lead, { cmd: ADMIN_STREAM_RPC.LIST }, { query });
  }

  @Post(':id/stop')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sahifani sabab bilan to‘xtatish',
    description:
      'Sabab majburiy (1–500 belgi): firibgarlik markazi choralarida va auditda ko‘rinadi. Sotuvchi blokdan chiqarilsa ham admin to‘xtatgan sahifa yopiq qoladi.',
  })
  @ApiOkResponse({ type: AdminStreamDto })
  @ApiBadRequestResponse({ description: 'reason sabab majburiy' })
  @ApiNotFoundResponse({ description: 'Sahifa topilmadi' })
  @ApiConflictResponse({
    description: 'STREAM_ALREADY_STOPPED — sahifa allaqachon to‘xtatilgan',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async stop(
    @CurrentUser('sub') actorId: string,
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() body: AdminStreamStopBodyDto,
    @Ip() ip: string,
  ): Promise<AdminStreamDto> {
    const payload: AdminStreamStopRpc = {
      actorId,
      streamId: id,
      reason: body.reason,
    };
    const result = await sendRpc<AdminStreamChangeResult>(
      this.lead,
      { cmd: ADMIN_STREAM_RPC.STOP },
      payload,
    );
    await this.after('stream.stop', actorId, id, result, ip, {
      reason: body.reason,
    });
    return result.stream;
  }

  @Post(':id/resume')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'To‘xtatilgan sahifani sabab bilan qayta ochish',
    description:
      'Firibgarlik qarori bilan to‘xtatilgan sahifa faqat `overrideFraud: true` bilan ochiladi. Sotuvchi bloklangan yoki o‘chirilgan bo‘lsa — 409.',
  })
  @ApiOkResponse({ type: AdminStreamDto })
  @ApiBadRequestResponse({ description: 'reason sabab majburiy' })
  @ApiNotFoundResponse({ description: 'Sahifa topilmadi' })
  @ApiConflictResponse({
    description:
      'STREAM_NOT_STOPPED, STREAM_FRAUD_STOPPED (overrideFraud kerak), AFFILIATE_BLOCKED',
  })
  @ApiServiceUnavailableResponse({
    description: 'Identity vaqtincha javob bermadi — sahifa o‘zgarmadi',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async resume(
    @CurrentUser('sub') actorId: string,
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() body: AdminStreamResumeBodyDto,
    @Ip() ip: string,
  ): Promise<AdminStreamDto> {
    const overrideFraud = body.overrideFraud === true;
    const payload: AdminStreamResumeRpc = {
      actorId,
      streamId: id,
      reason: body.reason,
      overrideFraud,
    };
    const result = await sendRpc<AdminStreamChangeResult>(
      this.lead,
      { cmd: ADMIN_STREAM_RPC.RESUME },
      payload,
    ).catch((error: unknown) => {
      // sendRpc 5xx matnini umumiy «Ichki xato» ga almashtiradi; 503 — identity javob bermadi, sahifa o‘zgarmagan
      if (error instanceof HttpException && error.getStatus() === 503)
        throw new ServiceUnavailableException(RESUME_IDENTITY_UNAVAILABLE);
      throw error;
    });
    await this.after('stream.resume', actorId, id, result, ip, {
      reason: body.reason,
      overrideFraud,
    });
    return result.stream;
  }

  /**
   * Holat o‘zgargandan keyin: (a) audit — kutiladi, xato faqat logga (sahifa allaqachon o‘zgargan, javob 200);
   * (b) landing keshini yangilash so‘rovi (o‘zi xatoni yutadi, 2 s dan oshmaydi).
   */
  private async after(
    action: 'stream.stop' | 'stream.resume',
    actorId: string,
    id: string,
    result: AdminStreamChangeResult,
    ip: string,
    input: { reason: string; overrideFraud?: boolean },
  ): Promise<void> {
    const stream = result.stream;
    const meta = {
      reason: input.reason,
      code: stream.code,
      affiliateId: stream.affiliateId,
      targetName: stream.affiliateName ?? null,
      before: { status: result.before?.status ?? null },
      after: { status: stream.status },
      ...(input.overrideFraud !== undefined
        ? { overrideFraud: input.overrideFraud }
        : {}),
      ip: ip || null,
    };
    try {
      await sendRpc(
        this.identity,
        { cmd: 'identity.audit.log' },
        { actorId, action, entityType: 'Stream', entityId: id, meta },
      );
    } catch (error) {
      this.logger.error(
        `Audit yozilmadi (${action}, sahifa ${id}): ${(error as Error)?.message}`,
      );
    }
    await this.landing.revalidate(stream.code);
  }
}
