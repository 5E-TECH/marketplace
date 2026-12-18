import { BadRequestException } from '@nestjs/common';
import { PlatformMetricsGroupBy } from '@app/common';
import {
  idFilter,
  incomeMode,
  platformFilters,
} from './platform-stats.filters';
import { PlatformStatsService } from './platform-stats.service';

const { DAY, AFFILIATE, OFFER, OPERATOR } = PlatformMetricsGroupBy;

describe('BE-55 platforma ko‘rsatkichlari filtrlari (yuklama)', () => {
  it('idFilter: berilmagan — filtr yo‘q; massiv — takrorlarsiz; null, massiv emas, noto‘g‘ri ID — 400', () => {
    expect(idFilter(undefined, 'affiliateIds')).toBeUndefined();
    expect(idFilter([], 'affiliateIds')).toEqual([]);
    expect(idFilter(['42', '43', '42'], 'affiliateIds')).toEqual(['42', '43']);
    for (const bad of [null, '42', 42, {}, ['42', 'x'], ['0'], [42]])
      expect(() => idFilter(bad, 'affiliateIds')).toThrow(BadRequestException);
  });

  it('idFilter: chegaralar takrorlarsiz sanaladi (sukut 1000; min/max)', () => {
    const ids = (n: number) =>
      Array.from({ length: n }, (_, i) => String(i + 1));
    expect(idFilter(ids(1000), 'operatorIds')).toHaveLength(1000);
    expect(() => idFilter(ids(1001), 'operatorIds')).toThrow(
      BadRequestException,
    );
    expect(idFilter([...ids(100), ...ids(100)], 'a', 100, 1)).toHaveLength(100);
    expect(() => idFilter([], 'a', 100, 1)).toThrow(BadRequestException);
  });

  it('incomeMode: include | skip, berilmagan — undefined', () => {
    expect(incomeMode(undefined)).toBeUndefined();
    expect(incomeMode('skip')).toBe('skip');
    expect(incomeMode('include')).toBe('include');
    expect(() => incomeMode('none')).toThrow(BadRequestException);
  });

  it('platformFilters: birga emas, kesimlar, daromad', () => {
    const q = (extra: object) => ({
      from: '2026-12-01',
      to: '2026-12-01',
      ...extra,
    });
    expect(platformFilters(q({ affiliateIds: ['42'] }), DAY)).toEqual({
      affiliateIds: ['42'],
      operatorIds: undefined,
      income: undefined,
    });
    expect(
      platformFilters(q({ affiliateIds: ['42'], income: 'skip' }), OFFER)
        .income,
    ).toBe('skip');
    expect(
      platformFilters(q({ operatorIds: ['41'] }), OPERATOR).operatorIds,
    ).toEqual(['41']);
    for (const [extra, groupBy] of [
      [{ affiliateIds: ['42'], operatorIds: ['41'] }, DAY],
      [{ affiliateIds: ['42'] }, OPERATOR],
      [{ affiliateIds: ['42'], income: 'include' }, AFFILIATE],
      [{ operatorIds: ['41'] }, AFFILIATE],
      [{ operatorIds: ['41'] }, OFFER],
    ] as const)
      expect(() => platformFilters(q(extra), groupBy)).toThrow(
        BadRequestException,
      );
  });

  it('platform: noto‘g‘ri filtr — bazaga ham, moliyaga ham so‘rov yo‘q', async () => {
    const db = { query: jest.fn() };
    const finance = { send: jest.fn() };
    const svc = new PlatformStatsService(db as never, finance as never);
    await expect(
      svc.platform({
        from: '2026-12-01',
        to: '2026-12-02',
        groupBy: OPERATOR,
        affiliateIds: ['42'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.platform({
        from: '2026-12-01',
        to: '2026-12-02',
        operatorIds: [] as string[],
        groupBy: OPERATOR,
      }),
    ).resolves.toMatchObject({ rows: [] });
    expect(db.query).not.toHaveBeenCalled();
    expect(finance.send).not.toHaveBeenCalled();
  });
});
