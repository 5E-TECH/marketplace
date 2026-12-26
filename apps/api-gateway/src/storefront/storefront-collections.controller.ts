import { Controller, Get, Inject } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  COLLECTION_RPC,
  Public,
  RmqClient,
  sendRpc,
  StorefrontCollectionDto,
} from '@app/common';

/** BE-136 (SAYT-1, SF-11): bosh sahifa to‘plamlari — ochiq. Bannerlar — `GET /storefront/banners`. */
@ApiTags('storefront')
@Public()
@Controller('storefront/collections')
export class StorefrontCollectionsController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Bosh sahifa to‘plamlari (admin «Sayt kontenti»)',
    description:
      'Faol to‘plamlar tartibda, 10 tagacha; har birida faqat sotuvdagi mahsulotlar. Mahsuloti qolmagan to‘plam ' +
      'chiqmaydi. Javob serverda 30 soniya keshlanadi. «Hammasini ko‘rish» — `GET /storefront/products?collectionId=`.',
  })
  @ApiOkResponse({ type: [StorefrontCollectionDto] })
  list(): Promise<StorefrontCollectionDto[]> {
    return sendRpc(this.catalog, { cmd: COLLECTION_RPC.STOREFRONT_LIST }, {});
  }
}
