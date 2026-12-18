import { Readable } from 'node:stream';
import {
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  HttpException,
  NotFoundException,
  StreamableFile,
  ValidationPipe,
} from '@nestjs/common';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { lastValueFrom, NEVER, Observable, of, throwError } from 'rxjs';
import {
  AdminLotReturnRequestRejectDto,
  AdminLotReturnRequestScheduleDto,
  AllExceptionsFilter,
  CATALOG_DISPLAY_LOOKUP,
  IDENTITY_USER_NAMES,
  LOT_RETURN_REQUEST_RPC,
  PRIVATE_DOCUMENT_MAX_BYTES,
  Role,
  ROLES_KEY,
  RpcHttpExceptionFilter,
  WAREHOUSE_RPC,
  WHOLESALER_ATTENTION_RPC,
  WHOLESALER_RETURN_RPC,
  WholesalerReturnActCreateDto,
  WholesalerReturnActDto,
  WholesalerReturnActHandoverDto,
  WholesalerReturnActStatus,
  wholesalerReturnScanErrorExtra,
} from '@app/common';
import { AdminLotReturnRequestsController } from '../admin/admin-lot-return-requests.controller';
import {
  SIGNED_ACT_UPLOAD_MESSAGES,
  SignedActUploadInterceptor,
} from './signed-act-upload';
import { WarehouseWholesalerReturnsController } from './warehouse-wholesaler-returns.controller';
import { WHOLESALER_RETURN_ACT_EXAMPLE } from './warehouse.examples';

/*
 * BE-57 (OMB-6): optovikka topshirish — gateway. Inventory, katalog, identity, checkout va file-service — soxta
 * ClientProxy; multipart — haqiqiy multer (SignedActUploadInterceptor).
 */

const user = { sub: '61', role: Role.WAREHOUSE } as never;
const IP = '10.0.0.5';

const act = (over: Partial<WholesalerReturnActDto> = {}) =>
  ({
    ...WHOLESALER_RETURN_ACT_EXAMPLE,
    wholesalerName: 'Optovik #15',
    createdBy: null,
    handedBy: null,
    ...over,
  }) as WholesalerReturnActDto;

/** Inventory xatosi RMQ dagi kabi — RpcHttpExceptionFilter seriyalagan ko‘rinishda (sendRpc qayta tiklaydi). */
const rpcError = (error: HttpException) =>
  new RpcHttpExceptionFilter().catch(error, {} as never);

function body(error: unknown) {
  const json = jest.fn();
  new AllExceptionsFilter().catch(
    error as HttpException,
    {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json }) }),
        getRequest: () => ({ method: 'POST', url: '/warehouse' }),
      }),
    } as never,
  );
  return json.mock.calls[0][0] as {
    statusCode: number;
    message: string;
    errorCode?: string;
    details?: Array<{ field: string; error: string }>;
  };
}

type Reply = Observable<unknown> | ((data: unknown) => Observable<unknown>);
const client = (replies: Record<string, Reply>) => ({
  send: jest.fn(({ cmd }: { cmd: string }, data: unknown) => {
    const reply = replies[cmd];
    if (!reply) return of(null);
    return typeof reply === 'function' ? reply(data) : reply;
  }),
});

const PDF_FILE = (size = 64) => {
  const buffer = Buffer.alloc(size, 0x20);
  buffer.write('%PDF-1.7\n');
  return buffer;
};
const upload = (buffer: Buffer, name = 'imzoli akt.pdf') =>
  ({
    fieldname: 'file',
    originalname: Buffer.from(name, 'utf8').toString('latin1'),
    mimetype: 'application/pdf',
    size: buffer.length,
    buffer,
  }) as Express.Multer.File;

