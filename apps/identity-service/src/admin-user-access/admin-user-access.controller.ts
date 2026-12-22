import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  Role,
  RpcHttpExceptionFilter,
  UpdateUserRoleDto,
  UserLanguage,
} from '@app/common';
import { AdminUserAccessService } from './admin-user-access.service';

@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AdminUserAccessController {
  constructor(private readonly access: AdminUserAccessService) {}

  @MessagePattern({ cmd: 'identity.user.role.update' })
  updateRole(
    @Payload()
    data: {
      actorId: string;
      userId: string;
      dto: UpdateUserRoleDto;
      ip?: string;
    },
  ) {
    return this.access.updateRole(
      String(data.actorId),
      String(data.userId),
      data.dto,
      data.ip,
    );
  }

  /** BE-90 (OPR-10): admin foydalanuvchi profil tilini almashtiradi. */
  @MessagePattern({ cmd: 'identity.user.language.update' })
  updateLanguage(
    @Payload()
    data: {
      actorId: string;
      userId: string;
      language: UserLanguage;
      ip?: string;
    },
  ) {
    return this.access.updateLanguage(
      String(data.actorId),
      String(data.userId),
      data.language,
      data.ip,
    );
  }

  @MessagePattern({ cmd: 'identity.user.impersonate' })
  impersonate(
    @Payload()
    data: {
      actorId: string;
      userId: string;
      ip?: string;
    },
  ) {
    return this.access.impersonate(
      String(data.actorId),
      String(data.userId),
      data.ip,
    );
  }

  @MessagePattern({ cmd: 'identity.user.authorize-token' })
  authorizeToken(
    @Payload()
    data: {
      userId: string;
      role: Role;
      authVersion?: number;
      /** BE-25 (FE-15 §7): tokendagi sessiya (qurilma) ID si. */
      sid?: string;
      /** BE-78 (DZ-11): so‘rov telefon yoki planshetdan. */
      remote?: boolean;
    },
  ) {
    return this.access.authorizeToken(
      String(data.userId),
      data.role,
      data.authVersion,
      data.sid,
      data.remote === true,
    );
  }
}
