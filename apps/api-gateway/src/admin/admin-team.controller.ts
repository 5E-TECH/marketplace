import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Ip,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AdminTeamMemberDto,
  AuthErrorResponseDto,
  CreateAdminTeamMemberDto,
  CreateAdminTeamMemberResultDto,
  CurrentUser,
  JwtUser,
  OperatorReleaseReason,
  Role,
  Roles,
  RmqClient,
  sendRpc,
  UpdateAdminTeamRoleDto,
} from '@app/common';
import {
  releaseClosedAccount,
  releaseRoleChanged,
} from './release-role-changed';

@ApiTags('admin-team')
@ApiBearerAuth()
@Controller('admin/team')
export class AdminTeamController {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
  ) {}

  @Get()
  @Roles(Role.SUPERADMIN)
  @ApiOperation({ summary: 'Admin jamoasi ro‘yxati' })
  @ApiOkResponse({ type: AdminTeamMemberDto, isArray: true })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  list(@CurrentUser() actor: JwtUser) {
    return sendRpc(
      this.identity,
      { cmd: 'identity.admin-team.list' },
      { actorId: actor.sub },
    );
  }

  @Post()
  @Roles(Role.SUPERADMIN)
  @ApiOperation({ summary: 'Admin jamoasiga a’zo qo‘shish' })
  @ApiCreatedResponse({ type: CreateAdminTeamMemberResultDto })
  @ApiConflictResponse({ description: 'Telefon allaqachon band' })
  create(
    @CurrentUser() actor: JwtUser,
    @Body() dto: CreateAdminTeamMemberDto,
    @Ip() ip: string,
  ) {
    return sendRpc(
      this.identity,
      { cmd: 'identity.admin-team.create' },
      { actorId: actor.sub, dto, ip },
    );
  }

  @Patch(':id/role')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Jamoa a’zosi rolini o‘zgartirish',
    description:
      'Yangi rol lid bilan ishlamasa (OPERATOR_LEAD, SUPERVISOR, SUPERADMIN dan boshqa) bronlari navbatga qaytadi, holati «chiqdi».',
  })
  @ApiOkResponse({ type: AdminTeamMemberDto })
  @ApiConflictResponse({ description: 'Oxirgi SUPERADMIN himoyalangan' })
  async updateRole(
    @CurrentUser() actor: JwtUser,
    @Param('id') id: string,
    @Body() dto: UpdateAdminTeamRoleDto,
    @Ip() ip: string,
  ) {
    const member = await sendRpc(
      this.identity,
      { cmd: 'identity.admin-team.role.update' },
      { actorId: actor.sub, memberId: id, dto, ip },
    );
    await releaseRoleChanged(this.lead, {
      userId: id,
      role: dto.role,
      actorId: actor.sub,
    });
    return member;
  }

  @Delete(':id')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Jamoa a’zosini o‘chirish',
    description:
      'Lid bilan ishlaydigan xodimning (OPERATOR_LEAD, SUPERVISOR, SUPERADMIN) bronlari navbatga qaytadi, holati «chiqdi».',
  })
  @ApiOkResponse({
    description: 'A’zo o‘chirildi (sessiyalari bekor)',
    schema: { example: { id: '17', removed: true } },
  })
  @ApiConflictResponse({ description: 'Oxirgi SUPERADMIN himoyalangan' })
  async remove(
    @CurrentUser() actor: JwtUser,
    @Param('id') id: string,
    @Ip() ip: string,
  ) {
    // rol — faqat ichki javobda (bronlarni qaytarish uchun), API javobida yo‘q
    const { role, ...removed } = await sendRpc<{
      id: string;
      removed: boolean;
      role?: Role;
    }>(
      this.identity,
      { cmd: 'identity.admin-team.delete' },
      { actorId: actor.sub, memberId: id, ip },
    );
    await releaseClosedAccount(
      this.lead,
      { userId: id, role, actorId: actor.sub },
      OperatorReleaseReason.ACCOUNT_DELETED,
    );
    return removed;
  }
}
