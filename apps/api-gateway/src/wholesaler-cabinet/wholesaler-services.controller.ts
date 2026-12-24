import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WHOLESALER_SERVICES_RPC,
  WholesalerServicesDto,
  WholesalerServicesQueryDto,
} from '@app/common';
import { ownWholesaler } from './own-wholesaler';

/** BE-118 (TZ 6.6 OMB-9): optovikka ko‘rsatilgan pullik xizmatlar — hozircha saqlash. */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/services')
export class WholesalerServicesController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Xizmatlar ro‘yxati: pullik saqlash, kun va partiya bo‘yicha',
    description:
      '90 kundan beri sotilmagan tovar (`GET /wholesaler/stock/stale-lots`) uchun bir dona, kuniga olingan haq. ' +
      'Summalar akt-sverka bilan bir manbadan: `settlementId` bilan so‘ralsa `amount` = aktdagi `storageAmount`. ' +
      '`unitPrice` null — pullik saqlash o‘chiq. Faqat o‘ziniki: boshqa optovik akti so‘ralsa ro‘yxat bo‘sh.',
  })
  @ApiOkResponse({ type: WholesalerServicesDto })
  @ApiBadRequestResponse({ description: 'Sana, sahifa yoki akt ID si xato' })
  @ApiForbiddenResponse({ description: 'Optovik yozuvi yo‘q' })
  async list(
    @Query() query: WholesalerServicesQueryDto,
    @CurrentUser() user: JwtUser,
  ): Promise<WholesalerServicesDto> {
    const wholesaler = await ownWholesaler(this.catalog, user);
    return sendRpc(
      this.finance,
      { cmd: WHOLESALER_SERVICES_RPC.LIST },
      { ...query, wholesalerId: String(wholesaler.id) },
    );
  }
}
