import { ValidationPipe } from '@nestjs/common';
import { of } from 'rxjs';
import {
  FINANCE_DASHBOARD_RPC,
  FinanceDashboardQueryDto,
  Role,
  ROLES_KEY,
} from '@app/common';
import { AdminFinanceDashboardController } from './admin-finance-dashboard.controller';

describe('BE-105: GET /admin/finance/dashboard — gateway', () => {
  it('faqat FINANCE va SUPERADMIN; davr moliyaga uzatiladi', async () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminFinanceDashboardController),
    ).toEqual([Role.FINANCE, Role.SUPERADMIN]);
    const finance = { send: jest.fn(() => of({ days: [] })) };
    const controller = new AdminFinanceDashboardController(finance as never);
    await expect(
      controller.dashboard({ from: '2027-01-01', to: '2027-01-14' }),
    ).resolves.toEqual({ days: [] });
    expect(finance.send).toHaveBeenCalledWith(
      { cmd: FINANCE_DASHBOARD_RPC.DASHBOARD },
      { from: '2027-01-01', to: '2027-01-14' },
    );
  });

  it('so‘rov: from va to majburiy, YYYY-MM-DD', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const meta = { type: 'query' as const, metatype: FinanceDashboardQueryDto };
    for (const bad of [
      {},
      { from: '2027-01-01' },
      { from: '01.01.2027', to: '2027-01-14' },
      { from: '2027-01-01', to: '2027-01-14', extra: '1' },
    ])
      await expect(pipe.transform(bad, meta)).rejects.toThrow();
  });
});
