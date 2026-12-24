import {
  BadRequestException,
  ConflictException,
  INestApplication,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { from } from 'rxjs';
import {
  ACADEMY_RPC,
  AllExceptionsFilter,
  RmqClient,
  Role,
  RolesGuard,
  RpcHttpExceptionFilter,
} from '@app/common';
import { AdminAcademyController } from './admin-academy.controller';
import { AffiliateAcademyController } from './affiliate-academy.controller';

const UPLOAD_KEY = 'academy-uploads/3/7b0c3e1a-0000-4000-8000-000000000001.mp4';
const FINAL_KEY = 'academy/3/7b0c3e1a-0000-4000-8000-000000000001.mp4';

/**
 * BE-85 haqiqiy HTTP orqali (global ValidationPipe, xato filtri, RolesGuard — main.ts dagi kabi): TC3 — sotuvchi
 * admin yo‘liga 403, admin sotuvchi yo‘liga 403; video tekshiruvi va dars yozilmasa video o‘chiriladi; test
 * javoblari identity ga yetkaziladi. Servis mantig‘i (ball, belgi) — `academy.integration.spec.ts` (PostgreSQL).
 */
describe('BE-85: akademiya — HTTP (rollar, video, test)', () => {
  const identitySend = jest.fn();
  const fileSend = jest.fn();
  let app: INestApplication;
  let port: number;
  let warn: jest.SpyInstance;

  /** identity/file-service controlleri kabi: servis xatosi RPC filtri orqali. */
  const rpc = (work: () => unknown) => from(Promise.resolve().then(work));
  const rpcError = (error: Error) =>
    new RpcHttpExceptionFilter().catch(error as never, undefined as never);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminAcademyController, AffiliateAcademyController],
      providers: [
        { provide: RmqClient.IDENTITY, useValue: { send: identitySend } },
        { provide: RmqClient.FILE, useValue: { send: fileSend } },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: String(req.headers['x-test-user'] ?? '1'),
        role: req.headers['x-test-role'] ?? Role.ADMIN,
      };
      next();
    });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer() as { address(): AddressInfo }).address().port;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    identitySend.mockReset();
    fileSend.mockReset();
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  const call = (
    method: string,
    path: string,
    body?: object,
    role: Role = Role.ADMIN,
    user = '1',
  ): Promise<{ status: number; body: any }> =>
    new Promise((resolve, reject) => {
      const raw = body === undefined ? undefined : JSON.stringify(body);
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: `/api/v1/${path}`,
          method,
          agent: false,
          headers: {
            'content-type': 'application/json',
            'x-test-user': user,
            'x-test-role': role,
          },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode!,
              body: data ? JSON.parse(data) : null,
            }),
          );
        },
      );
      req.on('error', reject);
      if (raw) req.write(raw);
      req.end();
    });

  it('TC3: AFFILIATE kurs yaratishga — 403, identity chaqirilmaydi', async () => {
    const res = await call(
      'POST',
      'admin/academy/courses',
      { title: 'Kurs' },
      Role.AFFILIATE,
    );
    expect(res.status).toBe(403);
    for (const [method, path] of [
      ['PUT', 'admin/academy/courses/3/status'],
      ['POST', 'admin/academy/courses/3/questions'],
      ['GET', 'admin/academy/courses/3'],
    ])
      expect([
        path,
        (
          await call(
            method,
            path,
            method === 'GET' ? undefined : {},
            Role.AFFILIATE,
          )
        ).status,
      ]).toEqual([path, 403]);
    expect(identitySend).not.toHaveBeenCalled();
  });

  it('admin sotuvchi yo‘liga (test topshirish) — 403; boshqa rollar admin yo‘liga — 403', async () => {
    expect(
      (
        await call('POST', 'affiliate/academy/courses/3/attempts', {
          answers: [],
        })
      ).status,
    ).toBe(403);
    for (const role of [Role.OPERATOR_LEAD, Role.WHOLESALER, Role.FINANCE])
      expect(
        (await call('POST', 'admin/academy/courses', { title: 'X' }, role))
          .status,
      ).toBe(403);
  });

  it('admin kurs yaratadi — identity ga actor va ip bilan', async () => {
    identitySend.mockImplementation(() => rpc(() => ({ id: '3' })));
    const res = await call('POST', 'admin/academy/courses', {
      title: ' Birinchi savdo ',
    });
    expect(res.status).toBe(201);
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: ACADEMY_RPC.COURSE_CREATE },
      expect.objectContaining({
        actorId: '1',
        dto: { title: 'Birinchi savdo' },
      }),
    );
  });

  it('savol: 1 variant yoki noma’lum maydon — 400', async () => {
    expect(
      (
        await call('POST', 'admin/academy/courses/3/questions', {
          text: 'S',
          options: ['faqat bitta'],
          correctIndex: 0,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', 'admin/academy/courses/3/questions', {
          text: 'S',
          options: ['a', 'b'],
          correctIndex: 0,
          extra: true,
        })
      ).status,
    ).toBe(400);
    expect(identitySend).not.toHaveBeenCalled();
  });

  it('dars: video tekshiriladi, dars yozilmasa (409) video o‘chiriladi', async () => {
    fileSend.mockImplementation(({ cmd }: { cmd: string }) =>
      cmd === ACADEMY_RPC.VIDEO_VERIFY
        ? rpc(() => ({
            objectKey: FINAL_KEY,
            url: `http://m/b/${FINAL_KEY}`,
            mimeType: 'video/mp4',
            size: 10,
          }))
        : rpc(() => ({ removed: true })),
    );
    // RpcHttpExceptionFilter xato Observable qaytaradi (identity controlleri kabi)
    identitySend.mockImplementation(
      () => rpcError(new ConflictException('Darslar chegarasi')) as never,
    );
    const res = await call('POST', 'admin/academy/courses/3/lessons', {
      title: '1-dars',
      objectKey: UPLOAD_KEY,
    });
    expect(res.status).toBe(409);
    expect(fileSend).toHaveBeenCalledWith(
      { cmd: ACADEMY_RPC.VIDEO_VERIFY },
      { courseId: '3', objectKey: UPLOAD_KEY },
    );
    expect(fileSend).toHaveBeenCalledWith(
      { cmd: ACADEMY_RPC.VIDEO_REMOVE },
      { objectKey: FINAL_KEY },
    );
  });

  it('dars: kreativ kaliti (boshqa papka) — 400, file-service chaqirilmaydi', async () => {
    const res = await call('POST', 'admin/academy/courses/3/lessons', {
      title: '1-dars',
      objectKey: 'creative-uploads/3/7b0c3e1a-0000-4000-8000-000000000001.mp4',
    });
    expect(res.status).toBe(400);
    expect(fileSend).not.toHaveBeenCalled();
  });

  it('yuklash: kurs tekshiruvi xato bersa — imzo berilmaydi', async () => {
    identitySend.mockImplementation(
      () => rpcError(new BadRequestException('Kurs ID si noto‘g‘ri')) as never,
    );
    const res = await call('POST', 'admin/academy/courses/3/lessons/upload', {
      contentType: 'video/mp4',
      size: 1000,
    });
    expect(res.status).toBe(400);
    expect(fileSend).not.toHaveBeenCalled();
  });

  it('sotuvchi testni topshiradi — javoblar o‘z ID si bilan identity ga', async () => {
    identitySend.mockImplementation(() =>
      rpc(() => ({ passed: true, scorePercent: 100 })),
    );
    const answers = [{ questionId: '12', optionIndex: 1 }];
    const res = await call(
      'POST',
      'affiliate/academy/courses/3/attempts',
      { answers },
      Role.AFFILIATE,
      '501',
    );
    expect(res.status).toBe(200);
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: ACADEMY_RPC.SUBMIT_TEST },
      { userId: '501', courseId: '3', answers },
    );
    expect(
      (
        await call(
          'POST',
          'affiliate/academy/courses/3/attempts',
          { answers: [{ questionId: 'abc', optionIndex: 0 }] },
          Role.AFFILIATE,
        )
      ).status,
    ).toBe(400);
  });
});
