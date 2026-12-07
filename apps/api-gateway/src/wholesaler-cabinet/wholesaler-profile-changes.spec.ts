import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { NEVER, Observable, of, throwError, TimeoutError } from 'rxjs';
import {
  Role,
  ShopStatus,
  WholesalerBankChangeDto,
  WholesalerChangeCodeDto,
  WholesalerChangeKind,
  WholesalerChangeStatus,
  WholesalerPhoneChangeDto,
} from '@app/common';
import { SignedLinkService } from './signed-link';
import { WholesalerCabinetController } from './wholesaler-cabinet.controller';
import {
  accountTail,
  BANK_ABORT_TIMEOUT_MS,
  changedRequisites,
  phoneTail,
  PROFILE_IMPERSONATION_MESSAGE,
  REQUISITES_CHANGE_DISABLED_MESSAGE,
  requisitesChangeEnabled,
  SHOP_PHONE_SYNC_TIMEOUT_MS,
  WholesalerProfileChangesController,
} from './wholesaler-profile-changes.controller';
import {
  WHOLESALER_BANK_CHANGE_CHALLENGE_EXAMPLE,
  WHOLESALER_BANK_CHANGE_EXAMPLE,
  WHOLESALER_CHANGE_CANCEL_EXAMPLE,
  WHOLESALER_PHONE_CHANGE_CHALLENGE_EXAMPLE,
  WHOLESALER_PHONE_CHANGE_RESULT_EXAMPLE,
  WHOLESALER_REQUISITES_CHANGE_EXAMPLE,
} from './wholesaler.examples';

/**
 * BE-25 13-tur (FE-23 §10): optovik profilidan rekvizit so‘rovi (bayroq bilan), bank hisobi so‘rovi (SMS kod bilan),
 * rekvizit va bank so‘rovini qaytarib olish, kirish raqami; profil javoblarida so‘rov kalitlari. catalog va identity —
 * soxta ClientProxy.
 */
const user = { sub: '501', role: Role.WHOLESALER } as never;
const impersonated = {
  sub: '501',
  role: Role.WHOLESALER,
  impersonatedBy: '1',
} as never;

const shop = (status: ShopStatus = ShopStatus.ACTIVE) => ({
  id: '15',
  name: 'Gadget Trade MChJ',
  status,
  directorName: 'Karimov Akmal',
  address: 'Toshkent, Yunusobod 4',
  ownerUserId: '501',
});

type Handler = (data: any) => Observable<unknown>;

const config = (env: Record<string, string> = {}) =>
  ({ get: (key: string) => env[key] }) as unknown as ConfigService;
const ON = { WHOLESALER_REQUISITES_CHANGE_ENABLED: 'on' };

const callsOf = (client: { send: jest.Mock }, cmd: string) =>
  client.send.mock.calls.filter(([pattern]) => pattern.cmd === cmd);

function make(
  handlers: Record<string, Handler> = {},
  env: Record<string, string> = ON,
  status: ShopStatus = ShopStatus.ACTIVE,
) {
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: any) =>
      handlers[pattern.cmd]
        ? handlers[pattern.cmd](data)
        : pattern.cmd === 'catalog.wholesaler.me'
          ? of(shop(status))
          : throwError(() => new Error(`kutilmagan ${pattern.cmd}`)),
    ),
  };
  const identity = { send: jest.fn(() => of(undefined)) };
  return {
    controller: new WholesalerProfileChangesController(
      catalog as never,
      identity as never,
      config(env),
    ),
    catalog,
    identity,
  };
}

/** RpcHttpExceptionFilter shakli. */
const rpcError = (statusCode: number, message: string, errorCode?: string) =>
  throwError(() => ({ statusCode, message, errorCode }));

const statusOf = (error: unknown) =>
  error instanceof HttpException ? error.getStatus() : undefined;

/** Frontend `profileModel.ts` o‘quvchilari: rekvizit — `id`; bank — `id` va `bankAccount`; holat — PENDING|REJECTED. */
const readableRequisites = (value: any) =>
  !!value && typeof value.id === 'string' && !!value.id;
const readableBank = (value: any) =>
  readableRequisites(value) &&
  typeof value.bankAccount === 'string' &&
  !!value.bankAccount;

describe('BE-25 13-tur: WHOLESALER_REQUISITES_CHANGE_ENABLED', () => {
  it('sukut — o‘chiq; on/true — yoqiq (katta harf, bo‘shliq bilan ham); off/false — o‘chiq', () => {
    expect(requisitesChangeEnabled(config())).toBe(false);
    expect(requisitesChangeEnabled(config({ NODE_ENV: 'development' }))).toBe(
      false,
    );
    for (const value of ['on', 'true', ' ON ', 'True'])
      expect([
        value,
        requisitesChangeEnabled(
          config({ WHOLESALER_REQUISITES_CHANGE_ENABLED: value }),
        ),
      ]).toEqual([value, true]);
    for (const value of ['off', 'false', '', 'yes'])
      expect([
        value,
        requisitesChangeEnabled(
          config({ WHOLESALER_REQUISITES_CHANGE_ENABLED: value }),
        ),
      ]).toEqual([value, false]);
  });

  it('haqiqiy ConfigService dan ham o‘qiladi', () => {
    expect(
      requisitesChangeEnabled(
        new ConfigService<Record<string | symbol, unknown>>(ON),
      ),
    ).toBe(true);
  });
});

