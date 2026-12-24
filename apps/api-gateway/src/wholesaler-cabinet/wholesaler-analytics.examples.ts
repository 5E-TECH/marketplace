import {
  LeadRejectReason,
  WHOLESALER_ELCHI_REFUSED,
  WholesalerAnalyticsDto,
  WholesalerRejectSource,
} from '@app/common';

/**
 * BE-99 (OPT-5) `GET /wholesaler/analytics` namunasi. Jami — mahsulot kartasi «Sotuv» namunasi
 * (`WHOLESALER_PRODUCT_SALES_EXAMPLE`) bilan bir xil sonlar; viloyatlar va haftalar yig‘indisi — jami; rad sabablari
 * ulushi — 100.
 */
export const WHOLESALER_ANALYTICS_EXAMPLE: WholesalerAnalyticsDto = {
  from: '2027-01-04',
  to: '2027-01-17',
  productId: '42',
  generatedAt: '2027-01-18T04:10:00.000Z',
  refreshAt: '2027-01-24T19:00:00.000Z',
  total: {
    orders: 42,
    delivered: 31,
    refused: 6,
    saleRate: 84,
    inProgress: { warehouse: 3, transit: 1 },
    cancelled: 1,
  },
  regions: [
    {
      regionSoato: '1726',
      regionName: 'Toshkent shahri',
      orders: 12,
      delivered: 8,
      refused: 2,
      saleRate: 80,
    },
    {
      regionSoato: '1718',
      regionName: 'Samarqand viloyati',
      orders: 11,
      delivered: 9,
      refused: 1,
      saleRate: 90,
    },
    {
      regionSoato: '1703',
      regionName: 'Andijon viloyati',
      orders: 10,
      delivered: 8,
      refused: 1,
      saleRate: 89,
    },
    {
      regionSoato: '1730',
      regionName: 'Farg‘ona viloyati',
      orders: 9,
      delivered: 6,
      refused: 2,
      saleRate: 75,
    },
  ],
  rejectReasons: {
    total: 20,
    operator: 14,
    elchi: 6,
    items: [
      {
        reason: LeadRejectReason.TOO_EXPENSIVE,
        source: WholesalerRejectSource.OPERATOR,
        count: 6,
        share: 30,
      },
      {
        reason: LeadRejectReason.NOT_NEEDED,
        source: WholesalerRejectSource.OPERATOR,
        count: 4,
        share: 20,
      },
      {
        reason: LeadRejectReason.BOUGHT_ELSEWHERE,
        source: WholesalerRejectSource.OPERATOR,
        count: 2,
        share: 10,
      },
      {
        reason: LeadRejectReason.OTHER,
        source: WholesalerRejectSource.OPERATOR,
        count: 2,
        share: 10,
      },
      {
        reason: WHOLESALER_ELCHI_REFUSED,
        source: WholesalerRejectSource.ELCHI,
        count: 6,
        share: 30,
      },
    ],
  },
  weeks: [
    {
      week: '2027-01-04',
      from: '2027-01-04',
      to: '2027-01-10',
      orders: 22,
      delivered: 17,
      refused: 3,
      saleRate: 85,
    },
    {
      week: '2027-01-11',
      from: '2027-01-11',
      to: '2027-01-17',
      orders: 20,
      delivered: 14,
      refused: 3,
      saleRate: 82,
    },
  ],
};
