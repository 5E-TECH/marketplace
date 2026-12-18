import { BadRequestException } from '@nestjs/common';
import {
  likePattern,
  parseAffiliateAdminList,
  searchIdOf,
} from './affiliate-admin-list-query';

function fieldOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    const body = (error as BadRequestException).getResponse() as {
      details: Array<{ field: string }>;
    };
    return body.details[0].field;
  }
  throw new Error('400 kutilgan edi');
}

// BE-55 §3.4 / §6.4: identity.affiliate.admin-list yuklamasi SQL dan oldin tekshiriladi.
describe('identity.affiliate.admin-list yuklamasi (BE-55)', () => {
  it('sukut: sahifa 1, limit 20, filtrsiz', () => {
    expect(parseAffiliateAdminList(undefined)).toEqual({
      search: undefined,
      searchIds: [],
      ids: undefined,
      excludeIds: [],
      blocked: undefined,
      page: 1,
      limit: 20,
    });
  });

  it('qiymatlar: trim, takrorlar olib tashlanadi, ids [] saqlanadi (bo‘sh sahifa)', () => {
    expect(
      parseAffiliateAdminList({
        search: '  Ali  ',
        searchIds: ['5', '5'],
        ids: [],
        excludeIds: ['1', '2', '1'],
        blocked: false,
        page: '2',
        limit: 100,
      }),
    ).toEqual({
      search: 'Ali',
      searchIds: ['5'],
      ids: [],
      excludeIds: ['1', '2'],
      blocked: false,
      page: 2,
      limit: 100,
    });
    expect(parseAffiliateAdminList({ search: '   ' }).search).toBeUndefined();
  });

  it('chegaralar: search ≤100, searchIds ≤10, ids/excludeIds ≤10000, limit 1..100, page ≥1', () => {
    expect(
      fieldOf(() => parseAffiliateAdminList({ search: 'a'.repeat(101) })),
    ).toBe('search');
    expect(fieldOf(() => parseAffiliateAdminList({ search: 5 }))).toBe(
      'search',
    );
    expect(
      fieldOf(() => parseAffiliateAdminList({ search: 'Ali\u0000' })),
    ).toBe('search');
    const eleven = Array.from({ length: 11 }, (_, i) => String(i + 1));
    expect(fieldOf(() => parseAffiliateAdminList({ searchIds: eleven }))).toBe(
      'searchIds',
    );
    const many = Array.from({ length: 10_001 }, (_, i) => String(i + 1));
    expect(
      parseAffiliateAdminList({ ids: many.slice(0, 10_000) }).ids,
    ).toHaveLength(10_000);
    expect(fieldOf(() => parseAffiliateAdminList({ ids: many }))).toBe('ids');
    expect(fieldOf(() => parseAffiliateAdminList({ excludeIds: many }))).toBe(
      'excludeIds',
    );
    expect(fieldOf(() => parseAffiliateAdminList({ ids: '1' }))).toBe('ids');
    expect(fieldOf(() => parseAffiliateAdminList({ ids: ['1', 'x'] }))).toBe(
      'ids',
    );
    expect(fieldOf(() => parseAffiliateAdminList({ excludeIds: [1] }))).toBe(
      'excludeIds',
    );
    expect(fieldOf(() => parseAffiliateAdminList({ blocked: 'true' }))).toBe(
      'blocked',
    );
    for (const limit of [0, 101, 1.5, 'abc'])
      expect(fieldOf(() => parseAffiliateAdminList({ limit }))).toBe('limit');
    for (const page of [0, -1, 2.5, ''])
      expect(fieldOf(() => parseAffiliateAdminList({ page }))).toBe('page');
  });

  it('qidiruvdan ID: U-123 yoki 123; boshqa — null', () => {
    expect(searchIdOf('U-123')).toBe('123');
    expect(searchIdOf('u-7')).toBe('7');
    expect(searchIdOf(' 42 ')).toBe('42');
    expect(searchIdOf('Ali')).toBeNull();
    expect(searchIdOf('U-0')).toBeNull();
    expect(searchIdOf('+998901112233')).toBeNull();
  });

  it('LIKE belgilari ekranlanadi', () => {
    expect(likePattern('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
  });
});