function make(
  options: {
    inventory?: Record<string, Reply>;
    catalog?: Record<string, Reply>;
    identity?: Record<string, Reply>;
    checkout?: Record<string, Reply>;
    files?: Record<string, Reply>;
  } = {},
) {
  const inventory = client({
    [WHOLESALER_RETURN_RPC.BOARD]: of({
      ready: [],
      acts: [act()],
      upcoming: [],
      sortingReturns: 0,
      handed: [act({ id: 'OT-000002', handedById: '62' })],
      truncated: false,
    }),
    [WHOLESALER_RETURN_RPC.ACT_CREATE]: of(act()),
    [WHOLESALER_RETURN_RPC.ACT_CANCEL]: of(
      act({ status: WholesalerReturnActStatus.CANCELLED }),
    ),
    [WHOLESALER_RETURN_RPC.ACT_HANDOVER]: of({
      act: act({ status: WholesalerReturnActStatus.HANDED, handedById: '61' }),
      transitioned: true,
    }),
    [WHOLESALER_RETURN_RPC.ACT_PDF]: of({
      fileName: 'optovikka-topshirish-akti_OT-000001.pdf',
      contentType: 'application/pdf',
      base64: Buffer.from('%PDF-1.3').toString('base64'),
    }),
    [WHOLESALER_RETURN_RPC.SIGNED_CHECK]: of({
      actId: '1',
      number: 'OT-000001',
    }),
    [WHOLESALER_RETURN_RPC.SIGNED_ATTACH]: of(
      act({
        status: WholesalerReturnActStatus.HANDED,
        signedScan: {
          fileName: 'imzoli-akt.pdf',
          contentType: 'application/pdf',
          size: 64,
          uploadedAt: new Date('2026-12-20T07:41:00.000Z'),
        },
      }),
    ),
    ...options.inventory,
  });
  const catalog = client({
    [WHOLESALER_ATTENTION_RPC.CATALOG_VARIANTS]: of({
      wholesalers: [{ id: '15', name: 'Gadget Trade' }],
      variants: [{ wholesalerId: '15', variantId: '901' }],
    }),
    [CATALOG_DISPLAY_LOOKUP]: of({
      shops: [{ id: '15', name: 'Gadget Trade' }],
      products: [],
    }),
    ...options.catalog,
  });
  const identity = client({
    [IDENTITY_USER_NAMES]: of([
      { id: '61', name: 'Jasur Toshmatov', role: Role.WAREHOUSE },
    ]),
    ...options.identity,
  });
  const checkout = client({
    [WAREHOUSE_RPC.RETURNS]: of([{}, {}, {}]),
    ...options.checkout,
  });
  const files = client({
    [WHOLESALER_RETURN_RPC.STORE_FILE]: of({
      objectKey:
        'private/wholesaler-return-acts/1/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b.pdf',
      fileName: 'imzoli-akt.pdf',
      contentType: 'application/pdf',
      size: 64,
    }),
    ...options.files,
  });
  const controller = new WarehouseWholesalerReturnsController(
    inventory as never,
    catalog as never,
    identity as never,
    checkout as never,
    files as never,
  );
  return { controller, inventory, catalog, identity, checkout, files };
}

const auditCalls = (identity: { send: jest.Mock }) =>
  identity.send.mock.calls
    .filter(([pattern]) => pattern.cmd === 'identity.audit.log')
    .map(([, data]) => data as Record<string, unknown>);

const calledWith = (proxy: { send: jest.Mock }, cmd: string) =>
  proxy.send.mock.calls.filter(([pattern]) => pattern.cmd === cmd);

describe('BE-57: WarehouseWholesalerReturnsController — rollar va yo‘l', () => {
  const roles = (method: keyof WarehouseWholesalerReturnsController) =>
    Reflect.getMetadata(
      ROLES_KEY,
      WarehouseWholesalerReturnsController.prototype[method],
    ) ?? Reflect.getMetadata(ROLES_KEY, WarehouseWholesalerReturnsController);

  it('sahifa, akt tuzish, bekor qilish, PDF — admin, omborchi, superadmin; topshirish va skan — omborchi, superadmin', () => {
    for (const method of ['board', 'create', 'cancel', 'pdf'] as const)
      expect(roles(method)).toEqual([
        Role.ADMIN,
        Role.WAREHOUSE,
        Role.SUPERADMIN,
      ]);
    for (const method of ['handover', 'signed'] as const)
      expect(roles(method)).toEqual([Role.WAREHOUSE, Role.SUPERADMIN]);
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminLotReturnRequestsController),
    ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
    expect(
      Reflect.getMetadata(
        INTERCEPTORS_METADATA,
        WarehouseWholesalerReturnsController.prototype.signed,
      ),
    ).toEqual([SignedActUploadInterceptor]);
  });

  it(':id — `OT-0001`, `0001`, `OT-000001` → 1; noto‘g‘ri yoki juda katta — 404, inventory so‘ralmaydi', async () => {
    for (const raw of ['OT-0001', '0001', 'OT-000001', 'ot-1']) {
      const { controller, inventory } = make();
      await controller.cancel(raw, {}, user, IP);
      expect(
        calledWith(inventory, WHOLESALER_RETURN_RPC.ACT_CANCEL)[0][1],
      ).toEqual({ id: '1', reason: null, actorId: '61' });
    }
    for (const raw of ['OT-9999999999999999999', 'OT-0', 'abc', 'RR-1', '']) {
      const { controller, inventory } = make();
      await expect(
        controller.pdf(raw, { setHeader: jest.fn() } as never),
      ).rejects.toThrow(new NotFoundException('Akt topilmadi'));
      expect(inventory.send).not.toHaveBeenCalled();
    }
  });
});

