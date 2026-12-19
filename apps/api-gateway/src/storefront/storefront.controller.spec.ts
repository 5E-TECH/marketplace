import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { of, throwError } from 'rxjs';
import {
  LEAD_ORDER_RPC,
  SITE_ORDER_RPC,
  SiteOrderDto,
  StorefrontCartQueryDto,
} from '@app/common';
import { StorefrontController } from './storefront.controller';

/** BE-34: asosiy sayt — mehmon savati va buyurtma (gateway). */
describe('StorefrontController (BE-34)', () => {
  const SESSION = 'guest-session-0001';
  const cart = {
    id: '5',
    customerId: null,
    sessionId: SESSION,
    items: [
      {
        id: '31',
        productId: '501',
        variantId: '901',
        shopId: '15',
        quantity: 2,
        unitPriceSnapshot: 251_000,
        lineTotal: 502_000,
        productName: 'Simsiz quloqchin',
        imageUrl: null,
      },
    ],
    totalAmount: 502_000,
    totalQuantity: 2,
  };
  /** Katalog `catalog.order.snapshot-many` javobi: 2 kg × 2 = 4 kg → tarif 44 000, ko‘rinadigan 30 000 + 4 000. */
  const parcel = {
    items: [{ productId: '501', weightGrams: 2_000, approvedPrice: 251_000 }],
    delivery: {
      mode: 'PARTIAL',
      shown: 34_000,
      elchiTariff: 44_000,
      shownOther: 54_000,
    },
  };
  const make = (
    clearFails = false,
    catalogSend: jest.Mock = jest.fn(() => of(parcel)),
    current: unknown = cart,
  ) => {
    const checkout = {
      send: jest.fn((pattern: { cmd: string }) =>
        pattern.cmd === 'cart.clear' && clearFails
          ? throwError(() => new Error('checkout band'))
          : of(current),
      ),
    };
    const lead = {
      send: jest.fn(() => of({ leadId: '7001', confirmMode: 'SMS' })),
    };
    const catalog = { send: catalogSend };
    const controller = new StorefrontController(
      catalog as never,
      checkout as never,
      lead as never,
    );
    return { controller, checkout, lead, catalog };
  };
  const order = {
    name: 'Aziza',
    phone: '+998901234567',
    regionSoato: '1726',
    districtSoato: '1726266',
    addressLine: 'Turkiston ko‘chasi, 27-uy',
    whereDeliver: 'ADDRESS',
    confirmMode: 'SMS',
    consentVersion: '2026-11-16',
  };

  it('savat ochiq shaklda: optovik, variant va egasi yo‘q (TC3)', async () => {
    const { controller, checkout } = make();
    const result = await controller.cart(SESSION);
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: 'cart.get' },
      { owner: { sessionId: SESSION } },
    );
    expect(result).toEqual({
      items: [
        {
          id: '31',
          productId: '501',
          productName: 'Simsiz quloqchin',
          imageUrl: null,
          quantity: 2,
          unitPrice: 251_000,
          lineTotal: 502_000,
        },
      ],
      totalAmount: 502_000,
      totalQuantity: 2,
      weightGrams: 4_000,
      delivery: {
        whereDeliver: 'CENTER',
        fee: 34_000,
        mode: 'PARTIAL',
        options: { CENTER: 34_000, ADDRESS: 54_000 },
      },
      grandTotal: 536_000,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /shopId|variantId|sessionId|elchiTariff|approvedPrice/,
    );
  });

  describe('BE-131: posilka yetkazishi va og‘irlik savat javobida (SF-05 «Jami»)', () => {
    it('yetkazish — buyurtma va operator kartasi chaqiradigan katalog hisobi (`snapshot-many`), sukut — markazgacha', async () => {
      const { controller, catalog } = make();
      await controller.cart(SESSION);
      expect(catalog.send).toHaveBeenCalledTimes(1);
      expect(catalog.send).toHaveBeenCalledWith(
        { cmd: LEAD_ORDER_RPC.CATALOG_SNAPSHOT_MANY },
        { items: [{ productId: '501', quantity: 2 }], whereDeliver: 'CENTER' },
      );
    });

    it('eshikkacha (`whereDeliver=ADDRESS`): fee — eshikkacha, options da markazgacha — tanlanmagan tur', async () => {
      const catalogSend = jest.fn(() =>
        of({
          ...parcel,
          delivery: { ...parcel.delivery, shown: 54_000, shownOther: 34_000 },
        }),
      );
      const { controller } = make(false, catalogSend);
      const result = await controller.cart(SESSION, {
        whereDeliver: 'ADDRESS' as never,
      });
      expect(catalogSend).toHaveBeenCalledWith(expect.anything(), {
        items: [{ productId: '501', quantity: 2 }],
        whereDeliver: 'ADDRESS',
      });
      expect(result).toMatchObject({
        delivery: {
          whereDeliver: 'ADDRESS',
          fee: 54_000,
          mode: 'PARTIAL',
          options: { CENTER: 34_000, ADDRESS: 54_000 },
        },
        grandTotal: 502_000 + 54_000,
      });
    });

    it('savatni o‘zgartiradigan yo‘llar ham posilka maydonlarini qaytaradi', async () => {
      const { controller } = make();
      const expected = {
        weightGrams: 4_000,
        delivery: expect.objectContaining({ fee: 34_000 }),
        grandTotal: 536_000,
      };
      await expect(
        controller.addItem({ productId: '501', quantity: 1 }, SESSION),
      ).resolves.toMatchObject(expected);
      await expect(
        controller.updateItem('31', { quantity: 2 }, SESSION),
      ).resolves.toMatchObject(expected);
      await expect(
        controller.removeItem('31', SESSION, {
          whereDeliver: 'CENTER' as never,
        }),
      ).resolves.toMatchObject(expected);
    });

    it('bo‘sh savat — katalog chaqirilmaydi: og‘irlik 0, yetkazish va «Jami» yo‘q', async () => {
      const empty = { ...cart, items: [], totalAmount: 0, totalQuantity: 0 };
      const { controller, catalog } = make(false, undefined, empty);
      await expect(controller.clearCart(SESSION)).resolves.toEqual({
        items: [],
        totalAmount: 0,
        totalQuantity: 0,
        weightGrams: 0,
        delivery: null,
        grandTotal: null,
      });
      expect(catalog.send).not.toHaveBeenCalled();
    });

    it('katalog javob bermadi — savat baribir qaytadi, yetkazishsiz (null)', async () => {
      const { controller } = make(
        false,
        jest.fn(() => throwError(() => new Error('katalog band'))),
      );
      await expect(controller.cart(SESSION)).resolves.toMatchObject({
        items: [expect.objectContaining({ id: '31' })],
        totalAmount: 502_000,
        weightGrams: null,
        delivery: null,
        grandTotal: null,
      });
    });

    it('mahsulot katalogda topilmadi — og‘irlik ham, yetkazish ham null', async () => {
      const { controller } = make(
        false,
        jest.fn(() => of({ items: [null], delivery: null })),
      );
      await expect(controller.cart(SESSION)).resolves.toMatchObject({
        weightGrams: null,
        delivery: null,
        grandTotal: null,
      });
    });

    it('eski katalog javobi (`shownOther` yo‘q) — options null, summa bor', async () => {
      const { controller } = make(
        false,
        jest.fn(() =>
          of({
            ...parcel,
            delivery: { mode: 'FREE', shown: 0, elchiTariff: 44_000 },
          }),
        ),
      );
      await expect(controller.cart(SESSION)).resolves.toMatchObject({
        delivery: {
          whereDeliver: 'CENTER',
          fee: 0,
          mode: 'FREE',
          options: null,
        },
        grandTotal: 502_000,
      });
    });

    it('`whereDeliver` ixtiyoriy; faqat CENTER yoki ADDRESS', async () => {
      const check = (query: object) =>
        validate(plainToInstance(StorefrontCartQueryDto, query));
      expect(await check({})).toEqual([]);
      expect(await check({ whereDeliver: 'ADDRESS' })).toEqual([]);
      expect(
        (await check({ whereDeliver: 'POCHTA' })).map((e) => e.property),
      ).toEqual(['whereDeliver']);
    });
  });

  it('x-session-id yo‘q yoki noto‘g‘ri — 400', async () => {
    const { controller } = make();
    await expect(controller.cart(undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(controller.cart('qisqa')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('TC1: buyurtma — savatdagi hamma tovar bitta so‘rovda lidga, keyin savat bo‘shaydi', async () => {
    const { controller, checkout, lead } = make();
    await expect(
      controller.order(order as never, '203.0.113.7', SESSION, 'jest'),
    ).resolves.toEqual({ leadId: '7001', confirmMode: 'SMS' });
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: SITE_ORDER_RPC.CREATE },
      {
        order,
        lines: [{ productId: '501', quantity: 2 }],
        ip: '203.0.113.7',
        userAgent: 'jest',
      },
    );
    expect(checkout.send).toHaveBeenLastCalledWith(
      { cmd: 'cart.clear' },
      { owner: { sessionId: SESSION } },
    );
  });

  it('savat bo‘shatilmasa ham lid yaratilgan javob qaytadi', async () => {
    const { controller } = make(true);
    await expect(
      controller.order(order as never, '', SESSION, undefined),
    ).resolves.toMatchObject({ leadId: '7001' });
  });

  it('TC2: ko‘cha/uy bo‘sh (faqat bo‘shliq) — 400, maydon nomi bilan', async () => {
    const errors = await validate(
      plainToInstance(SiteOrderDto, { ...order, addressLine: '   ' }),
    );
    expect(errors.map((error) => error.property)).toEqual(['addressLine']);
    const ok = await validate(plainToInstance(SiteOrderDto, order));
    expect(ok).toEqual([]);
  });
});