describe('BE-25 13-tur (FE-23 §10): POST /wholesaler/profile/requisites-change', () => {
  const dto = {
    name: 'Gadget Trade Group MChJ',
    directorName: 'Karimov Akmal',
    address: 'Toshkent, Chilonzor 5',
    documentId: '17',
  };
  const created = {
    ...WHOLESALER_REQUISITES_CHANGE_EXAMPLE,
    directorName: 'Karimov Akmal',
  };

  it('bayroq o‘chiq (sukut) — 501 «admin orqali», hech qanday RPC yo‘q (frontend 501 ni «hali ishlamaydi» deydi)', async () => {
    const envs: Array<Record<string, string>> = [
      {},
      { WHOLESALER_REQUISITES_CHANGE_ENABLED: 'off' },
    ];
    for (const env of envs) {
      const { controller, catalog, identity } = make({}, env);
      const error = await controller
        .requestRequisitesChange(dto as never, user, '10.0.0.1')
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(501);
      expect((error as HttpException).getResponse()).toEqual({
        message: REQUISITES_CHANGE_DISABLED_MESSAGE,
        errorCode: 'NOT_IMPLEMENTED',
      });
      expect(catalog.send).not.toHaveBeenCalled();
      expect(identity.send).not.toHaveBeenCalled();
    }
  });

  it('faol optovik: optovik JWT dan (catalog `me` bayroqsiz), so‘rov o‘zgarmay catalogga; javob — catalog ko‘rinishi; audit o‘zgargan maydonlar bilan', async () => {
    const { controller, catalog, identity } = make({
      'catalog.wholesaler.requisites-change.create': () => of(created),
    });
    const result = await controller.requestRequisitesChange(
      dto as never,
      user,
      '10.0.0.1',
    );
    expect(result).toEqual(created);
    expect(readableRequisites(result)).toBe(true);
    expect(catalog.send.mock.calls).toEqual([
      [{ cmd: 'catalog.wholesaler.me' }, { ownerUserId: '501' }],
      [
        { cmd: 'catalog.wholesaler.requisites-change.create' },
        { ownerUserId: '501', dto },
      ],
    ]);
    expect(callsOf(identity, 'identity.audit.log')).toEqual([
      [
        { cmd: 'identity.audit.log' },
        {
          actorId: '501',
          action: 'wholesaler.requisites-change.request',
          entityType: 'Wholesaler',
          entityId: '15',
          meta: {
            requestId: '12',
            // rahbar o‘zgarmagan — yozilmaydi
            fields: ['name', 'address'],
            hasDocument: true,
            ip: '10.0.0.1',
          },
        },
      ],
    ]);
  });

  it('«nomidan kirish» — 403, RPC yo‘q; faol bo‘lmagan optovik — 403, so‘rov catalogga yetmaydi', async () => {
    const imp = make();
    await expect(
      imp.controller.requestRequisitesChange(dto as never, impersonated, ''),
    ).rejects.toThrow(new ForbiddenException(PROFILE_IMPERSONATION_MESSAGE));
    expect(imp.catalog.send).not.toHaveBeenCalled();
    expect(imp.identity.send).not.toHaveBeenCalled();
    for (const status of [
      ShopStatus.PENDING,
      ShopStatus.SUSPENDED,
      ShopStatus.REJECTED,
    ]) {
      const { controller, catalog, identity } = make({}, ON, status);
      await expect(
        controller.requestRequisitesChange(dto as never, user, ''),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(catalog.send.mock.calls.map(([pattern]) => pattern.cmd)).toEqual([
        'catalog.wholesaler.me',
      ]);
      expect(identity.send).not.toHaveBeenCalled();
    }
  });

  it('optovik yozuvi yo‘q — 403 (ro‘yxatni yakunlang)', async () => {
    const { controller } = make({
      'catalog.wholesaler.me': () => rpcError(404, 'Optovik topilmadi'),
    });
    await expect(
      controller.requestRequisitesChange(dto as never, user, ''),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('catalog xatolari (409 ochiq so‘rov, 400 hujjat, 429) o‘zgarmay qaytadi, audit yozilmaydi', async () => {
    for (const [status, message, errorCode] of [
      [409, 'Oldingi so‘rov hali tekshiruvda', 'CHANGE_REQUEST_PENDING'],
      [400, 'Asos hujjat topilmadi — qayta yuklang', undefined],
      [
        429,
        'So‘rovlar juda ko‘p — 1 soatdan keyin qayta urining',
        'RATE_LIMITED',
      ],
    ] as const) {
      const { controller, identity } = make({
        'catalog.wholesaler.requisites-change.create': () =>
          rpcError(status, message, errorCode),
      });
      const error = await controller
        .requestRequisitesChange(dto as never, user, '')
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(status);
      expect(JSON.stringify((error as HttpException).getResponse())).toContain(
        message,
      );
      expect(identity.send).not.toHaveBeenCalled();
    }
  });

  it('changedRequisites: manzil null — o‘zgarmaydi; hammasi bir xil — bo‘sh (hujjat bilan so‘rov)', () => {
    const current = {
      name: 'A MChJ',
      directorName: null,
      address: null,
    };
    expect(
      changedRequisites(
        { name: 'A MChJ', directorName: 'Karimov', address: null },
        current,
      ),
    ).toEqual(['directorName']);
    expect(
      changedRequisites(
        { name: 'A MChJ', directorName: 'Karimov', address: 'Toshkent' },
        { ...current, directorName: 'Karimov', address: 'Toshkent' },
      ),
    ).toEqual([]);
    expect(
      changedRequisites(
        { name: 'B MChJ', directorName: 'Karimov', address: 'Samarqand' },
        { ...current, directorName: 'Karimov', address: 'Toshkent' },
      ),
    ).toEqual(['name', 'address']);
  });
});

describe('BE-25 13-tur (FE-23 §10): DELETE /wholesaler/profile/requisites-change|bank-change/{id}', () => {
  const cancelled = (data: { requestId: string }) =>
    of({ id: data.requestId, status: WholesalerChangeStatus.CANCELLED });

  it('rekvizit va bank: tur va so‘rov ID catalogga, optovik JWT dan; javob {id, status}; audit tur bo‘yicha', async () => {
    const { controller, catalog, identity } = make({
      'catalog.wholesaler.change-request.cancel': cancelled,
    });
    await expect(
      controller.cancelRequisitesChange('12', user, '10.0.0.1'),
    ).resolves.toEqual({ id: '12', status: WholesalerChangeStatus.CANCELLED });
    await expect(controller.cancelBankChange('13', user, '')).resolves.toEqual({
      id: '13',
      status: WholesalerChangeStatus.CANCELLED,
    });
    expect(
      callsOf(catalog, 'catalog.wholesaler.change-request.cancel'),
    ).toEqual([
      [
        { cmd: 'catalog.wholesaler.change-request.cancel' },
        {
          ownerUserId: '501',
          kind: WholesalerChangeKind.REQUISITES,
          requestId: '12',
        },
      ],
      [
        { cmd: 'catalog.wholesaler.change-request.cancel' },
        {
          ownerUserId: '501',
          kind: WholesalerChangeKind.BANK,
          requestId: '13',
        },
      ],
    ]);
    expect(
      callsOf(identity, 'identity.audit.log').map(([, data]) => [
        data.action,
        data.entityId,
        data.meta,
      ]),
    ).toEqual([
      [
        'wholesaler.requisites-change.cancel',
        '15',
        { requestId: '12', status: 'CANCELLED', ip: '10.0.0.1' },
      ],
      [
        'wholesaler.bank-change.cancel',
        '15',
        { requestId: '13', status: 'CANCELLED', ip: '' },
      ],
    ]);
  });

  it('rad etilganini yopish — `REJECTED` qaytadi; to‘xtatilgan optovik ham qaytarib oladi (faollik shart emas)', async () => {
    const { controller } = make(
      {
        'catalog.wholesaler.change-request.cancel': (data) =>
          of({ id: data.requestId, status: WholesalerChangeStatus.REJECTED }),
      },
      ON,
      ShopStatus.SUSPENDED,
    );
    await expect(
      controller.cancelRequisitesChange('12', user, ''),
    ).resolves.toEqual({ id: '12', status: WholesalerChangeStatus.REJECTED });
  });

  it('bayroq o‘chiq bo‘lsa ham ishlaydi (oldin yuborilgan so‘rovni qaytarib olish)', async () => {
    const { controller } = make(
      { 'catalog.wholesaler.change-request.cancel': cancelled },
      {},
    );
    await expect(
      controller.cancelRequisitesChange('12', user, ''),
    ).resolves.toMatchObject({ id: '12' });
  });

  it('«nomidan kirish» — 403, RPC yo‘q (ikkala yo‘l)', async () => {
    const { controller, catalog, identity } = make();
    await expect(
      controller.cancelRequisitesChange('12', impersonated, ''),
    ).rejects.toThrow(PROFILE_IMPERSONATION_MESSAGE);
    await expect(
      controller.cancelBankChange('13', impersonated, ''),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(catalog.send).not.toHaveBeenCalled();
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('raqam emas yoki BIGINT dan katta ID — 404 «So‘rov topilmadi», catalog so‘rovi yo‘q (500 emas)', async () => {
    const { controller, catalog } = make();
    for (const id of ['9999999999999999999', 'abc', 'RQ-1', '0', '-1', ' 1'])
      await expect([
        id,
        await controller
          .cancelBankChange(id, user, '')
          .catch((e: unknown) => e),
      ]).toEqual([id, new NotFoundException('So‘rov topilmadi')]);
    expect(
      callsOf(catalog, 'catalog.wholesaler.change-request.cancel'),
    ).toEqual([]);
  });

  it('boshqa optovik so‘rovi (catalog 404) va tasdiqlangan (409) — o‘zgarmay qaytadi, audit yozilmaydi', async () => {
    for (const [status, message, errorCode] of [
      [404, 'So‘rov topilmadi', undefined],
      [
        409,
        'So‘rov tasdiqlangan — bekor qilib bo‘lmaydi',
        'CHANGE_REQUEST_CLOSED',
      ],
    ] as const) {
      const { controller, identity } = make({
        'catalog.wholesaler.change-request.cancel': () =>
          rpcError(status, message, errorCode),
      });
      const error = await controller
        .cancelRequisitesChange('12', user, '')
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(status);
      expect(identity.send).not.toHaveBeenCalled();
    }
  });

  it('optovik yozuvi yo‘q — 403', async () => {
    const { controller } = make({
      'catalog.wholesaler.me': () => rpcError(404, 'Optovik topilmadi'),
    });
    await expect(
      controller.cancelBankChange('13', user, ''),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('BE-25 13-tur (FE-23 §10): kirish raqamini almashtirish — POST /wholesaler/profile/phone-change[/{id}/confirm]', () => {
  const OLD = '+998901110015';
  const NEW = '+998935554433';
  const challenge = {
    requestId: '7',
    sentTo: NEW,
    expiresAt: '2026-12-07T09:20:00.000Z',
  };
  const ACCOUNT = {
    REQUEST: 'identity.phone-change.request',
    CONFIRM: 'identity.phone-change.confirm',
  };
  const SYNC = 'catalog.wholesaler.login-phone-changed';

  /** identity va catalog — buyruq bo‘yicha javob; ko‘rsatilmagani (audit dan boshqa) — xato. */
  function makePhone(
    identityHandlers: Record<string, Handler> = {},
    catalogHandlers: Record<string, Handler> = {},
    status: ShopStatus = ShopStatus.ACTIVE,
  ) {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }, data: any) =>
        catalogHandlers[pattern.cmd]
          ? catalogHandlers[pattern.cmd](data)
          : pattern.cmd === 'catalog.wholesaler.me'
            ? of(shop(status))
            : throwError(() => new Error(`kutilmagan ${pattern.cmd}`)),
      ),
    };
    const identity = {
      send: jest.fn((pattern: { cmd: string }, data: any) =>
        identityHandlers[pattern.cmd]
          ? identityHandlers[pattern.cmd](data)
          : pattern.cmd === 'identity.audit.log'
            ? of(undefined)
            : throwError(() => new Error(`kutilmagan ${pattern.cmd}`)),
      ),
    };
    return {
      controller: new WholesalerProfileChangesController(
        catalog as never,
        identity as never,
        config({}),
      ),
      catalog,
      identity,
    };
  }
  const confirmed = () => of({ phone: NEW, previousPhone: OLD });
  const synced =
    (updated = true) =>
    () =>
      of({ updated });

  it('1-qadam: raqam identity ga (foydalanuvchi JWT dan), javob — faqat requestId/sentTo/expiresAt (frontend CHALLENGE_KEYS); auditsiz', async () => {
    const { controller, catalog, identity } = makePhone({
      [ACCOUNT.REQUEST]: () => of({ ...challenge, code: '305918' }),
    });
    const result = await controller.requestPhoneChange({ phone: NEW }, user);
    // ortiqcha maydon (masalan ichki kod) javobga o‘tmaydi
    expect(result).toEqual(challenge);
    expect(Object.keys(result).sort()).toEqual([
      'expiresAt',
      'requestId',
      'sentTo',
    ]);
    expect(catalog.send.mock.calls).toEqual([
      [{ cmd: 'catalog.wholesaler.me' }, { ownerUserId: '501' }],
    ]);
    expect(identity.send.mock.calls).toEqual([
      [{ cmd: ACCOUNT.REQUEST }, { userId: '501', phone: NEW }],
    ]);
  });

  it('optovikning har qanday holatida ishlaydi (hisob xavfsizligi), faqat o‘z yozuvi bo‘lsa — yozuv yo‘q — 403', async () => {
    for (const status of [
      ShopStatus.PENDING,
      ShopStatus.SUSPENDED,
      ShopStatus.REJECTED,
    ]) {
      const { controller } = makePhone(
        {
          [ACCOUNT.REQUEST]: () => of(challenge),
          [ACCOUNT.CONFIRM]: confirmed,
        },
        { [SYNC]: synced() },
        status,
      );
      await expect(
        controller.requestPhoneChange({ phone: NEW }, user),
      ).resolves.toEqual(challenge);
      await expect(
        controller.confirmPhoneChange('7', { code: '305918' }, user, ''),
      ).resolves.toEqual({ phone: NEW });
    }
    const none = makePhone(
      {},
      { 'catalog.wholesaler.me': () => rpcError(404, 'Optovik topilmadi') },
    );
    await expect(
      none.controller.requestPhoneChange({ phone: NEW }, user),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      none.controller.confirmPhoneChange('7', { code: '305918' }, user, ''),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(none.identity.send).not.toHaveBeenCalled();
  });

  it('«nomidan kirish» — 403, hech qanday RPC yo‘q (ikkala qadam)', async () => {
    const { controller, catalog, identity } = makePhone();
    await expect(
      controller.requestPhoneChange({ phone: NEW }, impersonated),
    ).rejects.toThrow(new ForbiddenException(PROFILE_IMPERSONATION_MESSAGE));
    await expect(
      controller.confirmPhoneChange('7', { code: '305918' }, impersonated, ''),
    ).rejects.toThrow(new ForbiddenException(PROFILE_IMPERSONATION_MESSAGE));
    expect(catalog.send).not.toHaveBeenCalled();
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('1-qadam xatolari identity dan o‘zgarmay: 400 details[phone], 409 band, 423 blok, 429', async () => {
    const cases: Array<[number, string, string, Record<string, unknown>]> = [
      [
        400,
        'Bu hozirgi raqam — yangisini yozing',
        'VALIDATION_ERROR',
        {
          details: [
            { field: 'phone', error: 'Bu hozirgi raqam — yangisini yozing' },
          ],
        },
      ],
      [
        400,
        'Raqam O‘zbekiston mobil operatoriniki emas',
        'PHONE_OPERATOR_INVALID',
        {
          details: [
            {
              field: 'phone',
              error: 'Raqam O‘zbekiston mobil operatoriniki emas',
            },
          ],
        },
      ],
      [
        409,
        'Bu raqam boshqa hisobga biriktirilgan',
        'PHONE_ALREADY_REGISTERED',
        {},
      ],
      [
        423,
        '3 marta noto‘g‘ri kod — 15 daqiqadan keyin qayta urining',
        'OTP_BLOCKED',
        { extra: { retryAfterSeconds: 900 } },
      ],
      [
        429,
        'So‘rovlar juda ko‘p — 1 soatdan keyin qayta urining',
        'RATE_LIMITED',
        {},
      ],
    ];
    for (const [statusCode, message, errorCode, more] of cases) {
      const { controller } = makePhone({
        [ACCOUNT.REQUEST]: () =>
          throwError(() => ({ statusCode, message, errorCode, ...more })),
      });
      const error = await controller
        .requestPhoneChange({ phone: NEW }, user)
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(statusCode);
      expect((error as HttpException).getResponse()).toEqual({
        message,
        errorCode,
        ...more,
      });
    }
  });

  it('2-qadam: kod identity ga; aloqa raqami catalogda (eski kirish raqamiga teng bo‘lsa); javob — faqat {phone}; audit oxirgi 4 raqam bilan', async () => {
    const { controller, catalog, identity } = makePhone(
      { [ACCOUNT.CONFIRM]: confirmed },
      { [SYNC]: synced(true) },
    );
    const result = await controller.confirmPhoneChange(
      '7',
      { code: '305918' },
      user,
      '10.0.0.1',
    );
    // frontend readDto(['phone']); eski raqam javobga chiqmaydi
    expect(result).toEqual({ phone: NEW });
    expect(callsOf(identity, ACCOUNT.CONFIRM)).toEqual([
      [
        { cmd: ACCOUNT.CONFIRM },
        { userId: '501', requestId: '7', code: '305918' },
      ],
    ]);
    expect(
      catalog.send.mock.calls.map(([pattern, data]) => [pattern.cmd, data]),
    ).toEqual([
      ['catalog.wholesaler.me', { ownerUserId: '501' }],
      [SYNC, { ownerUserId: '501', oldPhone: OLD, newPhone: NEW }],
    ]);
    const audits = callsOf(identity, 'identity.audit.log');
    expect(audits).toEqual([
      [
        { cmd: 'identity.audit.log' },
        {
          actorId: '501',
          action: 'wholesaler.phone.change',
          entityType: 'Wholesaler',
          entityId: '15',
          meta: {
            requestId: '7',
            fromTail: '0015',
            toTail: '4433',
            shopPhoneUpdated: true,
            ip: '10.0.0.1',
          },
        },
      ],
    ]);
    // to‘liq raqamlar auditga yozilmaydi
    expect(JSON.stringify(audits)).not.toContain(OLD);
    expect(JSON.stringify(audits)).not.toContain(NEW);
  });

  it('aloqa raqami yangilanmadi (admin yozgan boshqa raqam), catalog xato berdi yoki javob bermadi — tasdiq baribir 200', async () => {
    const notEqual = makePhone(
      { [ACCOUNT.CONFIRM]: confirmed },
      { [SYNC]: synced(false) },
    );
    await expect(
      notEqual.controller.confirmPhoneChange('7', { code: '305918' }, user, ''),
    ).resolves.toEqual({ phone: NEW });
    expect(
      callsOf(notEqual.identity, 'identity.audit.log')[0][1].meta,
    ).toMatchObject({ shopPhoneUpdated: false });

    const failing = makePhone(
      { [ACCOUNT.CONFIRM]: confirmed },
      { [SYNC]: () => rpcError(500, 'Ichki xato') },
    );
    await expect(
      failing.controller.confirmPhoneChange('7', { code: '305918' }, user, ''),
    ).resolves.toEqual({ phone: NEW });
    expect(
      callsOf(failing.identity, 'identity.audit.log')[0][1].meta,
    ).toMatchObject({ shopPhoneUpdated: null });

    jest.useFakeTimers();
    try {
      const silent = makePhone(
        { [ACCOUNT.CONFIRM]: confirmed },
        { [SYNC]: () => NEVER },
      );
      const pending = silent.controller.confirmPhoneChange(
        '7',
        { code: '305918' },
        user,
        '',
      );
      await jest.advanceTimersByTimeAsync(SHOP_PHONE_SYNC_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ phone: NEW });
      expect(
        callsOf(silent.identity, 'identity.audit.log')[0][1].meta,
      ).toMatchObject({ shopPhoneUpdated: null });
    } finally {
      jest.useRealTimers();
    }
    // frontend 15 s ichida javob olsin: catalog kutishi qisqa
    expect(SHOP_PHONE_SYNC_TIMEOUT_MS).toBeLessThanOrEqual(3_000);
  });

  it('raqam emas yoki BIGINT dan katta ID — 404 «So‘rov topilmadi», identity ga bormaydi (500 emas)', async () => {
    const { controller, identity } = makePhone({
      [ACCOUNT.CONFIRM]: confirmed,
    });
    for (const id of ['9999999999999999999', 'abc', 'PC-1', '0', '-1', ' 7'])
      await expect([
        id,
        await controller
          .confirmPhoneChange(id, { code: '305918' }, user, '')
          .catch((e: unknown) => e),
      ]).toEqual([id, new NotFoundException('So‘rov topilmadi')]);
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('2-qadam xatolari o‘zgarmay (400 noto‘g‘ri kod, 410, 404, 409, 423); aloqa raqami va audit — yo‘q', async () => {
    const cases: Array<[number, string, string, Record<string, unknown>]> = [
      [400, 'Kod noto‘g‘ri', 'OTP_INVALID', { extra: { attemptsLeft: 2 } }],
      [
        410,
        'Kod muddati o‘tgan yoki so‘ralmagan — yangi kod so‘rang',
        'OTP_EXPIRED',
        {},
      ],
      [404, 'So‘rov topilmadi', 'NOT_FOUND', {}],
      [
        409,
        'Bu raqam boshqa hisobga biriktirilgan',
        'PHONE_ALREADY_REGISTERED',
        {},
      ],
      [
        423,
        '3 marta noto‘g‘ri kod — 15 daqiqadan keyin qayta urining',
        'OTP_BLOCKED',
        { extra: { retryAfterSeconds: 900 } },
      ],
    ];
    for (const [statusCode, message, errorCode, more] of cases) {
      const { controller, catalog, identity } = makePhone({
        [ACCOUNT.CONFIRM]: () =>
          throwError(() => ({ statusCode, message, errorCode, ...more })),
      });
      const error = await controller
        .confirmPhoneChange('7', { code: '305918' }, user, '')
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(statusCode);
      expect((error as HttpException).getResponse()).toMatchObject({
        message,
        errorCode,
        ...more,
      });
      expect(callsOf(catalog, SYNC)).toEqual([]);
      expect(callsOf(identity, 'identity.audit.log')).toEqual([]);
    }
  });

  it('2-qadam: identity javob bermasa (504 vaqt, 500) — xato o‘zgarmay, «noma’lum» audit va ogohlantirish (aloqa raqami qo‘lda); 503 — auditsiz', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      for (const [fail, status, message] of [
        [
          () => throwError(() => new TimeoutError()),
          504,
          'Mikroservis belgilangan vaqtda javob bermadi',
        ],
        [
          () => rpcError(500, 'ulanish uzildi'),
          500,
          'Ichki xato. Birozdan so‘ng qayta urinib ko‘ring',
        ],
      ] as const) {
        warn.mockClear();
        const { controller, catalog, identity } = makePhone({
          [ACCOUNT.CONFIRM]: fail,
        });
        const error = await controller
          .confirmPhoneChange('7', { code: '305918' }, user, '10.0.0.1')
          .catch((e: unknown) => e);
        expect(statusOf(error)).toBe(status);
        expect((error as HttpException).message).toBe(message);
        // raqam almashgan-almashmagani noma’lum — aloqa raqamiga tegilmaydi
        expect(callsOf(catalog, SYNC)).toEqual([]);
        expect(callsOf(identity, 'identity.audit.log')).toEqual([
          [
            { cmd: 'identity.audit.log' },
            {
              actorId: '501',
              action: 'wholesaler.phone.change',
              entityType: 'Wholesaler',
              entityId: '15',
              meta: { requestId: '7', unknown: true, ip: '10.0.0.1' },
            },
          ],
        ]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(
          /foydalanuvchi 501, optovik 15.*shop\.phone/,
        );

        // audit yozilmasa ham — asl xato
        const failingAudit = makePhone({
          [ACCOUNT.CONFIRM]: fail,
          'identity.audit.log': () => rpcError(500, 'audit yo‘q'),
        });
        const masked = await failingAudit.controller
          .confirmPhoneChange('7', { code: '305918' }, user, '10.0.0.1')
          .catch((e: unknown) => e);
        expect(statusOf(masked)).toBe(status);
        expect((masked as HttpException).message).toBe(message);
      }
      // 503 — rad (yozilmagani aniq): audit va ogohlantirish yo‘q
      warn.mockClear();
      const { controller, identity } = makePhone({
        [ACCOUNT.CONFIRM]: () => rpcError(503, 'Kech qoldi'),
      });
      const error = await controller
        .confirmPhoneChange('7', { code: '305918' }, user, '10.0.0.1')
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(503);
      expect(callsOf(identity, 'identity.audit.log')).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('IP chegarasi: 1-qadam daqiqada 3, tasdiq daqiqada 5; tasdiq — 200 (201 emas)', () => {
    const limitOf = (method: string) =>
      Reflect.getMetadata(
        'THROTTLER:LIMITdefault',
        (WholesalerProfileChangesController.prototype as any)[method],
      ) as number | undefined;
    const ttlOf = (method: string) =>
      Reflect.getMetadata(
        'THROTTLER:TTLdefault',
        (WholesalerProfileChangesController.prototype as any)[method],
      ) as number | undefined;
    expect([
      limitOf('requestPhoneChange'),
      ttlOf('requestPhoneChange'),
    ]).toEqual([3, 60_000]);
    expect([
      limitOf('confirmPhoneChange'),
      ttlOf('confirmPhoneChange'),
    ]).toEqual([5, 60_000]);
    expect(
      Reflect.getMetadata(
        HTTP_CODE_METADATA,
        WholesalerProfileChangesController.prototype.confirmPhoneChange,
      ),
    ).toBe(HttpStatus.OK);
    // 1-qadam — Nest sukuti (POST → 201), frontend hujjati bilan bir xil
    expect(
      Reflect.getMetadata(
        HTTP_CODE_METADATA,
        WholesalerProfileChangesController.prototype.requestPhoneChange,
      ),
    ).toBeUndefined();
  });

  it('tana: raqam +998 va 9 raqam (bo‘shliq kesiladi), kod 6 raqam; ortiqcha maydon — 400 (gateway ValidationPipe)', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const body = (metatype: unknown, value: unknown) =>
      pipe.transform(value, { type: 'body', metatype: metatype as never });
    await expect(
      body(WholesalerPhoneChangeDto, { phone: ` ${NEW} ` }),
    ).resolves.toEqual({ phone: NEW });
    for (const phone of ['901234567', '+99890123456', '+998 90 123 45 67', 5])
      await expect(
        body(WholesalerPhoneChangeDto, { phone }).catch((e: HttpException) =>
          e.getResponse(),
        ),
      ).resolves.toMatchObject({
        message: ['Raqam +998 va 9 raqam bo‘lishi kerak'],
      });
    await expect(
      body(WholesalerPhoneChangeDto, { phone: NEW, userId: '1' }).catch(
        (e: HttpException) => e.getStatus(),
      ),
    ).resolves.toBe(400);
    await expect(
      body(WholesalerChangeCodeDto, { code: '305918' }),
    ).resolves.toEqual({ code: '305918' });
    for (const code of ['12345', 'abcdef', '1234567', 305918])
      await expect(
        body(WholesalerChangeCodeDto, { code }).catch((e: HttpException) =>
          e.getResponse(),
        ),
      ).resolves.toMatchObject({ message: ['Kod 6 raqamdan iborat'] });
  });

  it('phoneTail: faqat oxirgi 4 raqam; yo‘q — null', () => {
    expect(phoneTail(NEW)).toBe('4433');
    expect(phoneTail(null)).toBeNull();
    expect(phoneTail(undefined)).toBeNull();
  });

  it('Swagger misollari — frontend o‘quvchilari shakli', () => {
    expect(
      Object.keys(WHOLESALER_PHONE_CHANGE_CHALLENGE_EXAMPLE).sort(),
    ).toEqual(['expiresAt', 'requestId', 'sentTo']);
    expect(WHOLESALER_PHONE_CHANGE_CHALLENGE_EXAMPLE.sentTo).toMatch(
      /^\+998\d{9}$/,
    );
    expect(
      Number.isNaN(
        Date.parse(WHOLESALER_PHONE_CHANGE_CHALLENGE_EXAMPLE.expiresAt),
      ),
    ).toBe(false);
    expect(WHOLESALER_PHONE_CHANGE_RESULT_EXAMPLE).toEqual({
      phone: WHOLESALER_PHONE_CHANGE_CHALLENGE_EXAMPLE.sentTo,
    });
  });
});

describe('BE-25 13-tur (FE-23 §10): bank hisobini o‘zgartirish — POST /wholesaler/profile/bank-change[/{id}/confirm]', () => {
  const LOGIN = '+998901110015';
  const OLD_ACCOUNT = '20208000405128730000';
  const NEW_ACCOUNT = '20208000405128739001';
  const dto = {
    bankName: 'Kapitalbank',
    bankMfo: '00873',
    bankAccount: NEW_ACCOUNT,
    documentId: '18',
  };
  const challenge = {
    sentTo: LOGIN,
    expiresAt: '2026-12-07T09:20:00.000Z',
  };
  const view = { ...WHOLESALER_BANK_CHANGE_EXAMPLE };
  const RPC = {
    PREPARE: 'catalog.wholesaler.bank-change.prepare',
    ABORT: 'catalog.wholesaler.bank-change.abort',
    PRE_CONFIRM: 'catalog.wholesaler.bank-change.pre-confirm',
    CONFIRM: 'catalog.wholesaler.bank-change.confirm',
    ISSUE: 'identity.account-otp.issue',
    VERIFY: 'identity.account-otp.verify',
  };
  const bankShop = (status: ShopStatus = ShopStatus.ACTIVE) => ({
    ...shop(status),
    bankName: 'Ipoteka bank',
    bankMfo: '00419',
    bankAccount: OLD_ACCOUNT,
  });

  /** catalog va identity — buyruq bo‘yicha javob; ko‘rsatilmagani (audit dan boshqa) — xato. */
  function makeBank(
    catalogHandlers: Record<string, Handler> = {},
    identityHandlers: Record<string, Handler> = {},
    status: ShopStatus = ShopStatus.ACTIVE,
  ) {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }, data: any) =>
        catalogHandlers[pattern.cmd]
          ? catalogHandlers[pattern.cmd](data)
          : pattern.cmd === 'catalog.wholesaler.me'
            ? of(bankShop(status))
            : throwError(() => new Error(`kutilmagan ${pattern.cmd}`)),
      ),
    };
    const identity = {
      send: jest.fn((pattern: { cmd: string }, data: any) =>
        identityHandlers[pattern.cmd]
          ? identityHandlers[pattern.cmd](data)
          : pattern.cmd === 'identity.audit.log'
            ? of(undefined)
            : throwError(() => new Error(`kutilmagan ${pattern.cmd}`)),
      ),
    };
    return {
      controller: new WholesalerProfileChangesController(
        catalog as never,
        identity as never,
        config({}),
      ),
      catalog,
      identity,
    };
  }
  const cmds = (client: { send: jest.Mock }) =>
    client.send.mock.calls.map(([pattern, data]) => [pattern.cmd, data]);
  const prepared = () => of({ requestId: '13' });
  const awaiting = () => of({ state: WholesalerChangeStatus.AWAITING_CODE });
  const verified = () => of({ ok: true });
  const confirmedView = () => of({ ...view });

  it('1-qadam: avval catalog (so‘rov), keyin identity (kod kirish raqamiga); javob — faqat requestId/sentTo/expiresAt; auditsiz', async () => {
    const { controller, catalog, identity } = makeBank(
      { [RPC.PREPARE]: prepared },
      { [RPC.ISSUE]: () => of({ ...challenge, code: '305918' }) },
    );
    const result = await controller.requestBankChange(dto, user);
    // ortiqcha maydon (masalan ichki kod) javobga o‘tmaydi; frontend CHALLENGE_KEYS
    expect(result).toEqual({ requestId: '13', ...challenge });
    expect(Object.keys(result).sort()).toEqual([
      'expiresAt',
      'requestId',
      'sentTo',
    ]);
    expect(cmds(catalog)).toEqual([
      ['catalog.wholesaler.me', { ownerUserId: '501' }],
      [RPC.PREPARE, { ownerUserId: '501', dto }],
    ]);
    expect(cmds(identity)).toEqual([
      [RPC.ISSUE, { userId: '501', purpose: 'BANK_CHANGE' }],
    ]);
  });

  it('1-qadam: catalog xatosi (400 hozirgi hisob / hujjat, 409 ochiq so‘rov, 429) — o‘zgarmay, SMS yo‘q (identity ga bormaydi)', async () => {
    const cases: Array<[number, string, string, Record<string, unknown>]> = [
      [
        400,
        'Bu hozirgi hisob — yangisini yozing',
        'VALIDATION_ERROR',
        {
          details: [
            {
              field: 'bankAccount',
              error: 'Bu hozirgi hisob — yangisini yozing',
            },
          ],
        },
      ],
      [
        400,
        'Bank xati topilmadi — qayta yuklang',
        'VALIDATION_ERROR',
        {
          details: [
            {
              field: 'documentId',
              error: 'Bank xati topilmadi — qayta yuklang',
            },
          ],
        },
      ],
      [
        409,
        'Oldingi bank so‘rovi hali tekshiruvda',
        'CHANGE_REQUEST_PENDING',
        {},
      ],
      [
        429,
        'So‘rovlar juda ko‘p — 1 soatdan keyin qayta urining',
        'RATE_LIMITED',
        {},
      ],
    ];
    for (const [statusCode, message, errorCode, more] of cases) {
      const { controller, catalog, identity } = makeBank({
        [RPC.PREPARE]: () =>
          throwError(() => ({ statusCode, message, errorCode, ...more })),
      });
      const error = await controller
        .requestBankChange(dto, user)
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(statusCode);
      expect((error as HttpException).getResponse()).toEqual({
        message,
        errorCode,
        ...more,
      });
      expect(identity.send).not.toHaveBeenCalled();
      expect(callsOf(catalog, RPC.ABORT)).toEqual([]);
    }
  });

  it('1-qadam: kod yuborilmadi (409 RECENT_PHONE_CHANGE, 423, 403, identity javob bermadi) — catalog so‘rovi bekor, xato o‘zgarmay', async () => {
    const cases: Array<[number, string, string, Record<string, unknown>]> = [
      [
        409,
        'Kirish raqami yaqinda almashtirilgan — bank hisobini 72 soatdan keyin o‘zgartirish mumkin',
        'RECENT_PHONE_CHANGE',
        {},
      ],
      [
        423,
        '3 marta noto‘g‘ri kod — 15 daqiqadan keyin qayta urining',
        'OTP_BLOCKED',
        { extra: { retryAfterSeconds: 600 } },
      ],
      [403, 'Hisob faol emas', 'FORBIDDEN', {}],
    ];
    for (const [statusCode, message, errorCode, more] of cases) {
      const { controller, catalog } = makeBank(
        { [RPC.PREPARE]: prepared, [RPC.ABORT]: () => of({ aborted: true }) },
        {
          [RPC.ISSUE]: () =>
            throwError(() => ({ statusCode, message, errorCode, ...more })),
        },
      );
      const error = await controller
        .requestBankChange(dto, user)
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(statusCode);
      expect((error as HttpException).getResponse()).toEqual({
        message,
        errorCode,
        ...more,
      });
      expect(callsOf(catalog, RPC.ABORT)).toEqual([
        [{ cmd: RPC.ABORT }, { ownerUserId: '501', requestId: '13' }],
      ]);
    }
    // identity ishlamadi (500) — foydalanuvchiga umumiy xabar, so‘rov baribir bekor
    const down = makeBank(
      { [RPC.PREPARE]: prepared, [RPC.ABORT]: () => of({ aborted: true }) },
      { [RPC.ISSUE]: () => throwError(() => new Error('navbat yo‘q')) },
    );
    const error = await down.controller
      .requestBankChange(dto, user)
      .catch((e: unknown) => e);
    expect(statusOf(error)).toBe(500);
    expect(callsOf(down.catalog, RPC.ABORT)).toHaveLength(1);
  });

  it('1-qadam: bekor qilish ham xato bersa yoki javob bermasa — asl xato qaytadi, kutish qisqa', async () => {
    const failing = makeBank(
      {
        [RPC.PREPARE]: prepared,
        [RPC.ABORT]: () => rpcError(500, 'Ichki xato'),
      },
      { [RPC.ISSUE]: () => rpcError(423, 'blok', 'OTP_BLOCKED') },
    );
    expect(
      statusOf(
        await failing.controller
          .requestBankChange(dto, user)
          .catch((e: unknown) => e),
      ),
    ).toBe(423);

    jest.useFakeTimers();
    try {
      const silent = makeBank(
        { [RPC.PREPARE]: prepared, [RPC.ABORT]: () => NEVER },
        { [RPC.ISSUE]: () => rpcError(423, 'blok', 'OTP_BLOCKED') },
      );
      const pending = silent.controller
        .requestBankChange(dto, user)
        .catch((e: unknown) => e);
      await jest.advanceTimersByTimeAsync(BANK_ABORT_TIMEOUT_MS);
      expect(statusOf(await pending)).toBe(423);
    } finally {
      jest.useRealTimers();
    }
    // frontend 15 s ichida javob olsin
    expect(BANK_ABORT_TIMEOUT_MS).toBeLessThanOrEqual(3_000);
  });

  it('2-qadam: catalog tekshiruvi → identity kodi → catalog tasdig‘i; javob — profil `bankChangeRequest` shakli; audit faqat oxirgi 4 raqam', async () => {
    const { controller, catalog, identity } = makeBank(
      {
        [RPC.PRE_CONFIRM]: awaiting,
        [RPC.CONFIRM]: confirmedView,
      },
      { [RPC.VERIFY]: verified },
    );
    const result = await controller.confirmBankChange(
      '13',
      { code: '305918' },
      user,
      '10.0.0.1',
    );
    expect(result).toEqual(view);
    // frontend readBankChange: id, bankAccount, file.fileName / fileName
    expect(readableBank(result)).toBe(true);
    expect(cmds(catalog)).toEqual([
      ['catalog.wholesaler.me', { ownerUserId: '501' }],
      [RPC.PRE_CONFIRM, { ownerUserId: '501', requestId: '13' }],
      [RPC.CONFIRM, { ownerUserId: '501', requestId: '13' }],
    ]);
    expect(callsOf(identity, RPC.VERIFY)).toEqual([
      [
        { cmd: RPC.VERIFY },
        { userId: '501', purpose: 'BANK_CHANGE', code: '305918' },
      ],
    ]);
    const audits = callsOf(identity, 'identity.audit.log');
    expect(audits).toEqual([
      [
        { cmd: 'identity.audit.log' },
        {
          actorId: '501',
          action: 'wholesaler.bank-change.request',
          entityType: 'Wholesaler',
          entityId: '15',
          meta: {
            requestId: '13',
            fromLast4: '0000',
            toLast4: '9001',
            mfo: '00873',
            ip: '10.0.0.1',
          },
        },
      ],
    ]);
    // to‘liq hisob raqamlari auditga yozilmaydi
    expect(JSON.stringify(audits)).not.toContain(OLD_ACCOUNT);
    expect(JSON.stringify(audits)).not.toContain(NEW_ACCOUNT);
    // identity tekshiruvi catalog tasdig‘idan oldin
    const order = [...catalog.send.mock.invocationCallOrder];
    const verifyAt = identity.send.mock.invocationCallOrder[0];
    expect(order[1]).toBeLessThan(verifyAt);
    expect(verifyAt).toBeLessThan(order[2]);
  });

  it('2-qadam takrori (so‘rov allaqachon PENDING — javob yo‘qolgan): o‘sha ko‘rinish, kod qayta tekshirilmaydi, audit yo‘q', async () => {
    const { controller, catalog, identity } = makeBank({
      [RPC.PRE_CONFIRM]: () =>
        of({ state: WholesalerChangeStatus.PENDING, view }),
    });
    await expect(
      controller.confirmBankChange('13', { code: '000000' }, user, ''),
    ).resolves.toEqual(view);
    expect(identity.send).not.toHaveBeenCalled();
    expect(callsOf(catalog, RPC.CONFIRM)).toEqual([]);
  });

  it('2-qadam: catalog tekshiruvi rad etsa (404 boshqaniki, 410 bekor/almashtirilgan, 409 ko‘rib chiqilgan) — kod sarflanmaydi', async () => {
    const cases: Array<[number, string, string]> = [
      [404, 'So‘rov topilmadi', 'NOT_FOUND'],
      [
        410,
        'Kod muddati o‘tgan yoki so‘ralmagan — yangi kod so‘rang',
        'OTP_EXPIRED',
      ],
      [
        409,
        'So‘rov allaqachon ko‘rib chiqilgan yoki bekor qilingan',
        'CHANGE_REQUEST_CLOSED',
      ],
    ];
    for (const [statusCode, message, errorCode] of cases) {
      const { controller, catalog, identity } = makeBank(
        { [RPC.PRE_CONFIRM]: () => rpcError(statusCode, message, errorCode) },
        { [RPC.VERIFY]: verified },
      );
      const error = await controller
        .confirmBankChange('13', { code: '305918' }, user, '')
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(statusCode);
      expect((error as HttpException).getResponse()).toEqual({
        message,
        errorCode,
      });
      expect(identity.send).not.toHaveBeenCalled();
      expect(callsOf(catalog, RPC.CONFIRM)).toEqual([]);
    }
  });

  it('2-qadam: kod xatolari o‘zgarmay (400 attemptsLeft — frontend «kod noto‘g‘ri», 410 — «muddati o‘tgan», 423); catalog tasdig‘i va audit yo‘q', async () => {
    const cases: Array<[number, string, string, Record<string, unknown>]> = [
      [400, 'Kod noto‘g‘ri', 'OTP_INVALID', { extra: { attemptsLeft: 2 } }],
      [
        410,
        'Kod muddati o‘tgan yoki so‘ralmagan — yangi kod so‘rang',
        'OTP_EXPIRED',
        {},
      ],
      [
        423,
        '3 marta noto‘g‘ri kod — 15 daqiqadan keyin qayta urining',
        'OTP_BLOCKED',
        { extra: { retryAfterSeconds: 900 } },
      ],
    ];
    for (const [statusCode, message, errorCode, more] of cases) {
      const { controller, catalog, identity } = makeBank(
        { [RPC.PRE_CONFIRM]: awaiting, [RPC.CONFIRM]: confirmedView },
        {
          [RPC.VERIFY]: () =>
            throwError(() => ({ statusCode, message, errorCode, ...more })),
        },
      );
      const error = await controller
        .confirmBankChange('13', { code: '305918' }, user, '')
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(statusCode);
      expect((error as HttpException).getResponse()).toEqual({
        message,
        errorCode,
        ...more,
      });
      expect(callsOf(catalog, RPC.CONFIRM)).toEqual([]);
      expect(callsOf(identity, 'identity.audit.log')).toEqual([]);
    }
  });

  it('2-qadam: kod to‘g‘ri, lekin shu orada yangi kod so‘ralgan (catalog 410) — 410, audit yo‘q', async () => {
    const { controller, identity } = makeBank(
      {
        [RPC.PRE_CONFIRM]: awaiting,
        [RPC.CONFIRM]: () =>
          rpcError(
            410,
            'Kod muddati o‘tgan yoki so‘ralmagan — yangi kod so‘rang',
            'OTP_EXPIRED',
          ),
      },
      { [RPC.VERIFY]: verified },
    );
    const error = await controller
      .confirmBankChange('13', { code: '305918' }, user, '')
      .catch((e: unknown) => e);
    expect(statusOf(error)).toBe(410);
    expect(callsOf(identity, 'identity.audit.log')).toEqual([]);
  });

  it('2-qadam: catalog tasdig‘i javob bermasa (504 vaqt, 500) — xato o‘zgarmay, «noma’lum» audit (audit xatosi ham uni yashirmaydi); 503 va 4xx — auditsiz', async () => {
    const unknownAudit = [
      [
        { cmd: 'identity.audit.log' },
        {
          actorId: '501',
          action: 'wholesaler.bank-change.request',
          entityType: 'Wholesaler',
          entityId: '15',
          meta: { requestId: '13', unknown: true, ip: '10.0.0.1' },
        },
      ],
    ];
    for (const [fail, status, message] of [
      [
        () => throwError(() => new TimeoutError()),
        504,
        'Mikroservis belgilangan vaqtda javob bermadi',
      ],
      [
        () => rpcError(500, 'ulanish uzildi'),
        500,
        'Ichki xato. Birozdan so‘ng qayta urinib ko‘ring',
      ],
    ] as const) {
      const { controller, identity } = makeBank(
        { [RPC.PRE_CONFIRM]: awaiting, [RPC.CONFIRM]: fail },
        { [RPC.VERIFY]: verified },
      );
      const error = await controller
        .confirmBankChange('13', { code: '305918' }, user, '10.0.0.1')
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(status);
      expect((error as HttpException).message).toBe(message);
      expect(callsOf(identity, 'identity.audit.log')).toEqual(unknownAudit);

      // audit yozilmasa ham — asl xato
      const failingAudit = makeBank(
        { [RPC.PRE_CONFIRM]: awaiting, [RPC.CONFIRM]: fail },
        {
          [RPC.VERIFY]: verified,
          'identity.audit.log': () => rpcError(500, 'audit yo‘q'),
        },
      );
      const masked = await failingAudit.controller
        .confirmBankChange('13', { code: '305918' }, user, '10.0.0.1')
        .catch((e: unknown) => e);
      expect(statusOf(masked)).toBe(status);
      expect((masked as HttpException).message).toBe(message);
    }
    // 503 (yozilmagani aniq) va 4xx — rad: audit yo‘q
    for (const status of [503, 404, 409, 410]) {
      const { controller, identity } = makeBank(
        {
          [RPC.PRE_CONFIRM]: awaiting,
          [RPC.CONFIRM]: () => rpcError(status, 'Rad etildi'),
        },
        { [RPC.VERIFY]: verified },
      );
      const error = await controller
        .confirmBankChange('13', { code: '305918' }, user, '10.0.0.1')
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(status);
      expect(callsOf(identity, 'identity.audit.log')).toEqual([]);
    }
  });

  it('raqam emas yoki BIGINT dan katta ID — 404 «So‘rov topilmadi», catalog tekshiruvi va identity ga bormaydi (500 emas)', async () => {
    const { controller, catalog, identity } = makeBank();
    for (const id of ['9999999999999999999', 'abc', '0', '-1', ' 13', '1e3'])
      await expect([
        id,
        await controller
          .confirmBankChange(id, { code: '305918' }, user, '')
          .catch((e: unknown) => e),
      ]).toEqual([id, new NotFoundException('So‘rov topilmadi')]);
    expect(
      catalog.send.mock.calls.every(
        ([pattern]) => pattern.cmd === 'catalog.wholesaler.me',
      ),
    ).toBe(true);
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('«nomidan kirish» — 403, hech qanday RPC yo‘q; faol bo‘lmagan optovik — 403, so‘rov catalog va identity ga yetmaydi; yozuv yo‘q — 403', async () => {
    const { controller, catalog, identity } = makeBank();
    await expect(
      controller.requestBankChange(dto, impersonated),
    ).rejects.toThrow(new ForbiddenException(PROFILE_IMPERSONATION_MESSAGE));
    await expect(
      controller.confirmBankChange('13', { code: '305918' }, impersonated, ''),
    ).rejects.toThrow(new ForbiddenException(PROFILE_IMPERSONATION_MESSAGE));
    expect(catalog.send).not.toHaveBeenCalled();
    expect(identity.send).not.toHaveBeenCalled();

    for (const status of [
      ShopStatus.PENDING,
      ShopStatus.SUSPENDED,
      ShopStatus.REJECTED,
    ]) {
      const inactive = makeBank({}, {}, status);
      await expect(
        inactive.controller.requestBankChange(dto, user),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        inactive.controller.confirmBankChange(
          '13',
          { code: '305918' },
          user,
          '',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(
        inactive.catalog.send.mock.calls.map(([pattern]) => pattern.cmd),
      ).toEqual(['catalog.wholesaler.me', 'catalog.wholesaler.me']);
      expect(inactive.identity.send).not.toHaveBeenCalled();
    }

    const none = makeBank({
      'catalog.wholesaler.me': () => rpcError(404, 'Optovik topilmadi'),
    });
    await expect(
      none.controller.requestBankChange(dto, user),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      none.controller.confirmBankChange('13', { code: '305918' }, user, ''),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(none.identity.send).not.toHaveBeenCalled();
  });

  it('IP chegarasi: 1-qadam daqiqada 3, tasdiq daqiqada 5; ikkalasi 201 (frontend hujjati)', () => {
    const meta = (key: string, method: string) =>
      Reflect.getMetadata(
        key,
        (WholesalerProfileChangesController.prototype as any)[method],
      ) as number | undefined;
    expect([
      meta('THROTTLER:LIMITdefault', 'requestBankChange'),
      meta('THROTTLER:TTLdefault', 'requestBankChange'),
    ]).toEqual([3, 60_000]);
    expect([
      meta('THROTTLER:LIMITdefault', 'confirmBankChange'),
      meta('THROTTLER:TTLdefault', 'confirmBankChange'),
    ]).toEqual([5, 60_000]);
    // Nest sukuti (POST → 201)
    expect(meta(HTTP_CODE_METADATA, 'requestBankChange')).toBeUndefined();
    expect(meta(HTTP_CODE_METADATA, 'confirmBankChange')).toBeUndefined();
  });

  it('tana: MFO 5, hisob 20 raqam, bank xati majburiy — frontend birinchi xabarni ko‘rsatadi; ortiqcha maydon — 400', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const body = (value: unknown) =>
      pipe
        .transform(value, {
          type: 'body',
          metatype: WholesalerBankChangeDto as never,
        })
        .catch((e: HttpException) => e.getResponse());
    await expect(body({ ...dto, bankName: '  Kapitalbank ' })).resolves.toEqual(
      dto,
    );
    await expect(body({ ...dto, bankMfo: '0087' })).resolves.toMatchObject({
      message: ['MFO 5 raqamdan iborat bo‘lishi kerak'],
    });
    await expect(
      body({ ...dto, bankAccount: NEW_ACCOUNT.slice(1) }),
    ).resolves.toMatchObject({
      message: ['Hisob raqami 20 raqamdan iborat bo‘lishi kerak'],
    });
    await expect(
      body({ ...dto, documentId: undefined }),
    ).resolves.toMatchObject({ message: ['Bank xatini yuklang'] });
    await expect(body({ ...dto, bankName: ' ' })).resolves.toMatchObject({
      message: ['Bank nomini yozing'],
    });
    await expect(body({ ...dto, userId: '1' })).resolves.toMatchObject({
      statusCode: 400,
    });
  });

  it('accountTail va Swagger misoli: faqat oxirgi 4 raqam; challenge — uch kalit, o‘z raqami', () => {
    expect(accountTail(NEW_ACCOUNT)).toBe('9001');
    expect(accountTail(null)).toBeNull();
    expect(
      Object.keys(WHOLESALER_BANK_CHANGE_CHALLENGE_EXAMPLE).sort(),
    ).toEqual(['expiresAt', 'requestId', 'sentTo']);
    expect(WHOLESALER_BANK_CHANGE_CHALLENGE_EXAMPLE.sentTo).toMatch(
      /^\+998\d{9}$/,
    );
    expect(
      Number.isNaN(
        Date.parse(WHOLESALER_BANK_CHANGE_CHALLENGE_EXAMPLE.expiresAt),
      ),
    ).toBe(false);
    expect(WHOLESALER_BANK_CHANGE_CHALLENGE_EXAMPLE.requestId).toBe(
      WHOLESALER_BANK_CHANGE_EXAMPLE.id,
    );
  });
});

describe('BE-25 13-tur: profil javoblarida so‘rov kalitlari (frontend `in` bilan tekshiradi)', () => {
  const links = () =>
    new SignedLinkService(
      new ConfigService({ JWT_SECRET: 'test-secret-0123456789abcdef' }),
    );
  const rejectedRequisites = {
    ...WHOLESALER_REQUISITES_CHANGE_EXAMPLE,
    status: WholesalerChangeStatus.REJECTED,
    note: 'Guvohnoma eski',
    decidedAt: '2026-12-08T10:00:00.000Z',
  };
  const profile = (changes: Record<string, unknown>) => ({
    ...shop(),
    tin: '305999001',
    contractNumber: 'K-1',
    contractDate: '2026-11-20',
    statusChangedBy: null,
    statusChangedById: '901',
    ...changes,
  });

  const make = (changes: Record<string, unknown>) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) =>
        pattern.cmd === 'catalog.wholesaler.tin-free'
          ? of({ free: true })
          : of(profile(changes)),
      ),
    };
    const identity = {
      send: jest.fn((pattern: { cmd: string }) =>
        pattern.cmd === 'identity.wholesaler.accept-documents'
          ? of({ contractVersion: '1.1', consentVersion: '1.1' })
          : pattern.cmd === 'auth.me'
            ? of({ phone: '+998901110015' })
            : pattern.cmd === 'identity.wholesaler.cabinet-info'
              ? of([])
              : of(undefined),
      ),
    };
    return new WholesalerCabinetController(
      catalog as never,
      identity as never,
      {} as never,
      {} as never,
      {} as never,
      links(),
    );
  };

  it('GET va POST /wholesaler/profile, shartnoma imzosi: kalitlar catalogdan o‘zgarmay (rad etilgan + null), xodim ID si yo‘q', async () => {
    const controller = make({
      requisitesChangeRequest: rejectedRequisites,
      bankChangeRequest: null,
    });
    const versions = { contractVersion: '1.1', consentVersion: '1.1' };
    for (const result of [
      await controller.profile(user),
      await controller.complete(
        { ...versions, tin: '305999001' } as never,
        user,
        '',
      ),
      await controller.acceptContract(versions, user, ''),
    ]) {
      expect(result).toHaveProperty('bankChangeRequest', null);
      expect(result).toHaveProperty(
        'requisitesChangeRequest',
        rejectedRequisites,
      );
      expect(readableRequisites(result.requisitesChangeRequest)).toBe(true);
      expect(result).not.toHaveProperty('statusChangedById');
    }
  });

  it('bank so‘rovi (PENDING) — frontend o‘quvchisi uchun `id`, `bankAccount`, `file.fileName`, `fileName`', async () => {
    const result = await make({
      requisitesChangeRequest: null,
      bankChangeRequest: WHOLESALER_BANK_CHANGE_EXAMPLE,
    }).profile(user);
    expect(readableBank(result.bankChangeRequest)).toBe(true);
    expect(result.bankChangeRequest).toMatchObject({
      status: 'PENDING',
      fileName: 'bank-xati.pdf',
      file: { id: '18', fileName: 'bank-xati.pdf' },
    });
    expect(result).toHaveProperty('requisitesChangeRequest', null);
  });
});

describe('BE-25 13-tur: Swagger misollari', () => {
  const VIEW_KEYS = [
    'id',
    'status',
    'file',
    'fileName',
    'requestedAt',
    'note',
    'decidedAt',
  ];

  it('rekvizit va bank ko‘rinishi: kabinet shakli, xodim (kim so‘ragan, kim qaror qilgan) yo‘q', () => {
    expect(Object.keys(WHOLESALER_REQUISITES_CHANGE_EXAMPLE).sort()).toEqual(
      [...VIEW_KEYS, 'name', 'directorName', 'address'].sort(),
    );
    expect(Object.keys(WHOLESALER_BANK_CHANGE_EXAMPLE).sort()).toEqual(
      [...VIEW_KEYS, 'bankName', 'bankMfo', 'bankAccount'].sort(),
    );
    for (const example of [
      WHOLESALER_REQUISITES_CHANGE_EXAMPLE,
      WHOLESALER_BANK_CHANGE_EXAMPLE,
    ]) {
      expect(example.status).toBe('PENDING');
      expect(example.fileName).toBe(example.file?.fileName);
      expect(Number.isNaN(Date.parse(example.requestedAt))).toBe(false);
    }
    expect(readableRequisites(WHOLESALER_REQUISITES_CHANGE_EXAMPLE)).toBe(true);
    expect(readableBank(WHOLESALER_BANK_CHANGE_EXAMPLE)).toBe(true);
    expect(WHOLESALER_BANK_CHANGE_EXAMPLE.bankMfo).toMatch(/^\d{5}$/);
    expect(WHOLESALER_BANK_CHANGE_EXAMPLE.bankAccount).toMatch(/^\d{20}$/);
    expect(Object.keys(WHOLESALER_CHANGE_CANCEL_EXAMPLE).sort()).toEqual([
      'id',
      'status',
    ]);
  });
});
