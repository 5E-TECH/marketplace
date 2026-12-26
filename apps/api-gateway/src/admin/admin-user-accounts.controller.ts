import {
  BadRequestException,
  Body,
  Controller,
  Header,
  Inject,
  Ip,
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
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  ACCOUNT_RPC,
  AuthErrorResponseDto,
  CurrentUser,
  JwtUser,
  OpenAccountInput,
  OpenAccountResult,
  OpenUserAccountDto,
  OpenUserAccountResultDto,
  PrepareWholesalerAccountInput,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { linkWholesalerOwner } from '../wholesaler-cabinet/link-owner';

/**
 * BE-140 (ega qarori 2026-12-23): SMS kod o‘chiq rejimda superadmin sotuvchi va optovik hisobini ochadi. Vaqtinchalik
 * parol faqat shu javobda. Optovik tartibi: catalog (egasi yo‘qmi) → identity (parolsiz foydalanuvchi) → catalog
 * (bog‘lash) → identity (parol) — o‘rtada to‘xtasa ham parolli, lekin bog‘lanmagan hisob qolmaydi va shu so‘rovni
 * takrorlash davom ettiradi.
 */
@ApiTags('admin-users')
@Controller()
export class AdminUserAccountsController {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  @Post('admin/users')
  @Roles(Role.SUPERADMIN)
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Sotuvchi yoki optovik hisobini ochish (SMS kod o‘chiq rejimda) — vaqtinchalik parol faqat shu javobda',
    description:
      'Optovik (`WHOLESALER`) katalogdagi egasi yo‘q optovikka bog‘lanadi (`wholesalerId` majburiy). Birinchi kirishda ' +
      'parolni almashtirish shart, sotuvchi yana oferta va rozilikni qabul qiladi. Javob yetib kelmasa takror so‘rov ' +
      '409 beradi — parolni `POST /admin/users/{id}/password/reset` bilan tiklang. Xodim — `POST /admin/team`. Audit: ' +
      '`user.account.open`, optovikda yana `wholesaler.owner.link`.',
  })
  @ApiCreatedResponse({ type: OpenUserAccountResultDto })
  @ApiBadRequestResponse({
    description:
      'VALIDATION_ERROR; PHONE_OPERATOR_INVALID — raqam O‘zbekiston mobil operatoriniki emas (`details[phone]`)',
    type: AuthErrorResponseDto,
  })
  @ApiUnauthorizedResponse({ type: AuthErrorResponseDto })
  @ApiForbiddenResponse({ type: AuthErrorResponseDto })
  @ApiNotFoundResponse({
    description: 'Optovik topilmadi',
    type: AuthErrorResponseDto,
  })
  @ApiConflictResponse({
    description:
      'PHONE_ALREADY_REGISTERED — raqam band; SMS_LOGIN_ENABLED — SMS kod yoqiq, hisob ochilmaydi; OFFER_NOT_ACCEPTED ' +
      '— sotuvchi ofertasi yoki rozilik matni e’lon qilinmagan; CONFLICT — optovikning egasi bor yoki bu ' +
      'foydalanuvchi boshqa optovikka bog‘langan',
    type: AuthErrorResponseDto,
  })
  async open(
    @CurrentUser() admin: JwtUser,
    @Body() dto: OpenUserAccountDto,
    @Ip() ip: string,
  ): Promise<OpenUserAccountResultDto> {
    if (dto.role === Role.AFFILIATE) {
      if (dto.wholesalerId !== undefined)
        throw new BadRequestException({
          message: 'wholesalerId faqat optovik hisobi uchun',
          details: [
            {
              field: 'wholesalerId',
              error: 'wholesalerId faqat optovik hisobi uchun',
            },
          ],
        });
      const account = await this.openAccount({
        actorId: admin.sub,
        role: Role.AFFILIATE,
        phone: dto.phone,
        name: dto.name,
        ip: ip ?? null,
      });
      return { ...account, wholesaler: null };
    }
    const wholesalerId = String(dto.wholesalerId);
    const { userId, wholesaler } = await linkWholesalerOwner(
      this.catalog,
      wholesalerId,
      (ownerUserId) =>
        sendRpc<{ userId: string }>(
          this.identity,
          { cmd: ACCOUNT_RPC.PREPARE_WHOLESALER },
          {
            actorId: admin.sub,
            phone: dto.phone,
            name: dto.name,
            ownerUserId,
          } satisfies PrepareWholesalerAccountInput,
        ),
    );
    // paroldan oldin: bog‘lash yozilgan — parol qadami o‘tmasa ham kim bog‘lagani auditda
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: admin.sub,
        action: 'wholesaler.owner.link',
        entityType: 'Wholesaler',
        entityId: wholesalerId,
        meta: { ownerUserId: userId, ip: ip ?? null },
      },
    ).catch(() => undefined);
    const account = await this.openAccount({
      actorId: admin.sub,
      role: Role.WHOLESALER,
      userId,
      wholesalerId,
      ip: ip ?? null,
    });
    return {
      ...account,
      wholesaler: {
        id: String(wholesaler.id),
        name: wholesaler.name,
        status: wholesaler.status,
      },
    };
  }

  private openAccount(input: OpenAccountInput): Promise<OpenAccountResult> {
    return sendRpc(this.identity, { cmd: ACCOUNT_RPC.OPEN }, input);
  }
}