describe('BE-57: sahifa', () => {
  it('katalog variantlari va optovik ro‘yxati inventory ga; saralanmagan posilkalar soni; xodim — qisqa ism', async () => {
    const { controller, inventory } = make();
    const board = await controller.board();
    expect(calledWith(inventory, WHOLESALER_RETURN_RPC.BOARD)[0][1]).toEqual({
      variants: [{ wholesalerId: '15', variantId: '901' }],
      wholesalers: [{ id: '15', name: 'Gadget Trade' }],
    });
    expect(board.sortingReturns).toBe(3);
    expect(board.acts[0].createdBy).toBe('Jasur T.');
    expect(board.handed[0].handedBy).toBeNull();
    // sahifada optovik nomini inventory qo‘ygan — katalog qayta so‘ralmaydi
    expect(board.acts[0].wholesalerName).toBe('Optovik #15');
  });

  it('checkout xato bersa yoki 1,5 s javob bermasa — sortingReturns 0; identity xatosida ism null', async () => {
    const failing = make({
      checkout: { [WAREHOUSE_RPC.RETURNS]: throwError(() => new Error('x')) },
      identity: { [IDENTITY_USER_NAMES]: throwError(() => new Error('y')) },
    });
    const board = await failing.controller.board();
    expect(board.sortingReturns).toBe(0);
    expect(board.acts[0].createdBy).toBeNull();
    const silent = make({ checkout: { [WAREHOUSE_RPC.RETURNS]: NEVER } });
    await expect(silent.controller.board()).resolves.toMatchObject({
      sortingReturns: 0,
    });
  }, 10_000);
});

