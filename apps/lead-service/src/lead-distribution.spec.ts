import {
  DEFAULT_DISTRIBUTION_SETTINGS,
  distributionCondition,
  loadDistributionSettings,
} from './lead-distribution';

describe('BE-82 navbat sharti — sof qism', () => {
  const now = new Date('2026-12-22T10:00:00.000Z');

  it('sozlama qatori yo‘q — sukut: 10 daqiqa, OWN o‘chiq', async () => {
    const manager = { query: jest.fn(async () => []) };
    expect(await loadDistributionSettings(manager as never)).toEqual(
      DEFAULT_DISTRIBUTION_SETTINGS,
    );
    expect(DEFAULT_DISTRIBUTION_SETTINGS).toEqual({
      selectedFallbackMinutes: 10,
      ownModeEnabled: false,
    });
  });

  it('qator bor — qiymat bazadan (OWN = 1 → yoqiq)', async () => {
    const manager = {
      query: jest.fn(async () => [
        { key: 'selected_fallback_minutes', value: 25 },
        { key: 'own_mode_enabled', value: 1 },
      ]),
    };
    expect(await loadDistributionSettings(manager as never)).toEqual({
      selectedFallbackMinutes: 25,
      ownModeEnabled: true,
    });
  });

  it('platforma operatori: muddat chegarasi `now − fallback`, egasi har doim oladi', () => {
    const { sql, params } = distributionCondition(
      'l',
      {
        operatorId: '41',
        ownAffiliateId: null,
        settings: { selectedFallbackMinutes: 10, ownModeEnabled: false },
      },
      now,
    );
    expect(sql.startsWith('(l.operator_id = :distOp OR NOT EXISTS')).toBe(true);
    expect(params).toEqual({
      distOp: '41',
      distOwnOff: true,
      distFallbackBefore: new Date('2026-12-22T09:50:00.000Z'),
    });
  });

  it('sotuvchining o‘z operatori: faqat o‘z sotuvchisi sahifalari (muddat qo‘llanmaydi)', () => {
    const { sql, params } = distributionCondition(
      'l',
      {
        operatorId: '46',
        ownAffiliateId: '42',
        settings: { selectedFallbackMinutes: 10, ownModeEnabled: true },
      },
      now,
    );
    expect(sql).toContain('ds.affiliate_id = :distOwnAffiliate');
    expect(sql).not.toContain(':distFallbackBefore');
    expect(params).toEqual({ distOp: '46', distOwnAffiliate: '42' });
  });
});
