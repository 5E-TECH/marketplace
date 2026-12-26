import type { CatalogOrderSnapshot } from '@app/common';
import { priceProblem } from './lead-order.service';
import { applyRepeatQuotes } from './repeat-purchase';

const snapshot = (
  repeat: CatalogOrderSnapshot['repeat'],
): CatalogOrderSnapshot => ({
  productId: '88',
  productName: 'Simsiz quloqchin',
  variantId: '5',
  sku: 'EAR-01',
  barcode: null,
  wholesalerId: '3',
  weightGrams: 1000,
  cpaAvailable: true,
  withdrawn: false,
  basePrice: 140000,
  recommendedPrice: 262000,
  approvedPrice: 262000,
  affiliateFee: 65000,
  callCenterFee: 12000,
  hiddenDelivery: 11000,
  platformService: 34000,
  delivery: { mode: 'PARTIAL', shown: 30000, elchiTariff: 40000 },
  ...(repeat === undefined ? {} : { repeat }),
});
const quote = {
  price: 204000,
  normalPrice: 262000,
  share: 6120,
  sharePercent: 3,
  platformService: 34880,
};

describe('BE-110 takroriy narxni buyurtma qatoriga qo‘llash', () => {
  it('qabul 2: sotuv va tasdiqlangan narx — takroriy (pastroq), haq — ulush, ustama 0', () => {
    const lines = [
      { productId: '88', quantity: 1, salePrice: 262000, upsell: false },
    ];
    const snapshots: Array<CatalogOrderSnapshot | null> = [snapshot(quote)];
    expect(applyRepeatQuotes(lines, snapshots)).toBe(3);
    expect(lines[0].salePrice).toBe(204000);
    expect(snapshots[0]).toMatchObject({
      approvedPrice: 204000,
      affiliateFee: 6120,
      platformService: 34880,
    });
    expect(lines[0].salePrice).toBeLessThan(262000);
    expect(priceProblem(snapshots[0]!, lines[0].salePrice)).toBeNull();
  });

  it('TC3: taklif yo‘q (qizil yoki ulush 0) — qator o‘zgarmaydi, odatiy narx', () => {
    const lines = [
      { productId: '88', quantity: 1, salePrice: 262000, upsell: false },
    ];
    const snapshots: Array<CatalogOrderSnapshot | null> = [snapshot(null)];
    expect(applyRepeatQuotes(lines, snapshots)).toBeNull();
    expect(lines[0].salePrice).toBe(262000);
    expect(snapshots[0]!.approvedPrice).toBe(262000);
    expect(snapshots[0]!.affiliateFee).toBe(65000);
  });

  it('qo‘shimcha tovar (BE-45) takroriy narxga o‘tmaydi', () => {
    const lines = [
      { productId: '88', quantity: 1, salePrice: 262000, upsell: true },
    ];
    const snapshots: Array<CatalogOrderSnapshot | null> = [snapshot(quote)];
    expect(applyRepeatQuotes(lines, snapshots)).toBeNull();
    expect(lines[0].salePrice).toBe(262000);
  });

  it('aralash buyurtma: taklifsiz qator odatiy narxda, haqi platformaga (asl sotuvchiga emas)', () => {
    const lines = [
      { productId: '88', quantity: 1, salePrice: 262000, upsell: false },
      { productId: '89', quantity: 2, salePrice: 262000, upsell: false },
    ];
    const snapshots: Array<CatalogOrderSnapshot | null> = [
      snapshot(quote),
      snapshot(null),
    ];
    expect(applyRepeatQuotes(lines, snapshots)).toBe(3);
    expect(lines[1].salePrice).toBe(262000);
    expect(snapshots[1]).toMatchObject({
      approvedPrice: 262000,
      affiliateFee: 0,
      platformService: 34000 + 65000,
    });
    expect(priceProblem(snapshots[1]!, lines[1].salePrice)).toBeNull();
  });
});
