import {
  BadRequestException,
  HttpException,
  RequestMethod,
  ValidationPipe,
} from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { Observable, of, throwError } from 'rxjs';
import {
  BASE_PRICE_RPC,
  BasePriceApproveDto,
  BasePriceChangeDto,
  BasePriceRejectDto,
  Role,
  ROLES_KEY,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { WholesalerPriceChangeController } from '../wholesaler-cabinet/wholesaler-price-change.controller';
import { AdminBasePricesController } from './admin-base-prices.controller';

/**
 * BE-100 (OPT-6): optovik `POST/GET /wholesaler/products/:id/price-change` va admin
 * `admin/moderation/base-prices/*` — gateway qatlami: optovik ID si JWT dan (so‘rovdan emas), catalog xatosi
 * o‘zgarmay qaytadi (403/404/409), tana tekshiruvi (`main.ts` dagi ValidationPipe sozlamasi), rollar va audit.
 * catalog va identity — soxta ClientProxy.
 */
const wholesaler = { sub: '7001', role: Role.WHOLESALER } as never;
const admin = { sub: '5', role: Role.ADMIN } as never;

const REQUEST = {
  id: '12',
  productId: '42',
  status: 'PENDING',
  currentBasePrice: 140_000,
  newBasePrice: 150_000,
  reason: 'Narx oshdi',
  requestedAt: '2026-12-25T09:00:00.000Z',
  decidedAt: null,
  decisionNote: null,
};

type Handler = (data: any) => Observable<unknown>;

function make(handlers: Record<string, Handler> = {}) {
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: any) =>
      handlers[pattern.cmd]
        ? handlers[pattern.cmd](data)
        : throwError(() => new Error(`kutilmagan ${pattern.cmd}`)),
    ),
  };
  const identity = { send: jest.fn(() => of(true)) };
  return {
    catalog,
    identity,
    wholesalerCtl: new WholesalerPriceChangeController(catalog as never),
    adminCtl: new AdminBasePricesController(
      catalog as never,
      identity as never,
    ),
  };
}

/** RpcHttpExceptionFilter shakli. */
const rpcError = (statusCode: number, message: string) =>
  throwError(() => ({ statusCode, message }));
const statusOf = (error: unknown) =>
  error instanceof HttpException ? error.getStatus() : undefined;

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});
const body = (metatype: unknown, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype: metatype as never });
const fieldsOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BadRequestException);
  return (error as HttpException).getResponse();
};

describe('BE-100 optovik: bazaviy narx so‘rovi (gateway)', () => {
  it('yo‘llar: POST va GET /wholesaler/products/:id/price-change, faqat WHOLESALER', () => {
    const proto = WholesalerPriceChangeController.prototype;
    expect(
      Reflect.getMetadata(PATH_METADATA, WholesalerPriceChangeController),
    ).toBe('wholesaler/products');
    expect(
      Reflect.getMetadata(ROLES_KEY, WholesalerPriceChangeController),
    ).toEqual([Role.WHOLESALER]);
    expect(Reflect.getMetadata(PATH_METADATA, proto.request)).toBe(
      ':id/price-change',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.request)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.latest)).toBe(
      RequestMethod.GET,
    );
  });

  it('so‘rov: optovik — JWT dan, mahsulot — yo‘ldan; tana catalog ga o‘zgarmay', async () => {
    const { wholesalerCtl, catalog } = make({
      [BASE_PRICE_RPC.REQUEST]: () => of({ request: REQUEST, pricing: {} }),
    });
    const dto = { newBasePrice: 150_000, reason: 'Narx oshdi' };
    await expect(wholesalerCtl.request('42', dto, wholesaler)).resolves.toEqual(
      { request: REQUEST, pricing: {} },
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: BASE_PRICE_RPC.REQUEST },
      { ownerUserId: '7001', productId: '42', dto },
    );
  });

  it('TC4: boshqa optovik mahsuloti — catalog 403 o‘zgarmay; takroriy ochiq so‘rov — 409; noto‘g‘ri ID — 400', async () => {
    const { wholesalerCtl } = make({
      [BASE_PRICE_RPC.REQUEST]: (data) =>
        data.productId === '43'
          ? rpcError(403, 'Boshqa optovikning mahsuloti')
          : rpcError(409, 'Ochiq so‘rov bor'),
      [BASE_PRICE_RPC.LATEST]: () =>
        rpcError(403, 'Boshqa optovikning mahsuloti'),
    });
    const dto = { newBasePrice: 150_000, reason: 'Narx oshdi' };
    const foreign = await wholesalerCtl
      .request('43', dto, wholesaler)
      .catch((e: unknown) => e);
    expect(statusOf(foreign)).toBe(403);
    expect(
      statusOf(
        await wholesalerCtl
          .request('42', dto, wholesaler)
          .catch((e: unknown) => e),
      ),
    ).toBe(409);
    expect(
      statusOf(
        await wholesalerCtl.latest('43', wholesaler).catch((e: unknown) => e),
      ),
    ).toBe(403);
    expect(() => new ParseLeadIdPipe().transform('abc')).toThrow(
      BadRequestException,
    );
  });

  it('tana: yangi narx musbat butun; sabab 3–1000 belgi (oldindan ko‘rishda shart emas); ortiqcha maydon — 400', async () => {
    await expect(
      body(BasePriceChangeDto, {
        newBasePrice: '150000',
        reason: '  Narx oshdi ',
      }),
    ).resolves.toEqual({ newBasePrice: 150_000, reason: 'Narx oshdi' });
    await expect(
      body(BasePriceChangeDto, { newBasePrice: 150_000, preview: true }),
    ).resolves.toEqual({ newBasePrice: 150_000, preview: true });
    for (const value of [
      { reason: 'Narx oshdi' },
      { newBasePrice: 0, reason: 'Narx oshdi' },
      { newBasePrice: 150_000.5, reason: 'Narx oshdi' },
      { newBasePrice: 150_000 },
      { newBasePrice: 150_000, reason: ' ab ' },
      { newBasePrice: 150_000, reason: 'x'.repeat(1001) },
      { newBasePrice: 150_000, reason: 'Narx oshdi', shopId: '15' },
    ])
      await fieldsOf(body(BasePriceChangeDto, value));
  });
});

