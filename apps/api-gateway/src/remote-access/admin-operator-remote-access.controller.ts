import {
  Body,
  Controller,
  Get,
  Inject,
  Ip,
  Logger,
  Param,
  Put,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CALL_RPC,
  CurrentUser,
  JwtUser,
  OperatorPhoneDto,
  OperatorPhoneKind,
  OperatorReleaseResult,
  OperatorRemoteAccessDto,
  REMOTE_ACCESS_RPC,
  RemoteAccessState,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SetOperatorRemoteAccessDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

/**
 * BE-78 (DZ-11): operatorga masofadan (telefon, planshet) ishlash ruxsati — admin va superadmin. Sukut — o‘chiq.
 * Har o‘zgarish identity auditida (`user.remote-access.update`). O‘chirilsa: sessiyalar tugaydi (identity,
 * `authVersion`) va operatorning bronlari navbatga qaytadi (lead-service). Qaytarish takror chaqirilsa ham xavfsiz —
 * lead-service javob bermay qolsa admin `allowed: false` ni qayta yuboradi (bron baribir 10 daqiqada qaytadi).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/operators')
export class AdminOperatorRemoteAccessController {
  private readonly logger = new Logger(
    AdminOperatorRemoteAccessController.name,
  );

  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
  ) {}

  @Get(':id/remote-access')
  @ApiOperation({
    summary: 'Masofadan ishlash ruxsati',
    description:
      '`mobileReady` — operatorga MOBILE telefon biriktirilgan (masofadan lid olish uchun shart, BE-15 telefon yo‘li).',
  })
  @ApiOkResponse({ type: OperatorRemoteAccessDto })
  @ApiBadRequestResponse({ description: 'Foydalanuvchi operator emas' })
  @ApiNotFoundResponse({ description: 'Foydalanuvchi topilmadi' })
  async get(
    @Param('id', ParseLeadIdPipe) operatorId: string,
  ): Promise<OperatorRemoteAccessDto> {
    const state = await sendRpc<RemoteAccessState>(
      this.identity,
      { cmd: REMOTE_ACCESS_RPC.GET },
      { userId: operatorId },
    );
    return this.view(state, 0);
  }

  @Put(':id/remote-access')
  @ApiOperation({
    summary: 'Masofadan ishlashga ruxsat berish yoki olish',
    description:
      'Faqat operatorga (OPERATOR_LEAD). `false` — ochiq sessiyalar darhol tugaydi (keyingi so‘rov 401), bronlar ' +
      'navbatga qaytadi, holat «chiqdi». Har o‘zgarish auditda.',
  })
  @ApiOkResponse({ type: OperatorRemoteAccessDto })
  @ApiBadRequestResponse({
    description: '`allowed` boolean emas yoki foydalanuvchi operator emas',
  })
  @ApiNotFoundResponse({ description: 'Foydalanuvchi topilmadi' })
  async set(
    @Param('id', ParseLeadIdPipe) operatorId: string,
    @Body() dto: SetOperatorRemoteAccessDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<OperatorRemoteAccessDto> {
    const state = await sendRpc<RemoteAccessState>(
      this.identity,
      { cmd: REMOTE_ACCESS_RPC.SET },
      {
        actorId: admin.sub,
        userId: operatorId,
        allowed: dto.allowed,
        ip: ip ?? null,
      },
    );
    let released = 0;
    if (!state.allowed)
      released = (
        await sendRpc<OperatorReleaseResult>(
          this.lead,
          { cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR },
          { operatorId, actorId: admin.sub },
        )
      ).released;
    if (released)
      this.logger.log(
        `Operator ${operatorId}: masofaviy ruxsat olindi, ${released} ta bron navbatga qaytdi`,
      );
    return this.view(state, released);
  }

  private async view(
    state: RemoteAccessState,
    releasedBookings: number,
  ): Promise<OperatorRemoteAccessDto> {
    const phone = await sendRpc<OperatorPhoneDto | null>(
      this.lead,
      { cmd: CALL_RPC.PHONE_GET },
      { operatorId: state.operatorId },
    );
    return {
      operatorId: state.operatorId,
      allowed: state.allowed,
      mobileReady: phone?.kind === OperatorPhoneKind.MOBILE,
      releasedBookings,
    };
  }
}
