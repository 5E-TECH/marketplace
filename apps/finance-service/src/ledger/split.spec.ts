import type { OrderStatusChangedEvent } from '@app/common';
import { orderEvent } from './order-events.samples';
import {
  SplitError,
  SplitLine,
  deliveryRounding,
  splitDelivered,
} from './split';

const view = (lines: SplitLine[]) =>
  Object.fromEntries(
    lines.map((l) => [
      `${l.account}${l.ownerId ? ':' + l.ownerId : ''}/${l.lineKind}`,
      l.amount,
    ]),
  );

describe('splitDelivered (BE-22)', () => {
  it('TC1: 251 000 → optovik 140 000, sotuvchi 65 000, qo‘ng‘iroq markazi 12 000, platforma 34 000', () => {
    expect(view(splitDelivered(orderEvent()))).toEqual({
      'WHOLESALER:W/WHOLESALER_BASE': 140000,
      'AFFILIATE:A/AFFILIATE_FEE': 65000,
      'CALL_CENTER/CALL_CENTER_FEE': 12000,
      'PLATFORM_SERVICE/PLATFORM_SERVICE': 34000,
      'COD_CLEARING/COD_RECEIVABLE': -251000,
    });
  });

  it('TC6: sotuv 276 000 → sotuvchi 65 000 + 21 250, platforma 34 000 + 3 750; optovik va markaz o‘zgarmaydi', () => {
    const lines = view(splitDelivered(orderEvent({}, { salePrice: 276000 })));
    expect(lines).toEqual({
      'WHOLESALER:W/WHOLESALER_BASE': 140000,
      'AFFILIATE:A/AFFILIATE_FEE': 65000,
      'AFFILIATE:A/AFFILIATE_MARKUP': 21250,
      'CALL_CENTER/CALL_CENTER_FEE': 12000,
      'PLATFORM_SERVICE/PLATFORM_SERVICE': 34000,
      'PLATFORM_SERVICE/PLATFORM_MARKUP': 3750,
      'COD_CLEARING/COD_RECEIVABLE': -276000,
    });
  });

  it('TC7: 85% butun chiqmasa sotuvchiga butun so‘m, qoldiq platformaga; yig‘indi = sotuv narxi', () => {
    const lines = view(splitDelivered(orderEvent({}, { salePrice: 276010 })));
    expect(lines['AFFILIATE:A/AFFILIATE_MARKUP']).toBe(21258);
    expect(lines['PLATFORM_SERVICE/PLATFORM_MARKUP']).toBe(3752);
    const one = view(splitDelivered(orderEvent({}, { salePrice: 251001 })));
    expect(one['AFFILIATE:A/AFFILIATE_MARKUP']).toBeUndefined(); // 0 qator yozilmaydi
    expect(one['PLATFORM_SERVICE/PLATFORM_MARKUP']).toBe(1);
  });

  it('TC7: har ustama uchun (0…10 000) qatorlar yig‘indisi sotuv narxiga teng va sotuvchi ulushi ⌊0.85U⌋', () => {
    for (let u = 0; u <= 10000; u++) {
      const lines = splitDelivered(orderEvent({}, { salePrice: 251000 + u }));
      const positive = lines.filter((l) => l.lineKind !== 'COD_RECEIVABLE');
      expect(positive.reduce((s, l) => s + l.amount, 0)).toBe(251000 + u);
      expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(0);
      const aff =
        lines.find((l) => l.lineKind === 'AFFILIATE_MARKUP')?.amount ?? 0;
      expect(aff).toBe(Math.floor((u * 85) / 100));
    }
  });

  it('TC8: qisman rejim (262 000, yashirilgan 10 000) — ELCHI 10 000, ustama faqat tovar qismidan', () => {
    const partial = {
      approvedPrice: 262000,
      salePrice: 262000,
      split: {
        affiliateFee: 65000,
        callCenterFee: 12000,
        hiddenDelivery: 10000,
      },
    };
    expect(
      view(
        splitDelivered(
          orderEvent({ delivery: { mode: 'PARTIAL', cost: 30000 } }, partial),
        ),
      ),
    ).toMatchObject({
      'ELCHI/HIDDEN_DELIVERY': 10000,
      'PLATFORM_SERVICE/PLATFORM_SERVICE': 35000,
    });
    const marked = view(
      splitDelivered(
        orderEvent(
          { delivery: { mode: 'PARTIAL', cost: 30000 } },
          { ...partial, salePrice: 287000 },
        ),
      ),
    );
    expect(marked).toMatchObject({
      'ELCHI/HIDDEN_DELIVERY': 10000,
      'AFFILIATE:A/AFFILIATE_MARKUP': 21250,
      'PLATFORM_SERVICE/PLATFORM_MARKUP': 3750,
    });
  });

  it('ko‘p dona: narxlar soniga ko‘paytiriladi, split — qator jami', () => {
    const lines = view(
      splitDelivered(
        orderEvent(
          {},
          {
            quantity: 2,
            split: {
              affiliateFee: 130000,
              callCenterFee: 12000,
              hiddenDelivery: 0,
            },
          },
        ),
      ),
    );
    expect(lines['WHOLESALER:W/WHOLESALER_BASE']).toBe(280000);
    expect(lines['PLATFORM_SERVICE/PLATFORM_SERVICE']).toBe(
      502000 - 280000 - 130000 - 12000,
    );
  });

  it('noto‘g‘ri hodisa rad etiladi', () => {
    expect(() => splitDelivered(orderEvent({}, { salePrice: 250000 }))).toThrow(
      SplitError,
    );
    expect(() => splitDelivered(orderEvent({ affiliateId: null }))).toThrow(
      'affiliateId',
    );
    expect(() => splitDelivered(orderEvent({ wholesalerId: null }))).toThrow(
      'wholesalerId',
    );
    expect(() =>
      splitDelivered(orderEvent({}, { salePrice: 251000.5 })),
    ).toThrow('butun so‘m');
    expect(() =>
      splitDelivered(
        orderEvent(
          {},
          {
            split: {
              affiliateFee: 65000,
              callCenterFee: 12000,
              hiddenDelivery: 0,
              platformService: 30000,
            },
          },
        ),
      ),
    ).toThrow('platforma xizmati mos emas');
    expect(() =>
      splitDelivered(
        orderEvent(
          {},
          {
            split: {
              affiliateFee: 200000,
              callCenterFee: 12000,
              hiddenDelivery: 0,
            },
          },
        ),
      ),
    ).toThrow('qoldig‘i');
  });

  it('asosiy sayt (SITE, sotuvchisiz): sotuvchi haqi platformada qoladi', () => {
    const lines = view(
      splitDelivered(orderEvent({ source: 'SITE', affiliateId: null })),
    );
    expect(lines['PLATFORM_SERVICE/AFFILIATE_FEE']).toBe(65000);
    expect(Object.keys(lines).some((k) => k.startsWith('AFFILIATE'))).toBe(
      false,
    );
  });

  it('asosiy sayt sotuvida affiliateId bo‘lsa ham sotuvchi haqi platformaga', () => {
    const lines = view(
      splitDelivered(orderEvent({ source: 'SITE', affiliateId: 'A' })),
    );
    expect(lines['PLATFORM_SERVICE/AFFILIATE_FEE']).toBe(65000);
    expect(Object.keys(lines).some((k) => k.startsWith('AFFILIATE:'))).toBe(
      false,
    );
  });

  it('har tovar qatori o‘z optovigiga (items[].wholesalerId)', () => {
    const e = orderEvent();
    e.items.push({
      ...e.items[0],
      productId: '90',
      wholesalerId: 'W2',
      basePrice: 100000,
      approvedPrice: 211000,
      salePrice: 211000,
    });
    const lines = splitDelivered(e).filter((l) => l.account === 'WHOLESALER');
    expect(lines.map((l) => [l.ownerId, l.amount])).toEqual([
      ['W', 140000],
      ['W2', 100000],
    ]);
  });
});

