import {
  EXCEPTION_FILTERS_METADATA,
  GUARDS_METADATA,
} from '@nestjs/common/constants';
import { CustomerOrderController } from '../../../lead-service/src/customer-order.controller';
import { CustomerOrderService } from '../../../lead-service/src/customer-order.service';
import { LeadModule } from '../../../lead-service/src/lead.module';
import { CheckoutModule } from '../../../checkout-service/src/checkout.module';
import { CustomerOrdersController as CheckoutCustomerOrders } from '../../../checkout-service/src/customer-orders.controller';
import { CustomerOrdersService } from '../../../checkout-service/src/customer-orders.service';
import { CustomerAuthController as IdentityCustomerAuth } from '../../../identity-service/src/customer-auth/customer-auth.controller';
import { CustomerAuthService } from '../../../identity-service/src/customer-auth/customer-auth.service';
import { IdentityModule } from '../../../identity-service/src/identity.module';
import {
  CustomerLeadRow,
  CustomerOrderRow,
  LeadOrderStatus,
  LeadStatus,
  RpcHttpExceptionFilter,
} from '@app/common';
import { AppModule } from '../app.module';
import { CustomerAuthController } from './customer-auth.controller';
import { customerOrderView } from './customer-order-view';
import { CustomerOrdersController } from './customer-orders.controller';
import { CustomerSessionGuard } from './customer-session.guard';

const metadata = (key: string, target: object) =>
  Reflect.getMetadata(key, target) as unknown;

describe('BE-107 mijoz kabineti', () => {
  // OTP brute-force va SMS toshqini: limit tasodifan olib tashlansa shu test yiqiladi (auth.throttle.spec kabi)
  it.each([
    [CustomerAuthController.prototype.sendOtp, 3],
    [CustomerAuthController.prototype.verify, 5],
    [CustomerOrdersController.prototype.repeat, 5],
  ])('IP chegarasi, daqiqasiga (%#): %p → %i', (handler, limit) => {
    expect(metadata('THROTTLER:LIMITdefault', handler)).toBe(limit);
    expect(metadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
  });

  it('buyurtma yo‘llari platforma guardlaridan ozod, lekin hammasi mijoz tokeni guardi ostida', () => {
    expect(metadata(GUARDS_METADATA, CustomerOrdersController)).toEqual([
      CustomerSessionGuard,
    ]);
  });

  it('controller va servislar modullarda ro‘yxatda (aks holda RMQ timeout)', () => {
    for (const [module, controller, service] of [
      [IdentityModule, IdentityCustomerAuth, CustomerAuthService],
      [LeadModule, CustomerOrderController, CustomerOrderService],
      [CheckoutModule, CheckoutCustomerOrders, CustomerOrdersService],
    ] as const) {
      expect(metadata('controllers', module)).toContain(controller);
      expect(metadata('providers', module)).toContain(service);
      // filtrsiz servisning 404/409/423 i gateway da 500 bo‘lib qoladi
      expect(metadata(EXCEPTION_FILTERS_METADATA, controller)).toEqual([
        RpcHttpExceptionFilter,
      ]);
    }
    expect(metadata('controllers', AppModule)).toEqual(
      expect.arrayContaining([
        CustomerAuthController,
        CustomerOrdersController,
      ]),
    );
  });

  describe('javob ko‘rinishi', () => {
    const lead: CustomerLeadRow = {
      id: '7001',
      status: LeadStatus.NEW,
      orderStatus: null,
      createdAt: '2026-12-22T10:00:00.000Z',
      items: [{ productId: '1', name: 'A', quantity: 2, unitPrice: 100 }],
    };

    it.each([
      [LeadStatus.NEW, 'PENDING'],
      [LeadStatus.BOOKED, 'PENDING'],
      [LeadStatus.CALLBACK, 'PENDING'],
      [LeadStatus.CONFIRMED, 'CONFIRMED'],
      [LeadStatus.REJECTED, 'CANCELLED'],
      [LeadStatus.NO_CONTACT, 'NO_CONTACT'],
    ])('buyurtmasiz ariza: %s → %s', (status, shown) => {
      expect(customerOrderView({ ...lead, status }, undefined).status).toBe(
        shown,
      );
    });

    const byOrder: Record<LeadOrderStatus, string> = {
      CONFIRMED: 'CONFIRMED',
      PICKING: 'PREPARING',
      PACKED: 'PREPARING',
      HANDED_TO_ELCHI: 'IN_TRANSIT',
      IN_TRANSIT: 'IN_TRANSIT',
      DELIVERED: 'DELIVERED',
      REMITTED: 'DELIVERED',
      SETTLED: 'DELIVERED',
      RETURN_REQUESTED: 'RETURN_REQUESTED',
      REFUSED: 'RETURNED',
      RETURNING: 'RETURNED',
      RETURNED_GRADED: 'RETURNED',
      CANCELLED: 'CANCELLED',
    };
    it.each(Object.entries(byOrder))(
      'buyurtma holati: %s → %s',
      (status, shown) => {
        const orderStatus = status as LeadOrderStatus;
        expect(
          customerOrderView(
            { ...lead, status: LeadStatus.CONFIRMED, orderStatus },
            undefined,
          ).status,
        ).toBe(shown);
      },
    );

    it('TC4: servis javobiga keyin qo‘shilgan ichki maydon ham mijozga o‘tmaydi', () => {
      const secret = { affiliateId: '77', affiliateFee: 65_000, basePrice: 1 };
      const order = {
        leadId: '7001',
        orderNumber: 'L-5',
        status: LeadOrderStatus.DELIVERED,
        deliveryFee: 10,
        totalAmount: 210,
        ...secret,
        items: [
          { productId: '1', name: 'A', quantity: 2, unitPrice: 100, ...secret },
        ],
        parcels: [{ trackingNumber: '9', trackingUrl: null, ...secret }],
      } as CustomerOrderRow;
      const view = customerOrderView(
        { ...lead, ...secret } as CustomerLeadRow,
        order,
      );
      expect(JSON.stringify(view)).not.toMatch(/affiliate|basePrice|65000/i);
      expect(view).toMatchObject({
        status: 'DELIVERED',
        itemsAmount: 200,
        totalAmount: 210,
        parcels: [{ trackingNumber: '9', trackingUrl: null }],
      });
    });
  });
});
