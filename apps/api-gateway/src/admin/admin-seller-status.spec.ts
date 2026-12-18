import { BadRequestException } from '@nestjs/common';
import {
  AdminSellerBlockSource,
  AdminSellerSanctionKind,
  AdminSellerStatus,
} from '@app/common';
import {
  sanctionsQueryOf,
  sellerBlock,
  sellerConstraints,
  sellerPeriod,
  sellerStatus,
  statusSince,
} from './admin-seller-status';

const details = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (
      (error as BadRequestException).getResponse() as {
        details: Array<{ field: string; error: string }>;
      }
    ).details;
  }
  throw new Error('400 kutilgan edi');
};

describe('BE-55: sotuvchi holati — sof funksiyalar', () => {
  it('ustunlik: bloklangan > HOLD > WARNING > faol', () => {
    const hold = { kind: AdminSellerSanctionKind.HOLD };
    const warn = { kind: AdminSellerSanctionKind.WARNING };
    expect(sellerStatus(true, hold)).toBe(AdminSellerStatus.BLOCKED);
    expect(sellerStatus(true, null)).toBe(AdminSellerStatus.BLOCKED);
    expect(sellerStatus(false, hold)).toBe(AdminSellerStatus.HOLD);
    expect(sellerStatus(false, warn)).toBe(AdminSellerStatus.WARNING);
    expect(sellerStatus(false, null)).toBe(AdminSellerStatus.ACTIVE);
  });

  it('blok: admin bloki; firibgarlik qarori yangiroq bo‘lsa — FRAUD; bloklanmaganda null', () => {
    const admin = {
      at: '2026-12-01T10:00:00.000Z',
      byId: '7',
      byName: 'Akmal Sobirov',
      reason: 'Aldovli reklama',
    };
    const fraud = { at: '2026-12-05T10:00:00.000Z', by: '9', reason: 'FR-1' };
    expect(sellerBlock({ isBlocked: false, block: admin }, fraud)).toBeNull();
    expect(sellerBlock({ isBlocked: true, block: admin }, null)).toEqual({
      at: new Date(admin.at),
      by: 'Akmal Sobirov',
      byId: '7',
      reason: 'Aldovli reklama',
      source: AdminSellerBlockSource.ADMIN,
    });
    expect(
      sellerBlock({ isBlocked: true, block: admin }, fraud, (id) =>
        id === '9' ? 'Dilnoza' : null,
      ),
    ).toEqual({
      at: new Date(fraud.at),
      by: 'Dilnoza',
      byId: '9',
      reason: 'FR-1',
      source: AdminSellerBlockSource.FRAUD,
    });
    // eski firibgarlik bloki (keyin blokdan chiqarilgan) — yangi admin bloki ustun
    expect(
      sellerBlock(
        { isBlocked: true, block: admin },
        { ...fraud, at: '2026-11-01T10:00:00.000Z' },
      )?.source,
    ).toBe(AdminSellerBlockSource.ADMIN);
    // audit yo‘q, firibgarlik bor — FRAUD (tizim qarori: by null)
    expect(
      sellerBlock({ isBlocked: true, block: null }, { ...fraud, by: null }),
    ).toEqual({
      at: new Date(fraud.at),
      by: null,
      byId: null,
      reason: 'FR-1',
      source: AdminSellerBlockSource.FRAUD,
    });
    // hech qanday yozuv yo‘q — manba ADMIN, qolgani null
    expect(sellerBlock({ isBlocked: true, block: null }, null)).toEqual({
      at: null,
      by: null,
      byId: null,
      reason: null,
      source: AdminSellerBlockSource.ADMIN,
    });
  });

  it('holat qachondan: blok vaqti, jazo boshlangani yoki null', () => {
    const at = new Date('2026-12-01T10:00:00.000Z');
    const since = '2026-12-03T08:00:00.000Z';
    expect(statusSince(AdminSellerStatus.BLOCKED, { at }, null)).toEqual(at);
    expect(statusSince(AdminSellerStatus.BLOCKED, { at: null }, null)).toBe(
      null,
    );
    expect(statusSince(AdminSellerStatus.HOLD, null, { since })).toEqual(
      new Date(since),
    );
    expect(statusSince(AdminSellerStatus.WARNING, null, { since })).toEqual(
      new Date(since),
    );
    expect(statusSince(AdminSellerStatus.ACTIVE, null, { since })).toBeNull();
  });

  it('davr: sukut — Toshkent bo‘yicha bugun va oldingi 29 kun (UTC 19:30 — Toshkentda ertasi kun)', () => {
    expect(sellerPeriod({}, new Date('2026-12-18T10:00:00Z'))).toEqual({
      from: '2026-11-19',
      to: '2026-12-18',
    });
    expect(sellerPeriod({}, new Date('2026-12-18T19:30:00Z'))).toEqual({
      from: '2026-11-20',
      to: '2026-12-19',
    });
    expect(
      sellerPeriod({ from: '2026-12-01', to: '2026-12-01' }, new Date()),
    ).toEqual({ from: '2026-12-01', to: '2026-12-01' });
    // 92 kun — chegara ichida
    expect(sellerPeriod({ from: '2026-01-01', to: '2026-04-02' })).toEqual({
      from: '2026-01-01',
      to: '2026-04-02',
    });
  });

  it('davr: from va to faqat birga, from ≤ to, 92 kundan oshmaydi, haqiqiy sana — 400 va maydon', () => {
    expect(details(() => sellerPeriod({ from: '2026-12-01' }))).toEqual([
      { field: 'to', error: 'from va to birga beriladi' },
    ]);
    expect(details(() => sellerPeriod({ to: '2026-12-01' }))).toEqual([
      { field: 'from', error: 'from va to birga beriladi' },
    ]);
    expect(
      details(() => sellerPeriod({ from: '2026-12-02', to: '2026-12-01' })),
    ).toEqual([{ field: 'from', error: 'from to dan katta bo‘lmasin' }]);
    expect(
      details(() => sellerPeriod({ from: '2026-01-01', to: '2026-04-03' })),
    ).toEqual([{ field: 'to', error: 'Davr 92 kundan oshmasin' }]);
    expect(
      details(() => sellerPeriod({ from: '2026-02-30', to: '2026-03-01' })),
    ).toEqual([{ field: 'from', error: 'from YYYY-MM-DD sana' }]);
  });

  it('holat filtri → jazolar so‘rovi', () => {
    expect(sanctionsQueryOf(AdminSellerStatus.HOLD)).toEqual({
      kind: AdminSellerSanctionKind.HOLD,
    });
    expect(sanctionsQueryOf(AdminSellerStatus.WARNING)).toEqual({
      kind: AdminSellerSanctionKind.WARNING,
    });
    expect(sanctionsQueryOf(AdminSellerStatus.ACTIVE)).toEqual({});
    expect(sanctionsQueryOf(AdminSellerStatus.BLOCKED)).toBeNull();
    expect(sanctionsQueryOf(undefined)).toBeNull();
  });

  it('filtr → identity cheklovlari: BLOCKED, HOLD/WARNING, ACTIVE, mahsulot kesishmasi, sahifa kodi', () => {
    const none = { sanctioned: null, productAffiliates: null, searchIds: null };
    expect(sellerConstraints(none)).toEqual({});
    expect(
      sellerConstraints({ ...none, status: AdminSellerStatus.BLOCKED }),
    ).toEqual({ blocked: true });
    expect(
      sellerConstraints({
        ...none,
        status: AdminSellerStatus.HOLD,
        sanctioned: ['5', '3', '5'],
      }),
    ).toEqual({ blocked: false, ids: ['5', '3'] });
    expect(
      sellerConstraints({
        ...none,
        status: AdminSellerStatus.WARNING,
        sanctioned: [],
      }),
    ).toEqual({ blocked: false, ids: [] });
    expect(
      sellerConstraints({
        ...none,
        status: AdminSellerStatus.ACTIVE,
        sanctioned: ['5'],
      }),
    ).toEqual({ blocked: false, excludeIds: ['5'] });
    expect(
      sellerConstraints({
        ...none,
        status: AdminSellerStatus.ACTIVE,
        sanctioned: [],
      }),
    ).toEqual({ blocked: false });
    expect(
      sellerConstraints({
        ...none,
        status: AdminSellerStatus.HOLD,
        sanctioned: ['5', '3'],
        productAffiliates: ['3', '8'],
      }),
    ).toEqual({ blocked: false, ids: ['3'] });
    expect(
      sellerConstraints({
        ...none,
        productAffiliates: ['8', '8', '4'],
        searchIds: ['42'],
      }),
    ).toEqual({ ids: ['8', '4'], searchIds: ['42'] });
  });
});
