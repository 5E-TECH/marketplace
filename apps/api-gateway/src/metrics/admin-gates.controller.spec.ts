import { of } from 'rxjs';
import { METRICS_GATES_RPC, Role, ROLES_KEY } from '@app/common';
import {
  AdminGatesController,
  GATES_RPC_TIMEOUT_MS,
} from './admin-gates.controller';

describe('AdminGatesController (BE-123)', () => {
  it('faqat SUPERADMIN', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminGatesController)).toEqual([
      Role.SUPERADMIN,
    ]);
    expect(Reflect.getMetadata('path', AdminGatesController)).toBe(
      'admin/metrics/gates',
    );
  });

  it('lead.stats.gates ga weeks va to bilan uzatadi, javob o‘zgarmaydi', async () => {
    const body = { weeks: [], gates: [] };
    const send = jest.fn(() => of(body));
    const controller = new AdminGatesController({ send } as never);
    expect(await controller.gates({ weeks: 4, to: '2026-12-20' })).toBe(body);
    expect(send).toHaveBeenCalledWith(
      { cmd: METRICS_GATES_RPC },
      { weeks: 4, to: '2026-12-20' },
    );
    expect(GATES_RPC_TIMEOUT_MS).toBeGreaterThan(10_000);
  });
});
