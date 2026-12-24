import { Body, Controller, Get, Inject, Param, Post } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  BASE_PRICE_RPC,
  BasePriceChangeDto,
  BasePriceRequestViewDto,
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
} from '@app/common';
import { WHOLESALER_PRICING_EXAMPLE } from '../admin/admin-pricing.examples';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

const REQUEST_EXAMPLE = {
  id: '12',
  productId: '42',
  status: 'PENDING',
  currentBasePrice: 140000,
  newBasePrice: 150000,
  reason: 'Yetkazib beruvchi narxi 7% oshdi',
  requestedAt: '2026-12-25T09:00:00.000Z',
  decidedAt: null,
  decisionNote: null,
};

/**
 * BE-100 (TZ 6.9 OPT-6): optovik sotuvdagi mahsulotining bazaviy narxini o‘zgartirishni so‘raydi — admin tasdiqlamaguncha
 * eski narx amal qiladi; tasdiqlansa yangi narx faqat yangi buyurtmalarga (NRX-10). Egalik — mahsulot kartasi bilan
 * bir xil: yo‘q yoki o‘chirilgan — 404, boshqa optovikniki — 403. `WholesalerProductsController` dan alohida fayl
 * (parallel ishlar bir faylni tahrirlamasin); yo‘l prefiksi bir xil.
 */
@ApiTags('wholesaler')
@ApiBearerAuth()
@Roles(Role.WHOLESALER)
@Controller('wholesaler/products')
export class WholesalerPriceChangeController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  @Post(':id/price-change')
  @ApiOperation({
    summary:
      'Bazaviy narxni o‘zgartirish so‘rovi yoki oldindan ko‘rish (OPT-6)',
    description:
      '`pricing` — yangi bazaviy narx bilan BE-09 hisobi (`GET /wholesaler/products/{id}/pricing` shaklida, `basePrice` — ' +
      'yangi, `currentBasePrice` — joriy): tavsiya narx, chegaralar (`yellowFrom`, `orangeFrom`) va `evaluation.status` — ' +
      'joriy tasdiqlangan mijoz narxining yangi bazaviy narxdagi rangi (tasdiqlangan narx yo‘q — tavsiya narx bo‘yicha). ' +
      '`preview: true` — so‘rov yaratilmaydi, `request: null`, sabab shart emas. So‘rov faqat sotuvdagi mahsulotga (kabinet ' +
      '«Sotuvda» yorlig‘i, to‘xtatilmagan); bir mahsulotga bitta ko‘rib chiqilmagan so‘rov. Tasdiqlanguncha eski narx ' +
      'amal qiladi; tasdiqlansa yangi narx faqat yangi buyurtmalarga, yaratilgan buyurtmalar o‘zgarmaydi.',
  })
  @ApiCreatedResponse({
    schema: {
      example: {
        request: REQUEST_EXAMPLE,
        pricing: {
          ...WHOLESALER_PRICING_EXAMPLE,
          basePrice: 150000,
          currentBasePrice: 140000,
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      '`newBasePrice` musbat butun emas yoki joriysi bilan bir xil; sabab yo‘q yoki 3 belgidan qisqa (so‘rovda); ' +
      'mahsulotda og‘irlik yo‘q — `details` bilan',
  })
  @ApiForbiddenResponse({
    description:
      'Boshqa optovikning mahsuloti; optovik rad etilgan yoki to‘xtatilgan',
  })
  @ApiNotFoundResponse({
    description:
      'Mahsulot topilmadi (o‘chirilgan ham) yoki optovik yozuvi yo‘q',
  })
  @ApiConflictResponse({
    description:
      'Mahsulot sotuvda emas; bu mahsulotda ko‘rib chiqilmagan so‘rov bor',
  })
  request(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: BasePriceChangeDto,
    @CurrentUser() user: JwtUser,
  ) {
    return sendRpc(
      this.catalog,
      { cmd: BASE_PRICE_RPC.REQUEST },
      { ownerUserId: user.sub, productId: id, dto },
    );
  }

  @Get(':id/price-change')
  @ApiOperation({
    summary: 'Mahsulotning oxirgi bazaviy narx so‘rovi (holati va admin izohi)',
    description:
      'Har qanday holatda (`PENDING`, `APPROVED`, `REJECTED`); so‘rov bo‘lmagan — `null`. Rad etilganda sababi ' +
      '`decisionNote` da.',
  })
  @ApiOkResponse({ type: BasePriceRequestViewDto })
  @ApiForbiddenResponse({ description: 'Boshqa optovikning mahsuloti' })
  @ApiNotFoundResponse({ description: 'Mahsulot topilmadi' })
  latest(
    @Param('id', ParseLeadIdPipe) id: string,
    @CurrentUser() user: JwtUser,
  ): Promise<BasePriceRequestViewDto | null> {
    return sendRpc(
      this.catalog,
      { cmd: BASE_PRICE_RPC.LATEST },
      { ownerUserId: user.sub, productId: id },
    );
  }
}
