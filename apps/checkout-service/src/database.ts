import type { DatabaseDefinition } from '@app/common';
import { CreateCheckoutTables1722513600000 } from './migrations/1722513600000-create-checkout-tables';
import { CreateCartTables1723032000000 } from './migrations/1723032000000-create-cart-tables';
import { CreateOrderHistory1723200000000 } from './migrations/1723200000000-create-order-history';
import { CreateElchiWebhookEvent1724587200000 } from './migrations/1724587200000-create-elchi-webhook-event';
import { AddDeliveryFee1725192000000 } from './migrations/1725192000000-add-delivery-fee';
import { AddSalesOrderSessionId1726329600000 } from './migrations/1726329600000-add-sales-order-session-id';
import { AddCartItemProductName1726416000000 } from './migrations/1726416000000-add-cart-item-product-name';
import { AddSellerOrderQrToken1726502400000 } from './migrations/1726502400000-add-seller-order-qr-token';
import { AddSellerOrderToBePaid1726588800000 } from './migrations/1726588800000-add-seller-order-to-be-paid';
import { CreateReturnRequests1727481600000 } from './migrations/1727481600000-create-return-requests';
import { MoneyToBigint1795219200000 } from './migrations/1795219200000-money-to-bigint';
import { CreateCheckoutOutbox1795305600000 } from './migrations/1795305600000-create-checkout-outbox';
import { LeadOrder1796342400000 } from './migrations/1796342400000-lead-order';
import { ParcelFulfillment1796428800000 } from './migrations/1796428800000-parcel-fulfillment';
import { SiteMultiItemOrder1797984000000 } from './migrations/1797984000000-site-multi-item-order';
import { StaffReturnRequest1798243200000 } from './migrations/1798243200000-staff-return-request';
import { ElchiWebhookResult1796601600000 } from './migrations/1796601600000-elchi-webhook-result';
import { OrderItemFiscal1797120000000 } from './migrations/1797120000000-order-item-fiscal';
import { OrderDisputeLabel1798934400000 } from './migrations/1798934400000-order-dispute-label';
import { DeliveryShownOther1799280000000 } from './migrations/1799280000000-delivery-shown-other';
import { OrderItemUpsell1799366400000 } from './migrations/1799366400000-order-item-upsell';
import { ReturnPhoto1799020800000 } from './migrations/1799020800000-return-photo';
import { SalesOrderReturningIndex1800000000400 } from './migrations/1800000000400-sales-order-returning-index';
import { SalesOrderItemProductIndex1800000000500 } from './migrations/1800000000500-sales-order-item-product-index';
import { ProblemOrders1800000009600 } from './migrations/1800000009600-problem-orders';
// BE-70: eski do‘kon nomlari (ko‘rinish, tarix jadvali, ustunlar)
import { DropLegacySellerOrder1800000011700 } from './migrations/1800000011700-drop-legacy-seller-order';
// BE-25 (FE-18): qaytganlarni qabul akti
import { ReturnReceipt1800000011710 } from './migrations/1800000011710-return-receipt';
import { ElchiForecast1800000010100 } from './migrations/1800000010100-elchi-forecast';
// BE-60: ertangi sanali ochiq yig‘ish vazifalari bugunga
import { Be60PickDateToday1800000060000 } from './migrations/1800000060000-be60-pick-date-today';
import { Be95ParcelSplit1800000095100 } from './migrations/1800000095100-be95-parcel-split';
// BE-110: takroriy xarid belgisi
import { Be110RepeatPurchase1800000011810 } from './migrations/1800000011810-be110-repeat-purchase';
import { Be127OrderPiiMask1800000127001 } from './migrations/1800000127001-be127-order-pii-mask';
import { Be142WebhookDuplicate1800000142100 } from './migrations/1800000142100-be142-webhook-duplicate';
import { Cart } from './entities/cart.entity';
import { CartItem } from './entities/cart-item.entity';
import { OutboxEvent } from '@app/common';

/**
 * checkout-service bazasi (BE-04): sxema, entity va migratsiyalar bitta joyda — modul (`checkout.module.ts`) va migratsiya CLI
 * (`migrate.ts`) shu ro‘yxatdan foydalanadi. Yangi migratsiya shu yerga qo‘shiladi.
 */
export const CHECKOUT_DB: DatabaseDefinition = {
  schema: 'checkout',
  entities: [Cart, CartItem, OutboxEvent],
  migrations: [
    CreateCheckoutTables1722513600000,
    CreateCartTables1723032000000,
    CreateOrderHistory1723200000000,
    CreateElchiWebhookEvent1724587200000,
    AddDeliveryFee1725192000000,
    AddSalesOrderSessionId1726329600000,
    AddCartItemProductName1726416000000,
    AddSellerOrderQrToken1726502400000,
    AddSellerOrderToBePaid1726588800000,
    CreateReturnRequests1727481600000,
    MoneyToBigint1795219200000,
    CreateCheckoutOutbox1795305600000,
    LeadOrder1796342400000,
    ParcelFulfillment1796428800000,
    SiteMultiItemOrder1797984000000,
    StaffReturnRequest1798243200000,
    ElchiWebhookResult1796601600000,
    OrderItemFiscal1797120000000,
    OrderDisputeLabel1798934400000,
    ReturnPhoto1799020800000,
    DeliveryShownOther1799280000000,
    OrderItemUpsell1799366400000,
    SalesOrderReturningIndex1800000000400,
    SalesOrderItemProductIndex1800000000500,
    ProblemOrders1800000009600,
    DropLegacySellerOrder1800000011700,
    ReturnReceipt1800000011710, // BE-25 (FE-18)
    ElchiForecast1800000010100,
    Be60PickDateToday1800000060000, // BE-60
    Be95ParcelSplit1800000095100,
    Be110RepeatPurchase1800000011810,
    Be127OrderPiiMask1800000127001, // BE-127
    Be142WebhookDuplicate1800000142100, // BE-142
  ],
};
