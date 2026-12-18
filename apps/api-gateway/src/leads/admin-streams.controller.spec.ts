import { HttpException, Logger, ValidationPipe } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { of, throwError } from 'rxjs';
import {
  ADMIN_STREAM_RPC,
  AdminStreamResumeBodyDto,
  AdminStreamStopBodyDto,
  AllExceptionsFilter,
  Role,
  ROLES_KEY,
} from '@app/common';
import { AdminStreamsController } from './admin-streams.controller';
import { LandingRevalidateService } from './landing-revalidate.service';

const SECRET = 'r'.repeat(32);
const stream = (status: 'ACTIVE' | 'STOPPED') => ({
  id: '3301',
  code: 'k7Qm2x',
  link: 'https://landing.example.uz/k7Qm2x',
  affiliateId: '42',
  affiliateName: 'Bobur Yusupov',
  productId: '501',
  productName: 'Quloqchin',
  template: 'CLASSIC',
  salePrice: 262000,
  status,
  stop: null,
  clicks: 10,
  leads: 2,
  createdAt: '2026-11-18T09:12:00.000Z',
});

function setup(
  lead: (cmd: string, data: unknown) => unknown,
  options: { audit?: 'down'; revalidate?: boolean } = {},
) {
  const leadClient = {
    send: jest.fn((pattern: { cmd: string }, data: unknown) => {
      try {
        return of(lead(pattern.cmd, data));
      } catch (error) {
        return throwError(() => error);
      }
    }),
  };
  const identity = {
    send: jest.fn(() =>
      options.audit === 'down'
        ? throwError(() => ({ status: 503, message: 'identity o‘chiq' }))
        : of({ id: '1' }),
    ),
  };
  const landing = new LandingRevalidateService({
    get: (key: string) =>
      options.revalidate === false
        ? undefined
        : (
            {
              LANDING_REVALIDATE_URL: 'https://landing.example.uz/revalidate',
              LANDING_REVALIDATE_SECRET: SECRET,
            } as Record<string, string>
          )[key],
  } as never);
  const controller = new AdminStreamsController(
    leadClient as never,
    identity as never,
    landing,
  );
  return { controller, leadClient, identity };
}

const changed =
  (before: 'ACTIVE' | 'STOPPED', after: 'ACTIVE' | 'STOPPED') => () => ({
    stream: stream(after),
    before: { status: before, stop: null },
  });

