import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { of } from 'rxjs';
import {
  AllExceptionsFilter,
  PII_RETENTION_RPC,
  RmqClient,
  Role,
  RolesGuard,
} from '@app/common';
import { AdminPiiRetentionController } from './admin-pii-retention.controller';

const OFF = {
  enabled: false,
  leadRetentionDays: null,
  orderRetentionDays: null,
  comment: null,
  updatedBy: null,
  updatedAt: null,
};
const ON = {
  enabled: true,
  leadRetentionDays: 365,
  orderRetentionDays: 1095,
  comment: 'EQ-35: yurist xulosasi',
};

/** BE-127: sozlama HTTP orqali — faqat superadmin o‘zgartiradi, tekshiruv va audit (global quvur main.ts dagi kabi). */
describe('BE-127: saqlash muddati sozlamasi — HTTP', () => {
  let app: INestApplication;
  let port: number;
  const leadSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, unknown>) =>
      of(
        cmd === PII_RETENTION_RPC.SET
          ? { before: OFF, after: { ...data } }
          : OFF,
      ),
  );
  const identitySend = jest.fn((..._args: unknown[]) => of({ id: '1' }));

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminPiiRetentionController],
      providers: [
        { provide: RmqClient.IDENTITY, useValue: { send: identitySend } },
        { provide: RmqClient.LEAD, useValue: { send: leadSend } },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: '1',
        role: req.headers['x-test-role'],
      };
      next();
    });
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
  afterAll(() => app?.close());
  beforeEach(() => {
    leadSend.mockClear();
    identitySend.mockClear();
  });

  const call = (method: string, role: Role, body?: object) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: '/admin/settings/pii-retention',
          method,
          agent: false,
          headers: { 'content-type': 'application/json', 'x-test-role': role },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => (data += String(chunk)));
          res.on('end', () =>
            resolve({ status: res.statusCode!, body: JSON.parse(data) }),
          );
        },
      );
      req.on('error', reject);
      req.end(body && JSON.stringify(body));
    });

  it('sukut: o‘chiq, muddatlar bo‘sh; admin ko‘radi, operator — 403', async () => {
    await expect(call('GET', Role.ADMIN)).resolves.toEqual({
      status: 200,
      body: OFF,
    });
    expect((await call('GET', Role.OPERATOR_LEAD)).status).toBe(403);
  });

  it('faqat superadmin o‘zgartiradi; audit: kim, eski, yangi, asos', async () => {
    expect((await call('PUT', Role.ADMIN, ON)).status).toBe(403);
    expect(leadSend).not.toHaveBeenCalled();
    expect((await call('PUT', Role.SUPERADMIN, ON)).status).toBe(200);
    expect(leadSend).toHaveBeenCalledWith(
      { cmd: PII_RETENTION_RPC.SET },
      { ...ON, actorId: '1' },
    );
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        actorId: '1',
        action: 'pii.retention.update',
        meta: expect.objectContaining({
          before: {
            enabled: false,
            leadRetentionDays: null,
            orderRetentionDays: null,
          },
          after: {
            enabled: true,
            leadRetentionDays: 365,
            orderRetentionDays: 1095,
          },
          comment: ON.comment,
        }),
      }),
    );
  });

  it.each([
    ['muddat 89 kun', { ...ON, leadRetentionDays: 89 }],
    ['muddat 3651 kun', { ...ON, orderRetentionDays: 3651 }],
    ['muddat matn', { ...ON, leadRetentionDays: '365' }],
    ['muddat yuborilmagan', { ...ON, orderRetentionDays: undefined }],
    ['enabled matn', { ...ON, enabled: 'true' }],
    ['asos yo‘q', { ...ON, comment: '  ' }],
  ])('%s — 400, sozlama o‘zgarmaydi', async (_name, body) => {
    expect((await call('PUT', Role.SUPERADMIN, body)).status).toBe(400);
    expect(leadSend).not.toHaveBeenCalled();
  });

  it('o‘chirish: muddatlar null bilan ham bo‘ladi', async () => {
    const res = await call('PUT', Role.SUPERADMIN, {
      ...ON,
      enabled: false,
      leadRetentionDays: null,
      orderRetentionDays: null,
    });
    expect(res.status).toBe(200);
  });
});
