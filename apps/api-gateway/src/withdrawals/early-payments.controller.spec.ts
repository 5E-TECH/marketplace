import {
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  CreateEarlyPaymentDto,
  EARLY_PAYMENT_RPC,
  EarlyPaymentStatus,
  RejectEarlyPaymentDto,
  Role,
  ROLES_KEY,
  ShopStatus,
} from '@app/common';
import { WholesalerEarlyPaymentsController } from '../wholesaler-cabinet/wholesaler-early-payments.controller';
import { AdminEarlyPaymentsController } from './admin-early-payments.controller';

const user = { sub: '900', role: Role.WHOLESALER } as never;
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});
const body = <T>(metatype: new () => T, value: Record<string, unknown>) =>
  pipe.transform(value, { type: 'body', metatype }) as Promise<T>;

const payment = (over: Record<string, unknown> = {}) => ({
  id: '12',
  number: 'ET-000012',
  wholesalerId: '15',
  amount: 10_000_000,
  feePercent: 2,
  feeAmount: 200_000,
  netAmount: 9_800_000,
  status: EarlyPaymentStatus.REQUESTED,
  requiredApprovals: 2,
  approvals: [],
  ...over,
});
const identity = () => ({ send: jest.fn((..._args: unknown[]) => of({})) });
/** Audit yozuvlari: amal, oldingi va keyingi holat. */
const audits = (client: ReturnType<typeof identity>) =>
  client.send.mock.calls.map(
    ([, entry]) =>
      entry as {
        action: string;
        actorId: string;
        entityType: string;
        meta: Record<string, unknown>;
      },
  );

