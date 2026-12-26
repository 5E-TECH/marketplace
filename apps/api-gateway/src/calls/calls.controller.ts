import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  Param,
  Post,
  Put,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CALL_RPC,
  CallListQueryDto,
  CallPageDto,
  CallRecordingRetentionDto,
  CurrentUser,
  JwtUser,
  RecordingAccess,
  RecordingLinkRequestDto,
  RecordingMode,
  RecordingRetentionSettingDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SetCallDisputeDto,
  SignedLinkDto,
  UpdateRecordingRetentionDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { RecordingLinkService } from './recording-link';

const DENIED: Record<string, string> = {
  NOT_OWNER: 'Faqat o‘z qo‘ng‘irog‘ingiz yozuvini tinglay olasiz',
  DOWNLOAD_FORBIDDEN: 'Yozuvni yuklab olish faqat admin uchun',
  ROLE: 'Yozuvni tinglash uchun ruxsat yo‘q',
};

/**
 * BE-15 (TEL-3, TEL-7; TZ 3-bo‘lim): qo‘ng‘iroqlar hisoboti va yozuvni tinglash. Operator — faqat o‘z yozuvi, nazoratchi,
 * admin va superadmin — hammasi; yuklab olish faqat admin va superadmin. Har tinglash va har ruxsatsiz urinish auditda
 * (TEL-6, ADM-6).
 */