describe('deliveryRounding (BE-54, 2.5-7)', () => {
  const r = (
    expected: number,
    received: number,
    collected: number | null,
    elchiFee: number | null,
  ) => deliveryRounding({ expected, received, collected, elchiFee });

  it('TC1: qisman rejim — 292 000 yig‘ildi, Elchi haqi 40 000, kutilgan 251 000 → qoldiq 1 000', () => {
    expect(r(251000, 252000, 292000, 40000)).toBe(1000);
  });

  it('2 dona (12 000) va bepul rejim (3 000) — farqning hammasi qoldiq', () => {
    expect(r(490000, 502000, 542000, 40000)).toBe(12000);
    expect(r(248000, 251000, 291000, 40000)).toBe(3000);
  });

  it('TC2: alohida rejim — farq yo‘q, 0', () => {
    expect(r(251000, 251000, 291000, 40000)).toBe(0);
  });

  it('kelgan pul «yig‘ilgan − Elchi haqi» dan kam — faqat kelgan qismi; ortiqchasi qoldiqqa kirmaydi', () => {
    expect(r(251000, 251500, 292000, 40000)).toBe(500);
    expect(r(251000, 260000, 292000, 40000)).toBe(1000);
  });

  it('manfiy farq yoki Elchi summalari noma’lum — 0', () => {
    expect(r(251000, 251000, 290000, 40000)).toBe(0);
    expect(r(251000, 252000, null, 40000)).toBe(0);
    expect(r(251000, 252000, 292000, null)).toBe(0);
    expect(r(251000, 252000, 30000, 40000)).toBe(0);
  });
});

