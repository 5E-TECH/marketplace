import {
  Controller,
  Get,
  Inject,
  Logger,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthErrorResponseDto,
  CurrentUser,
  OPERATOR_TEAM_RPC,
  OperatorTeamOfSupervisorRpc,
  PLATFORM_METRICS_RPC,
  PlatformLeadMetricsDto,
  PlatformLeadStatsQuery,
  PlatformMetricsGroupBy,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SupervisorMetricsDto,
  SupervisorMetricsQueryDto,
  SupervisorTeamDto,
} from '@app/common';
import {
  checkSupervisorPeriod,
  supervisorLeads,
  zeroSupervisorLeads,
} from './supervisor-metrics';

const TEAM_UNAVAILABLE =
  'Jamoa ma’lumoti olinmadi — ko‘rsatkichlar hozir ochilmaydi, qayta urinib ko‘ring';
const METRICS_UNSCOPED =
  'Ko‘rsatkichlar jamoa bo‘yicha ajratilmadi — qayta urinib ko‘ring';

/**
 * BE-55 (FE-22, AC3): nazoratchi o‘z jamoasini va faqat o‘z operatorlarining ko‘rsatkichlarini ko‘radi. Faqat
 * SUPERVISOR. Ishlamay qolsa yopiq: jamoa olinmasa 503; jamoa yoki operator yo‘q — nol javob (lead so‘ralmaydi);
 * lead boshqa operator qatorini qaytarsa — 503 (boshqa jamoa hech qachon ko‘rinmaydi).
 */
@ApiTags('supervisor')
@ApiBearerAuth()
@Roles(Role.SUPERVISOR)
@Controller('supervisor')
export class SupervisorTeamController {
  private readonly logger = new Logger(SupervisorTeamController.name);

  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
  ) {}

  @Get('team')
  @ApiOperation({
    summary: 'Mening jamoam: operatorlar (holati, oxirgi kirishi, bloki)',
    description: 'Jamoa yo‘q — `team: null`, `operators: []`.',
  })
  @ApiOkResponse({ type: SupervisorTeamDto })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  team(@CurrentUser('sub') supervisorId: string): Promise<SupervisorTeamDto> {
    return this.ofSupervisor(supervisorId);
  }

  @Get('metrics')
  @ApiOperation({
    summary: 'Jamoam ko‘rsatkichlari: kun yoki operator kesimida',
    description:
      'BE-46 shakli; faqat o‘z jamoasi operatorlari (operator formulalari: urinishlar, ishlagan yaroqli, tasdiq). Moliya qismi berilmaydi (null). Jamoa yoki operator yo‘q — nol ko‘rsatkichlar.',
  })
  @ApiOkResponse({ type: SupervisorMetricsDto })
  @ApiBadRequestResponse({
    description: 'Davr noto‘g‘ri yoki groupBy DAY/OPERATOR emas',
  })
  @ApiServiceUnavailableResponse({
    description: 'Jamoa ma’lumoti olinmadi yoki ko‘rsatkichlar ajratilmadi',
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  async metrics(
    @CurrentUser('sub') supervisorId: string,
    @Query() query: SupervisorMetricsQueryDto,
  ): Promise<SupervisorMetricsDto> {
    const { from, to } = query;
    const groupBy = query.groupBy ?? PlatformMetricsGroupBy.DAY;
    checkSupervisorPeriod(from, to);

    let mine: SupervisorTeamDto;
    try {
      mine = await this.ofSupervisor(supervisorId);
    } catch (error) {
      this.logger.warn(
        `Nazoratchi ${supervisorId} jamoasi olinmadi: ${(error as Error)?.message}`,
      );
      throw new ServiceUnavailableException(TEAM_UNAVAILABLE);
    }
    const team = mine?.team ?? null;
    const operators = (mine?.operators ?? []).map((operator) => ({
      id: String(operator.id),
      name: operator.name,
    }));
    const base = { from, to, groupBy, finance: null, team, operators };
    if (!team || !operators.length)
      return { ...base, leads: zeroSupervisorLeads(from, to, groupBy) };

    const stats: PlatformLeadStatsQuery = {
      from,
      to,
      groupBy,
      operatorIds: operators.map((operator) => operator.id),
    };
    const result = supervisorLeads(
      await sendRpc<PlatformLeadMetricsDto>(
        this.lead,
        { cmd: PLATFORM_METRICS_RPC.LEADS },
        stats,
      ),
      groupBy,
      operators,
      { from, to },
    );
    if ('foreign' in result) {
      this.logger.error(
        `Nazoratchi ${supervisorId}: lead javobida jamoaga tegishli bo‘lmagan qator (${result.foreign.slice(0, 5).join(', ')}) — javob berilmadi`,
      );
      throw new ServiceUnavailableException(METRICS_UNSCOPED);
    }
    return { ...base, leads: result.leads };
  }

  private ofSupervisor(supervisorId: string): Promise<SupervisorTeamDto> {
    const payload: OperatorTeamOfSupervisorRpc = { supervisorId };
    return sendRpc(
      this.identity,
      { cmd: OPERATOR_TEAM_RPC.OF_SUPERVISOR },
      payload,
    );
  }
}
