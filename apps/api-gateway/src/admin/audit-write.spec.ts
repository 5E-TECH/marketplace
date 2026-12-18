import { Logger } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { writeAudit } from './audit-write';

/** BE-27 (ADM-6, QA 2026-12-16): sozlama va pul amallari auditi — kutib, bir marta qayta urinish, xato logi. */
describe('writeAudit', () => {
  const entry = {
    actorId: '1',
    action: 'pricing.policy.update',
    entityType: 'PricePolicy',
    entityId: 'GLOBAL',
    meta: { before: { kSale70: 1 }, after: { kSale70: 2 }, comment: 'abc' },
  };
  let logged: jest.SpyInstance;
  // sendRpc ham 5xx ni logga yozadi — faqat audit xabari sanaladi
  const auditErrors = () =>
    logged.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.startsWith('Audit yozilmadi'));
  beforeEach(() => {
    logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());

  it('identity.audit.log ga yozadi; IP meta ichida (bo‘sh — null)', async () => {
    const identity = { send: jest.fn(() => of({ id: '9' })) };
    await expect(
      writeAudit(identity as never, { ...entry, ip: '10.0.0.5' }),
    ).resolves.toBe(true);
    expect(identity.send).toHaveBeenCalledTimes(1);
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      { ...entry, meta: { ...entry.meta, ip: '10.0.0.5' } },
    );
    await writeAudit(identity as never, { ...entry, ip: '' });
    expect(identity.send).toHaveBeenLastCalledWith(
      { cmd: 'identity.audit.log' },
      { ...entry, meta: { ...entry.meta, ip: null } },
    );
    expect(logged).not.toHaveBeenCalled();
  });

  it('birinchi urinish o‘tmasa — bir marta qayta uriniladi', async () => {
    const identity = {
      send: jest
        .fn()
        .mockReturnValueOnce(throwError(() => new Error('rmq')))
        .mockReturnValue(of({ id: '9' })),
    };
    await expect(writeAudit(identity as never, entry)).resolves.toBe(true);
    expect(identity.send).toHaveBeenCalledTimes(2);
    expect(auditErrors()).toEqual([]);
  });

  it('ikki urinish ham o‘tmasa — xato logda, istisno tashlanmaydi (amal saqlangan)', async () => {
    const identity = {
      send: jest.fn(() =>
        throwError(() => new Error('identity javob bermadi')),
      ),
    };
    await expect(writeAudit(identity as never, entry)).resolves.toBe(false);
    expect(identity.send).toHaveBeenCalledTimes(2);
    // sendRpc 5xx ni umumiy matnga o‘raydi — amal va ob’ekt logda aniq
    expect(auditErrors()).toEqual([
      expect.stringMatching(
        /^Audit yozilmadi \(pricing\.policy\.update PricePolicy#GLOBAL\): /,
      ),
    ]);
  });

  it('identity mijozi sinxron xato bersa ham — log, istisno yo‘q', async () => {
    const identity = {
      send: jest.fn(() => {
        throw new Error('ulanish yo‘q');
      }),
    };
    await expect(writeAudit(identity as never, entry)).resolves.toBe(false);
    expect(identity.send).toHaveBeenCalledTimes(2);
    expect(auditErrors()).toHaveLength(1);
  });
});