describe('BE-57: akt tuzish va bekor qilish', () => {
  it('optovik variantlari (R6) va actorId inventory ga; optovik nomi katalogdan; audit create', async () => {
    const { controller, inventory, catalog, identity } = make();
    const result = await controller.create(
      { wholesalerId: '15', lineIds: ['RCV-348', 'RR-7'] },
      user,
      IP,
    );
    expect(
      calledWith(catalog, WHOLESALER_ATTENTION_RPC.CATALOG_VARIANTS)[0][1],
    ).toEqual({ wholesalerId: '15' });
    expect(
      calledWith(inventory, WHOLESALER_RETURN_RPC.ACT_CREATE)[0][1],
    ).toEqual({
      wholesalerId: '15',
      lineIds: ['RCV-348', 'RR-7'],
      quantities: null,
      actorId: '61',
      variants: [{ wholesalerId: '15', variantId: '901' }],
    });
    expect(result.wholesalerName).toBe('Gadget Trade');
    expect(result.createdBy).toBe('Jasur T.');
    expect(auditCalls(identity)).toEqual([
      expect.objectContaining({
        action: 'warehouse.wholesaler-return.act.create',
        entityType: 'WholesalerReturnAct',
        entityId: 'OT-000001',
        meta: expect.objectContaining({ totalQuantity: 8, ip: IP }),
      }),
    ]);
  });

  it('katalog nomni bermasa — inventory qo‘ygan `Optovik #15` qoladi; inventory 409 o‘zgarmay, audit yo‘q', async () => {
    const noName = make({
      catalog: { [CATALOG_DISPLAY_LOOKUP]: throwError(() => new Error('x')) },
    });
    await expect(
      noName.controller.create(
        { wholesalerId: '15', lineIds: ['RCV-1'] },
        user,
        IP,
      ),
    ).resolves.toMatchObject({ wholesalerName: 'Optovik #15' });
    const busy = make({
      inventory: {
        [WHOLESALER_RETURN_RPC.ACT_CREATE]: rpcError(
          new ConflictException('Qator boshqa aktda: RCV-1'),
        ),
      },
    });
    await expect(
      busy.controller.create(
        { wholesalerId: '15', lineIds: ['RCV-1'] },
        user,
        IP,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(auditCalls(busy.identity)).toEqual([]);
  });

  it('bekor qilish — sabab bilan, audit cancel', async () => {
    const { controller, inventory, identity } = make();
    await controller.cancel('OT-1', { reason: 'Vakil kelmadi' }, user, IP);
    expect(
      calledWith(inventory, WHOLESALER_RETURN_RPC.ACT_CANCEL)[0][1],
    ).toEqual({
      id: '1',
      reason: 'Vakil kelmadi',
      actorId: '61',
    });
    expect(auditCalls(identity)[0]).toMatchObject({
      action: 'warehouse.wholesaler-return.act.cancel',
    });
  });

  it('PDF — ombor RPC (wholesalerId siz) → fayl', async () => {
    const { controller, inventory } = make();
    const res = { setHeader: jest.fn() };
    await expect(
      controller.pdf('OT-000001', res as never),
    ).resolves.toBeInstanceOf(StreamableFile);
    expect(calledWith(inventory, WHOLESALER_RETURN_RPC.ACT_PDF)[0][1]).toEqual({
      id: '1',
    });
  });
});

describe('BE-57: vakilga topshirish', () => {
  const dto = {
    representative: 'Karimov Akmal',
    proxyNo: '17/12',
    scans: [{ barcode: '4780012345678', quantity: 3 }],
  } as WholesalerReturnActHandoverDto;

  it('inventory ga skanlar va actorId; javobda `transitioned` yo‘q; audit handover', async () => {
    const { controller, inventory, identity } = make();
    const result = await controller.handover('OT-000001', dto, user, IP);
    expect(
      calledWith(inventory, WHOLESALER_RETURN_RPC.ACT_HANDOVER)[0][1],
    ).toEqual({
      id: '1',
      representative: 'Karimov Akmal',
      proxyNo: '17/12',
      objection: null,
      scans: dto.scans,
      actorId: '61',
    });
    expect(result).not.toHaveProperty('transitioned');
    expect(result.handedBy).toBe('Jasur T.');
    const [audit] = auditCalls(identity);
    expect(audit).toMatchObject({
      action: 'warehouse.wholesaler-return.act.handover',
      entityId: 'OT-000001',
    });
    expect(audit.meta).not.toHaveProperty('repeated');
  });

  it('takroriy chaqiruv (TC3) — o‘sha akt, audit `repeated: true`', async () => {
    const { controller, identity } = make({
      inventory: {
        [WHOLESALER_RETURN_RPC.ACT_HANDOVER]: of({
          act: act({ status: WholesalerReturnActStatus.HANDED }),
          transitioned: false,
        }),
      },
    });
    await controller.handover('OT-1', dto, user, IP);
    expect(auditCalls(identity)[0].meta).toMatchObject({ repeated: true });
  });

  it('skan aktga mos emas (TC2) — 409 o‘zgarmay, audit `handover-rejected` (kodlar, vakil ismisiz)', async () => {
    const { controller, identity } = make({
      inventory: {
        [WHOLESALER_RETURN_RPC.ACT_HANDOVER]: rpcError(
          new ConflictException({
            message: 'Aktda yo‘q tovar skanerlandi: XYZ',
            errorCode: 'WRONG_ITEM',
            extra: wholesalerReturnScanErrorExtra({
              unknownCodes: ['XYZ'],
              mismatches: [{ code: '4780012345678', expected: 3, scanned: 2 }],
            }),
            details: [{ field: 'scans', error: 'Aktda yo‘q tovar: XYZ' }],
          }),
        ),
      },
    });
    const error = await controller
      .handover('OT-1', dto, user, IP)
      .catch((e) => e);
    expect(body(error)).toMatchObject({
      statusCode: 409,
      message: 'Aktda yo‘q tovar skanerlandi: XYZ',
      errorCode: 'WRONG_ITEM',
    });
    const audits = auditCalls(identity);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: 'warehouse.wholesaler-return.act.handover-rejected',
      entityId: 'OT-000001',
      meta: {
        unknownCodes: ['XYZ'],
        mismatches: [{ code: '4780012345678', expected: 3, scanned: 2 }],
      },
    });
    expect(JSON.stringify(audits[0])).not.toContain('Karimov');
  });

  it('boshqa 409 (qoldiq band, TC6) — audit yozilmaydi', async () => {
    const { controller, identity } = make({
      inventory: {
        [WHOLESALER_RETURN_RPC.ACT_HANDOVER]: rpcError(
          new ConflictException('5 dona buyurtmalarga band'),
        ),
      },
    });
    await expect(
      controller.handover('OT-1', dto, user, IP),
    ).rejects.toMatchObject({ status: 409 });
    expect(auditCalls(identity)).toEqual([]);
  });
});

