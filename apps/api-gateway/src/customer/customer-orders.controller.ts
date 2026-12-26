import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Inject,
  Ip,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CUSTOMER_CABINET_RPC,
  CustomerLeadPage,
  CustomerLeadRow,
  CustomerOrderDto,
  CustomerOrderRepeatedDto,
  CustomerOrderRow,
  CustomerOrdersPageDto,
  CustomerOrdersQueryDto,
  CustomerRepeatInput,
  RepeatCustomerOrderDto,
  RmqClient,
  sendRpc,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { customerOrderView } from './customer-order-view';
import { CustomerAuth, CustomerPhone } from './customer-session.guard';

const NO_STORE = 'private, no-store';

/** BE-107 (TZ 6.11 SAYT-3): mijozning o‘z buyurtmalari. Telefon har so‘rovda faqat tokendan olinadi. */
@ApiTags('customer')
@CustomerAuth()
@Controller('customer/orders')
export class CustomerOrdersController {
  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
  ) {}

  @Get()
  @Header('Cache-Control', NO_STORE)
  @ApiOperation({
    summary: 'Buyurtmalarim: holat, trek va summa (yangisi tepada)',
    description:
      'Shu telefondagi sotuvchi sahifasi va sayt buyurtmalari, hali tasdiqlanmagan arizalar ham (`PENDING`).',
  })
  @ApiOkResponse({ type: CustomerOrdersPageDto })
  async list(
    @CustomerPhone() phone: string,
    @Query() { page, limit }: CustomerOrdersQueryDto,
  ): Promise<CustomerOrdersPageDto> {
    const leads = await sendRpc<CustomerLeadPage>(
      this.lead,
      { cmd: CUSTOMER_CABINET_RPC.LEADS },
      { phone, page, limit },
    );
    return {
      items: await this.withOrders(phone, leads.items),
      total: leads.total,
      page,
      limit,
      totalPages: Math.ceil(leads.total / limit),
    };
  }

  @Get(':id')
  @Header('Cache-Control', NO_STORE)
  @ApiOperation({ summary: 'Bitta buyurtma' })
  @ApiOkResponse({ type: CustomerOrderDto })
  @ApiNotFoundResponse({
    description: 'Buyurtma yo‘q yoki boshqa telefonniki (javob bir xil)',
  })
  async get(
    @CustomerPhone() phone: string,
    @Param('id', ParseLeadIdPipe) id: string,
  ): Promise<CustomerOrderDto> {
    const lead = await sendRpc<CustomerLeadRow>(
      this.lead,
      { cmd: CUSTOMER_CABINET_RPC.LEAD },
      { phone, id },
    );
    return (await this.withOrders(phone, [lead]))[0];
  }

  @Post(':id/repeat')
  // sayt buyurtmasi bilan bir xil: SMS yuborishi mumkin (`POST /storefront/orders`)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiHeader({ name: 'user-agent', required: false })
  @ApiOperation({
    summary: '«Qayta buyurtma»: o‘sha tovarlar bilan yangi sayt buyurtmasi',
    description:
      'Joriy sayt narxida, `POST /storefront/orders` qoidalari bilan (dublikat, qora ro‘yxat, SMS yoki qo‘ng‘iroq). ' +
      '`contact` berilmasa o‘sha buyurtmadagi manzil olinadi va operator qo‘ng‘iroq qilib tekshiradi.',
  })
  @ApiCreatedResponse({ type: CustomerOrderRepeatedDto })
  @ApiBadRequestResponse({
    description:
      'Maydon noto‘g‘ri yoki avvalgi buyurtma manzilini ishlatib bo‘lmaydi (`details[].field` = `contact`)',
  })
  @ApiNotFoundResponse({
    description: 'Buyurtma yo‘q yoki boshqa telefonniki',
  })
  @ApiConflictResponse({
    description:
      'Tovar saytda sotuvda emas (SITE_PRODUCT_UNAVAILABLE) yoki shu tovar bo‘yicha arizalar 24 soatda 3 marta rad ' +
      'etilgan (ORDER_RECENTLY_REJECTED; BE-141)',
  })
  repeat(
    @CustomerPhone() phone: string,
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: RepeatCustomerOrderDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ): Promise<CustomerOrderRepeatedDto> {
    const input: CustomerRepeatInput = {
      phone,
      id,
      dto,
      ip: ip || null,
      userAgent: userAgent?.slice(0, 1000) || null,
    };
    return sendRpc(this.lead, { cmd: CUSTOMER_CABINET_RPC.REPEAT }, input);
  }

  private async withOrders(
    phone: string,
    leads: CustomerLeadRow[],
  ): Promise<CustomerOrderDto[]> {
    if (!leads.length) return [];
    const orders = await sendRpc<CustomerOrderRow[]>(
      this.checkout,
      { cmd: CUSTOMER_CABINET_RPC.ORDERS },
      { phone, leadIds: leads.map((lead) => lead.id) },
    );
    const byLead = new Map(orders.map((order) => [order.leadId, order]));
    return leads.map((lead) => customerOrderView(lead, byLead.get(lead.id)));
  }
}
