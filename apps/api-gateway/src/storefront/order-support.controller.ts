import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Post,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CUSTOMER_CABINET_RPC,
  CUSTOMER_ORDER_STATUS_TEXT,
  CustomerOrderRow,
  LEAD_COMPLAINT_RPC,
  maskPhone,
  ORDER_STATUS_LINK_DAYS,
  ORDER_STATUS_RPC,
  OrderStatusDto,
  OrderStatusLead,
  Public,
  RmqClient,
  sendRpc,
  SITE_COMPLAINT_LIMIT,
  SiteComplaintAcceptedDto,
  SiteComplaintDto,
} from '@app/common';
import { customerOrderView } from '../customer/customer-order-view';
import { clientNetwork } from '../rate-limit/client-network';

const BAD_LINK = {
  description:
    'Havola noto‘g‘ri, begona yoki eskirgan (hammasida javob bir xil)',
};

/** BE-137 (SF-18, SF-19): SMS dagi tokenli buyurtma holati va saytdan shikoyat. Login yo‘q. */
@ApiTags('storefront')
@Public()
@Controller('storefront')
export class OrderSupportController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
  ) {}

  @Get('order-status/:token')
  // token taxmin qilib bo‘lmaydi — chegara faqat yuklamadan himoya [taklif]
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Buyurtma holati — SMS dagi havola bilan',
    description:
      'Faqat shu buyurtma: holat, tovarlar, summa va Elchi treki (og‘ir buyurtmada ikkita posilka). Telefon niqoblangan; ' +
      `ism, manzil va sotuvchi yo‘q. Havola ${ORDER_STATUS_LINK_DAYS} kun ishlaydi.`,
  })
  @ApiOkResponse({ type: OrderStatusDto })
  @ApiNotFoundResponse(BAD_LINK)
  async status(@Param('token') token: string): Promise<OrderStatusDto> {
    const { phone, lead } = await sendRpc<OrderStatusLead>(
      this.lead,
      { cmd: ORDER_STATUS_RPC },
      { token },
    );
    const [order] = await sendRpc<CustomerOrderRow[]>(
      this.checkout,
      { cmd: CUSTOMER_CABINET_RPC.ORDERS },
      { phone, leadIds: [lead.id] },
    );
    const view = customerOrderView(lead, order);
    // maydonlar birma-bir: kabinet javobiga keyin qo‘shilgani bu ochiq havolaga o‘tib ketmasin
    return {
      orderNumber: view.orderNumber,
      createdAt: view.createdAt,
      status: view.status,
      statusText: CUSTOMER_ORDER_STATUS_TEXT[view.status],
      phoneMasked: maskPhone(phone)!,
      items: view.items.map(({ name, quantity, unitPrice, lineTotal }) => ({
        name,
        quantity,
        unitPrice,
        lineTotal,
      })),
      itemsAmount: view.itemsAmount,
      deliveryFee: view.deliveryFee,
      totalAmount: view.totalAmount,
      parcels: view.parcels,
    };
  }

  @Post('complaints')
  @Throttle({
    default: {
      ...SITE_COMPLAINT_LIMIT,
      getTracker: (req) => clientNetwork(req.ip as string | undefined),
    },
  })
  @ApiOperation({
    summary: 'Saytdan shikoyat yuborish',
    description:
      'Admin shikoyatlar ro‘yxatiga tushadi (`source: SITE_FORM`). Holat sahifasidan — `orderToken` bilan, boshqa joydan — ' +
      '`phone` bilan. Javob har doim bir xil: raqam yoki buyurtma topilgani aytilmaydi. Bitta IP dan ' +
      `${SITE_COMPLAINT_LIMIT.ttl / 60_000} daqiqada ${SITE_COMPLAINT_LIMIT.limit} ta so‘rov.`,
  })
  @ApiCreatedResponse({ type: SiteComplaintAcceptedDto })
  @ApiBadRequestResponse({
    description:
      'Maydon noto‘g‘ri; errorCode CAPTCHA_INVALID — captcha tokeni yaroqsiz',
  })
  @ApiNotFoundResponse(BAD_LINK)
  @ApiResponse({
    status: 428,
    description:
      'errorCode CAPTCHA_REQUIRED — captcha yoqilgan, `captchaToken` kerak (`orderToken` bilan so‘ralmaydi)',
  })
  @ApiTooManyRequestsResponse({
    description: 'RATE_LIMITED — IP chegarasi; `Retry-After`',
  })
  complain(@Body() dto: SiteComplaintDto): Promise<SiteComplaintAcceptedDto> {
    return sendRpc(this.lead, { cmd: LEAD_COMPLAINT_RPC.SITE_CREATE }, dto);
  }
}