describe('BE-57: imzolangan skan', () => {
  it('tekshiruv → file-service (akt ID si bilan) → attach; javob {id, signedScan}; audit signed', async () => {
    const { controller, inventory, files, identity } = make();
    const result = await controller.signed(
      'OT-1',
      upload(PDF_FILE()),
      user,
      IP,
    );
    expect(result).toEqual({
      id: 'OT-000001',
      signedScan: expect.objectContaining({ fileName: 'imzoli-akt.pdf' }),
    });
    const [[, stored]] = calledWith(files, WHOLESALER_RETURN_RPC.STORE_FILE);
    expect((stored as { data: Record<string, unknown> }).data).toMatchObject({
      actId: '1',
      fileName: 'imzoli akt.pdf',
    });
    expect(
      calledWith(inventory, WHOLESALER_RETURN_RPC.SIGNED_ATTACH)[0][1],
    ).toMatchObject({
      id: '1',
      objectKey: expect.stringMatching(/^private\/wholesaler-return-acts\/1\//),
      actorId: '61',
      deadline: expect.any(Number),
    });
    expect(auditCalls(identity)[0]).toMatchObject({
      action: 'warehouse.wholesaler-return.act.signed',
    });
  });

  it('akt topshirilmagan (409) — fayl saqlanmaydi; fayl yo‘q yoki GIF — 400, saqlanmaydi', async () => {
    const notHanded = make({
      inventory: {
        [WHOLESALER_RETURN_RPC.SIGNED_CHECK]: rpcError(
          new ConflictException('Akt hali topshirilmagan'),
        ),
      },
    });
    await expect(
      notHanded.controller.signed('OT-1', upload(PDF_FILE()), user, IP),
    ).rejects.toMatchObject({ status: 409 });
    expect(notHanded.files.send).not.toHaveBeenCalled();
    for (const file of [
      undefined,
      upload(Buffer.alloc(0)),
      upload(Buffer.from('GIF89a\x01\x00', 'latin1')),
    ]) {
      const { controller, files } = make();
      const error = await controller
        .signed('OT-1', file, user, IP)
        .catch((e) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(body(error).details?.[0].field).toBe('file');
      expect(files.send).not.toHaveBeenCalled();
    }
  });

  it('attach rad etsa (409) — yangi fayl o‘chiriladi; javob kelmasa (504) — fayl qoladi, audit `unknown`', async () => {
    const rejected = make({
      inventory: {
        [WHOLESALER_RETURN_RPC.SIGNED_ATTACH]: rpcError(
          new ConflictException('Imzolangan akt allaqachon yuklangan'),
        ),
      },
    });
    await expect(
      rejected.controller.signed('OT-1', upload(PDF_FILE()), user, IP),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      calledWith(rejected.files, WHOLESALER_RETURN_RPC.REMOVE_FILE),
    ).toHaveLength(1);
    expect(auditCalls(rejected.identity)).toEqual([]);

    const lost = make({
      inventory: {
        [WHOLESALER_RETURN_RPC.SIGNED_ATTACH]: throwError(
          () => new GatewayTimeoutException(),
        ),
      },
    });
    await expect(
      lost.controller.signed('OT-1', upload(PDF_FILE()), user, IP),
    ).rejects.toMatchObject({ status: 504 });
    expect(
      calledWith(lost.files, WHOLESALER_RETURN_RPC.REMOVE_FILE),
    ).toHaveLength(0);
    expect(auditCalls(lost.identity)[0]).toMatchObject({
      entityId: 'OT-000001',
      meta: expect.objectContaining({ unknown: true }),
    });
  });
});

describe('BE-57: DTO tekshiruvi (ValidationPipe — main.ts kabi)', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });
  const check = (metatype: new () => object, value: unknown) =>
    pipe.transform(value, { type: 'body', metatype });
  const fail = (metatype: new () => object, value: unknown) =>
    check(metatype, value).then(
      () => {
        throw new Error('400 kutilgan edi');
      },
      (e: unknown) => body(e),
    );

  it('akt tuzish: 201 ta qator, takror, bo‘sh ro‘yxat — 400', async () => {
    const lineIds = Array.from({ length: 201 }, (_, i) => `RCV-${i + 1}`);
    for (const value of [
      { wholesalerId: '15', lineIds },
      { wholesalerId: '15', lineIds: ['RCV-1', 'RCV-1'] },
      { wholesalerId: '15', lineIds: [] },
      { wholesalerId: 'abc', lineIds: ['RCV-1'] },
    ])
      expect((await fail(WholesalerReturnActCreateDto, value)).statusCode).toBe(
        400,
      );
    await expect(
      check(WholesalerReturnActCreateDto, {
        wholesalerId: '15',
        lineIds: ['RCV-1'],
        quantities: [{ lineId: 'RCV-1', quantity: 2 }],
      }),
    ).resolves.toBeInstanceOf(WholesalerReturnActCreateDto);
  });

  it('topshirish: vakil bo‘sh yoki faqat boshqaruv belgisi (U+0085) — 400; matn tozalanadi; bo‘sh ixtiyoriy — null', async () => {
    const scans = [{ barcode: 'VIT-60', quantity: 1 }];
    for (const representative of ['', '   ', '\u0085', '‎\u0000'])
      expect(
        await fail(WholesalerReturnActHandoverDto, { representative, scans }),
      ).toMatchObject({ statusCode: 400 });
    const ok = (await check(WholesalerReturnActHandoverDto, {
      representative: '  Karimov\u0085 Akmal ',
      proxyNo: '   ',
      scans,
    })) as WholesalerReturnActHandoverDto;
    expect(ok.representative).toBe('Karimov Akmal');
    expect(ok.proxyNo).toBeNull();
    expect(
      (
        await fail(WholesalerReturnActHandoverDto, {
          representative: 'A',
          scans: [],
        })
      ).statusCode,
    ).toBe(400);
  });

  it('rad etish: sababsiz yoki qisqa — 400 (TC4); kun belgilash: `comment` ortiqcha, noto‘g‘ri kun — 400', async () => {
    for (const value of [{}, { reason: '  ' }, { reason: 'ab' }])
      expect(await fail(AdminLotReturnRequestRejectDto, value)).toMatchObject({
        statusCode: 400,
      });
    for (const value of [
      { pickupDate: '2026-12-20', comment: 'ertaga' },
      { pickupDate: '2026-02-30' },
      { pickupDate: '20.12.2026' },
      {},
    ])
      expect(await fail(AdminLotReturnRequestScheduleDto, value)).toMatchObject(
        {
          statusCode: 400,
        },
      );
  });
});