describe('BE-100 admin: «Moderatsiya → Bazaviy narx» (gateway)', () => {
  it('yo‘llar va rollar: navbat, tasdiq, rad — ADMIN va SUPERADMIN; qaror 200', () => {
    const proto = AdminBasePricesController.prototype;
    expect(Reflect.getMetadata(PATH_METADATA, AdminBasePricesController)).toBe(
      'admin/moderation/base-prices',
    );
    for (const handler of [proto.queue, proto.approve, proto.reject])
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
        Role.ADMIN,
        Role.SUPERADMIN,
      ]);
    expect(Reflect.getMetadata(PATH_METADATA, proto.approve)).toBe(
      ':requestId/approve',
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.reject)).toBe(
      ':requestId/reject',
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.approve)).toBe(200);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.reject)).toBe(200);
  });

  it('tasdiq: catalog ga admin ID si bilan, qaror auditga (Product, oldin/keyin); oldindan ko‘rish — audit yo‘q', async () => {
    const decision = { id: '57', status: 'YELLOW', price: 262_000 };
    const { adminCtl, catalog, identity } = make({
      [BASE_PRICE_RPC.APPROVE]: (data) =>
        of(
          data.dto.preview
            ? { request: REQUEST, decision: null }
            : {
                request: { ...REQUEST, status: 'APPROVED' },
                decision,
                approvedPrice: 262_000,
              },
        ),
    });
    await expect(
      adminCtl.approve('12', { preview: true }, admin, '10.0.0.1'),
    ).resolves.toMatchObject({ decision: null });
    expect(identity.send).not.toHaveBeenCalled();

    const result = await adminCtl.approve('12', {}, admin, '10.0.0.1');
    expect(result).toMatchObject({ decision, approvedPrice: 262_000 });
    expect(catalog.send).toHaveBeenLastCalledWith(
      { cmd: BASE_PRICE_RPC.APPROVE },
      { requestId: '12', actorId: '5', dto: {} },
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        actorId: '5',
        action: 'price.base-change.approve',
        entityType: 'Product',
        entityId: '42',
        meta: expect.objectContaining({
          requestId: '12',
          basePrice: { before: 140_000, after: 150_000 },
          price: 262_000,
          status: 'YELLOW',
          decisionId: '57',
          ip: '10.0.0.1',
        }),
      }),
    );
  });

  it('TC2: qizil — catalog 400 o‘zgarmay (`details` bilan), audit yozilmaydi', async () => {
    const { adminCtl, identity } = make({
      [BASE_PRICE_RPC.APPROVE]: () =>
        throwError(() => ({
          statusCode: 400,
          message: 'Qizil narx',
          details: [{ field: 'price', error: 'Eng kam narx 266418' }],
        })),
    });
    const error = await adminCtl
      .approve('12', {}, admin, '10.0.0.1')
      .catch((e: unknown) => e);
    expect(statusOf(error)).toBe(400);
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('TC3: rad — sabab majburiy (tana 400), sabab bilan catalog ga va auditga', async () => {
    for (const value of [
      {},
      { reason: '' },
      { reason: '  ab ' },
      { reason: 5 },
    ])
      await fieldsOf(body(BasePriceRejectDto, value));
    const { adminCtl, catalog, identity } = make({
      [BASE_PRICE_RPC.REJECT]: () =>
        of({ ...REQUEST, status: 'REJECTED', decisionNote: 'Hujjat yo‘q' }),
    });
    const dto = (await body(BasePriceRejectDto, {
      reason: ' Hujjat yo‘q ',
    })) as BasePriceRejectDto;
    expect(dto).toEqual({ reason: 'Hujjat yo‘q' });
    await expect(
      adminCtl.reject('12', dto, admin, '10.0.0.1'),
    ).resolves.toMatchObject({ status: 'REJECTED' });
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: BASE_PRICE_RPC.REJECT },
      { requestId: '12', actorId: '5', dto: { reason: 'Hujjat yo‘q' } },
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: 'price.base-change.reject',
        entityType: 'Product',
        entityId: '42',
        meta: expect.objectContaining({ reason: 'Hujjat yo‘q' }),
      }),
    );
  });

  it('tasdiq tanasi: narx musbat butun, haq ≥ 0, sabab ≤ 1000; ortiqcha maydon — 400', async () => {
    await expect(
      body(BasePriceApproveDto, {
        price: '270000',
        reason: ' Raqobatchi ',
        preview: false,
      }),
    ).resolves.toEqual({
      price: 270_000,
      reason: 'Raqobatchi',
      preview: false,
    });
    await expect(body(BasePriceApproveDto, {})).resolves.toEqual({});
    for (const value of [
      { price: 0 },
      { price: 1.5 },
      { affiliateFee: -1 },
      { reason: 'x'.repeat(1001) },
      { basePrice: 150_000 },
    ])
      await fieldsOf(body(BasePriceApproveDto, value));
  });

  it('navbat: catalog javobi o‘zgarmay', async () => {
    const page = { items: [], total: 0 };
    const { adminCtl } = make({ [BASE_PRICE_RPC.QUEUE]: () => of(page) });
    await expect(adminCtl.queue()).resolves.toEqual(page);
  });
});
