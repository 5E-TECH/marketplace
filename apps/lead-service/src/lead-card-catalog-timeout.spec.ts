import { ClientProxy } from '@nestjs/microservices';
import { delay, NEVER, Observable, of } from 'rxjs';
import {
  CheckoutDeliveryDestination,
  LEAD_CATALOG_RPC,
  LEAD_ORDER_RPC,
  LeadStatus,
  UserNamesClient,
} from '@app/common';
import { CatalogOfferClient } from './catalog-offer.client';
import { Lead, LeadItem } from './entities';
import { LeadCardService } from './lead-card.service';
import { LeadQueueController } from './lead-queue.controller';
import { LeadUpsellService } from './lead-upsell.service';

/**
 * Karta katalogni qisqa kutadi (jim bo‘lsa — zaxira ko‘rinishi), pul yo‘llari (summa hisobi, tasdiq oldidan tekshiruv,
 * tovar qo‘shish) esa avvalgidek 10 s gacha: sekin katalogda narxsiz o‘tib ketmaydi.
 */
describe('Lid kartasi: katalog kutishi', () => {
  const at = new Date('2026-12-01T10:00:00Z');
  const lead = {
    id: '1',
    productId: '501',
    operatorId: '41',
    status: LeadStatus.BOOKED,
    phoneE164: '+998901234567',
    salePrice: '100000',
    quantity: 2,
    attempts: 0,
    regionSoato: '1726',
    districtSoato: '1726273',
    addressLine: 'Chilonzor 5',
    whereDeliver: CheckoutDeliveryDestination.CENTER,
    createdAt: at,
  };
  const previous = { ...lead, id: '2', productId: '502', quantity: 1 };
  const line = (id: string, productId: string, isUpsell = false) => ({
    id,
    leadId: '1',
    position: Number(id),
    productId,
    productName: `Tovar ${productId}`,
    quantity: 1,
    salePrice: '50000',
    isUpsell,
  });
  const offer = (productId: string) => ({
    productId,
    name: `Mahsulot ${productId}`,
    withdrawn: false,
    cpaAvailable: true,
    approvedPrice: 60_000,
    stock: 10,
    centerDeliveryFee: 30_000,
    addressDeliveryFee: 50_000,
  });

  const answers: Record<string, (data: any) => unknown> = {
    [LEAD_CATALOG_RPC.OFFER_GET]: ({ productId }) => offer(productId),
    [LEAD_CATALOG_RPC.OFFER_LIST]: ({ productIds }) => productIds.map(offer),
    [LEAD_CATALOG_RPC.OFFER_QUOTE]: () => ({
      deliveryFee: 34_000,
      deliveryMode: 'PARTIAL',
      weightGrams: 1_200,
    }),
    [LEAD_ORDER_RPC.CATALOG_SNAPSHOT_MANY]: ({ items }) => ({
      items: items.map(() => ({ weightGrams: 500 })),
      delivery: { mode: 'SEPARATE', shown: 40_000 },
    }),
  };
  const silent = () => NEVER;
  const afterMs = (ms: number) => (cmd: string, data: unknown) =>
    of(answers[cmd](data)).pipe(delay(ms));

  const setup = (
    reply: (cmd: string, data: unknown) => Observable<unknown>,
    {
      lines = [] as ReturnType<typeof line>[],
      quantity = 2,
      down = false,
    } = {},
  ) => {
    const row = { ...lead, quantity };
    const client = {
      send: ({ cmd }: { cmd: string }, data: unknown) => reply(cmd, data),
    } as unknown as ClientProxy;
    const items = {
      find: async ({ where }: { where: { isUpsell?: boolean } }) =>
        lines.filter((l) => where.isUpsell === undefined || l.isUpsell),
      update: jest.fn(async () => undefined),
    };
    const leads = {
      findOne: async () => row,
      // `listMine` — operator bo‘yicha; `previousLeads` — raqam bo‘yicha
      find: async ({ where }: { where: { operatorId?: string } }) =>
        where.operatorId ? [row] : [previous],
    };
    const manager = {
      query: async () => [{ n: 0 }],
      getRepository: (entity: unknown) =>
        entity === LeadItem ? items : entity === Lead ? leads : {},
    };
    const catalog = new CatalogOfferClient(client);
    const cards = new LeadCardService(
      { ...leads, manager } as never,
      { find: async () => [], query: async () => [] } as never,
      { find: async () => [], count: async () => 0 } as never,
      { findOne: async () => null } as never,
      catalog,
      client,
      {
        send: () => (down ? NEVER : of({ ok: false })),
      } as unknown as ClientProxy,
      new UserNamesClient({
        send: () => (down ? NEVER : of([])),
      } as unknown as ClientProxy),
    );
    const upsell = new LeadUpsellService(
      { ...manager, manager } as never,
      catalog,
      cards,
    );
    const confirmByOperator = jest.fn(async () => undefined);
    const controller = new LeadQueueController(
      {} as never,
      cards,
      { confirmByOperator } as never,
      {} as never,
      { withPhone: async (card: unknown) => card } as never,
    );
    return { cards, upsell, controller, catalog, items, confirmByOperator };
  };

  const timed = async <T>(work: Promise<T>) => {
    const started = Date.now();
    const value = await work;
    return { value, elapsed: Date.now() - started };
  };

  describe('ko‘rsatish (haqiqiy vaqt)', () => {
    it('katalog jim: karta va ro‘yxat ~3 s da ochiladi — nomsiz, narx null', async () => {
      const lines = [line('0', '501'), line('1', '503', true)];
      const [one, parcel, mine] = await Promise.all([
        timed(setup(silent, { quantity: 1 }).cards.forOperator('41', '1')),
        timed(setup(silent, { lines }).cards.forOperator('41', '1')),
        timed(setup(silent).cards.listMine('41')),
      ]);
      for (const { value: card } of [one, parcel]) {
        expect(card.product).toEqual({
          id: '501',
          name: '',
          salePrice: 100_000,
        });
        expect(card.price).toBeNull();
        expect(card.previousLeads).toMatchObject([
          { id: '2', productName: '' },
        ]);
        expect(card.address).toMatchObject({ addressLine: 'Chilonzor 5' });
      }
      expect(parcel.value.items).toHaveLength(2);
      expect(mine.value).toMatchObject([{ id: '1', productName: '' }]);
      for (const { elapsed } of [one, parcel, mine])
        expect(elapsed).toBeLessThan(5_000);
    }, 30_000);

    it('katalog 1 s da javob beradi: nomlar va narx joyida', async () => {
      const lines = [line('0', '501'), line('1', '503', true)];
      const [one, parcel, mine] = await Promise.all([
        setup(afterMs(1_000)).cards.forOperator('41', '1'),
        setup(afterMs(1_000), { lines }).cards.forOperator('41', '1'),
        setup(afterMs(1_000)).cards.listMine('41'),
      ]);
      expect(one.product.name).toBe('Mahsulot 501');
      expect(one.previousLeads[0].productName).toBe('Mahsulot 502');
      expect(one.price).toMatchObject({
        subtotal: 200_000,
        deliveryFee: 34_000,
        totalAmount: 234_000,
        deliveryMode: 'PARTIAL',
      });
      // birinchi qator — lidning o‘z soni (2)
      expect(parcel.price).toMatchObject({
        subtotal: 150_000,
        deliveryFee: 40_000,
        totalAmount: 190_000,
        weightGrams: 1_500,
      });
      expect(mine[0].productName).toBe('Mahsulot 501');
    }, 30_000);
  });

  describe('soxta soat', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const run = async <T>(work: Promise<T>) => {
      const result = timed(work);
      result.catch(() => undefined); // xato pastda qaytadi — soat yurayotganda «unhandled» bo‘lmasin
      await jest.advanceTimersByTimeAsync(60_000);
      return result;
    };

    it('katalog, identity va integratsiya birga jim: karta baribir 5 s ichida', async () => {
      const { value, elapsed } = await run(
        setup(silent, { down: true }).cards.forOperator('41', '1'),
      );
      expect(value.price).toBeNull();
      expect(elapsed).toBeLessThanOrEqual(5_000);
    });

    it('katalog jim: PATCH manzil saqlaydi va (karta ikki marta yig‘ilsa ham) gateway kutishiga sig‘adi', async () => {
      const { controller, confirmByOperator } = setup(silent);
      const { value, elapsed } = await run(
        controller.updateAddress({
          operatorId: '41',
          leadId: '1',
          address: {} as never,
        }),
      );
      expect(confirmByOperator).toHaveBeenCalledTimes(1);
      expect(value.price).toBeNull();
      expect(elapsed).toBeLessThan(8_000);
    });

    it('faqat narx so‘rovi jim: bir dona — sahifadagi yetkazish, ko‘p dona — null', async () => {
      const quoteSilent = (cmd: string, data: unknown) =>
        cmd === LEAD_CATALOG_RPC.OFFER_QUOTE ? NEVER : of(answers[cmd](data));
      const one = await run(
        setup(quoteSilent, { quantity: 1 }).cards.forOperator('41', '1'),
      );
      expect(one.value.price).toMatchObject({
        deliveryFee: 30_000,
        totalAmount: 130_000,
      });
      const many = await run(setup(quoteSilent).cards.forOperator('41', '1'));
      expect(many.value.product.name).toBe('Mahsulot 501');
      expect(many.value.price).toBeNull();
    });

    // Karta kutishidan (3 s) uzoq, sukutdagidan (10 s) qisqa: pul yo‘li javobni kutib oladi
    const slow = afterMs(9_000);
    const quote = { operatorId: '41', leadId: '1', quantity: 3 };
    const whereDeliver = CheckoutDeliveryDestination.CENTER;

    it('summa hisobi (/quote): 9 s da kelgan narx ham hisobga olinadi', async () => {
      const one = await run(
        setup(slow).controller.quote({ ...quote, whereDeliver }),
      );
      expect(one.value).toMatchObject({
        subtotal: 300_000,
        deliveryFee: 34_000,
        totalAmount: 334_000,
      });
      const parcel = await run(
        setup(slow, {
          lines: [line('0', '501'), line('1', '503', true)],
        }).controller.quote({ ...quote, whereDeliver }),
      );
      expect(parcel.value).toMatchObject({
        subtotal: 200_000,
        deliveryFee: 40_000,
        totalAmount: 240_000,
      });
    });

    it('tasdiq oldidan: 9 s da kelgan yangi narx tasdiqni to‘xtatadi va qatorga yoziladi', async () => {
      const { upsell, items } = setup(slow, {
        lines: [line('1', '503', true)],
      });
      await expect(
        run(upsell.checkBeforeConfirm('41', '1')),
      ).rejects.toMatchObject({ status: 409 });
      expect(items.update).toHaveBeenCalledWith(
        { id: '1' },
        { salePrice: '60000' },
      );
    });

    it('tovar qo‘shish: 9 s da kelgan qoldiq tekshiriladi («katalog javob bermadi» emas)', async () => {
      await expect(
        run(setup(slow).upsell.add('41', '1', '503', 11)),
      ).rejects.toMatchObject({
        status: 400,
        message: 'Qoldiq yetarli emas: omborda 10 dona',
      });
    });

    it('umumiy mijoz sukuti — 10 s', async () => {
      const { catalog } = setup(silent);
      let settled = 0;
      const calls = [
        catalog.get('501'),
        catalog.list({ productIds: ['501'] }),
        catalog.orderSnapshotMany(
          [{ productId: '501', quantity: 1 }],
          whereDeliver,
        ),
      ].map((call) => call.catch(() => null).finally(() => (settled += 1)));
      await jest.advanceTimersByTimeAsync(9_999);
      expect(settled).toBe(0);
      await jest.advanceTimersByTimeAsync(1);
      expect(settled).toBe(calls.length);
    });
  });
});
