import { BadRequestException } from '@nestjs/common';
import { AdminSellerQuality } from '@app/common';
import { AdminSellerService, sellerQuality } from './admin-seller.service';
import { empty, row } from './platform-stats.rows';

/** Sotuvchi qatori: `leads` lid, yaroqli `valid`, tasdiqlangan `confirmed`. */
const stats = (leads: number, valid: number, confirmed: number) =>
  row('42', { ...empty(), leads, validLeads: valid, confirmed }, false, false);

describe('BE-55 admin sotuvchilar (lead)', () => {
  it('sifat: <50 lid — baholanmaydi; yaroqli <60% yoki tasdiq <25% — past (FRAUD_RULES)', () => {
    expect(sellerQuality(stats(49, 49, 49))).toBe(AdminSellerQuality.NOT_RATED);
    expect(sellerQuality(stats(50, 50, 50))).toBe(AdminSellerQuality.OK);
    expect(sellerQuality(stats(100, 59, 59))).toBe(AdminSellerQuality.LOW);
    expect(sellerQuality(stats(100, 60, 60))).toBe(AdminSellerQuality.OK);
    expect(sellerQuality(stats(100, 100, 24))).toBe(AdminSellerQuality.LOW);
    expect(sellerQuality(stats(100, 100, 25))).toBe(AdminSellerQuality.OK);
    expect(sellerQuality(stats(60, 0, 0))).toBe(AdminSellerQuality.LOW); // yaroqli yo‘q
    // yaxlitlanmagan sondan: 59,5% yaroqli va 24,5% tasdiq ham past (FraudService bilan bir xil)
    expect(sellerQuality(stats(200, 119, 119))).toBe(AdminSellerQuality.LOW);
    expect(sellerQuality(stats(200, 200, 49))).toBe(AdminSellerQuality.LOW);
    expect(sellerQuality(row('1', empty(), false, false))).toBe(
      AdminSellerQuality.NOT_RATED,
    );
  });

  it('noto‘g‘ri yuklama bazaga yetmaydi (SANCTIONS, SUMMARY)', async () => {
    const db = { query: jest.fn() };
    const platform = { platform: jest.fn() };
    const svc = new AdminSellerService(db as never, platform as never);
    const many = Array.from({ length: 101 }, (_, i) => String(i + 1));
    for (const bad of [
      'x',
      { kind: 'BLOCKED' },
      { affiliateIds: null },
      { affiliateIds: ['1', 'x'] },
    ])
      await expect(svc.sanctions(bad)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    await expect(svc.sanctions({ affiliateIds: [] })).resolves.toEqual([]);
    for (const bad of [
      undefined,
      { from: '2026-12-01', to: '2026-12-01' },
      { affiliateIds: [], from: '2026-12-01', to: '2026-12-01' },
      { affiliateIds: many, from: '2026-12-01', to: '2026-12-01' },
    ])
      await expect(svc.summary(bad)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    expect(db.query).not.toHaveBeenCalled();
    expect(platform.platform).not.toHaveBeenCalled();
  });
});
