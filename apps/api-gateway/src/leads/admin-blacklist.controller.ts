import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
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
  BlacklistPageDto,
  BlacklistQueryDto,
  BlacklistReleaseDto,
  CurrentUser,
  JwtUser,
  LEAD_BLACKLIST_RPC,
  ReleaseBlacklistDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from './lead-id.pipe';

/**
 * BE-64 [taklif yo‘llar]: qora ro‘yxat yozuvlari va qo‘lda chiqarish — firibgarlik markazi yonida (BE-35). Qoida
 * o‘zgarmaydi: raqam 2 marta rad etgan — qora ro‘yxatda (TZ 7, BE-12). Faqat ADMIN va SUPERADMIN; chiqarish auditda
 * (ADM-6) va lid tarixida.
 */
@ApiTags('admin-fraud')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/fraud/blacklist')
export class AdminBlacklistController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Qora ro‘yxatdagi raqamlar',
    description:
      'Hisobdagi rad etishlari ≥ 2 raqamlar (oxirgi chiqarishdan keyingilari), oxirgi rad etilgani oldin. Telefon ' +
      'niqoblangan; aniq raqam bo‘yicha — `phone`. `leadId` — chiqarish uchun.',
  })
  @ApiOkResponse({ type: BlacklistPageDto })
  list(@Query() query: BlacklistQueryDto): Promise<BlacklistPageDto> {
    return sendRpc(this.lead, { cmd: LEAD_BLACKLIST_RPC.LIST }, { query });
  }

  @Post(':leadId/release')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Raqamni qora ro‘yxatdan qo‘lda chiqarish (TC5)',
    description:
      'Shu lid raqamining hozirgi rad etishlari hisobdan chiqadi: keyingi lid odatdagidek navbatga tushadi (belgisiz, SMS ' +
      'tasdiq ochiq). Keyin yana 2 marta rad etsa — qayta qora ro‘yxatga tushadi. Sabab majburiy; audit va lid tarixida.',
  })
  @ApiOkResponse({ type: BlacklistReleaseDto })
  @ApiBadRequestResponse({ description: 'Sabab yo‘q yoki noto‘g‘ri ID' })
  @ApiNotFoundResponse({ description: 'Lid topilmadi' })
  @ApiConflictResponse({ description: 'Raqam qora ro‘yxatda emas' })
  async release(
    @Param('leadId', ParseLeadIdPipe) leadId: string,
    @Body() dto: ReleaseBlacklistDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<BlacklistReleaseDto> {
    const result = await sendRpc<BlacklistReleaseDto>(
      this.lead,
      { cmd: LEAD_BLACKLIST_RPC.RELEASE },
      { leadId, actorId: admin.sub, reason: dto.reason },
    );
    try {
      void sendRpc(
        this.identity,
        { cmd: 'identity.audit.log' },
        {
          actorId: admin.sub,
          action: 'lead.blacklist.release',
          entityType: 'Lead',
          entityId: leadId,
          meta: {
            phone: result.phoneMasked,
            rejections: result.rejections,
            releasedLeadIds: result.releasedLeadIds,
            reason: result.reason,
            releaseId: result.id,
            ip: ip || null,
          },
        },
      ).catch(() => undefined);
    } catch {
      // audit «best-effort» — chiqarish lid tarixida baribir bor
    }
    return result;
  }
}