/** BE-120 (MOL-10): gateway — kim, nima yuboradi va auditga nima yoziladi. */
describe('BE-120 erta to‘lov — gateway', () => {
  describe('optovik', () => {
    const make = (status = ShopStatus.ACTIVE) => {
      const finance = {
        send: jest.fn((..._args: unknown[]) => of<unknown>(payment())),
      };
      const audit = identity();
      const catalog = { send: jest.fn(() => of({ id: '15', status })) };
      return {
        finance,
        audit,
        controller: new WholesalerEarlyPaymentsController(
          catalog as never,
          finance as never,
          audit as never,
        ),
      };
    };

    it('optovik ID si JWT dan; so‘rov va bekor qilish auditda', async () => {
      const { controller, finance, audit } = make();
      await controller.list({ page: 2 }, user);
      expect(finance.send).toHaveBeenLastCalledWith(
        { cmd: EARLY_PAYMENT_RPC.MINE },
        { query: { page: 2 }, wholesalerId: '15' },
      );
      await controller.create({ amount: 10_000_000 }, user, '1.2.3.4');
      expect(finance.send).toHaveBeenLastCalledWith(
        { cmd: EARLY_PAYMENT_RPC.CREATE },
        { wholesalerId: '15', userId: '900', amount: 10_000_000 },
      );
      await controller.cancel('12', user);
      expect(finance.send).toHaveBeenLastCalledWith(
        { cmd: EARLY_PAYMENT_RPC.CANCEL },
        { id: '12', wholesalerId: '15', userId: '900' },
      );
      expect(audits(audit).map((a) => [a.action, a.actorId])).toEqual([
        ['early-payment.request', '900'],
        ['early-payment.cancel', '900'],
      ]);
      expect(audits(audit)[0]).toMatchObject({
        entityType: 'EarlyPayment',
        meta: { amount: 10_000_000, feePercent: 2, ip: '1.2.3.4' },
      });
    });

    it('bloklangan optovik ko‘radi, lekin so‘ray olmaydi; yozuvi yo‘q — 403; moliya so‘ralmaydi', async () => {
      const blocked = make(ShopStatus.SUSPENDED);
      await expect(
        blocked.controller.create({ amount: 1 }, user),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(blocked.finance.send).not.toHaveBeenCalled();
      await blocked.controller.list({}, user);

      const finance = { send: jest.fn() };
      const none = new WholesalerEarlyPaymentsController(
        { send: () => throwError(() => new NotFoundException()) } as never,
        finance as never,
        identity() as never,
      );
      for (const work of [
        () => none.list({}, user),
        () => none.create({ amount: 1 }, user),
        () => none.cancel('12', user),
      ])
        await expect(work()).rejects.toBeInstanceOf(ForbiddenException);
      expect(finance.send).not.toHaveBeenCalled();
    });

    it('so‘rov tanasi: faqat musbat butun summa; foiz yoki optovikni o‘zi yozolmaydi', async () => {
      await expect(body(CreateEarlyPaymentDto, { amount: 5 })).resolves.toEqual(
        { amount: 5 },
      );
      for (const bad of [
        {},
        { amount: 0 },
        { amount: 1.5 },
        { amount: '100' },
        { amount: 5, feePercent: 0 },
        { amount: 5, wholesalerId: '1' },
      ])
        await expect(body(CreateEarlyPaymentDto, bad)).rejects.toMatchObject({
          status: 400,
        });
    });
  });

  describe('moliya', () => {
    /** `next` — amaldan keyingi so‘rov; GET amalgacha oldingisini qaytaradi. */
    const make = (before: object, next: object) => {
      let current = before;
      const finance = {
        send: jest.fn(({ cmd }: { cmd: string }, _data: unknown) => {
          if (cmd === EARLY_PAYMENT_RPC.GET) return of<unknown>(current);
          current = next;
          return of<unknown>(
            cmd === EARLY_PAYMENT_RPC.BANK_FILE
              ? {
                  fileName: 'bank-topshiriqnoma_ET-000012.csv',
                  contentType: 'text/csv; charset=utf-8',
                  base64: Buffer.from('fayl').toString('base64'),
                }
              : next,
          );
        }),
      };
      const audit = identity();
      return {
        finance,
        audit,
        controller: new AdminEarlyPaymentsController(
          finance as never,
          audit as never,
        ),
      };
    };
    const res = () => ({ setHeader: jest.fn(), set: jest.fn() }) as never;

    it('xodim ID si JWT dan; har amal auditda eski va yangi holat bilan', async () => {
      const first = payment({ approvals: [{ approvedBy: '7' }] });
      const approve = make(payment(), first);
      await approve.controller.approve('12', '7', '1.2.3.4');
      expect(approve.finance.send).toHaveBeenCalledWith(
        { cmd: EARLY_PAYMENT_RPC.APPROVE },
        { id: '12', approverId: '7' },
      );
      // holat o‘zgarmagan birinchi tasdiq ham yoziladi
      expect(audits(approve.audit)).toMatchObject([
        {
          action: 'early-payment.approve',
          actorId: '7',
          meta: { approvals: 1, requiredApprovals: 2, before: 'REQUESTED' },
        },
      ]);

      const reject = make(payment(), payment({ status: 'REJECTED' }));
      await reject.controller.reject('12', '7', { reason: 'Qaytarish ko‘p' });
      expect(reject.finance.send).toHaveBeenCalledWith(
        { cmd: EARLY_PAYMENT_RPC.REJECT },
        { id: '12', rejectedBy: '7', reason: 'Qaytarish ko‘p' },
      );
      expect(audits(reject.audit)[0].meta).toMatchObject({
        after: 'REJECTED',
        reason: 'Qaytarish ko‘p',
      });

      const file = make(
        payment({ status: 'APPROVED' }),
        payment({ status: 'EXPORTED' }),
      );
      await file.controller.bankFile('12', '8', res());
      expect(file.finance.send).toHaveBeenCalledWith(
        { cmd: EARLY_PAYMENT_RPC.BANK_FILE },
        { id: '12', exportedBy: '8' },
      );
      expect(audits(file.audit)).toMatchObject([
        {
          action: 'early-payment.bank-file',
          actorId: '8',
          meta: { before: 'APPROVED', after: 'EXPORTED' },
        },
      ]);

      const paid = make(
        payment({ status: 'EXPORTED' }),
        payment({ status: 'PAID' }),
      );
      await paid.controller.paid('12', '8');
      expect(paid.finance.send).toHaveBeenCalledWith(
        { cmd: EARLY_PAYMENT_RPC.PAID },
        { id: '12', paidBy: '8' },
      );
      expect(audits(paid.audit)[0].meta).toMatchObject({ after: 'PAID' });
    });

    it('takror bosish auditga yozilmaydi; moliya rad etsa — xato o‘zi, audit yo‘q', async () => {
      const done = payment({ status: 'PAID' });
      const again = make(done, done);
      await again.controller.paid('12', '8');
      expect(again.audit.send).not.toHaveBeenCalled();

      const failing = make(payment(), payment());
      failing.finance.send.mockImplementation(({ cmd }: { cmd: string }) =>
        cmd === EARLY_PAYMENT_RPC.GET
          ? of<unknown>(payment())
          : throwError(() => ({ statusCode: 409, message: 'x' })),
      );
      await expect(
        failing.controller.bankFile('12', '8', res()),
      ).rejects.toMatchObject({ status: 409 });
      expect(failing.audit.send).not.toHaveBeenCalled();
    });

    it('rollar pul yechishdagidek: pul amallari — FINANCE va SUPERADMIN, ko‘rish — ADMIN ham; sabab majburiy', async () => {
      const roles = (m: keyof AdminEarlyPaymentsController) =>
        Reflect.getMetadata(
          ROLES_KEY,
          AdminEarlyPaymentsController.prototype[m],
        );
      for (const m of ['approve', 'reject', 'bankFile', 'paid'] as const)
        expect(roles(m)).toEqual([Role.FINANCE, Role.SUPERADMIN]);
      for (const m of ['list', 'get'] as const)
        expect(roles(m)).toEqual([Role.ADMIN, Role.FINANCE, Role.SUPERADMIN]);
      for (const bad of [{}, { reason: '  a ' }])
        await expect(body(RejectEarlyPaymentDto, bad)).rejects.toMatchObject({
          status: 400,
        });
    });
  });
});
