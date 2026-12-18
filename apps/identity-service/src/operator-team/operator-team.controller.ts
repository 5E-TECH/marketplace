import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { OPERATOR_TEAM_RPC, RpcHttpExceptionFilter } from '@app/common';
import {
  parseTeamCreate,
  parseTeamGet,
  parseTeamOfSupervisor,
  parseTeamSetMember,
  parseTeamUpdateSupervisor,
} from './operator-team-payload';
import { OperatorTeamQueryService } from './operator-team-query.service';
import { OperatorTeamService } from './operator-team.service';

/** BE-55: operatorlar jamoasi RPC lari. Servisda ValidationPipe yo‘q — yuklama SQL dan oldin tekshiriladi (§6.4). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class OperatorTeamController {
  constructor(
    private readonly teams: OperatorTeamService,
    private readonly queries: OperatorTeamQueryService,
  ) {}

  @MessagePattern({ cmd: OPERATOR_TEAM_RPC.LIST })
  async list() {
    return this.queries.list();
  }

  @MessagePattern({ cmd: OPERATOR_TEAM_RPC.GET })
  async get(@Payload() data: unknown) {
    return this.queries.get(parseTeamGet(data).teamId);
  }

  @MessagePattern({ cmd: OPERATOR_TEAM_RPC.OF_SUPERVISOR })
  async ofSupervisor(@Payload() data: unknown) {
    return this.queries.ofSupervisor(parseTeamOfSupervisor(data).supervisorId);
  }

  @MessagePattern({ cmd: OPERATOR_TEAM_RPC.CREATE })
  async create(@Payload() data: unknown) {
    return this.teams.create(parseTeamCreate(data));
  }

  @MessagePattern({ cmd: OPERATOR_TEAM_RPC.UPDATE_SUPERVISOR })
  async updateSupervisor(@Payload() data: unknown) {
    return this.teams.updateSupervisor(parseTeamUpdateSupervisor(data));
  }

  @MessagePattern({ cmd: OPERATOR_TEAM_RPC.SET_MEMBER })
  async setMember(@Payload() data: unknown) {
    return this.teams.setMember(parseTeamSetMember(data));
  }
}
