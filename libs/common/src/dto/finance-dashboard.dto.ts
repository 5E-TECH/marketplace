import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';
import { FinanceAccountType } from './finance-accounts.dto';

/**
 * BE-105 (MOL-9, 9-bo‘lim «Moliya» paneli): moliya paneli — `GET /admin/finance/dashboard?from&to`. Bitta javobda
 * kunlik pul oqimi, hisob qoldiqlari (HOLD va AVAILABLE), Elchi’dan kutilayotgan pul, sverka farqi va pul yechish
 * medianasi. Hammasi mavjud manbalardan: ledger (BE-22), hisoblar (BE-62), Elchi hisobi (BE-62), 9-bo‘lim moliya
 * qismi (BE-46) — bir xil qoidalar, alohida hisob yo‘q.
 */
export const FINANCE_DASHBOARD_RPC = {
  DASHBOARD: 'finance.dashboard.get',
} as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class FinanceDashboardQueryDto {
  @ApiProperty({ example: '2027-01-01', description: 'Toshkent kuni (kiradi)' })
  @Matches(DAY)
  from: string;

  @ApiProperty({
    example: '2027-01-14',
    description: 'Toshkent kuni (kiradi); davr ≤ 366 kun',
  })
  @Matches(DAY)
  to: string;
}

export class FinanceDashboardFlowDto {
  @ApiProperty({
    example: 2719000,
    description:
      'Elchi o‘tkazmalari: shu kuni kelgan o‘tkazma (yetkazilgan) − rad to‘lovi (Elchi sverkasi `elchiTotal`, FE-19), so‘m',
  })
  elchiReceived: number;
  @ApiProperty({
    example: 3,
    description:
      'Shu kungi Elchi sverkasidagi buyurtmalar (posilkalar) soni — FE-19 kun qatori `orders` bilan bir xil (kutilayotganlar ham)',
  })
  elchiOrders: number;
  @ApiProperty({
    example: 80000,
    description:
      'Rad xarajati: Elchi o‘tkazmadan ushlagan rad to‘lovi (o‘tkazma kuni bo‘yicha), so‘m',
  })
  refusalFee: number;
  @ApiProperty({
    example: 1287000,
    description:
      'Sotuvchilarga to‘lov: kartaga o‘tkazilgan (soliqsiz, WITHDRAWAL_NET), «To‘landi» kuni bo‘yicha, so‘m',
  })
  affiliatePayouts: number;
  @ApiProperty({
    example: 13000,
    description:
      'Soliq: pul yechishdan ushlangan 1% (WITHDRAWAL_TAX), «To‘landi» kuni bo‘yicha, so‘m',
  })
  tax: number;
  @ApiProperty({
    example: 4200000,
    description:
      'Optoviklarga to‘lov: akt bo‘yicha «To‘landi» (WHOLESALER_PAYOUT), so‘m',
  })
  wholesalerPayouts: number;
  @ApiProperty({
    example: -2768000,
    description:
      'Sof pul oqimi = elchiReceived − affiliatePayouts − wholesalerPayouts (rad to‘lovi elchiReceived ichida ayirilgan; soliq ushlangan, hali o‘tkazilmagan — kirmaydi [taklif]), so‘m',
  })
  net: number;
  @ApiProperty({
    example: -4000,
    description:
      'Sverka farqi (hal qilinmagan, Elchi − tizim) — 9-bo‘lim `reconciliationDiff` bilan bir xil, so‘m',
  })
  reconciliationDiff: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 18.5,
    description:
      'Pul yechish (so‘rovdan to‘lovgacha) medianasi, soat — 9-bo‘lim `withdrawalMedianHours` bilan bir xil',
  })
  withdrawalMedianHours: number | null;
}

export class FinanceDashboardDayDto extends FinanceDashboardFlowDto {
  @ApiProperty({ example: '2027-01-13' }) day: string;
}

export class FinanceDashboardBalanceDto {
  @ApiProperty({ enum: FinanceAccountType }) type: FinanceAccountType;
  @ApiProperty({ example: 2420000, description: 'HOLD, so‘m' }) hold: number;
  @ApiProperty({ example: 20080000, description: 'AVAILABLE, so‘m' })
  available: number;
  @ApiProperty({ example: 22500000, description: 'hold + available, so‘m' })
  balance: number;
  @ApiProperty({
    description:
      'Texnik hisob (COD_CLEARING — mijoz puli kliringi) [taklif]: usiz Σ balans 0 bo‘lmaydi',
  })
  technical: boolean;
}

export class FinanceDashboardAwaitingDto {
  @ApiProperty({ example: 12, description: 'Puli kelmagan posilkalar soni' })
  count: number;
  @ApiProperty({
    example: 1155000,
    description: 'Elchi’dan kutilayotgan pul, so‘m',
  })
  amount: number;
  @ApiProperty({
    example: 2,
    description: 'Shundan kechikkanlar soni (sverka `/late` bilan bir xil)',
  })
  lateCount: number;
  @ApiProperty({ example: 251000, description: 'Kechikkanlar summasi, so‘m' })
  lateAmount: number;
}

export class FinanceDashboardDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-14T09:00:00.000Z',
  })
  generatedAt: Date;
  @ApiProperty({ example: '2027-01-01' }) from: string;
  @ApiProperty({ example: '2027-01-14' }) to: string;
  @ApiProperty({
    type: [FinanceDashboardDayDto],
    description: 'Har kun (bo‘sh kun ham — nollar bilan), eskisi birinchi',
  })
  days: FinanceDashboardDayDto[];
  @ApiProperty({
    type: FinanceDashboardFlowDto,
    description: 'Davr jami (median — davr bo‘yicha)',
  })
  totals: FinanceDashboardFlowDto;
  @ApiProperty({
    type: [FinanceDashboardBalanceDto],
    description:
      'Joriy qoldiqlar hisob turi va holat bo‘yicha — real vaqtda (hisob keshi, BE-62); davrga bog‘liq emas',
  })
  balances: FinanceDashboardBalanceDto[];
  @ApiProperty({
    type: FinanceDashboardAwaitingDto,
    description:
      'Elchi’dan kutilayotgan pul — hozirgi holat (Elchi hisobi, BE-62); davrga bog‘liq emas',
  })
  elchiAwaiting: FinanceDashboardAwaitingDto;
}