@ApiTags('calls')
@ApiBearerAuth()
@Controller('calls')
export class CallsController {
  private readonly logger = new Logger(CallsController.name);

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly links: RecordingLinkService,
  ) {}

  @Get()
  @Roles(Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Qo‘ng‘iroqlar hisoboti (yangisi birinchi)',
    description:
      'Operator, lid, davr (Toshkent) va yozuv holati bo‘yicha. `missingRecordings` va `recording=MISSING` — yozuvsiz qo‘ng‘iroqlar, hisobotda xato (TEL-3).',
  })
  @ApiOkResponse({ type: CallPageDto })
  list(@Query() query: CallListQueryDto): Promise<CallPageDto> {
    return sendRpc(this.lead, { cmd: CALL_RPC.LIST }, { query });
  }

  @Post(':id/recording-link')
  @HttpCode(HttpStatus.OK)
  // rol guard’i yo‘q ataylab: ruxsatni lead-service hal qiladi (TEL-7), shunda boshqa rolning urinishi ham auditga tushadi
  @ApiOperation({
    summary: 'Yozuvni tinglash yoki yuklab olish havolasi (vaqtli)',
    description:
      'Audit yozuvi bilan birga beriladi: yozilmasa havola ham berilmaydi. `mode: DOWNLOAD` — faqat admin va superadmin.',
  })
  @ApiOkResponse({ type: SignedLinkDto })
  @ApiForbiddenResponse({
    description: 'Boshqa operatorning yozuvi yoki yuklab olish ruxsati yo‘q',
  })
  @ApiNotFoundResponse({
    description: 'Qo‘ng‘iroq yo‘q; RECORDING_NOT_READY — yozuv yo‘q',
  })
  async recordingLink(
    @Param('id', ParseLeadIdPipe) callId: string,
    @Body() dto: RecordingLinkRequestDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<SignedLinkDto> {
    const mode = dto?.mode ?? RecordingMode.LISTEN;
    const access = await sendRpc<RecordingAccess>(
      this.lead,
      { cmd: CALL_RPC.RECORDING_ACCESS },
      { callId, userId: user.sub, role: user.role, mode },
    );
    const meta = {
      leadId: access.leadId,
      operatorId: access.operatorId,
      role: user.role,
      ip: ip ?? null,
    };
    if (!access.allowed) {
      // rad baribir 403; audit yozilmasa ham ruxsat berilmaydi
      await this.audit(user.sub, 'call.recording.denied', callId, {
        ...meta,
        mode,
        reason: access.reason,
      }).catch((error: Error) =>
        this.logger.error(
          `Rad auditga yozilmadi: qo‘ng‘iroq ${callId}, foydalanuvchi ${user.sub}, ${access.reason} — ${error?.message}`,
        ),
      );
      throw new ForbiddenException(DENIED[access.reason]);
    }
    try {
      await this.audit(
        user.sub,
        mode === RecordingMode.DOWNLOAD
          ? 'call.recording.download'
          : 'call.recording.listen',
        callId,
        meta,
      );
    } catch {
      throw new ServiceUnavailableException(
        'Audit yozilmadi — yozuv hozir ochilmaydi, qayta urinib ko‘ring',
      );
    }
    return this.links.sign({ callId, mode, userId: String(user.sub) });
  }

  // ------------------------------------------------------------------ BE-52: yozuv muddati va nizo (TEL-6)

  @Get('recording-retention')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Yozuv saqlash muddati (TEL-6)',
    description: 'Oddiy yozuv — `retentionDays` (sukut 90); nizoli — 1 yil.',
  })
  @ApiOkResponse({ type: RecordingRetentionSettingDto })
  retention(): Promise<RecordingRetentionSettingDto> {
    return sendRpc(this.lead, { cmd: CALL_RPC.RETENTION_GET }, {});
  }

  @Put('recording-retention')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Yozuv saqlash muddatini o‘zgartirish (superadmin)',
    description:
      'Yangi yozuvlarga qo‘llanadi; mavjud yozuvlarning muddati o‘zgarmaydi. Auditda avvalgi va yangi qiymat.',
  })
  @ApiOkResponse({ type: RecordingRetentionSettingDto })
  async setRetention(
    @Body() dto: UpdateRecordingRetentionDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<RecordingRetentionSettingDto> {
    const { before, after } = await sendRpc<{
      before: RecordingRetentionSettingDto;
      after: RecordingRetentionSettingDto;
    }>(
      this.lead,
      { cmd: CALL_RPC.RETENTION_SET },
      { dto, actorId: String(user.sub) },
    );
    await this.audit(user.sub, 'call.recording.retention.update', 'retention', {
      before: before.retentionDays,
      after: after.retentionDays,
      ip: ip ?? null,
    }).catch((error: Error) =>
      this.logger.error(
        `Yozuv muddati o‘zgarishi auditga yozilmadi (${user.sub}): ${error?.message}`,
      ),
    );
    return after;
  }

  @Put(':id/dispute')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Qo‘ng‘iroqni nizoli deb belgilash (yozuv 1 yil, o‘z nusxasi)',
    description:
      'Buyurtma nizosi, qaytarish so‘rovi, Elchi ziddiyati va firibgarlik avtomatik belgilanadi; bu — qo‘lda.',
  })
  @ApiOkResponse({ type: CallRecordingRetentionDto })
  @ApiNotFoundResponse({ description: 'Qo‘ng‘iroq yo‘q' })
  async setDispute(
    @Param('id', ParseLeadIdPipe) callId: string,
    @Body() dto: SetCallDisputeDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<CallRecordingRetentionDto> {
    const result = await sendRpc<CallRecordingRetentionDto>(
      this.lead,
      { cmd: CALL_RPC.DISPUTE_SET },
      { callId, note: dto.note, actorId: String(user.sub) },
    );
    await this.audit(user.sub, 'call.recording.dispute.set', callId, {
      note: dto.note,
      until: result.dispute?.until ?? null,
      ip: ip ?? null,
    }).catch((error: Error) =>
      this.logger.error(
        `Nizo belgisi auditga yozilmadi: qo‘ng‘iroq ${callId} — ${error?.message}`,
      ),
    );
    return result;
  }

  @Delete(':id/dispute')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Nizo belgisini olish',
    description:
      'Muddat yana oddiy; o‘z nusxasi muddat tugaganda kunlik jarayonda o‘chiriladi.',
  })
  @ApiOkResponse({ type: CallRecordingRetentionDto })
  async clearDispute(
    @Param('id', ParseLeadIdPipe) callId: string,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<CallRecordingRetentionDto> {
    const result = await sendRpc<CallRecordingRetentionDto>(
      this.lead,
      { cmd: CALL_RPC.DISPUTE_CLEAR },
      { callId, actorId: String(user.sub) },
    );
    await this.audit(user.sub, 'call.recording.dispute.clear', callId, {
      ip: ip ?? null,
    }).catch((error: Error) =>
      this.logger.error(
        `Nizo olinishi auditga yozilmadi: qo‘ng‘iroq ${callId} — ${error?.message}`,
      ),
    );
    return result;
  }

  private audit(
    actorId: string,
    action: string,
    entityId: string,
    meta: Record<string, unknown>,
  ): Promise<unknown> {
    return sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      { actorId, action, entityType: 'Call', entityId, meta },
    );
  }
}