describe('BE-57: AdminLotReturnRequestsController', () => {
  const row = {
    id: '7',
    number: 'RR-000007',
    wholesalerId: '15',
    requestedBy: '501',
    pickupDate: '2026-12-20',
    rejectReason: null,
  };
  const makeAdmin = (inventoryReply: Reply = of(row)) => {
    const inventory = client({
      [LOT_RETURN_REQUEST_RPC.SCHEDULE]: inventoryReply,
      [LOT_RETURN_REQUEST_RPC.REJECT]: of({
        ...row,
        rejectReason: 'Hujjat yo‘q',
      }),
    });
    const catalog = client({
      [CATALOG_DISPLAY_LOOKUP]: of({
        shops: [{ id: '15', name: 'Gadget Trade' }],
        products: [],
      }),
    });
    const identity = client({
      [IDENTITY_USER_NAMES]: of([
        { id: '501', name: 'Optovik', role: Role.WHOLESALER },
      ]),
    });
    return {
      controller: new AdminLotReturnRequestsController(
        inventory as never,
        catalog as never,
        identity as never,
      ),
      inventory,
      identity,
    };
  };
  const admin = { sub: '3', role: Role.ADMIN } as never;

  it('kun belgilash va rad etish — id, actorId inventory ga; nomlar; audit RR-…', async () => {
    const { controller, inventory, identity } = makeAdmin();
    await expect(
      controller.schedule('7', { pickupDate: '2026-12-20' }, admin, IP),
    ).resolves.toMatchObject({ wholesalerName: 'Gadget Trade' });
    expect(
      calledWith(inventory, LOT_RETURN_REQUEST_RPC.SCHEDULE)[0][1],
    ).toEqual({
      id: '7',
      pickupDate: '2026-12-20',
      actorId: '3',
    });
    await controller.reject('7', { reason: 'Hujjat yo‘q' }, admin, IP);
    expect(calledWith(inventory, LOT_RETURN_REQUEST_RPC.REJECT)[0][1]).toEqual({
      id: '7',
      reason: 'Hujjat yo‘q',
      actorId: '3',
    });
    expect(auditCalls(identity)).toEqual([
      expect.objectContaining({
        action: 'inventory.lot.return-request.schedule',
        entityType: 'LotReturnRequest',
        entityId: 'RR-000007',
      }),
      expect.objectContaining({
        action: 'inventory.lot.return-request.reject',
        meta: expect.objectContaining({ reason: 'Hujjat yo‘q' }),
      }),
    ]);
  });

  it('inventory 409 o‘zgarmay, audit yo‘q', async () => {
    const { controller, identity } = makeAdmin(
      rpcError(new ConflictException('So‘rov holati: DONE')),
    );
    await expect(
      controller.schedule('7', { pickupDate: '2026-12-20' }, admin, IP),
    ).rejects.toMatchObject({ status: 409 });
    expect(auditCalls(identity)).toEqual([]);
  });
});

