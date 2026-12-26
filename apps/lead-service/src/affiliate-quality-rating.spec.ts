import { AdminSellerQuality, AffiliateQualityLowReason } from '@app/common';
import {
  AffiliateQualityRatingService,
  affiliateRating,
  qualityRulesView,
} from './affiliate-quality-rating.service';
import { DEFAULT_FRAUD_RULES } from './fraud-settings';

const R = DEFAULT_FRAUD_RULES;
const c = (
  leads: number,
  validLeads: number,
  confirmed: number,
  delivered = 0,
  refused = 0,
) => ({ leads, validLeads, confirmed, delivered, refused });

describe('BE-83 affiliateRating (sof qism)', () => {
  it('TC1: 50 liddan 21 yaroqsiz (58%) — past, sabab VALID', () => {
    expect(affiliateRating(c(50, 29, 15), R)).toEqual({
      quality: AdminSellerQuality.LOW,
      lowReasons: [AffiliateQualityLowReason.VALID],
    });
  });

  it('TC2: lid < 50 — hisoblanmagan, sabab yo‘q', () => {
    expect(affiliateRating(c(49, 0, 0), R)).toEqual({
      quality: AdminSellerQuality.NOT_RATED,
      lowReasons: [],
    });
  });

  it('chegarada: 60% yaroqli va 25% tasdiq — yaxshi; tasdiq 24% — past (CONFIRM)', () => {
    expect(affiliateRating(c(50, 30, 8), R).quality).toBe(
      AdminSellerQuality.OK,
    );
    expect(affiliateRating(c(50, 30, 7), R)).toEqual({
      quality: AdminSellerQuality.LOW,
      lowReasons: [AffiliateQualityLowReason.CONFIRM],
    });
  });

  it('sotilish %: chegara 0 (bo‘sh) — ta’sir yo‘q; kiritilsa va natija bo‘lsa — SALE', () => {
    expect(affiliateRating(c(50, 40, 20, 1, 19), R).quality).toBe(
      AdminSellerQuality.OK,
    );
    const rules = { ...R, qualityMinSalePercent: 30 };
    expect(affiliateRating(c(50, 40, 20, 1, 19), rules).lowReasons).toEqual([
      AffiliateQualityLowReason.SALE,
    ]);
    expect(affiliateRating(c(50, 40, 20, 0, 0), rules).quality).toBe(
      AdminSellerQuality.OK,
    );
    expect(qualityRulesView(R).salePercent).toBeNull();
    expect(qualityRulesView(rules).salePercent).toBe(30);
  });

  it('kecha — Toshkent kuni bo‘yicha', () => {
    // 2027-01-15 00:30 Toshkent = 2027-01-14 19:30 UTC
    expect(
      AffiliateQualityRatingService.previousDay(
        new Date('2027-01-14T19:30:00Z'),
      ),
    ).toBe('2027-01-14');
    expect(
      AffiliateQualityRatingService.previousDay(
        new Date('2027-01-14T18:30:00Z'),
      ),
    ).toBe('2027-01-13');
  });
});
