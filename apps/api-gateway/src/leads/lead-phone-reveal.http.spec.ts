import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { AddressInfo } from 'net';
import { of } from 'rxjs';
import { AllExceptionsFilter, RmqClient, Role, RolesGuard } from '@app/common';
import { ExportLinkService } from '../exports/export-link.service';
import { AdminLeadsController } from './admin-leads.controller';
import { OperatorLeadsController } from './operator-leads.controller';

/**
 * BE-139 haqiqiy HTTP orqali: kim so‘ragani (ID, rol) faqat tokendan, IP so‘rovdan; karta keshlanmaydi. Raqam qoidasi va
 * audit Postgres bilan `lead-service/.../phone-reveal.integration.spec.ts` da.
 */
describe('BE-139: lid kartasi — HTTP (phoneViewer tokendan, no-store)', () => {
  const send = jest.fn((_pattern: { cmd: string }, _data: object) =>
    of({ id: '7001', orderId: null, phone: '+998901234567' }),
  );
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [OperatorLeadsController, AdminLeadsController],
      providers: [
        { provide: RmqClient.LEAD, useValue: { send } },
        { provide: RmqClient.CHECKOUT, useValue: { send } },
        { provide: RmqClient.IDENTITY, useValue: { send } },
        { provide: ExportLinkService, useValue: {} },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // JwtAuthGuard o‘rnida: foydalanuvchi va rol sarlavhadan (test uchun)
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: req.headers['x-test-user'],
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
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(() => app?.close());
  beforeEach(() => send.mockClear());

  const call = (
    method: string,
    path: string,
    user: string,
    role: Role,
    body?: object,
  ) =>
    fetch(`${base}/${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        connection: 'close',
        'x-test-user': user,
        'x-test-role': role,
      },
      body: body && JSON.stringify(body),
    });

  it.each([
    ['POST', 'operator/leads/next', 'lead.queue.next', undefined],
    ['GET', 'operator/leads/7001', 'lead.card.get', undefined],
    [
      'PATCH',
      'operator/leads/7001/address',
      'lead.queue.update-address',
      {
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: 'CENTER',
      },
    ],
    [
      'POST',
      'operator/leads/7001/items',
      'lead.upsell.add',
      { productId: '512', quantity: 1 },
    ],
    ['DELETE', 'operator/leads/7001/items/5', 'lead.upsell.remove', undefined],
  ])('%s /%s — operator tokendan', async (method, path, cmd, body) => {
    const res = await call(method, path, '41', Role.OPERATOR_LEAD, body);
    expect([res.status, await res.json()]).toEqual([
      200,
      expect.objectContaining({ phone: '+998901234567' }),
    ]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      { cmd },
      expect.objectContaining({
        operatorId: '41',
        phoneViewer: {
          userId: '41',
          role: Role.OPERATOR_LEAD,
          ip: '127.0.0.1',
        },
      }),
    );
  });

  it('admin kartasi: nazoratchi va admin o‘z roli bilan; ikkala GET ham keshlanmaydi', async () => {
    for (const role of [Role.SUPERVISOR, Role.ADMIN]) {
      const res = await call(
        'GET',
        'admin/leads/7001?role=SUPERVISOR&userId=9',
        '7',
        role,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(send).toHaveBeenLastCalledWith(
        { cmd: 'lead.admin.card' },
        {
          leadId: '7001',
          viewer: { admin: role === Role.ADMIN },
          phoneViewer: { userId: '7', role, ip: '127.0.0.1' },
        },
      );
    }
    const own = await call(
      'GET',
      'operator/leads/7001',
      '41',
      Role.OPERATOR_LEAD,
    );
    expect(own.headers.get('cache-control')).toBe('private, no-store');
  });

  it('tanada boshqa odam nomidan `phoneViewer` — 400, lead-service so‘ralmaydi', async () => {
    const res = await call(
      'POST',
      'operator/leads/7001/items',
      '41',
      Role.OPERATOR_LEAD,
      {
        productId: '512',
        quantity: 1,
        phoneViewer: { userId: '9', role: Role.SUPERVISOR, ip: null },
      },
    );
    expect(res.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it('operator admin kartasini, sotuvchi operator kartasini ochmaydi — 403, lead-service so‘ralmaydi', async () => {
    const admin = await call(
      'GET',
      'admin/leads/7001',
      '41',
      Role.OPERATOR_LEAD,
    );
    const seller = await call(
      'GET',
      'operator/leads/7001',
      '77',
      Role.AFFILIATE,
    );
    expect([admin.status, seller.status]).toEqual([403, 403]);
    expect(send).not.toHaveBeenCalled();
  });
});
