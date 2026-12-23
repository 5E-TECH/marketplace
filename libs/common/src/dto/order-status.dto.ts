import { ApiProperty, OmitType, PickType } from '@nestjs/swagger';
import {
  CustomerLeadRow,
  CustomerOrderDto,
  CustomerOrderItemDto,
  CustomerOrderStatus,
} from './customer-cabinet.dto';

/** BE-137 (SF-18): SMS dagi tokenli havola bilan bitta buyurtma holati. */

/** gateway → lead: token → ariza. */
export const ORDER_STATUS_RPC = 'lead.order-status.get';

/** Havola ariza yaratilgandan shuncha kun ishlaydi; tokensiz shikoyat ham shu muddatdagi arizaga bog‘lanadi [taklif]. */
export const ORDER_STATUS_LINK_DAYS = 90;

/** Mijozga ko‘rinadigan holat matni [taklif]. */
export const CUSTOMER_ORDER_STATUS_TEXT: Readonly<
  Record<CustomerOrderStatus, string>
> = {
  [CustomerOrderStatus.PENDING]: 'Qabul qilindi, tasdiqlanmoqda',
  [CustomerOrderStatus.CONFIRMED]: 'Tasdiqlandi',
  [CustomerOrderStatus.PREPARING]: 'Yig‘ilmoqda',
  [CustomerOrderStatus.IN_TRANSIT]: 'Yo‘lda',
  [CustomerOrderStatus.DELIVERED]: 'Yetkazildi',
  [CustomerOrderStatus.RETURN_REQUESTED]: 'Qaytarish so‘rovi ko‘rilmoqda',
  [CustomerOrderStatus.RETURNED]: 'Qaytarildi',
  [CustomerOrderStatus.CANCELLED]: 'Bekor qilindi',
  [CustomerOrderStatus.NO_CONTACT]: 'Siz bilan bog‘lana olmadik',
};

export class OrderStatusItemDto extends OmitType(CustomerOrderItemDto, [
  'productId',
] as const) {}

/**
 * Havola begona qo‘lga tushishi mumkin, shuning uchun kabinetdagidan ham kam: ariza va mahsulot ID si, ism va manzil
 * yo‘q; telefon niqoblangan. Sotuvchi, optovik va narx tarkibi hech qayerda yo‘q.
 */
export class OrderStatusDto extends PickType(CustomerOrderDto, [
  'orderNumber',
  'createdAt',
  'status',
  'itemsAmount',
  'deliveryFee',
  'totalAmount',
  'parcels',
] as const) {
  @ApiProperty({
    example: 'Yo‘lda',
    description: '`status` ning mijozga ko‘rsatiladigan o‘zbekcha matni',
  })
  statusText: string;
  @ApiProperty({
    example: '****4567',
    description: 'Buyurtma raqami — niqoblangan',
  })
  phoneMasked: string;
  @ApiProperty({ type: [OrderStatusItemDto] }) items: OrderStatusItemDto[];
}

/** lead-service javobi (ichki): telefon — checkout buyurtmani shu raqam bilan qayta tekshirishi uchun. */
export interface OrderStatusLead {
  phone: string;
  lead: CustomerLeadRow;
}
