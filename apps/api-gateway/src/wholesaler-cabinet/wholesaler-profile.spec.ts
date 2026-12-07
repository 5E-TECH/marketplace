import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { Role, ShopStatus } from '@app/common';
import { AdminWholesalersController } from '../admin/admin-wholesalers.controller';
import { AuthController } from '../auth/auth.controller';
import { AdminWholesalerCabinetController } from './admin-wholesaler-cabinet.controller';
import { SignedLinkService } from './signed-link';
import { WholesalerCabinetController } from './wholesaler-cabinet.controller';
import { adminWholesalers, cabinetProfile } from './wholesaler-views';

const links = () =>
  new SignedLinkService(
    new ConfigService({ JWT_SECRET: 'test-secret-0123456789abcdef' }),
  );
const admin = { sub: '901', role: Role.ADMIN } as never;
const warehouse = { sub: '905', role: Role.WAREHOUSE } as never;
const wholesalerUser = { sub: '501', role: Role.WHOLESALER } as never;

/** catalog admin javobi: ichki `statusChangedById` bilan. */
const record = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Optovik ${id}`,
  status: ShopStatus.ACTIVE,
  tin: '305999001',
  bankAccount: '20208000900999000001',
  phone: '+998901110015',
  ownerUserId: null as string | null,
  contractNumber: 'K-1',
  contractDate: '2026-11-20',
  directorName: 'Karimov Akmal',
  statusChangedAt: '2027-01-12T11:40:00.000Z',
  statusChangedBy: null,
  statusChangedById: null as string | null,
  suspendReason: null,
  documentRequest: null,
  ...extra,
});

const cabinetRow = (wholesalerId: string, userId: string) => ({
  wholesalerId,
  userId,
  phone: '+998901119301',
  invitedAt: '2026-11-28T05:05:00.000Z',
  openedAt: '2026-11-28T09:12:00.000Z',
  lastActiveAt: '2026-12-07T08:40:00.000Z',
});

type Handler = (data: any) => Observable<unknown>;

/** identity mock: kabinet va ism so‘rovlariga javob; qolgani (audit) — undefined. */
const identityMock = (handlers: Record<string, Handler> = {}) => ({
  send: jest.fn((pattern: { cmd: string }, data: any) =>
    handlers[pattern.cmd]
      ? handlers[pattern.cmd](data)
      : pattern.cmd === 'identity.wholesaler.cabinet-info'
        ? of(
            (data.items as Array<{ wholesalerId: string; userId: string }>).map(
              (item) => cabinetRow(item.wholesalerId, item.userId),
            ),
          )
        : pattern.cmd === 'identity.user.names'
          ? of(
              (data.ids as string[]).map((id) => ({
                id,
                name: `Xodim ${id}`,
                role: Role.ADMIN,
              })),
            )
          : of(undefined),
  ),
});
const callsOf = (client: { send: jest.Mock }, cmd: string) =>
  client.send.mock.calls.filter(([pattern]) => pattern.cmd === cmd);

describe('BE-25 (FE-23 §1): optovik kabineti profili — kabinet ma’lumoti, xodim ismi yo‘q', () => {
  const make = (
    profile: Record<string, unknown> | Error,
    identity = identityMock(),
  ) => {
    const catalog = {
      send: jest.fn(() =>
        profile instanceof Error
          ? throwError(() => profile)
          : of({ ...profile }),
      ),
    };
    return {
      controller: new WholesalerCabinetController(
        catalog as never,
        identity as never,
        {} as never,
        {} as never,
        {} as never,
        links(),
      ),
      catalog,
      identity,
    };
  };

  it('kabinet egasi bor — `cabinet` identity dan (o‘z ID si bilan); `statusChangedBy` doim null, ichki ID chiqmaydi', async () => {
    const { controller, catalog, identity } = make(
      record('15', {
        ownerUserId: '501',
        statusChangedBy: null,
        statusChangedById: '901',
      }),
    );
    const profile = await controller.profile(wholesalerUser);
    // BE-25 13-tur: profil — rekvizit va bank so‘rovlari bilan
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: 'catalog.wholesaler.me' },
      { ownerUserId: '501', withChanges: true },
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.wholesaler.cabinet-info' },
      { items: [{ wholesalerId: '15', userId: '501' }] },
    );
    expect(profile).toMatchObject({
      directorName: 'Karimov Akmal',
      statusChangedBy: null,
      cabinet: {
        phone: '+998901119301',
        invitedAt: '2026-11-28T05:05:00.000Z',
        openedAt: '2026-11-28T09:12:00.000Z',
        lastActiveAt: '2026-12-07T08:40:00.000Z',
      },
    });
    expect(profile).not.toHaveProperty('statusChangedById');
    expect(callsOf(identity, 'identity.user.names')).toEqual([]);
  });

  it('o‘zi ro‘yxatdan o‘tgan (taklifsiz, `invitedAt: null`) — kabinet javobida `cabinet: null` (frontend `dev` invitedAt ni sana deb o‘qiydi)', async () => {
    const { controller } = make(
      record('15', { ownerUserId: '501' }),
      identityMock({
        'identity.wholesaler.cabinet-info': (data: {
          items: Array<{ wholesalerId: string; userId: string }>;
        }) =>
          of(
            data.items.map((item) => ({
              ...cabinetRow(item.wholesalerId, item.userId),
              invitedAt: null,
            })),
          ),
      }),
    );
    await expect(controller.profile(wholesalerUser)).resolves.toMatchObject({
      id: '15',
      cabinet: null,
    });
  });

  it('identity xatosi — profil baribir ochiladi, `cabinet: null`; yozuv yo‘q — 404 o‘zgarmaydi', async () => {
    const failing = make(
      record('15', { ownerUserId: '501' }),
      identityMock({
        'identity.wholesaler.cabinet-info': () =>
          throwError(() => new Error('identity o‘chiq')),
      }),
    );
    await expect(
      failing.controller.profile(wholesalerUser),
    ).resolves.toMatchObject({ id: '15', cabinet: null });
    const missing = make(new NotFoundException('Optovik yozuvi yo‘q'));
    await expect(
      missing.controller.profile(wholesalerUser),
    ).rejects.toMatchObject({ status: 404 });
    expect(missing.identity.send).not.toHaveBeenCalled();
  });

  it('identity javob bermadi (vaqt tugadi) — `cabinet: null`', async () => {
    const slow = make(
      record('15', { ownerUserId: '501' }),
      identityMock({ 'identity.wholesaler.cabinet-info': () => NEVER }),
    );
    await expect(
      slow.controller.profile(wholesalerUser),
    ).resolves.toMatchObject({ cabinet: null });
  }, 10_000);

  it('ro‘yxatni yakunlash va shartnoma imzosi javobida ham kabinet (frontend javobni profil keshiga yozadi)', async () => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) =>
        pattern.cmd === 'catalog.wholesaler.tin-free'
          ? of({ free: true })
          : of(
              record('15', {
                ownerUserId: '501',
                status: ShopStatus.ACTIVE,
                statusChangedById: '901',
              }),
            ),
      ),
    };
    const identity = identityMock({
      'identity.wholesaler.accept-documents': () =>
        of({ contractVersion: '1.1', consentVersion: '1.1' }),
      'auth.me': () => of({ phone: '+998901110015' }),
    });
    const controller = new WholesalerCabinetController(
      catalog as never,
      identity as never,
      {} as never,
      {} as never,
      {} as never,
      links(),
    );
    const versions = { contractVersion: '1.1', consentVersion: '1.1' };
    for (const profile of [
      await controller.complete(
        { ...versions, tin: '305999001' } as never,
        wholesalerUser,
        '',
      ),
      await controller.acceptContract(versions, wholesalerUser, ''),
    ]) {
      expect(profile).toMatchObject({
        statusChangedBy: null,
        cabinet: { phone: '+998901119301' },
      });
      expect(profile).not.toHaveProperty('statusChangedById');
    }
  });

  it('cabinetProfile: egasi yo‘q — identity so‘ralmaydi, `cabinet: null`', async () => {
    const identity = identityMock();
    await expect(
      cabinetProfile(identity as never, record('15') as never),
    ).resolves.toMatchObject({ cabinet: null, statusChangedBy: null });
    expect(identity.send).not.toHaveBeenCalled();
  });
});

describe('BE-25 (FE-25 §4, §8): admin optovik javobi — `cabinet` va `statusChangedBy` ism', () => {
  const make = (
    catalogReply: (cmd: string, data: any) => unknown,
    identity = identityMock(),
  ) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }, data: any) =>
        of(catalogReply(pattern.cmd, data)),
      ),
    };
    return {
      controller: new AdminWholesalersController(
        catalog as never,
        identity as never,
        {} as never,
      ),
      catalog,
      identity,
    };
  };
  const page = {
    items: [
      record('15', { ownerUserId: '501', statusChangedById: '901' }),
      record('16', { ownerUserId: null, statusChangedById: '901' }),
      record('17', { ownerUserId: '502', statusChangedById: '7201' }),
    ],
    total: 3,
    page: 1,
    limit: 20,
    totalPages: 1,
  };

  it('ro‘yxat: sahifaga bitta kabinet so‘rovi (egasi borlari), bitta ism so‘rovi; ichki ID chiqmaydi', async () => {
    const { controller, identity } = make(() => page);
    const result = await controller.list({}, admin);
    expect(callsOf(identity, 'identity.wholesaler.cabinet-info')).toEqual([
      [
        { cmd: 'identity.wholesaler.cabinet-info' },
        {
          items: [
            { wholesalerId: '15', userId: '501' },
            { wholesalerId: '17', userId: '502' },
          ],
        },
      ],
    ]);
    expect(callsOf(identity, 'identity.user.names')).toEqual([
      [{ cmd: 'identity.user.names' }, { ids: ['901', '7201'] }],
    ]);
    expect(result.items).toEqual([
      expect.objectContaining({
        id: '15',
        statusChangedBy: 'Xodim 901',
        cabinet: expect.objectContaining({ phone: '+998901119301' }),
      }),
      expect.objectContaining({
        id: '16',
        statusChangedBy: 'Xodim 901',
        cabinet: null,
      }),
      expect.objectContaining({
        id: '17',
        statusChangedBy: 'Xodim 7201',
        cabinet: expect.objectContaining({ openedAt: expect.any(String) }),
      }),
    ]);
    for (const item of result.items)
      expect(item).not.toHaveProperty('statusChangedById');
    expect(result).toMatchObject({ total: 3, page: 1, totalPages: 1 });
  });

  it('omborchi: qisqa ko‘rinish — yangi maydonlar (rahbar, sabab, kabinet) yo‘q, identity so‘ralmaydi', async () => {
    const { controller, identity } = make(() => page);
    const result = await controller.list({}, warehouse);
    expect(identity.send).not.toHaveBeenCalled();
    expect(Object.keys(result.items[0]).sort()).toEqual(
      ['contractDate', 'contractNumber', 'id', 'name', 'status', 'tin'].sort(),
    );
  });

  it('identity xatosi — ro‘yxat baribir: `cabinet` va `statusChangedBy` null', async () => {
    const down = () => throwError(() => new Error('identity o‘chiq'));
    const { controller } = make(
      () => page,
      identityMock({
        'identity.wholesaler.cabinet-info': down,
        'identity.user.names': down,
      }),
    );
    const result = await controller.list({}, admin);
    expect(
      result.items.map((i: any) => [i.cabinet, i.statusChangedBy]),
    ).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ]);
  });

  it('karta: kabinet va ism; PATCH — admin ID katalogga, javobda ism (kabinet so‘ralmaydi), audit', async () => {
    const { controller, catalog, identity } = make((cmd, data) =>
      cmd === 'catalog.wholesaler.admin-update'
        ? record('15', {
            ownerUserId: '501',
            status: ShopStatus.SUSPENDED,
            suspendReason: data.dto.reason,
            statusChangedById: data.actorId,
          })
        : record('15', { ownerUserId: '501', statusChangedById: '901' }),
    );
    await expect(controller.get('15')).resolves.toMatchObject({
      statusChangedBy: 'Xodim 901',
      cabinet: { phone: '+998901119301' },
    });
    identity.send.mockClear();
    const dto = { status: ShopStatus.SUSPENDED, reason: 'Sertifikat' } as never;
    const updated = await controller.update('15', dto, admin, '10.0.0.1');
    expect(catalog.send).toHaveBeenLastCalledWith(
      { cmd: 'catalog.wholesaler.admin-update' },
      { id: '15', dto, actorId: '901' },
    );
    expect(updated).toMatchObject({
      status: ShopStatus.SUSPENDED,
      suspendReason: 'Sertifikat',
      statusChangedBy: 'Xodim 901',
    });
    expect(updated).not.toHaveProperty('statusChangedById');
    expect(updated).not.toHaveProperty('cabinet');
    expect(callsOf(identity, 'identity.wholesaler.cabinet-info')).toEqual([]);
    expect(callsOf(identity, 'identity.audit.log')).toEqual([
      [
        { cmd: 'identity.audit.log' },
        expect.objectContaining({
          action: 'wholesaler.update',
          meta: expect.objectContaining({ changes: dto }),
        }),
      ],
    ]);
  });

  it('PATCH: katalog 400 (sabab yo‘q, `details[reason]`) — o‘zgarmay qaytadi, audit yozilmaydi', async () => {
    const identity = identityMock();
    const catalog = {
      send: jest.fn(() =>
        // RpcHttpExceptionFilter shakli
        throwError(() => ({
          statusCode: 400,
          message: 'To‘xtatish sababi majburiy',
          errorCode: 'VALIDATION_ERROR',
          details: [{ field: 'reason', error: 'To‘xtatish sababi majburiy' }],
        })),
      ),
    };
    const controller = new AdminWholesalersController(
      catalog as never,
      identity as never,
      {} as never,
    );
    const error = await controller
      .update('15', { status: ShopStatus.SUSPENDED } as never, admin, '')
      .catch((e: { getStatus(): number; getResponse(): unknown }) => e);
    expect((error as { getStatus(): number }).getStatus()).toBe(400);
    expect(
      (error as { getResponse(): { details: unknown } }).getResponse(),
    ).toMatchObject({ details: [{ field: 'reason' }] });
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('kabinet so‘rovi 100 tadan bo‘linadi (identity chegarasi)', async () => {
    const identity = identityMock();
    const items = Array.from({ length: 150 }, (_, i) =>
      record(String(1000 + i), { ownerUserId: String(5000 + i) }),
    );
    const views = await adminWholesalers(identity as never, items as never, {
      cabinet: true,
    });
    const calls = callsOf(identity, 'identity.wholesaler.cabinet-info');
    expect(calls.map(([, data]) => data.items.length)).toEqual([100, 50]);
    expect(views.every((view) => view.cabinet?.phone)).toBe(true);
  });
});

describe('BE-25 (FE-23 §2): admin — hujjat so‘rash, holat tarixi va «Admin ko‘rgan»', () => {
  const make = (
    catalogReply: (cmd: string, data: any) => Observable<unknown>,
    identity = identityMock(),
  ) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }, data: any) =>
        catalogReply(pattern.cmd, data),
      ),
    };
    return {
      controller: new AdminWholesalerCabinetController(
        catalog as never,
        identity as never,
        links(),
      ),
      catalog,
      identity,
    };
  };

  it('REQUEST_DOCUMENTS: admin ID katalogga, audit `wholesaler.document-request`; tasdiq — `wholesaler.review`; javobda ism, ID yo‘q', async () => {
    const { controller, catalog, identity } = make((_cmd, data) =>
      of(
        record('15', {
          status: ShopStatus.PENDING,
          documentRequest:
            data.decision === 'REQUEST_DOCUMENTS'
              ? { note: data.note, at: '2026-12-07T06:30:00.000Z' }
              : null,
          statusChangedById: data.decision === 'APPROVE' ? data.actorId : null,
        }),
      ),
    );
    const requested = await controller.review(
      '15',
      { decision: 'REQUEST_DOCUMENTS', note: 'Guvohnoma 2-bet' },
      admin,
      '10.0.0.1',
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: 'catalog.wholesaler.admin-review' },
      {
        decision: 'REQUEST_DOCUMENTS',
        note: 'Guvohnoma 2-bet',
        wholesalerId: '15',
        actorId: '901',
      },
    );
    expect(requested).toMatchObject({
      documentRequest: { note: 'Guvohnoma 2-bet' },
      statusChangedBy: null,
    });
    expect(requested).not.toHaveProperty('statusChangedById');
    const approved = await controller.review(
      '15',
      { decision: 'APPROVE' },
      admin,
      '',
    );
    expect(approved).toMatchObject({ statusChangedBy: 'Xodim 901' });
    expect(
      callsOf(identity, 'identity.audit.log').map(([, data]) => [
        data.action,
        data.meta,
      ]),
    ).toEqual([
      [
        'wholesaler.document-request',
        { note: 'Guvohnoma 2-bet', ip: '10.0.0.1' },
      ],
      ['wholesaler.review', { decision: 'APPROVE', note: null, ip: '' }],
    ]);
  });

  it('PENDING emas — katalog 409 o‘tadi, audit yozilmaydi', async () => {
    const { controller, identity } = make(() =>
      throwError(() => ({
        statusCode: 409,
        message: 'ACTIVE holatidagi yozuvni ko‘rib bo‘lmaydi',
        errorCode: 'CONFLICT',
      })),
    );
    await expect(
      controller.review(
        '15',
        { decision: 'REQUEST_DOCUMENTS', note: 'x' },
        admin,
        '',
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(identity.send).not.toHaveBeenCalled();
  });

  const doc = (wholesalerId: string) => ({
    id: '7',
    wholesalerId,
    kind: 'KYC',
    objectKey: `private/wholesaler/${wholesalerId}/a.pdf`,
    fileName: 'a.pdf',
    reviewedAt: null,
  });

  it('hujjat havolasi: admin birinchi ochishi katalogga «ko‘rildi» (kim — JWT dan); belgilash xatosi havolani to‘smaydi', async () => {
    const reviewed = jest.fn(() => of({ ...doc('15'), reviewedAt: 'x' }));
    const { controller, catalog } = make((cmd, data) =>
      cmd === 'catalog.wholesaler.document.reviewed'
        ? reviewed()
        : of(doc(data.id === '7' ? '15' : '16')),
    );
    const link = await controller.documentLink('15', '7', admin, '10.0.0.1');
    expect(link.url).toMatch(/^\/api\/v1\/signed-files\//);
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: 'catalog.wholesaler.document.reviewed' },
      { wholesalerId: '15', documentId: '7', reviewerId: '901' },
    );
    reviewed.mockReturnValueOnce(
      throwError(() => new Error('catalog o‘chiq')) as never,
    );
    await expect(
      controller.documentLink('15', '7', admin, ''),
    ).resolves.toHaveProperty('url');
  });

  it('boshqa optovik hujjati — 403, «ko‘rildi» yozilmaydi; admin/superadmin bo‘lmagan rol — belgilanmaydi', async () => {
    const { controller, catalog } = make(() => of(doc('16')));
    await expect(
      controller.documentLink('15', '7', admin, ''),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(callsOf(catalog, 'catalog.wholesaler.document.reviewed')).toEqual(
      [],
    );
    const other = make(() => of(doc('15')));
    await other.controller.documentLink(
      '15',
      '7',
      { sub: '777', role: Role.FINANCE } as never,
      '',
    );
    expect(
      callsOf(other.catalog, 'catalog.wholesaler.document.reviewed'),
    ).toEqual([]);
  });
});

describe('BE-25 (FE-23 §1): ro‘yxatdan o‘tishda rahbar F.I.Sh. katalogga yetadi', () => {
  it('POST /auth/register/wholesaler — `directorName` SELF_REGISTER ga o‘tadi, identity ga emas', async () => {
    const identity = {
      send: jest.fn(() =>
        of({
          accessToken: 'access-1',
          refreshToken: 'refresh-1',
          user: { id: 501, phone: '+998901119301' },
        }),
      ),
    };
    const catalog = { send: jest.fn(() => of(record('77'))) };
    const controller = new AuthController(
      identity as never,
      new JwtService({ secret: 'test-secret' }),
      undefined,
      catalog as never,
    );
    const result = await controller.registerWholesaler(
      {
        registrationToken: 'token',
        contractVersion: '2026-11',
        consentVersion: '2026-11',
        name: 'Optovik 77',
        directorName: 'Karimov Akmal Botirovich',
        legalType: 'LLC',
        tin: '305999001',
      } as never,
      '127.0.0.1',
      { secure: true, headers: {} } as never,
      { cookie: jest.fn(), clearCookie: jest.fn() } as never,
    );

    expect(result).toMatchObject({ profileCompleted: true });
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'auth.register.wholesaler' },
      {
        dto: {
          registrationToken: 'token',
          contractVersion: '2026-11',
          consentVersion: '2026-11',
          name: 'Optovik 77',
        },
        ip: '127.0.0.1',
      },
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: 'catalog.wholesaler.self-register' },
      expect.objectContaining({
        directorName: 'Karimov Akmal Botirovich',
        ownerUserId: '501',
        phone: '+998901119301',
      }),
    );
  });
});
