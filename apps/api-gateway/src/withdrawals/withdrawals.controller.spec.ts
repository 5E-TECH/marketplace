import { of, throwError } from 'rxjs';
import { Role, ROLES_KEY } from '@app/common';
import { AdminWithdrawalsController } from './admin-withdrawals.controller';
import { AffiliateWithdrawalsController } from './affiliate-withdrawals.controller';

describe('BE-23: pul yechish endpointlari finance-service ga', () => {
  const make = () => {
    const send = jest.fn(() => of<Record<string, unknown>>({ ok: true }));
    return { send, client: { send } as never };
  };

  it('sotuvchi: ID tokendan, so‘rovdan emas', async () => {
    const { send, client } = make();
    const c = new AffiliateWithdrawalsController(client);
    await c.balance('42');
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'finance.withdrawal.balance' },
      { affiliateId: '42' },
    );
    await c.create('42', { amount: 1_000_000 });
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'finance.withdrawal.create' },
      { affiliateId: '42', amount: 1_000_000 },
    );
    await c.list('42', { page: 2 });
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'finance.withdrawal.list-mine' },
      { affiliateId: '42', query: { page: 2 } },
    );
  });

  it('moliya: xodim ID si tokendan; tasdiq, rad, «To‘landi» va maqom — FINANCE va SUPERADMIN (BE-05)', async () => {
    const { send, client } = make();
    const identity = {
      send: jest.fn((..._args: unknown[]) =>
        of({ firstName: 'Jasur', lastName: ' Tursunov ' }),
      ),
    };
    const c = new AdminWithdrawalsController(client, identity as never);
    send.mockReturnValueOnce(of({ ok: true, affiliateId: '42' }));
    await c.approve('12', '7');
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.affiliate.profile.get' },
      { userId: '42' },
    );
    // BE-27: tasdiq markaziy auditga (oxirgi identity chaqiruvi)
    expect(identity.send).toHaveBeenLastCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: 'withdrawal.approve',
        entityType: 'WithdrawalRequest',
        entityId: '12',
        actorId: '7',
      }),
    );
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'finance.withdrawal.approve' },
      { id: '12', approverId: '7', currentFullName: 'Jasur Tursunov' },
    );
    await c.reject('12', '7', { reason: 'Karta xato' });
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'finance.withdrawal.reject' },
      { id: '12', rejectedBy: '7', reason: 'Karta xato' },
    );
    await c.paid('12', '8');
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'finance.withdrawal.paid' },
      { id: '12', paidBy: '8' },
    );
    await c.setSelfEmployed('42', '7', { selfEmployed: true }, '');
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'finance.affiliate.self-employed.set' },
      {
        affiliateId: '42',
        selfEmployed: true,
        updatedBy: '7',
        fullName: 'Jasur Tursunov',
      },
    );
    identity.send.mockReturnValueOnce(of({ firstName: '', lastName: '' }));
    await expect(
      c.setSelfEmployed('42', '7', { selfEmployed: true }, ''),
    ).rejects.toMatchObject({
      response: { errorCode: 'PROFILE_NAME_REQUIRED' },
    });
    const roles = (m: keyof AdminWithdrawalsController) =>
      Reflect.getMetadata(ROLES_KEY, AdminWithdrawalsController.prototype[m]);
    for (const m of ['approve', 'reject', 'paid', 'setSelfEmployed'] as const)
      expect(roles(m)).toEqual([Role.FINANCE, Role.SUPERADMIN]);
    expect(roles('list')).toEqual([Role.ADMIN, Role.FINANCE, Role.SUPERADMIN]);
  });

  it('BE-25: ism tasdiqlangandan farq qilsa — pul yechish va qo‘lda belgi 409, maqom qayta tekshiruvga, auditda', async () => {
    for (const [status, text, act] of [
      ['PENDING', 'qayta tekshiruvga', 'approve'],
      ['REVOKED', 'JShShIR ni yuborishi', 'set'],
    ] as const) {
      const cmds: string[] = [];
      const client = {
        send: jest.fn(({ cmd }: { cmd: string }) => {
          cmds.push(cmd);
          if (cmd.endsWith('.approve') || cmd.endsWith('self-employed.set'))
            return throwError(() => ({
              statusCode: 409,
              message: 'x',
              errorCode: 'NAME_CHANGED',
            }));
          if (cmd.endsWith('.rename'))
            return of({ recheck: true, info: { status } });
          return of({ affiliateId: '42', firstName: 'Jasur', lastName: 'T' });
        }),
      } as never;
      const c = new AdminWithdrawalsController(client, client);
      const error = await (
        act === 'approve'
          ? c.approve('12', '7')
          : c.setSelfEmployed('42', '7', { selfEmployed: true }, '')
      ).catch((e: unknown) => e);
      expect(error).toMatchObject({
        status: 409,
        response: {
          errorCode: 'NAME_CHANGED',
          message: expect.stringContaining(text),
        },
      });
      expect(cmds.slice(-2)).toEqual([
        'finance.self-employed.rename',
        'identity.audit.log',
      ]);
    }
  });

  it('BE-68: «To‘landi» — faqat finance RPC; «Pul o‘tkazildi» hodisasini gateway yubormaydi (finance outboxi)', async () => {
    const dto = {
      id: '5',
      affiliateId: '42',
      amount: 6000000,
      taxAmount: 60000,
      netAmount: 5940000,
    };
    const finance = { send: jest.fn(() => of(dto)) };
    const c = new AdminWithdrawalsController(
      finance as never,
      { send: jest.fn(() => of({ id: '1' })) } as never,
    );
    await expect(c.paid('5', '7')).resolves.toEqual(dto);
    expect(finance.send).toHaveBeenLastCalledWith(
      { cmd: 'finance.withdrawal.paid' },
      { id: '5', paidBy: '7' },
    );
    // konstruktorda notification klienti yo‘q — hodisa faqat finance tranzaksiyasida yoziladi
    expect(AdminWithdrawalsController.length).toBe(2);
  });
});
