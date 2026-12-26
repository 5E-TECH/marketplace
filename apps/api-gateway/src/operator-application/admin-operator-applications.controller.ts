import {
  Body,
  Controller,
  Get,
  HttpCode,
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
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  OPERATOR_APPLICATION_RPC as RPC,
  OperatorApplicationDetailDto,
  OperatorApplicationListQueryDto,
  OperatorApplicationPageDto,
  OperatorApplicationReasonDto,
  OperatorReleaseReason,
  OperatorReleaseResult,
  REMOTE_ACCESS_RPC,
  RevokeOperatorResultDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SignedLinkDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { SignedLinkService } from '../wholesaler-cabinet/signed-link';

const CLOSED =
  'APPLICATION_CLOSED — ariza allaqachon ko‘rib chiqilgan yoki operator qayta yuborgan (yangisini oching)';

/**
 * BE-80: YaTT operator arizalari — admin ko‘radi, tasdiqlaydi, sabab bilan rad etadi yoki tasdiqni qaytarib oladi. Qaror
 * aniq arizaga (`id`): operator shu orada qayta yuborgan bo‘lsa — 409. Audit identity da, qaror bilan bitta tranzaksiyada.
 */
@ApiTags('admin-operator-applications')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/operator-applications')
export class AdminOperatorApplicationsController {
  private readonly logger = new Logger(
    AdminOperatorApplicationsController.name,
  );

  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    private readonly links: SignedLinkService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'YaTT operator arizalari: har operatorning oxirgisi, tekshiriladiganlari eskisi tepada; holatlar soni bilan',
  })
  @ApiOkResponse({ type: OperatorApplicationPageDto })
  list(
    @Query() query: OperatorApplicationListQueryDto,
  ): Promise<OperatorApplicationPageDto> {
    return sendRpc(this.identity, { cmd: RPC.LIST }, { query });
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'Ariza: YaTT ma’lumoti, shu STIR bilan boshqalar va oldingi arizalar',
  })
  @ApiOkResponse({ type: OperatorApplicationDetailDto })
  @ApiNotFoundResponse({ description: 'Ariza topilmadi' })
  get(
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<OperatorApplicationDetailDto> {
    return sendRpc(this.identity, { cmd: RPC.GET }, { id });
  }

  @Post(':id/document/link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Guvohnomaga 10 daqiqalik imzolangan havola — auditga yoziladi',
    description:
      'Havola aynan shu arizaning fayliga: operator keyin boshqa fayl yuborsa ham o‘zgarmaydi. Imzosiz, buzilgan yoki ' +
      'muddati o‘tgan havola — 403.',
  })
  @ApiOkResponse({ type: SignedLinkDto })
  @ApiNotFoundResponse({ description: 'Ariza topilmadi' })
  async documentLink(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<SignedLinkDto> {
    const target = await sendRpc<{ id: string }>(
      this.identity,
      { cmd: RPC.DOCUMENT },
      { id, actorId: admin.sub, ip: ip ?? null },
    );
    return this.links.sign({ t: 'operator-doc', id: target.id });
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Tasdiqlash — operatorga ish joyi va navbat ochiladi',
  })
  @ApiOkResponse({ type: OperatorApplicationDetailDto })
  @ApiNotFoundResponse({ description: 'Ariza topilmadi' })
  @ApiConflictResponse({
    description: `${CLOSED}; TIN_TAKEN — shu STIR bilan boshqa operator tasdiqlangan`,
    type: AuthErrorResponseDto,
  })
  approve(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<OperatorApplicationDetailDto> {
    return sendRpc(
      this.identity,
      { cmd: RPC.APPROVE },
      { id, actorId: admin.sub, ip: ip ?? null },
    );
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Rad etish — sabab majburiy, operatorga ko‘rinadi; u tuzatib qayta yuboradi',
  })
  @ApiOkResponse({ type: OperatorApplicationDetailDto })
  @ApiBadRequestResponse({
    description: 'Sabab yo‘q yoki juda qisqa',
    type: AuthErrorResponseDto,
  })
  @ApiNotFoundResponse({ description: 'Ariza topilmadi' })
  @ApiConflictResponse({ description: CLOSED, type: AuthErrorResponseDto })
  reject(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: OperatorApplicationReasonDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<OperatorApplicationDetailDto> {
    return sendRpc(
      this.identity,
      { cmd: RPC.REJECT },
      { id, actorId: admin.sub, reason: dto.reason, ip: ip ?? null },
    );
  }

  @Post(':id/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Tasdiqni qaytarib olish — ish joyi darhol yopiladi',
    description:
      'Operatorning keyingi so‘rovi 403 `OPERATOR_NOT_APPROVED`, bronlari navbatga qaytadi, holati «chiqdi» (suhbat ketayotgan ' +
      'lid qo‘ng‘iroqdan keyin qaytadi). Sessiyasi yopilmaydi: sababni ko‘radi va qayta ariza yuboradi. Takror so‘rov ' +
      'xavfsiz — bron qaytarishni qayta urinadi.',
  })
  @ApiOkResponse({ type: RevokeOperatorResultDto })
  @ApiBadRequestResponse({
    description: 'Sabab yo‘q yoki juda qisqa',
    type: AuthErrorResponseDto,
  })
  @ApiNotFoundResponse({ description: 'Ariza topilmadi' })
  @ApiConflictResponse({
    description: 'APPLICATION_CLOSED — ariza tasdiqlangan emas',
    type: AuthErrorResponseDto,
  })
  async revoke(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: OperatorApplicationReasonDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<RevokeOperatorResultDto> {
    const detail = await sendRpc<OperatorApplicationDetailDto>(
      this.identity,
      { cmd: RPC.REVOKE },
      { id, actorId: admin.sub, reason: dto.reason, ip: ip ?? null },
    );
    // tasdiq allaqachon qaytarildi: lead-service javob bermasa ham so‘rov yiqilmaydi, bron baribir muddati bilan qaytadi
    const releasedBookings = await sendRpc<OperatorReleaseResult>(
      this.lead,
      { cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR },
      {
        operatorId: detail.operatorId,
        actorId: admin.sub,
        reason: OperatorReleaseReason.APPROVAL_REVOKED,
      },
    ).then(
      (result) => result.released,
      (error: Error) => {
        this.logger.warn(
          `Operator ${detail.operatorId}: tasdiq qaytarildi, bronlar qaytarilmadi — ${error.message}`,
        );
        return null;
      },
    );
    return { ...detail, releasedBookings };
  }
}