describe('BE-110 takroriy xarid ulushi (SAYT-5)', () => {
  // takroriy narx 200 000: ulush 3% = 6 000 (qatorda haq o‘rnida), platforma — qoldiq
  const repeatEvent = (repeat: OrderStatusChangedEvent['repeat']) =>
    orderEvent(
      {
        source: 'SITE',
        affiliateId: null,
        streamId: null,
        leadId: '9100',
        repeat,
      },
      {
        approvedPrice: 200000,
        salePrice: 200000,
        split: { affiliateFee: 6000, callCenterFee: 12000, hiddenDelivery: 0 },
      },
    );

  it('TC1: takroriy buyurtma 200 000, ulush 3% → asl sotuvchiga 6 000 (AFFILIATE)', () => {
    expect(
      view(
        splitDelivered(
          repeatEvent({
            affiliateId: '77',
            firstOrderId: '400',
            sharePercent: 3,
          }),
        ),
      ),
    ).toEqual({
      'WHOLESALER:W/WHOLESALER_BASE': 140000,
      'AFFILIATE:77/AFFILIATE_FEE': 6000,
      'CALL_CENTER/CALL_CENTER_FEE': 12000,
      'PLATFORM_SERVICE/PLATFORM_SERVICE': 42000,
      'COD_CLEARING/COD_RECEIVABLE': -200000,
    });
  });

  it('belgisiz SITE buyurtmasi — eski xatti-harakat: haq platformada', () => {
    const lines = view(splitDelivered(repeatEvent(null)));
    expect(lines['PLATFORM_SERVICE/AFFILIATE_FEE']).toBe(6000);
    expect(Object.keys(lines).some((k) => k.startsWith('AFFILIATE:'))).toBe(
      false,
    );
  });

  it('LANDING hodisasidagi `repeat` e’tiborsiz — sahifa egasi sotuvchi', () => {
    const lines = view(
      splitDelivered(
        orderEvent({
          repeat: { affiliateId: '77', firstOrderId: '1', sharePercent: 3 },
        }),
      ),
    );
    expect(lines['AFFILIATE:A/AFFILIATE_FEE']).toBe(65000);
    expect(lines['AFFILIATE:77/AFFILIATE_FEE']).toBeUndefined();
  });

  it('takroriy xaridda ustama bo‘lsa — sotuvchiga faqat ulush, ustama platformaga; soni 2 — ulush × 2', () => {
    const event = orderEvent(
      {
        source: 'SITE',
        affiliateId: null,
        streamId: null,
        repeat: { affiliateId: '77', firstOrderId: '400', sharePercent: 3 },
      },
      {
        quantity: 2,
        approvedPrice: 200000,
        salePrice: 201000,
        split: { affiliateFee: 12000, callCenterFee: 24000, hiddenDelivery: 0 },
      },
    );
    const lines = view(splitDelivered(event));
    expect(lines['AFFILIATE:77/AFFILIATE_FEE']).toBe(12000);
    expect(lines['AFFILIATE:77/AFFILIATE_MARKUP']).toBeUndefined();
    expect(lines['PLATFORM_SERVICE/AFFILIATE_MARKUP']).toBe(1700);
    expect(lines['COD_CLEARING/COD_RECEIVABLE']).toBe(-402000);
  });
});
