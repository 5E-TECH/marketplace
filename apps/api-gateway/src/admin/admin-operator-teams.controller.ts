import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Ip,
  Param,
  Patch,
  Post,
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
  CreateOperatorTeamDto,
  CurrentUser,
  OPERATOR_TEAM_RPC,
  OperatorTeamCreateRpc,
  OperatorTeamDto,
  OperatorTeamSetMemberRpc,
  OperatorTeamsDto,
  OperatorTeamUpdateSupervisorRpc,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SetUserTeamDto,
  SetUserTeamResultDto,
  UpdateOperatorTeamDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

const TEAM_ID_REQUIRED = 'teamId majburiy (null — jamoadan chiqarish)';

/**
 * BE-55 (FE-15 §8): operatorlar jamoasi — operator → nazoratchi. Ko‘rish ADMIN va SUPERADMIN; o‘zgartirish faqat
 * SUPERADMIN (identity ichida ham qayta tekshiriladi), har o‘zgarish auditda (kim, sabab, IP).
 */
@ApiTags('admin-operator-teams')
@ApiBearerAuth()
@Controller('admin')
export class AdminOperatorTeamsController {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('teams')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Operatorlar jamoalari: nazoratchi va operatorlar',
    description:
      '`supervisor: null` — nazoratchi rolini yo‘qotgan jamoa («Nazoratchisiz jamoa»).',
  })
  @ApiOkResponse({ type: OperatorTeamsDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async list(): Promise<OperatorTeamsDto> {
    const items = await sendRpc<OperatorTeamDto[]>(
      this.identity,
      { cmd: OPERATOR_TEAM_RPC.LIST },
      {},
    );
    return { items: items ?? [] };
  }

  @Post('teams')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({ summary: 'Jamoa yaratish (nazoratchi bilan)' })
  @ApiCreatedResponse({ type: OperatorTeamDto })
  @ApiBadRequestResponse({
    description: 'Nazoratchi roli bor faol xodimni tanlang',
  })
  @ApiConflictResponse({ description: 'Bu nazoratchining jamoasi bor' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  create(
    @CurrentUser('sub') actorId: string,
    @Body() dto: CreateOperatorTeamDto,
    @Ip() ip: string,
  ): Promise<OperatorTeamDto> {
    const payload: OperatorTeamCreateRpc = {
      actorId,
      supervisorId: dto.supervisorId,
      reason: dto.reason,
      ip: ip || null,
    };
    return sendRpc(this.identity, { cmd: OPERATOR_TEAM_RPC.CREATE }, payload);
  }

  @Patch('teams/:id')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({ summary: 'Jamoa nazoratchisini almashtirish' })
  @ApiOkResponse({ type: OperatorTeamDto })
  @ApiBadRequestResponse({
    description: 'Nazoratchi roli bor faol xodimni tanlang',
  })
  @ApiNotFoundResponse({ description: 'Jamoa topilmadi' })
  @ApiConflictResponse({ description: 'Bu nazoratchining jamoasi bor' })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  updateSupervisor(
    @CurrentUser('sub') actorId: string,
    @Param('id', ParseLeadIdPipe) teamId: string,
    @Body() dto: UpdateOperatorTeamDto,
    @Ip() ip: string,
  ): Promise<OperatorTeamDto> {
    const payload: OperatorTeamUpdateSupervisorRpc = {
      actorId,
      teamId,
      supervisorId: dto.supervisorId,
      reason: dto.reason,
      ip: ip || null,
    };
    return sendRpc(
      this.identity,
      { cmd: OPERATOR_TEAM_RPC.UPDATE_SUPERVISOR },
      payload,
    );
  }

  @Patch('users/:id/team')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Operatorni jamoaga biriktirish yoki jamoadan chiqarish',
    description: '`teamId` kaliti majburiy; `null` — jamoadan chiqarish.',
  })
  @ApiOkResponse({ type: SetUserTeamResultDto })
  @ApiBadRequestResponse({
    description:
      'teamId majburiy; jamoaga faqat operator biriktiriladi; jamoa topilmadi',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  setTeam(
    @CurrentUser('sub') actorId: string,
    @Param('id', ParseLeadIdPipe) userId: string,
    @Body() dto: SetUserTeamDto,
    @Ip() ip: string,
  ): Promise<SetUserTeamResultDto> {
    // DTO `IsDefined` bilan bir xil: kalitsiz so‘rov «jamoadan chiqarish» deb tushunilmasin
    if (dto?.teamId === undefined)
      throw new BadRequestException({
        message: TEAM_ID_REQUIRED,
        details: [{ field: 'teamId', error: TEAM_ID_REQUIRED }],
      });
    const payload: OperatorTeamSetMemberRpc = {
      actorId,
      userId,
      teamId: dto.teamId,
      reason: dto.reason,
      ip: ip || null,
    };
    return sendRpc(
      this.identity,
      { cmd: OPERATOR_TEAM_RPC.SET_MEMBER },
      payload,
    );
  }
}