/** Haqiqiy multer: multipart tanasi soxta so‘rov oqimi bilan. */
describe('BE-57: SignedActUploadInterceptor — multer xatolari o‘zbekcha 400', () => {
  const BOUNDARY = 'ot-test-boundary';
  type Part = { name: string; filename?: string; content: Buffer | string };
  const multipart = (parts: Part[]) =>
    Buffer.concat([
      ...parts.flatMap((part) => [
        Buffer.from(
          `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${part.name}"` +
            (part.filename !== undefined
              ? `; filename="${part.filename}"\r\nContent-Type: application/octet-stream`
              : '') +
            '\r\n\r\n',
          'utf8',
        ),
        Buffer.isBuffer(part.content)
          ? part.content
          : Buffer.from(part.content, 'utf8'),
        Buffer.from('\r\n'),
      ]),
      Buffer.from(`--${BOUNDARY}--\r\n`),
    ]);
  const request = (payload: Buffer) =>
    Object.assign(Readable.from([payload], { objectMode: false }), {
      headers: {
        'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
        'content-length': String(payload.length),
      },
    }) as Readable & {
      headers: Record<string, string>;
      file?: Express.Multer.File;
    };
  const context = (req: object) =>
    ({
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }),
    }) as never;
  const run = async (req: object) =>
    lastValueFrom(
      await new SignedActUploadInterceptor().intercept(context(req), {
        handle: () => of('handled'),
      }),
    );

  it('bitta `file` — o‘qiladi (aynan 10 MB ham)', async () => {
    const req = request(
      multipart([
        {
          name: 'file',
          filename: 'akt.pdf',
          content: PDF_FILE(PRIVATE_DOCUMENT_MAX_BYTES),
        },
      ]),
    );
    await expect(run(req)).resolves.toBe('handled');
    expect(req.file?.size).toBe(PRIVATE_DOCUMENT_MAX_BYTES);
  });

  it('ikkita fayl, boshqa maydon yoki matn maydoni — 400 details[file]; 10 MB + 1 — FILE_TOO_LARGE', async () => {
    for (const parts of [
      [
        { name: 'file', filename: 'a.pdf', content: PDF_FILE() },
        { name: 'file', filename: 'b.pdf', content: PDF_FILE() },
      ],
      [{ name: 'files', filename: 'a.pdf', content: PDF_FILE() }],
      [
        { name: 'note', content: 'izoh' },
        { name: 'file', filename: 'a.pdf', content: PDF_FILE() },
      ],
    ]) {
      const error = await run(request(multipart(parts))).catch((e) => e);
      expect(body(error)).toMatchObject({
        statusCode: 400,
        message: SIGNED_ACT_UPLOAD_MESSAGES.SHAPE,
        details: [{ field: 'file', error: SIGNED_ACT_UPLOAD_MESSAGES.SHAPE }],
      });
    }
    const big = await run(
      request(
        multipart([
          {
            name: 'file',
            filename: 'katta.pdf',
            content: PDF_FILE(PRIVATE_DOCUMENT_MAX_BYTES + 1),
          },
        ]),
      ),
    ).catch((e) => e);
    expect(body(big)).toMatchObject({
      statusCode: 400,
      errorCode: 'FILE_TOO_LARGE',
    });
  });
});
