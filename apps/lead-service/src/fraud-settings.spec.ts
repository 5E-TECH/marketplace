import { FraudSettingKey as K, FraudSettingUnit } from '@app/common';
import {
  checkFraudSettingValue,
  DEFAULT_FRAUD_RULES,
  DEFAULT_FRAUD_TIMELINE,
  FRAUD_SETTINGS,
  fraudSettingDef,
  FraudSettingRow,
  FraudSettingTimeline,
} from './fraud-settings';
import { FRAUD_RULES } from './fraud.service';
import { LEAD_RULES } from './lead-rules';

const row = (
  key: K,
  value: number,
  effectiveFrom: string,
  changedBy: string | null = '1',
): FraudSettingRow => ({
  key,
  value,
  effectiveFrom: new Date(effectiveFrom),
  changedBy,
  comment: 'Sinov',
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
});

describe('BE-65 firibgarlik sozlamalari (sof qism)', () => {
  it('19 kalit — enum bilan bir xil, har birida guruh, birlik va sukut chegara ichida', () => {
    expect(FRAUD_SETTINGS.map((d) => d.key).sort()).toEqual(
      Object.values(K).sort(),
    );
    for (const def of FRAUD_SETTINGS) {
      expect(def.min).toBeLessThanOrEqual(def.defaultValue);
      expect(def.defaultValue).toBeLessThanOrEqual(def.max);
      if (def.unit === FraudSettingUnit.FLAG)
        expect([def.min, def.max]).toEqual([0, 1]);
    }
  });

  it('kod sukuti: TZ 7 va eski konstantalar bilan bir xil (migratsiyadan oldingi xulq o‘zgarmaydi)', () => {
    expect(DEFAULT_FRAUD_RULES).toMatchObject({
      qualityMinValidPercent: 60,
      qualityMinConfirmPercent: 25,
      qualityMinLeads: 50,
      qualityWindowDays: 7,
      checkIntervalHours: 1,
      selfOrderLookbackHours: 24,
      feeHoldMaxDays: 30,
      feeHoldAutoRelease: false,
      spamIpMaxLeads: LEAD_RULES.ipMaxLeads,
      spamIpWindowMinutes: LEAD_RULES.ipWindowMinutes,
      blacklistRejections: 2,
      fakeConfirmWindowDays: 30,
      fakeConfirmMinOrders: 20,
      fakeConfirmRatioPercent: 150,
      fakeConfirmMinGapPoints: 10,
    });
    expect(FRAUD_RULES).toEqual({
      qualityMinLeads: 50,
      qualityMinValidPercent: 60,
      qualityMinConfirmPercent: 25,
      qualityWindowDays: 7,
      selfOrderLookbackHours: 24,
    });
    expect(DEFAULT_FRAUD_TIMELINE.at(new Date())).toEqual(DEFAULT_FRAUD_RULES);
  });

  it('noma’lum kalit va chegaradan tashqari qiymat — 400, maydon nomi bilan', () => {
    expect(() => fraudSettingDef('nomalum')).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          details: [{ field: 'key', error: 'key noma’lum sozlama: nomalum' }],
        }),
      }),
    );
    const def = fraudSettingDef(K.QUALITY_MIN_VALID_PERCENT);
    expect(checkFraudSettingValue(def, 0)).toBe(0);
    expect(checkFraudSettingValue(def, '75')).toBe(75);
    for (const bad of [-1, 101, 5.5, 'ellik', '', null, undefined, true])
      expect(() => checkFraudSettingValue(def, bad)).toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            details: [
              expect.objectContaining({ field: 'quality_min_valid_percent' }),
            ],
          }),
        }),
      );
    expect(() =>
      checkFraudSettingValue(fraudSettingDef(K.FEE_HOLD_AUTO_RELEASE), 2),
    ).toThrow();
  });

  it('vaqt chizig‘i: `at` gacha kuchga kirgan eng so‘nggisi; rejalashtirilgani o‘z vaqtida; qator yo‘q — sukut', () => {
    const timeline = new FraudSettingTimeline([
      row(K.QUALITY_MIN_LEADS, 50, '2026-12-01T00:00:00.000Z', null),
      row(K.QUALITY_MIN_LEADS, 30, '2026-12-20T00:00:00.000Z'),
      row(K.QUALITY_MIN_LEADS, 40, '2026-12-10T00:00:00.000Z'),
      row(K.FEE_HOLD_AUTO_RELEASE, 1, '2026-12-05T00:00:00.000Z'),
      row('eski_kalit' as K, 9, '2026-12-01T00:00:00.000Z'),
    ]);
    expect(
      timeline.valueAt(K.QUALITY_MIN_LEADS, new Date('2026-11-30T00:00:00Z')),
    ).toBe(50); // birinchi qatordan oldin — kod sukuti
    expect(
      timeline.valueAt(K.QUALITY_MIN_LEADS, new Date('2026-12-15T00:00:00Z')),
    ).toBe(40);
    expect(
      timeline.valueAt(K.QUALITY_MIN_LEADS, new Date('2026-12-20T00:00:00Z')),
    ).toBe(30);
    const rules = timeline.at(new Date('2026-12-15T00:00:00Z'));
    expect(rules).toMatchObject({
      qualityMinLeads: 40,
      feeHoldAutoRelease: true,
      qualityMinValidPercent: 60,
    });
    expect(timeline.rowsOf(K.QUALITY_MIN_LEADS).map((r) => r.value)).toEqual([
      50, 40, 30,
    ]);
    // bekor qilingan rejalashtirilgan qiymat — oldingisi tiklanadi
    const without = timeline.without(
      K.QUALITY_MIN_LEADS,
      new Date('2026-12-20T00:00:00.000Z'),
    );
    expect(
      without.valueAt(K.QUALITY_MIN_LEADS, new Date('2026-12-25T00:00:00Z')),
    ).toBe(40);
  });
});
