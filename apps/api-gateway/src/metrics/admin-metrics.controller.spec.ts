import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  ErrorCode,
  PLATFORM_METRICS_RPC,
  PlatformMetricsGroupBy,
  Role,
  ROLES_KEY,
} from '@app/common';
import { METRICS_TIMEOUT_MESSAGE } from '../withdrawals/reconciliation-timeout';
import { AdminMetricsController } from './admin-metrics.controller';

describe('AdminMetricsController (BE-46, FE-22)', () => {
  const leads = { rows: [], totals: { key: 'TOTAL' } };
  const finance = { rows: [], totals: { key: 'TOTAL' } };

  function setup() {
    const lead = jest.fn(() => of(leads));
    const fin = jest.fn(() => of(finance));
    const controller = new AdminMetricsController(
      { send: lead } as never,
      { send: fin } as never,
    );
    return { controller, lead, fin };
  }

  it('TC5: faqat ADMIN va SUPERADMIN', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminMetricsController)).toEqual([
      Role.ADMIN,
      Role.SUPERADMIN,
    ]);
  });

  it('kun kesimi (sukut): lid va moliya qismi birlashadi', async () => {
    const { controller, lead, fin } = setup();
    expect(
      await controller.metrics({ from: '2026-12-01', to: '2026-12-07' }),
    ).toEqual({
      from: '2026-12-01',
      to: '2026-12-07',
      groupBy: PlatformMetricsGroupBy.DAY,
      leads,
      finance,
    });
    expect(lead).toHaveBeenCalledWith(
      { cmd: PLATFORM_METRICS_RPC.LEADS },
      { from: '2026-12-01', to: '2026-12-07', groupBy: 'DAY' },
    );
    expect(fin).toHaveBeenCalledWith(
      { cmd: PLATFORM_METRICS_RPC.FINANCE },
      { from: '2026-12-01', to: '2026-12-07' },
    );
  });

  it('boshqa kesimda moliya qismi null va so‘ralmaydi', async () => {
    const { controller, fin } = setup();
    const r = await controller.metrics({
      from: '2026-12-01',
      to: '2026-12-07',
      groupBy: PlatformMetricsGroupBy.OPERATOR,
    });
    expect(r.finance).toBeNull();
    expect(fin).not.toHaveBeenCalled();
  });

  it('FE-19 tekshiruvi: moliya qismi muddatdan oshsa (RECONCILIATION_TIMEOUT) — 503 tushunarli matn bilan; boshqa xato o‘zgarmaydi', async () => {
    const { controller, fin } = setup();
    fin.mockReturnValueOnce(
      throwError(() => ({
        statusCode: 503,
        message: 'Sverka o‘qishi muddatdan oshdi',
        errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
      })) as never,
    );
    const timeout = (await controller
      .metrics({ from: '2026-12-01', to: '2026-12-07' })
      .catch((e: unknown) => e)) as HttpException;
    expect(timeout).toBeInstanceOf(ServiceUnavailableException);
    expect(timeout.getResponse()).toEqual({
      message: METRICS_TIMEOUT_MESSAGE,
      errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
    });
    fin.mockReturnValueOnce(
      throwError(() => ({ statusCode: 500, message: 'boom' })) as never,
    );
    const other = (await controller
      .metrics({ from: '2026-12-01', to: '2026-12-07' })
      .catch((e: unknown) => e)) as HttpException;
    expect(other).not.toBeInstanceOf(ServiceUnavailableException);
    expect(other.getStatus()).toBe(500);
    expect(other.getResponse()).toBe(
      'Ichki xato. Birozdan so‘ng qayta urinib ko‘ring',
    );
  });
});
