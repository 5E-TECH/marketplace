import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  Param,
  Post,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdminLotReturnRequestDto,
  AdminLotReturnRequestRejectDto,
  AdminLotReturnRequestScheduleDto,
  CurrentUser,
  JwtUser,
  LOT_RETURN_PICKUP_MAX_DAYS,
  LOT_RETURN_REQUEST_RPC,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { withReturnRequestNames } from './inbound-names';

/**
 * BE-57 (OMB-6, FE-23 §9): optovik kabinetidan kelgan partiyani qaytarib olish so‘roviga admin qarori — olib ketish
 * kunini belgilash va rad etish. Faqat admin va superadmin (omborchi — 403). Ro‘yxat —
 * `GET /admin/inventory/lot-return-requests` (`AdminInventoryController`). Akt tuzish, vakilga topshirish —
 * `/warehouse/wholesaler-returns`.
 */
@ApiTags('admin-inventory')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/inventory/lot-return-requests')
export class AdminLotReturnRequestsController {
  private readonly logger = new Logger(AdminLotReturnRequestsController.name);

  constructor(
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Post(':id/schedule')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Olib ketish kunini belgilash',
    description:
      `\`pickupDate\` — haqiqiy kun, bugundan (Toshkent) ${LOT_RETURN_PICKUP_MAX_DAYS} kungacha — aks holda 400 ` +
      '`details[pickupDate]`. So‘rov `REQUESTED` yoki `SCHEDULED` bo‘lsin (boshqasi — 409 «So‘rov holati: …»); ' +
      'kunni o‘zgartirish mumkin (aktga kirgan bo‘lsa ham) [taklif]; o‘sha kun qayta — o‘zgarishsiz, xabarsiz. Optovik ' +
      'kabinetiga xabar boradi. `:id` — ro‘yxatdagi raqamli `id`. Audit `inventory.lot.return-request.schedule`.',
  })
  @ApiOkResponse({ type: AdminLotReturnRequestDto })
  @ApiBadRequestResponse({
    description:
      '`pickupDate` noto‘g‘ri yoki oraliqdan tashqari; ortiqcha maydon',
  })
  @ApiForbiddenResponse({ description: 'Omborchi va boshqa rollar' })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({ description: 'So‘rov yopilgan (DONE, REJECTED…)' })
  async schedule(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: AdminLotReturnRequestScheduleDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<AdminLotReturnRequestDto> {
    const row = await sendRpc<AdminLotReturnRequestDto>(
      this.inventory,
      { cmd: LOT_RETURN_REQUEST_RPC.SCHEDULE },
      { id, pickupDate: dto.pickupDate, actorId: user.sub },
    );
    this.audit(user.sub, 'inventory.lot.return-request.schedule', row, ip, {
      pickupDate: row.pickupDate,
    });
    return this.named(row);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Qaytarib olish so‘rovini rad etish',
    description:
      '`reason` majburiy: boshqaruv belgilari olib tashlanadi, 3…500 belgi — aks holda 400 `details[reason]` (TC4). ' +
      'So‘rov `REQUESTED` yoki `SCHEDULED` bo‘lsin (409); imzo kutayotgan OT-aktda bo‘lsa — 409 (avval aktni bekor ' +
      'qiling). Sabab optovik kabinetidagi xabarda ko‘rinadi. Audit `inventory.lot.return-request.reject`.',
  })
  @ApiOkResponse({ type: AdminLotReturnRequestDto })
  @ApiBadRequestResponse({ description: 'Sabab yo‘q yoki qisqa / uzun' })
  @ApiForbiddenResponse({ description: 'Omborchi va boshqa rollar' })
  @ApiNotFoundResponse({ description: 'So‘rov topilmadi' })
  @ApiConflictResponse({
    description: 'So‘rov yopilgan yoki imzo kutayotgan aktda',
  })
  async reject(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: AdminLotReturnRequestRejectDto,
    @CurrentUser() user: JwtUser,
    @Ip() ip: string,
  ): Promise<AdminLotReturnRequestDto> {
    const row = await sendRpc<AdminLotReturnRequestDto>(
      this.inventory,
      { cmd: LOT_RETURN_REQUEST_RPC.REJECT },
      { id, reason: dto.reason, actorId: user.sub },
    );
    this.audit(user.sub, 'inventory.lot.return-request.reject', row, ip, {
      reason: row.rejectReason,
    });
    return this.named(row);
  }

  private async named(row: AdminLotReturnRequestDto) {
    const [result] = await withReturnRequestNames(
      { catalog: this.catalog, identity: this.identity },
      [row],
    );
    return result;
  }

  private audit(
    actorId: string,
    action: string,
    row: AdminLotReturnRequestDto,
    ip: string | undefined,
    meta: Record<string, unknown>,
  ): void {
    try {
      void sendRpc(
        this.identity,
        { cmd: 'identity.audit.log' },
        {
          actorId,
          action,
          entityType: 'LotReturnRequest',
          entityId: row.number,
          meta: { ...meta, wholesalerId: row.wholesalerId, ip: ip ?? null },
        },
      ).catch((error: unknown) =>
        this.logger.warn(
          `${action} (${row.number}): audit yozilmadi — ${(error as Error)?.message}`,
        ),
      );
    } catch (error) {
      this.logger.warn(
        `${action} (${row.number}): audit yozilmadi — ${(error as Error)?.message}`,
      );
    }
  }
}
