import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  ADMIN_USER_SECURITY_RPC,
  AdminPasswordResetDto,
  AdminPasswordResetResultDto,
  AdminUserLoginDto,
  AdminUserLoginsQueryDto,
  AdminUserSessionDto,
  AdminUserSessionEndedDto,
  AdminUserSessionsEndedDto,
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

/**
 * BE-25 (FE-15 §6, §7): xodim kartasidagi xavfsizlik bloklari — faol sessiyalar, ularni tugatish, kirishlar tarixi va
 * admin parolni tiklaydi. ADMIN va SUPERADMIN. Ko‘rish — istalgan foydalanuvchi (o‘zi ham, «shu qurilma» belgisi
 * bilan); tugatish va parol — o‘ziga 403 («Mening profilim»), admin va superadminga faqat superadmin (403).
 * Topilmagan foydalanuvchi yoki sessiya — 404. Audit: `user.session.revoke`, `user.password.reset` (identity, amal
 * bilan bitta tranzaksiyada). Qarorlar: docs/BE-25-FE15-SESSIYALAR.md.
 */
@ApiTags('admin-users')
@Controller()
export class AdminUserSecurityController {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('admin/users/:id/sessions')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Foydalanuvchining faol sessiyalari (qurilma, IP, kirgan payt, oxirgi faollik; yangisi tepada)',
  })
  @ApiOkResponse({ type: AdminUserSessionDto, isArray: true })
  @ApiNotFoundResponse({
    description: 'Foydalanuvchi topilmadi',
    type: AuthErrorResponseDto,
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  sessions(
    @CurrentUser() admin: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<AdminUserSessionDto[]> {
    return sendRpc(
      this.identity,
      { cmd: ADMIN_USER_SECURITY_RPC.SESSIONS_LIST },
      { actorId: admin.sub, actorSid: admin.sid ?? null, userId: id },
    );
  }

  @Delete('admin/users/:id/sessions/:sessionId')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Bitta sessiyani tugatish — o‘sha qurilma keyingi so‘rovda chiqadi, boshqalari ishlayveradi',
  })
  @ApiOkResponse({ type: AdminUserSessionEndedDto })
  @ApiNotFoundResponse({
    description:
      'Foydalanuvchi yoki faol sessiya topilmadi (allaqachon tugagan ham)',
    type: AuthErrorResponseDto,
  })
  @ApiForbiddenResponse({
    description:
      'O‘z sessiyasi («Mening profilim»da) yoki admin/superadmin sessiyasi (faqat superadmin)',
    type: AuthErrorResponseDto,
  })
  endSession(
    @CurrentUser() admin: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    // sessiya ID si — UUID; boshqa qiymat 400 (bazaga yetmaydi)
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Ip() ip: string,
  ): Promise<AdminUserSessionEndedDto> {
    return sendRpc(
      this.identity,
      { cmd: ADMIN_USER_SECURITY_RPC.SESSION_END },
      { actorId: admin.sub, userId: id, sessionId, ip },
    );
  }

  @Delete('admin/users/:id/sessions')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Hamma sessiyani tugatish — authVersion+1, hamma qurilma keyingi so‘rovda chiqadi',
  })
  @ApiOkResponse({ type: AdminUserSessionsEndedDto })
  @ApiNotFoundResponse({
    description: 'Foydalanuvchi topilmadi',
    type: AuthErrorResponseDto,
  })
  @ApiForbiddenResponse({
    description:
      'O‘z sessiyalari («Mening profilim»da) yoki admin/superadmin (faqat superadmin)',
    type: AuthErrorResponseDto,
  })
  endAllSessions(
    @CurrentUser() admin: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    @Ip() ip: string,
  ): Promise<AdminUserSessionsEndedDto> {
    return sendRpc(
      this.identity,
      { cmd: ADMIN_USER_SECURITY_RPC.SESSIONS_END_ALL },
      { actorId: admin.sub, userId: id, ip },
    );
  }

  @Get('admin/users/:id/logins')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Kirishlar tarixi — oxirgi `limit` ta (sukut 5, ko‘pi bilan 50; 90 kun saqlanadi)',
  })
  @ApiOkResponse({ type: AdminUserLoginDto, isArray: true })
  @ApiNotFoundResponse({
    description: 'Foydalanuvchi topilmadi',
    type: AuthErrorResponseDto,
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  logins(
    @CurrentUser() admin: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    @Query() query: AdminUserLoginsQueryDto,
  ): Promise<AdminUserLoginDto[]> {
    return sendRpc(
      this.identity,
      { cmd: ADMIN_USER_SECURITY_RPC.LOGINS },
      { actorId: admin.sub, userId: id, limit: query.limit ?? 5 },
    );
  }

  @Post('admin/users/:id/password/reset')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Parolni tiklash — vaqtinchalik parol; eski parol darhol ishlamaydi, hamma sessiya tugaydi (authVersion+1)',
  })
  @ApiOkResponse({ type: AdminPasswordResetResultDto })
  @ApiNotFoundResponse({
    description: 'Foydalanuvchi topilmadi',
    type: AuthErrorResponseDto,
  })
  @ApiForbiddenResponse({
    description:
      'O‘z paroli («Mening profilim»da) yoki admin/superadmin paroli (faqat superadmin); hali ochilmagan sotuvchi yoki ' +
      'optovik hisobiga birinchi parol — faqat superadmin (BE-140)',
    type: AuthErrorResponseDto,
  })
  @ApiConflictResponse({
    description:
      'Sotuvchi yoki optovik SMS kod yoqiq rejimda — SMS bilan kiradi, parol tiklanmaydi. SMS o‘chiq rejimda (BE-140) ' +
      'tiklanadi, birinchi kirishda parolni almashtirishi shart',
    type: AuthErrorResponseDto,
  })
  resetPassword(
    @CurrentUser() admin: JwtUser,
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: AdminPasswordResetDto,
    @Ip() ip: string,
  ): Promise<AdminPasswordResetResultDto> {
    return sendRpc(
      this.identity,
      { cmd: ADMIN_USER_SECURITY_RPC.PASSWORD_RESET },
      { actorId: admin.sub, userId: id, delivery: dto.delivery, ip },
    );
  }
}
