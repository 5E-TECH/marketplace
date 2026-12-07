import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { of, throwError } from 'rxjs';
import {
  Role,
  ShopStatus,
  WHOLESALER_CABINET_RPC,
  WholesalerProductTab,
} from '@app/common';
import { safeFileName, SignedFilesController } from './signed-files.controller';
import { SignedLinkService } from './signed-link';
import { WholesalerCabinetController } from './wholesaler-cabinet.controller';
import { WholesalerProductsController } from './wholesaler-products.controller';
import { WholesalerShipmentsController } from './wholesaler-shipments.controller';
import {
  WHOLESALER_PRODUCT_EXAMPLE,
  WHOLESALER_PRODUCTS_PAGE_EXAMPLE,
} from './wholesaler.examples';

const links = () =>
  new SignedLinkService(
    new ConfigService({ JWT_SECRET: 'test-secret-0123456789abcdef' }),
  );
const tokenOf = (url: string) => url.split('/').pop()!;
const user = { sub: '501', role: Role.WHOLESALER } as never;
/** Bugundan `days` kun keyin (Toshkent) — kelish sanasi o‘tmishda bo‘lmaydi (BE-25). */
const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

describe('BE-30 TC4: imzolangan havola', () => {
  it('to‘g‘ri imzo va muddat ichida — hujjat; imzosiz, buzilgan, boshqa kalit yoki muddati o‘tgan — null', () => {
    const svc = links();
    const now = Date.parse('2026-12-01T09:00:00Z');
    const link = svc.sign({ t: 'doc', id: '7' }, now);
    expect(link.url).toMatch(/^\/api\/v1\/signed-files\/[\w-]+\.[\w-]+$/);
    expect(link.expiresAt).toBe('2026-12-01T09:10:00.000Z');
    const token = tokenOf(link.url);
    expect(svc.verify(token, now)).toEqual({ t: 'doc', id: '7' });
    const [payload, signature] = token.split('.');
    expect(svc.verify(payload, now)).toBeNull(); // imzosiz
    expect(svc.verify(`${payload}.${signature.slice(1)}x`, now)).toBeNull();
    // payload almashtirilgan (boshqa hujjat) — imzo mos emas
    const forged = Buffer.from(
      JSON.stringify({ t: 'doc', id: '8', e: 9_999_999_999 }),
    ).toString('base64url');
    expect(svc.verify(`${forged}.${signature}`, now)).toBeNull();
    expect(svc.verify(token, now + 601_000)).toBeNull(); // 10 daqiqadan keyin
    // boshqa sir bilan imzolangan
    const other = new SignedLinkService(
      new ConfigService({ JWT_SECRET: 'boshqa-sir-0123456789abcdef' }),
    );
    expect(other.verify(token, now)).toBeNull();
  });

  it('FILE_LINK_SECRET berilsa — shu bilan; JWT bilan imzolangan havola o‘tmaydi', () => {
    const own = new SignedLinkService(
      new ConfigService({
        JWT_SECRET: 'test-secret-0123456789abcdef',
        FILE_LINK_SECRET: 'alohida-sir',
      }),
    );
    const token = tokenOf(links().sign({ t: 'contract', w: '15' }).url);
    expect(own.verify(token)).toBeNull();
    expect(
      own.verify(tokenOf(own.sign({ t: 'contract', w: '15' }).url)),
    ).toEqual({
      t: 'contract',
      w: '15',
    });
  });

  it('controller: imzosiz havola — 403, fayl o‘qilmaydi; to‘g‘ri havola — hujjat keshlanmasdan', async () => {
    const svc = links();
    const catalog = {
      send: jest.fn(() =>
        of({
          id: '7',
          wholesalerId: '15',
          objectKey: 'private/wholesaler/15/0f0e.pdf',
          fileName: 'Guvohnoma №1.pdf',
        }),
      ),
    };
    const files = {
      send: jest.fn(() =>
        of({
          contentType: 'application/pdf',
          base64: Buffer.from('%PDF-1.7').toString('base64'),
        }),
      ),
    };
    const checkout = {
      send: jest.fn(() =>
        of({ id: '9', objectKey: 'private/returns/3/0f0e.webp' }),
      ),
    };
    const controller = new SignedFilesController(
      catalog as never,
      {} as never,
      files as never,
      checkout as never,
      svc,
      {} as never,
    );
    const res = { setHeader: jest.fn() };
    await expect(
      controller.get('bad.token', res as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(files.send).not.toHaveBeenCalled();
    const file = await controller.get(
      tokenOf(svc.sign({ t: 'doc', id: '7' }).url),
      res as never,
    );
    expect(file.getHeaders()).toMatchObject({
      type: 'application/pdf',
      disposition: 'attachment; filename="Guvohnoma_No1.pdf"',
    });
    expect(res.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(files.send).toHaveBeenCalledWith(
      { cmd: 'file.private.get' },
      { objectKey: 'private/wholesaler/15/0f0e.pdf' },
    );
    // BE-25: qaytarish rasmi — shu havola turi bilan, kaliti checkout’dan
    files.send.mockReturnValueOnce(
      of({
        contentType: 'image/webp',
        base64: Buffer.from('RIFF').toString('base64'),
      }),
    );
    const photo = await controller.get(
      tokenOf(svc.sign({ t: 'return-photo', id: '9' }).url),
      res as never,
    );
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: 'checkout.admin.return-photo-get' },
      { photoId: '9' },
    );
    expect(files.send).toHaveBeenLastCalledWith(
      { cmd: 'file.private.get' },
      { objectKey: 'private/returns/3/0f0e.webp' },
    );
    expect(photo.getHeaders()).toMatchObject({
      type: 'image/webp',
      disposition: 'attachment; filename="qaytarish-rasm-9.webp"',
    });
    expect(safeFileName('../../etc/passwd')).toBe('.._.._etc_passwd');
  });
});

describe('BE-25 13-tur (FE-23 §6.5): e’tiroz fayli — imzolangan havola', () => {
  it('verify: `dispute-file` va raqamli ID — o‘tadi; raqamsiz ID yoki boshqa tur — null', () => {
    const svc = links();
    expect(
      svc.verify(tokenOf(svc.sign({ t: 'dispute-file', id: '12' }).url)),
    ).toEqual({ t: 'dispute-file', id: '12' });
    expect(
      svc.verify(
        tokenOf(svc.sign({ t: 'dispute-file', id: '12; DROP' } as never).url),
      ),
    ).toBeNull();
    expect(
      svc.verify(tokenOf(svc.sign({ t: 'dispute', id: '12' } as never).url)),
    ).toBeNull();
  });

  it('controller: ombordan faqat fayl ID si bilan (FILE_GET), keyin yopiq fayl; tur va kengaytma — ombor yozuvidan, nom ASCII', async () => {
    const svc = links();
    const inventory = {
      send: jest.fn(() =>
        of({
          id: '31',
          disputeId: '12',
          shipmentId: '14',
          wholesalerId: '15',
          side: 'WHOLESALER',
          objectKey:
            'private/inbound-disputes/14/00000000-0000-4000-8000-000000000001.pdf',
          fileName: 'Юк хати №1.pdf',
          contentType: 'application/pdf',
          size: 482113,
        }),
      ),
    };
    const files = {
      send: jest.fn(() =>
        of({
          // MinIO metama’lumoti emas — ombor yozuvidagi tur (file-service baytlardan aniqlagan)
          contentType: 'text/html',
          base64: Buffer.from('%PDF-1.7').toString('base64'),
        }),
      ),
    };
    const catalog = { send: jest.fn() };
    const checkout = { send: jest.fn() };
    const controller = new SignedFilesController(
      catalog as never,
      {} as never,
      files as never,
      checkout as never,
      svc,
      inventory as never,
    );
    const res = { setHeader: jest.fn() };
    const file = await controller.get(
      tokenOf(svc.sign({ t: 'dispute-file', id: '31' }).url),
      res as never,
    );
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: 'inventory.inbound.dispute-file' },
      { fileId: '31' },
    );
    expect(files.send).toHaveBeenCalledWith(
      { cmd: 'file.private.get' },
      {
        objectKey:
          'private/inbound-disputes/14/00000000-0000-4000-8000-000000000001.pdf',
      },
    );
    expect(file.getHeaders()).toMatchObject({
      type: 'application/pdf',
      disposition: 'attachment; filename="No1.pdf"',
    });
    expect(res.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      'X-Content-Type-Options',
      'nosniff',
    );
    expect(catalog.send).not.toHaveBeenCalled();
    expect(checkout.send).not.toHaveBeenCalled();

    // JPEG — nom kengaytmasi almashtiriladi (foydalanuvchi nomidagi «.html» emas)
    inventory.send.mockReturnValueOnce(
      of({
        id: '33',
        objectKey:
          'private/inbound-disputes/14/00000000-0000-4000-8000-000000000003.jpg',
        fileName: 'kadr.html',
        contentType: 'image/jpeg',
      }) as never,
    );
    const photo = await controller.get(
      tokenOf(svc.sign({ t: 'dispute-file', id: '33' }).url),
      res as never,
    );
    expect(photo.getHeaders()).toMatchObject({
      type: 'image/jpeg',
      disposition: 'attachment; filename="kadr.jpg"',
    });

    // fayl yo‘q (o‘chirilgan) — ombor 404 o‘zgarmay qaytadi, yopiq fayl o‘qilmaydi
    inventory.send.mockReturnValueOnce(
      throwError(() => ({ status: 404, message: 'Fayl topilmadi' })) as never,
    );
    files.send.mockClear();
    await expect(
      controller.get(
        tokenOf(svc.sign({ t: 'dispute-file', id: '99' }).url),
        res as never,
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(files.send).not.toHaveBeenCalled();
  });
});

describe('BE-30 postavka: faqat o‘z postavkasi, e’lon — faqat tasdiqlangan optovik', () => {
  const profile = (status: ShopStatus) => ({ id: '15', status });
  const make = (
    status: ShopStatus,
    shipmentOwner = '15',
    productStatus = 'ACTIVE',
  ) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) =>
        of(
          pattern.cmd === 'catalog.wholesaler.product.get'
            ? { status: productStatus, name: 'Termos' }
            : profile(status),
        ),
      ),
    };
    const inventory = {
      send: jest.fn((pattern: { cmd: string }, data: Record<string, unknown>) =>
        of(
          pattern.cmd === 'inventory.inbound.declare'
            ? { id: '9', wholesalerId: data.wholesalerId, status: 'DECLARED' }
            : { id: '9', wholesalerId: shipmentOwner, status: 'RECEIVED' },
        ),
      ),
    };
    const identity = { send: jest.fn(() => of(undefined)) };
    return {
      controller: new WholesalerShipmentsController(
        catalog as never,
        inventory as never,
        identity as never,
        { send: jest.fn() } as never,
        links(),
      ),
      inventory,
      identity,
    };
  };

  it('TC5: optovik o‘z arizasini yubordi — optovik ID JWT dan, so‘rovdagi e’tiborsiz', async () => {
    const { controller, inventory } = make(ShopStatus.ACTIVE);
    await expect(
      controller.declare(
        {
          expectedAt: inDays(1),
          items: [{ productId: '42', quantity: 10 }],
          wholesalerId: '16',
        } as never,
        user,
        '10.0.0.1',
      ),
    ).resolves.toMatchObject({ status: 'DECLARED', wholesalerId: '15' });
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: 'inventory.inbound.declare' },
      expect.objectContaining({ wholesalerId: '15', actorId: '501' }),
    );
  });

  it('tasdiqlanmagan mahsulotga postavka — 400, ombor so‘rovi yo‘q', async () => {
    const { controller, inventory } = make(
      ShopStatus.ACTIVE,
      '15',
      'PENDING_REVIEW',
    );
    await expect(
      controller.declare(
        {
          expectedAt: inDays(1),
          items: [{ productId: '42', quantity: 10 }],
        } as never,
        user,
        '',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(inventory.send).not.toHaveBeenCalled();
  });

  it('tasdiqlanmagan optovik e’lon qila olmaydi — 403; boshqa optovik postavkasi — 404 (BE-25: borligi oshkor qilinmaydi)', async () => {
    await expect(
      make(ShopStatus.PENDING).controller.declare(
        { expectedAt: inDays(1), items: [] } as never,
        user,
        '',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      make(ShopStatus.ACTIVE, '16').controller.get('9', user),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      make(ShopStatus.ACTIVE, '15').controller.get('9', user),
    ).resolves.toMatchObject({ id: '9' });
  });
});

describe('BE-25 (FE-23 §6): optovik postavka amallari', () => {
  const make = (productStatus = 'ACTIVE', shopStatus = ShopStatus.ACTIVE) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) =>
        of(
          pattern.cmd === 'catalog.wholesaler.product.get'
            ? { status: productStatus, name: 'Termos' }
            : { id: '15', status: shopStatus },
        ),
      ),
    };
    const inventory = {
      send: jest.fn((pattern: { cmd: string }, data: Record<string, unknown>) =>
        of({ id: '9', wholesalerId: '15', cmd: pattern.cmd, data }),
      ),
    };
    const identity = {
      send: jest.fn((_pattern: unknown, _data: { action: string }) =>
        of(undefined),
      ),
    };
    return {
      controller: new WholesalerShipmentsController(
        catalog as never,
        inventory as never,
        identity as never,
        { send: jest.fn() } as never,
        links(),
      ),
      inventory,
      identity,
    };
  };
  const audits = (identity: { send: jest.Mock }) =>
    identity.send.mock.calls.map(
      ([, data]) => (data as { action: string }).action,
    );

  it('kelish sanasi bugundan oldin — 400 va `details` (expectedAt), ombor so‘rovi yo‘q; bugun — o‘tadi', async () => {
    const { controller, inventory } = make();
    await expect(
      controller.declare(
        {
          expectedAt: inDays(-1),
          items: [{ productId: '42', quantity: 1 }],
        } as never,
        user,
        '',
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        details: [{ field: 'expectedAt', error: expect.any(String) }],
      },
    });
    expect(inventory.send).not.toHaveBeenCalled();
    await expect(
      controller.declare(
        {
          expectedAt: inDays(0),
          items: [{ productId: '42', quantity: 1 }],
        } as never,
        user,
        '',
      ),
    ).resolves.toMatchObject({ cmd: 'inventory.inbound.declare' });
  });

  it('qoldig‘i tugagan sotuvdagi mahsulotga postavka — o‘tadi; qoralama — 400', async () => {
    await expect(
      make('OUT_OF_STOCK').controller.declare(
        {
          expectedAt: inDays(1),
          items: [{ productId: '42', quantity: 5 }],
        } as never,
        user,
        '',
      ),
    ).resolves.toMatchObject({ cmd: 'inventory.inbound.declare' });
    await expect(
      make('DRAFT').controller.declare(
        {
          expectedAt: inDays(1),
          items: [{ productId: '42', quantity: 5 }],
        } as never,
        user,
        '',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('tahrir, «Jo‘natdim», bekor qilish — optovik ID va kim JWT dan, auditga yoziladi; tasdiqlanmagan optovik — 403', async () => {
    const { controller, inventory, identity } = make();
    await controller.update(
      '9',
      {
        expectedAt: inDays(2),
        items: [{ productId: '42', quantity: 3 }],
      } as never,
      user,
      '',
    );
    await controller.inTransit('9', user, '');
    await controller.cancel('9', { reason: 'Tugadi' }, user, '');
    expect(inventory.send.mock.calls).toEqual([
      [
        { cmd: 'inventory.inbound.update' },
        expect.objectContaining({ id: '9', wholesalerId: '15' }),
      ],
      [
        { cmd: 'inventory.inbound.in-transit' },
        {
          id: '9',
          wholesalerId: '15',
          actorId: '501',
          actorRole: Role.WHOLESALER,
        },
      ],
      [
        { cmd: 'inventory.inbound.cancel' },
        { id: '9', wholesalerId: '15', reason: 'Tugadi', actorId: '501' },
      ],
    ]);
    expect(audits(identity)).toEqual([
      'inventory.inbound.update',
      'inventory.inbound.in-transit',
      'inventory.inbound.cancel',
    ]);
    await expect(
      make('ACTIVE', ShopStatus.SUSPENDED).controller.cancel(
        '9',
        { reason: 'x' },
        user,
        '',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('BE-25 (FE-23 §3): kabinetda elektron shartnoma', () => {
  const make = (status: ShopStatus) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }, data: unknown) =>
        of(
          pattern.cmd === 'catalog.wholesaler.me'
            ? { id: '15', status }
            : { id: '15', status, data },
        ),
      ),
    };
    const identity = {
      send: jest.fn((_pattern: { cmd: string }, _data?: unknown) =>
        of({ contractVersion: '1.2', consentVersion: '1.1' }),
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

  it('versiyani identity tekshiradi, katalogga o‘sha versiya; audit; rad etilgan yoki to‘xtatilgan — 403, hujjat qabul qilinmaydi', async () => {
    const ok = make(ShopStatus.ACTIVE);
    await expect(
      ok.controller.acceptContract(
        { contractVersion: '1.2', consentVersion: '1.1' },
        user,
        '10.0.0.1',
      ),
    ).resolves.toMatchObject({
      data: { ownerUserId: '501', contractVersion: '1.2' },
    });
    expect(ok.identity.send.mock.calls.map(([pattern]) => pattern.cmd)).toEqual(
      ['identity.wholesaler.accept-documents', 'identity.audit.log'],
    );
    // superadmin optovik nomidan kirgan — imzolay olmaydi
    const impersonated = make(ShopStatus.ACTIVE);
    await expect(
      impersonated.controller.acceptContract(
        { contractVersion: '1.2', consentVersion: '1.1' },
        { ...(user as object), impersonatedBy: '1' } as never,
        '',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(impersonated.identity.send).not.toHaveBeenCalled();
    for (const status of [ShopStatus.REJECTED, ShopStatus.SUSPENDED]) {
      const blocked = make(status);
      await expect(
        blocked.controller.acceptContract(
          { contractVersion: '1.2', consentVersion: '1.1' },
          user,
          '',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(blocked.identity.send).not.toHaveBeenCalled();
    }
  });
});

describe('BE-30 ro‘yxatni yakunlash (POST /wholesaler/profile)', () => {
  const make = (status: ShopStatus | null, tinFree = true) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd === 'catalog.wholesaler.me')
          return status
            ? of({ id: '15', status })
            : throwError(() => new NotFoundException('yo‘q'));
        if (pattern.cmd === 'catalog.wholesaler.tin-free')
          return of({ free: tinFree });
        return of({ id: '15', status: ShopStatus.PENDING });
      }),
    };
    const identity = {
      send: jest.fn((pattern: { cmd: string }) =>
        of(
          pattern.cmd === 'auth.me'
            ? { phone: '+998901110015' }
            : { contractVersion: '1.1', consentVersion: '1.1' },
        ),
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
    };
  };
  const dto = {
    name: 'Termos Savdo',
    legalType: 'LEGAL_ENTITY',
    tin: '305999001',
    bankName: 'Ipotekabank',
    bankAccount: '20208000900999000001',
    bankMfo: '00873',
    contractVersion: '1.1',
    consentVersion: '1.1',
  } as never;
  const selfRegisterCalls = (catalog: { send: jest.Mock }) =>
    catalog.send.mock.calls.filter(
      ([pattern]) => pattern.cmd === 'catalog.wholesaler.self-register',
    );

  it('rad etilgan ariza qayta yuboriladi (catalog ga); PENDING yoki faol — o‘sha yozuv, o‘zgarmaydi', async () => {
    const rejected = make(ShopStatus.REJECTED);
    await rejected.controller.complete(dto, user, '10.0.0.1');
    expect(selfRegisterCalls(rejected.catalog)).toEqual([
      [
        { cmd: 'catalog.wholesaler.self-register' },
        expect.objectContaining({
          ownerUserId: '501',
          phone: '+998901110015',
          contractVersion: '1.1',
        }),
      ],
    ]);
    for (const status of [ShopStatus.PENDING, ShopStatus.ACTIVE]) {
      const other = make(status);
      await expect(
        other.controller.complete(dto, user, ''),
      ).resolves.toMatchObject({ status });
      expect(selfRegisterCalls(other.catalog)).toEqual([]);
    }
  });

  it('yozuv yo‘q, STIR band — 409', async () => {
    const taken = make(null, false);
    await expect(
      taken.controller.complete(dto, user, ''),
    ).rejects.toMatchObject({ status: 409 });
    expect(selfRegisterCalls(taken.catalog)).toEqual([]);
  });
});

describe('BE-30 panel (QA 2026-11-23): «sotilgan» moliyadan', () => {
  it('moliyadagi sotilgan dona ombor hisobiga beriladi; optovik ID JWT dan', async () => {
    const variants = [
      { productId: '48', productName: 'Kofe', variantId: '848', sku: 'K-1' },
    ];
    const sold = [{ productId: '48', quantity: 1 }];
    const money = { held: 140000, payable: 0, paid: 0 };
    const stock = { items: [{ variantId: '848', sold: 1 }], totals: {} };
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) =>
        of(
          pattern.cmd === 'catalog.wholesaler.me'
            ? { id: '15', status: ShopStatus.ACTIVE }
            : variants,
        ),
      ),
    };
    const finance = {
      send: jest.fn((pattern: { cmd: string }) =>
        of(pattern.cmd === 'finance.wholesaler.sold-units' ? sold : money),
      ),
    };
    const inventory = { send: jest.fn(() => of(stock)) };
    const controller = new WholesalerCabinetController(
      catalog as never,
      {} as never,
      inventory as never,
      finance as never,
      {} as never,
      links(),
    );
    await expect(controller.dashboard(user)).resolves.toEqual({
      stock: stock.items,
      stockTotals: stock.totals,
      money,
    });
    expect(finance.send).toHaveBeenCalledWith(
      { cmd: 'finance.wholesaler.sold-units' },
      { wholesalerId: '15' },
    );
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: 'inventory.wholesaler.summary' },
      { wholesalerId: '15', variants, sold },
    );
  });
});

describe('BE-25 (FE-23 §4, §7): optovik mahsulotlar ro‘yxati va kartasi', () => {
  const make = (reply: unknown) => {
    const catalog = { send: jest.fn(() => of(reply)) };
    return {
      catalog,
      controller: new WholesalerProductsController(
        catalog as never,
        { send: jest.fn() } as never,
        { send: jest.fn() } as never,
        { send: jest.fn() } as never,
        { send: jest.fn() } as never,
      ),
    };
  };

  it('filtrlar catalogga o‘zgarmay, optovik — JWT dan; sahifa (counts, listPrice, maxSalePrice) o‘zgarmay qaytadi', async () => {
    const { catalog, controller } = make(WHOLESALER_PRODUCTS_PAGE_EXAMPLE);
    const query = {
      status: WholesalerProductTab.ACTIVE,
      q: 'termos',
      categoryId: '3',
      page: 1,
      limit: 100,
    };
    await expect(controller.list(query, user)).resolves.toEqual(
      WHOLESALER_PRODUCTS_PAGE_EXAMPLE,
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.PRODUCT_LIST },
      { ownerUserId: '501', query },
    );
  });

  it('karta: optovik JWT dan; boshqa optovik mahsuloti — catalog 403 o‘zgarmay', async () => {
    const { catalog, controller } = make(WHOLESALER_PRODUCT_EXAMPLE);
    await controller.get('42', user);
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.PRODUCT_GET },
      { ownerUserId: '501', productId: '42' },
    );
    catalog.send.mockReturnValue(
      throwError(() => new ForbiddenException('Boshqa optovikning mahsuloti')),
    );
    await expect(controller.get('43', user)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('Swagger misoli shartnomaga mos: hamma yorliq soni, narx maydonlari, xodim ID si yo‘q', () => {
    expect(Object.keys(WHOLESALER_PRODUCTS_PAGE_EXAMPLE.counts).sort()).toEqual(
      ['ALL', ...Object.values(WholesalerProductTab)].sort(),
    );
    expect(WHOLESALER_PRODUCT_EXAMPLE).toMatchObject({
      listPrice: expect.objectContaining({ recommended: true }),
      maxSalePrice: null,
      createdByRole: Role.WHOLESALER,
    });
    for (const key of [
      'statusChangedById',
      'createdById',
      'statusChangedBy',
      'createdByName',
      'marketTotal',
    ])
      expect(WHOLESALER_PRODUCT_EXAMPLE).not.toHaveProperty(key);
  });
});