describe('BE-55: admin sahifalar — to‘xtatish va qayta ochish', () => {
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => {
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(new Response(null, { status: 200 })),
      );
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('TC4: faqat ADMIN va SUPERADMIN (nazoratchi emas); stop/resume — 200', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminStreamsController)).toEqual([
      Role.ADMIN,
      Role.SUPERADMIN,
    ]);
    for (const method of ['stop', 'resume'] as const)
      expect(
        Reflect.getMetadata(
          HTTP_CODE_METADATA,
          AdminStreamsController.prototype[method],
        ),
      ).toBe(200);
  });

  it('ro‘yxat — lead LIST ga filtr', async () => {
    const lead = jest.fn((_cmd: string, _data: unknown) => ({
      items: [],
      total: 0,
    }));
    const { controller } = setup((cmd, data) => lead(cmd, data));
    await controller.list({ affiliateId: '42', status: 'STOPPED' } as never);
    expect(lead).toHaveBeenCalledWith(ADMIN_STREAM_RPC.LIST, {
      query: { affiliateId: '42', status: 'STOPPED' },
    });
  });

  it('to‘xtatish: lead STOP, javob — sahifa; keyin audit (sabab, kod, oldin/keyin, IP) va landing so‘rovi', async () => {
    const { controller, leadClient, identity } = setup(
      changed('ACTIVE', 'STOPPED'),
    );
    const result = await controller.stop(
      '7',
      '3301',
      { reason: 'Aldovli reklama' },
      '1.2.3.4',
    );
    expect(result).toEqual(stream('STOPPED'));
    expect(leadClient.send).toHaveBeenCalledWith(
      { cmd: ADMIN_STREAM_RPC.STOP },
      { actorId: '7', streamId: '3301', reason: 'Aldovli reklama' },
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '7',
        action: 'stream.stop',
        entityType: 'Stream',
        entityId: '3301',
        meta: {
          reason: 'Aldovli reklama',
          code: 'k7Qm2x',
          affiliateId: '42',
          targetName: 'Bobur Yusupov',
          before: { status: 'ACTIVE' },
          after: { status: 'STOPPED' },
          ip: '1.2.3.4',
        },
      },
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // tartib: lead → audit → landing
    expect(identity.send.mock.invocationCallOrder[0]).toBeLessThan(
      fetchSpy.mock.invocationCallOrder[0],
    );
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://landing.example.uz/revalidate');
    expect(init.headers).toMatchObject({ 'x-revalidate-secret': SECRET });
    expect(JSON.parse(String(init.body))).toEqual({ codes: ['k7Qm2x'] });
  });

  it('qayta ochish: overrideFraud lead ga va auditga; landing so‘rovi', async () => {
    const { controller, leadClient, identity } = setup(
      changed('STOPPED', 'ACTIVE'),
    );
    await controller.resume(
      '7',
      '3301',
      { reason: 'Tekshirildi', overrideFraud: true },
      '1.2.3.4',
    );
    expect(leadClient.send).toHaveBeenCalledWith(
      { cmd: ADMIN_STREAM_RPC.RESUME },
      {
        actorId: '7',
        streamId: '3301',
        reason: 'Tekshirildi',
        overrideFraud: true,
      },
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: 'stream.resume',
        meta: expect.objectContaining({
          reason: 'Tekshirildi',
          before: { status: 'STOPPED' },
          after: { status: 'ACTIVE' },
          overrideFraud: true,
        }),
      }),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1].body))).toEqual({
      codes: ['k7Qm2x'],
    });
  });

  it.each([
    [409, 'STREAM_ALREADY_STOPPED'],
    [404, 'NOT_FOUND'],
  ])(
    'lead %s bersa — xato o‘tadi, audit ham landing so‘rovi ham yo‘q',
    async (status, errorCode) => {
      const { controller, identity } = setup(() => {
        throw { status, message: 'rad', errorCode };
      });
      const error = await controller
        .stop('7', '3301', { reason: 'x' }, '')
        .catch((e: unknown) => e);
      expect((error as HttpException).getStatus()).toBe(status);
      const resumeError = await controller
        .resume('7', '3301', { reason: 'x' }, '')
        .catch((e: unknown) => e);
      expect((resumeError as HttpException).getStatus()).toBe(status);
      expect(identity.send).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('audit yozilmasa yoki landing 500/vaqt tugasa — javob baribir sahifa (200), faqat log', async () => {
    const { controller } = setup(changed('ACTIVE', 'STOPPED'), {
      audit: 'down',
    });
    fetchSpy.mockResolvedValueOnce(new Response('x', { status: 500 }));
    await expect(
      controller.stop('7', '3301', { reason: 'x' }, ''),
    ).resolves.toEqual(stream('STOPPED'));
    fetchSpy.mockRejectedValueOnce(
      new DOMException('The operation timed out.', 'TimeoutError'),
    );
    await expect(
      controller.stop('7', '3301', { reason: 'x' }, ''),
    ).resolves.toEqual(stream('STOPPED'));
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('Audit yozilmadi (stream.stop, sahifa 3301)'),
    );
    expect(
      (Logger.prototype.warn as jest.Mock).mock.calls.map(([m]) => m),
    ).toEqual([
      'landing revalidate failed host=landing.example.uz status=500',
      'landing revalidate failed host=landing.example.uz status=TimeoutError',
    ]);
  });

  it('landing sozlanmagan — so‘rov yo‘q, amal ishlaydi', async () => {
    const { controller } = setup(changed('ACTIVE', 'STOPPED'), {
      revalidate: false,
    });
    await controller.stop('7', '3301', { reason: 'x' }, '');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('TC2: sabab yo‘q yoki bo‘sh — 400, maydon reason (main.ts dagi ValidationPipe bilan); sabab qirqiladi', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const check = (metatype: unknown, value: unknown) =>
      pipe
        .transform(value, { type: 'body', metatype: metatype as never })
        .catch((e: unknown) => e);
    const body = (error: unknown) => {
      const json = jest.fn();
      new AllExceptionsFilter().catch(error, {
        switchToHttp: () => ({
          getResponse: () => ({ status: () => ({ json }) }),
          getRequest: () => ({ method: 'POST', url: '/admin/streams/1/stop' }),
        }),
      } as never);
      return json.mock.calls[0][0] as {
        statusCode: number;
        details?: Array<{ field: string; error: string }>;
      };
    };
    for (const metatype of [AdminStreamStopBodyDto, AdminStreamResumeBodyDto])
      for (const value of [{}, { reason: '   ' }, { reason: '' }, undefined]) {
        const res = body(await check(metatype, value));
        expect(res.statusCode).toBe(400);
        expect([...new Set(res.details?.map((d) => d.field))]).toEqual([
          'reason',
        ]);
        expect(res.details).toContainEqual({
          field: 'reason',
          error: 'reason sabab majburiy',
        });
      }
    const long = body(
      await check(AdminStreamStopBodyDto, { reason: 'x'.repeat(501) }),
    );
    expect(long.details).toEqual([
      { field: 'reason', error: 'reason 500 belgidan oshmasin' },
    ]);
    expect(
      await check(AdminStreamResumeBodyDto, {
        reason: '  Tekshirildi ',
        overrideFraud: true,
      }),
    ).toEqual({ reason: 'Tekshirildi', overrideFraud: true });
    expect(
      body(
        await check(AdminStreamResumeBodyDto, {
          reason: 'x',
          overrideFraud: 'ha',
        }),
      ).details?.map((d) => d.field),
    ).toEqual(['overrideFraud']);
    // NUL belgisi PostgreSQL ga yozilmaydi — 500 emas, 400
    expect(
      body(await check(AdminStreamStopBodyDto, { reason: 'a\u0000b' })).details,
    ).toEqual([{ field: 'reason', error: 'reason da NUL belgisi bo‘lmasin' }]);
  });

  it('qayta ochishda lead 503 (identity javob bermadi) — tushunarli 503 matni, audit va landing yo‘q', async () => {
    const { controller, identity } = setup(() => {
      throw { status: 503, message: 'Identity javob bermadi' };
    });
    const error = (await controller
      .resume('7', '3301', { reason: 'x' }, '')
      .catch((e: unknown) => e)) as HttpException;
    expect(error.getStatus()).toBe(503);
    expect(error.message).toBe(
      'Sotuvchi holatini tekshirib bo‘lmadi — sahifa o‘zgarmadi, birozdan so‘ng qayta urinib ko‘ring',
    );
    expect(identity.send).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
