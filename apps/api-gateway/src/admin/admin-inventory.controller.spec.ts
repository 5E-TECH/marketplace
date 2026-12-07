import {
  BadRequestException,
  ConflictException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  INTERCEPTORS_METADATA,
} from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { of, throwError, TimeoutError } from 'rxjs';
import {
  AdminLotReturnRequestQueryDto,
  AdminShipmentDisputeAnswerCreateDto,
  AdminShipmentDisputeDto,
  AdminShipmentDisputeQueryDto,
  AllExceptionsFilter,
  CATALOG_DISPLAY_LOOKUP,
  IDENTITY_USER_NAMES,
  INBOUND_DISPUTE_MESSAGES,
  INBOUND_DISPUTE_RPC,
  INBOUND_RPC,
  InboundDisputeStatus,
  InboundShipmentStatus,
  LOT_RETURN_REQUEST_RPC,
  LotReturnRequestStatus,
  Role,
  ROLES_KEY,
  RPC_TIMEOUT_MS,
  RpcHttpExceptionFilter,
  StoredInboundDisputeFile,
} from '@app/common';
import {
  DISPUTE_RPC_MARGIN_MS,
  DisputeUploadInterceptor,
} from '../wholesaler-cabinet/dispute-uploads';
import { SignedLinkService } from '../wholesaler-cabinet/signed-link';
import { AdminInventoryController } from './admin-inventory.controller';
import {
  ADMIN_SHIPMENT_DISPUTE_ANSWERED_EXAMPLE,
  ADMIN_SHIPMENT_DISPUTES_PAGE_EXAMPLE,
} from './admin-m1.examples';

describe('AdminInventoryController (C6.7)', () => {
  it('TC1/TC2: ADMIN/SUPERADMIN global stock va movement RPCni chaqiradi', async () => {
    // BE-05: qoldiqni omborchi ham ko‘radi (TZ 3-bo‘lim)
    expect(Reflect.getMetadata(ROLES_KEY, AdminInventoryController)).toEqual([
      Role.ADMIN,
      Role.WAREHOUSE,
      Role.SUPERADMIN,
    ]);
    const send = jest.fn(() => of({ items: [], total: 0 }));
    const controller = new AdminInventoryController(
      { send } as never,
      { send: jest.fn() } as never,
      { send: jest.fn() } as never,
      { send: jest.fn() } as never,
      {} as never,
    );
    await controller.stock({ page: 1, limit: 20, lowOnly: false });
    await controller.movements({ page: 1, limit: 20 });
    expect(send).toHaveBeenNthCalledWith(
      1,
      { cmd: 'inventory.admin.stock-list' },
      { query: { page: 1, limit: 20, lowOnly: false } },
    );
    expect(send).toHaveBeenNthCalledWith(
      2,
      { cmd: 'inventory.admin.movements-list' },
      { query: { page: 1, limit: 20 } },
    );
  });
});

/** BE-25 (FE-16): postavkada optovik nomi, kim kiritgani va qabul qilgani, «muddat kuzatiladi» belgisi. */
describe('AdminInventoryController: postavka nomlari (BE-25)', () => {
  const shipment = (over: Record<string, unknown> = {}) => ({
    id: '14',
    wholesalerId: '15',
    declaredBy: '3',
    receivedBy: null,
    items: [{ id: '7', productId: '42' }],
    ...over,
  });
  const setup = (answers: {
    inventory?: unknown;
    catalog?: () => unknown;
    identity?: () => unknown;
  }) => {
    const inventory = jest.fn(() => of(answers.inventory));
    const catalog = jest.fn(
      answers.catalog ??
        (() =>
          of({
            shops: [{ id: '15', name: 'Gadget Trade MChJ' }],
            products: [{ id: '42', imageUrl: null, expiryTracked: true }],
            variants: [],
          })),
    );
    const identity = jest.fn(
      answers.identity ??
        (() =>
          of([
            { id: '3', name: 'Nodira K.', role: Role.ADMIN },
            { id: '5', name: 'Jasur T.', role: Role.WAREHOUSE },
          ])),
    );
    return {
      controller: new AdminInventoryController(
        { send: inventory } as never,
        { send: identity } as never,
        { send: catalog } as never,
        { send: jest.fn() } as never,
        {} as never,
      ),
      inventory,
      catalog,
      identity,
    };
  };

  it('ro‘yxat: nomlar bitta so‘rovda, takroriy ID lar bir marta; sanoq va filtrlar o‘zgarmaydi', async () => {
    const page = {
      items: [shipment(), shipment({ id: '13', receivedBy: '5' })],
      total: 2,
      page: 1,
      limit: 20,
      counts: { DECLARED: 1, IN_TRANSIT: 0, RECEIVED: 1, DISCREPANCY: 0 },
    };
    const { controller, inventory, catalog, identity } = setup({
      inventory: page,
    });
    const query = { search: 'vitamin', expectedFrom: '2026-12-01' } as never;
    const result = await controller.shipments(query);
    expect(inventory).toHaveBeenCalledWith({ cmd: INBOUND_RPC.LIST }, query);
    expect(result).toMatchObject({ total: 2, counts: page.counts });
    expect(result.items[0]).toMatchObject({
      wholesalerName: 'Gadget Trade MChJ',
      declaredByName: 'Nodira K.',
      declaredByRole: Role.ADMIN,
      receivedByName: null,
      items: [{ id: '7', productId: '42', expiryTracked: true }],
    });
    expect(result.items[1].receivedByName).toBe('Jasur T.');
    expect(catalog).toHaveBeenCalledTimes(1);
    expect(catalog).toHaveBeenCalledWith(
      { cmd: CATALOG_DISPLAY_LOOKUP },
      { shopIds: ['15'], productIds: ['42'] },
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: IDENTITY_USER_NAMES },
      { ids: ['3', '5'] },
    );
  });

  it('katalog va identity javob bermasa ham postavka qaytadi — nomlar null', async () => {
    const { controller } = setup({
      inventory: shipment({ receivedBy: '5' }),
      catalog: () => throwError(() => new Error('katalog yo‘q')),
      identity: () => throwError(() => new Error('identity yo‘q')),
    });
    await expect(controller.shipment('14')).resolves.toMatchObject({
      id: '14',
      wholesalerName: null,
      declaredByName: null,
      declaredByRole: null,
      receivedByName: null,
      items: [{ expiryTracked: null }],
    });
  });

  it('partiyalarda optovik nomi; bo‘sh ro‘yxatda katalogga so‘rov yo‘q', async () => {
    const lots = setup({
      inventory: [{ id: '31', wholesalerId: '15', notifiedAt: null }],
    });
    await expect(lots.controller.lots({} as never)).resolves.toEqual([
      {
        id: '31',
        wholesalerId: '15',
        notifiedAt: null,
        wholesalerName: 'Gadget Trade MChJ',
      },
    ]);
    const empty = setup({ inventory: [] });
    await expect(empty.controller.lots({} as never)).resolves.toEqual([]);
    expect(empty.catalog).not.toHaveBeenCalled();
  });
});

/** BE-25 (FE-23 §9): optovik kabinetidan qaytarib olish so‘rovlari — admin va omborchi ko‘radi. */
describe('AdminInventoryController: qaytarib olish so‘rovlari (BE-25)', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: '2',
    number: 'RR-000002',
    status: LotReturnRequestStatus.REQUESTED,
    wholesalerId: '15',
    wholesalerName: null,
    lotId: '348',
    lotNumber: 'PS-000120',
    requestedBy: '501',
    requestedByName: null,
    quantity: 4,
    ...over,
  });
  const make = (
    items: Array<ReturnType<typeof row>>,
    fail: 'catalog' | 'identity' | null = null,
  ) => {
    const inventory = jest.fn(() =>
      of({ items, total: items.length, page: 1, limit: 20 }),
    );
    const catalog = jest.fn(() =>
      fail === 'catalog'
        ? throwError(() => new Error('katalog yo‘q'))
        : of({
            shops: [{ id: '15', name: 'Gadget Trade MChJ' }],
            products: [],
            variants: [],
          }),
    );
    const identity = jest.fn(() =>
      fail === 'identity'
        ? throwError(() => new Error('identity yo‘q'))
        : of([{ id: '501', name: 'Akmal Karimov', role: Role.WHOLESALER }]),
    );
    return {
      controller: new AdminInventoryController(
        { send: inventory } as never,
        { send: identity } as never,
        { send: catalog } as never,
        { send: jest.fn() } as never,
        {} as never,
      ),
      inventory,
      catalog,
      identity,
    };
  };

  it('filtrlar omborga o‘zgarmay; optovik nomi va so‘ragan ismi — bitta so‘rovda (takroriy ID bir marta)', async () => {
    const { controller, inventory, catalog, identity } = make([
      row(),
      row({ id: '1', number: 'RR-000001' }),
    ]);
    const page = await controller.lotReturnRequests({
      status: LotReturnRequestStatus.REQUESTED,
      wholesalerId: '15',
      page: 2,
      limit: 10,
    });
    expect(inventory).toHaveBeenCalledWith(
      { cmd: LOT_RETURN_REQUEST_RPC.LIST },
      { status: 'REQUESTED', wholesalerId: '15', page: 2, limit: 10 },
    );
    expect(page.total).toBe(2);
    expect(
      page.items.map((item) => [item.wholesalerName, item.requestedByName]),
    ).toEqual([
      ['Gadget Trade MChJ', 'Akmal Karimov'],
      ['Gadget Trade MChJ', 'Akmal Karimov'],
    ]);
    expect(catalog).toHaveBeenCalledTimes(1);
    expect(catalog).toHaveBeenCalledWith(
      { cmd: CATALOG_DISPLAY_LOOKUP },
      { shopIds: ['15'] },
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: IDENTITY_USER_NAMES },
      { ids: ['501'] },
    );
    // filtrsiz — null (hammasi)
    await controller.lotReturnRequests({ page: 1, limit: 20 });
    expect(inventory).toHaveBeenLastCalledWith(
      { cmd: LOT_RETURN_REQUEST_RPC.LIST },
      { status: null, wholesalerId: null, page: 1, limit: 20 },
    );
  });

  it('so‘rov parametrlari (global ValidationPipe): status — 5 holatdan biri, wholesalerId — musbat son, limit ≤ 100; sukut page 1, limit 20', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const check = (query: Record<string, unknown>) =>
      pipe
        .transform(query, {
          type: 'query',
          metatype: AdminLotReturnRequestQueryDto,
        })
        .catch((e: unknown) => e);
    const messages = async (query: Record<string, unknown>) => {
      const error = await check(query);
      expect(error).toBeInstanceOf(BadRequestException);
      return (error as BadRequestException).getResponse() as {
        message: string[];
      };
    };
    expect((await messages({ status: 'OPEN' })).message).toEqual([
      'status — REQUESTED, SCHEDULED, DONE, CANCELLED, REJECTED dan biri',
    ]);
    expect((await messages({ wholesalerId: '0' })).message).toEqual([
      'wholesalerId musbat son bo‘lishi kerak',
    ]);
    expect((await messages({ limit: '101' })).message).toHaveLength(1);
    await expect(check({})).resolves.toMatchObject({ page: 1, limit: 20 });
    await expect(
      check({ status: 'SCHEDULED', wholesalerId: '15', page: '2', limit: '5' }),
    ).resolves.toMatchObject({
      status: 'SCHEDULED',
      wholesalerId: '15',
      page: 2,
      limit: 5,
    });
  });

  it('katalog yoki identity javob bermasa — ro‘yxat baribir, nomlar null; bo‘sh ro‘yxatda nom so‘ralmaydi', async () => {
    for (const fail of ['catalog', 'identity'] as const) {
      const { controller } = make([row()], fail);
      const [item] = (
        await controller.lotReturnRequests({ page: 1, limit: 20 })
      ).items;
      expect(item.number).toBe('RR-000002');
      expect(
        fail === 'catalog' ? item.wholesalerName : item.requestedByName,
      ).toBeNull();
    }
    const empty = make([]);
    await expect(
      empty.controller.lotReturnRequests({ page: 1, limit: 20 }),
    ).resolves.toMatchObject({ items: [], total: 0 });
    expect(empty.catalog).not.toHaveBeenCalled();
    expect(empty.identity).not.toHaveBeenCalled();
  });
});

/**
 * BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz — xodimlar paneli: ro‘yxat (admin, superadmin, omborchi), javob
 * (faqat admin va superadmin, multipart), fayl havolasi, kartada e’tiroz to‘liq ismlar bilan.
 */
describe('AdminInventoryController: qabul aktiga e’tiroz (BE-25 13-tur)', () => {
  const admin = { sub: '3', role: Role.ADMIN } as never;
  const links = new SignedLinkService(
    new ConfigService({ JWT_SECRET: 'test-secret-0123456789abcdef' }),
  );
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  const PDF = Buffer.from('%PDF-1.7\n%%EOF\n');
  const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
  /** multer fayli: nom multer kabi latin1 ko‘rinishida. */
  const upload = (name: string, buffer: Buffer) =>
    ({
      fieldname: 'files',
      originalname: Buffer.from(name, 'utf8').toString('latin1'),
      mimetype: 'application/octet-stream',
      size: buffer.length,
      buffer,
    }) as Express.Multer.File;
  /** Ombor xatosi RMQ dagi kabi (sendRpc qayta tiklaydi). */
  const rpcError = (error: HttpException) =>
    new RpcHttpExceptionFilter().catch(error, {} as never);
  /** Gateway xato javobi (`AllExceptionsFilter`). */
  const body = (error: unknown) => {
    const json = jest.fn();
    new AllExceptionsFilter().catch(
      error as HttpException,
      {
        switchToHttp: () => ({
          getResponse: () => ({ status: () => ({ json }) }),
          getRequest: () => ({ method: 'POST', url: '/admin/inventory' }),
        }),
      } as never,
    );
    return json.mock.calls[0][0] as {
      statusCode: number;
      message: string;
      errorCode?: string;
      details?: Array<{ field: string; error: string }>;
    };
  };
  const stored = (n: number) =>
    ({
      objectKey: `private/inbound-disputes/14/00000000-0000-4000-8000-00000000000${n}.jpg`,
      fileName: `fayl-${n}.jpg`,
      contentType: 'image/jpeg',
      size: 100 + n,
    }) as StoredInboundDisputeFile;
  const attachment = {
    id: '31',
    name: 'qopqoq.jpg',
    contentType: 'image/jpeg',
    size: 8,
  };
  /** Ombor qaytaradigan xom e’tiroz (ismlarsiz, ID lar bilan). */
  const raw = (
    over: Partial<AdminShipmentDisputeDto> = {},
  ): AdminShipmentDisputeDto => ({
    id: '13',
    number: 'E-000013',
    status: InboundDisputeStatus.OPEN,
    text: 'Qopqoqlar sanalmagan',
    createdAt: new Date('2027-01-15T06:20:00.000Z'),
    createdBy: '501',
    createdByName: null,
    attachments: [attachment],
    answer: null,
    shipmentId: '14',
    shipmentNumber: 'PS-000014',
    shipmentStatus: InboundShipmentStatus.DISCREPANCY,
    wholesalerId: '15',
    wholesalerName: null,
    actAt: new Date('2027-01-14T06:40:00.000Z'),
    declaredQty: 63,
    receivedQty: 63,
    defectiveQty: 2,
    ...over,
  });
  const answeredAnswer = {
    text: 'Video tekshirildi',
    at: new Date('2027-01-16T09:30:00.000Z'),
    author: { id: '3', name: null, role: Role.ADMIN },
    attachments: [
      { id: '33', name: 'kadr.png', contentType: 'image/png', size: 20 },
    ],
    actChanged: false,
  };
  const answered = (over: Partial<AdminShipmentDisputeDto> = {}) =>
    raw({
      id: '12',
      number: 'E-000012',
      status: InboundDisputeStatus.ANSWERED,
      answer: answeredAnswer,
      ...over,
    });

  interface Options {
    inventory?: (cmd: string, data: Record<string, unknown>) => unknown;
    catalogFail?: boolean;
    identityFail?: boolean;
    auditFail?: 'throw' | 'error';
  }
  const make = (options: Options = {}) => {
    const inventory = {
      send: jest.fn(
        (pattern: { cmd: string }, data: Record<string, unknown>) =>
          options.inventory
            ? (options.inventory(pattern.cmd, data) as never)
            : of(undefined),
      ),
    };
    const catalog = {
      send: jest.fn(() =>
        options.catalogFail
          ? throwError(() => new Error('katalog yo‘q'))
          : of({
              shops: [{ id: '15', name: 'Gadget Trade MChJ' }],
              products: [],
              variants: [],
            }),
      ),
    };
    const identity = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd === 'identity.audit.log') {
          if (options.auditFail === 'throw') throw new Error('audit yo‘q');
          if (options.auditFail === 'error')
            return throwError(() => new Error('audit yo‘q'));
          return of(undefined);
        }
        return options.identityFail
          ? throwError(() => new Error('identity yo‘q'))
          : of([
              { id: '501', name: 'Akmal Karimov', role: Role.WHOLESALER },
              { id: '3', name: 'Nodira Karimova', role: Role.ADMIN },
            ]);
      }),
    };
    let stores = 0;
    const files = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd === INBOUND_DISPUTE_RPC.STORE_FILE) {
          stores += 1;
          return of(stored(stores));
        }
        return of({ removed: true });
      }),
    };
    return {
      controller: new AdminInventoryController(
        inventory as never,
        identity as never,
        catalog as never,
        files as never,
        links,
      ),
      inventory,
      catalog,
      identity,
      files,
    };
  };
  const cmds = (client: { send: jest.Mock }) =>
    client.send.mock.calls.map(([pattern]) => (pattern as { cmd: string }).cmd);
  const audits = (identity: { send: jest.Mock }) =>
    identity.send.mock.calls
      .filter(([pattern]) => pattern.cmd === 'identity.audit.log')
      .map(([, data]) => data as Record<string, unknown>);
  const removed = (files: { send: jest.Mock }) =>
    files.send.mock.calls
      .filter(([pattern]) => pattern.cmd === INBOUND_DISPUTE_RPC.REMOVE_FILE)
      .map(([, data]) => (data as { objectKey: string }).objectKey);
  const tokenOf = (url: string) => url.split('/').pop()!;

  describe('GET /admin/inventory/shipment-disputes', () => {
    it('filtrlar omborga o‘zgarmay; optovik nomi, yuborgan va javob bergan to‘liq ismi — bittadan so‘rovda; ID lar qoladi', async () => {
      const page = {
        items: [raw(), answered()],
        total: 2,
        page: 2,
        limit: 10,
      };
      const { controller, inventory, catalog, identity } = make({
        inventory: () => of(page),
      });
      const result = await controller.shipmentDisputes({
        status: InboundDisputeStatus.OPEN,
        wholesalerId: '15',
        page: 2,
        limit: 10,
      });
      expect(inventory.send).toHaveBeenCalledWith(
        { cmd: INBOUND_DISPUTE_RPC.LIST },
        { status: 'OPEN', wholesalerId: '15', page: 2, limit: 10 },
      );
      expect(result).toMatchObject({ total: 2, page: 2, limit: 10 });
      expect(result.items[0]).toEqual({
        ...raw(),
        wholesalerName: 'Gadget Trade MChJ',
        createdByName: 'Akmal Karimov',
      });
      expect(result.items[1].answer).toEqual({
        ...answeredAnswer,
        author: { id: '3', name: 'Nodira Karimova', role: Role.ADMIN },
      });
      expect(catalog.send).toHaveBeenCalledTimes(1);
      expect(catalog.send).toHaveBeenCalledWith(
        { cmd: CATALOG_DISPLAY_LOOKUP },
        { shopIds: ['15'] },
      );
      expect(identity.send).toHaveBeenCalledTimes(1);
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: IDENTITY_USER_NAMES },
        { ids: ['501', '3'] },
      );
      // filtrsiz — null (hammasi, ochiqlari tepada — ombor tartibi)
      await controller.shipmentDisputes({ page: 1, limit: 20 });
      expect(inventory.send).toHaveBeenLastCalledWith(
        { cmd: INBOUND_DISPUTE_RPC.LIST },
        { status: null, wholesalerId: null, page: 1, limit: 20 },
      );
    });

    it('katalog yoki identity javob bermasa — ro‘yxat baribir, nomlar null; bo‘sh ro‘yxatda nom so‘ralmaydi; ombor 400 o‘zgarmay', async () => {
      for (const fail of ['catalogFail', 'identityFail'] as const) {
        const { controller } = make({
          inventory: () =>
            of({ items: [answered()], total: 1, page: 1, limit: 20 }),
          [fail]: true,
        });
        const [item] = (
          await controller.shipmentDisputes({ page: 1, limit: 20 })
        ).items;
        expect(item.number).toBe('E-000012');
        if (fail === 'catalogFail') expect(item.wholesalerName).toBeNull();
        else {
          expect(item.createdByName).toBeNull();
          expect(item.answer?.author).toEqual({
            id: '3',
            name: null,
            role: Role.ADMIN,
          });
        }
      }
      const empty = make({
        inventory: () => of({ items: [], total: 0, page: 1, limit: 20 }),
      });
      await expect(
        empty.controller.shipmentDisputes({ page: 1, limit: 20 }),
      ).resolves.toMatchObject({ items: [], total: 0 });
      expect(empty.catalog.send).not.toHaveBeenCalled();
      expect(empty.identity.send).not.toHaveBeenCalled();
      const invalid = make({
        inventory: () =>
          rpcError(
            new BadRequestException({
              message: 'status — OPEN, ANSWERED dan biri',
              details: [
                { field: 'status', error: 'status — OPEN, ANSWERED dan biri' },
              ],
            }),
          ),
      });
      const error = await invalid.controller
        .shipmentDisputes({ page: 1, limit: 20 })
        .catch((e: unknown) => e);
      expect(body(error)).toMatchObject({
        statusCode: 400,
        details: [{ field: 'status' }],
      });
    });

    it('so‘rov parametrlari (global ValidationPipe): status — OPEN, ANSWERED; wholesalerId — musbat son; limit ≤ 100; sukut 1/20', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      });
      const check = (query: Record<string, unknown>) =>
        pipe
          .transform(query, {
            type: 'query',
            metatype: AdminShipmentDisputeQueryDto,
          })
          .catch((e: unknown) => e);
      const messages = async (query: Record<string, unknown>) =>
        ((await check(query)) as BadRequestException).getResponse() as {
          message: string[];
        };
      expect((await messages({ status: 'CLOSED' })).message).toEqual([
        'status — OPEN, ANSWERED dan biri',
      ]);
      expect((await messages({ wholesalerId: '0' })).message).toEqual([
        'wholesalerId musbat son bo‘lishi kerak',
      ]);
      expect((await messages({ limit: '101' })).message).toHaveLength(1);
      await expect(check({})).resolves.toMatchObject({ page: 1, limit: 20 });
      await expect(
        check({ status: 'ANSWERED', wholesalerId: '15', page: '2' }),
      ).resolves.toMatchObject({ status: 'ANSWERED', page: 2, limit: 20 });
    });
  });

  describe('postavka kartasida e’tiroz (GET /admin/inventory/shipments/{id})', () => {
    const shipment = (over: Record<string, unknown> = {}) => ({
      id: '14',
      wholesalerId: '15',
      status: 'DISCREPANCY',
      declaredBy: '501',
      receivedBy: '5',
      inTransitBy: null,
      items: [],
      disputeUntil: new Date('2027-01-28T06:40:00.000Z'),
      dispute: {
        ...answered(),
      },
      ...over,
    });

    it('to‘liq ismlar (yuborgan — optovik foydalanuvchisi, javob — xodim), ID lar qoladi; bitta ism so‘rovi; muddat o‘zgarmaydi', async () => {
      const { dispute: _ignored, ...card } = shipment();
      const disputeOnly = {
        id: '12',
        number: 'E-000012',
        status: InboundDisputeStatus.ANSWERED,
        text: 'Qopqoqlar sanalmagan',
        createdAt: new Date('2027-01-15T06:20:00.000Z'),
        createdBy: '501',
        createdByName: null,
        attachments: [attachment],
        answer: answeredAnswer,
      };
      const { controller, identity } = make({
        inventory: () => of({ ...card, dispute: disputeOnly }),
      });
      const result = await controller.shipment('14');
      expect(result.dispute).toEqual({
        ...disputeOnly,
        createdByName: 'Akmal Karimov',
        answer: {
          ...answeredAnswer,
          author: { id: '3', name: 'Nodira Karimova', role: Role.ADMIN },
        },
      });
      expect(result.disputeUntil).toEqual(new Date('2027-01-28T06:40:00.000Z'));
      expect(identity.send).toHaveBeenCalledTimes(1);
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: IDENTITY_USER_NAMES },
        { ids: ['501', '5', '3'] },
      );
    });

    it('e’tiroz yo‘q — null; identity javob bermasa — ismlar null; ro‘yxatda `dispute` kaliti qo‘shilmaydi', async () => {
      await expect(
        make({
          inventory: () => of(shipment({ dispute: null })),
        }).controller.shipment('14'),
      ).resolves.toMatchObject({ dispute: null });
      const offline = await make({
        inventory: () => of(shipment()),
        identityFail: true,
      }).controller.shipment('14');
      expect(offline.dispute).toMatchObject({
        createdBy: '501',
        createdByName: null,
        answer: { author: { id: '3', name: null, role: Role.ADMIN } },
      });
      const { dispute: _omit, ...listed } = shipment();
      const page = await make({
        inventory: () =>
          of({ items: [listed], total: 1, page: 1, limit: 20, counts: {} }),
      }).controller.shipments({} as never);
      expect(Object.keys(page.items[0])).not.toContain('dispute');
    });
  });

  describe('POST /admin/inventory/shipments/{id}/dispute/answer', () => {
    const answering = (over: Options = {}) =>
      make({
        inventory: (cmd, data) => {
          if (cmd === INBOUND_DISPUTE_RPC.ANSWER_CHECK)
            return of({ shipmentId: '14', disputeId: '12' });
          if (cmd === INBOUND_DISPUTE_RPC.ANSWER)
            return of(
              answered({
                answer: {
                  ...answeredAnswer,
                  attachments: (
                    (data.files as StoredInboundDisputeFile[]) ?? []
                  ).map((file, i) => ({
                    id: String(40 + i),
                    name: file.fileName,
                    contentType: file.contentType,
                    size: file.size,
                  })),
                },
              }),
            );
          return of(undefined);
        },
        ...over,
      });

    it('ANSWER_CHECK → STORE (ketma-ket, navbatda diskka yozilmaydi, deadline) → ANSWER (rol — JWT dan); javob ismlar bilan; audit', async () => {
      const { controller, inventory, files, identity } = answering();
      const before = Date.now();
      const result = await controller.answerDispute(
        '14',
        { text: '  Video tekshirildi  ' },
        [upload('kadr.jpg', JPEG), upload('Акт №2.pdf', PDF)],
        admin,
        '10.0.0.3',
      );
      const after = Date.now();
      expect(cmds(inventory)).toEqual([
        INBOUND_DISPUTE_RPC.ANSWER_CHECK,
        INBOUND_DISPUTE_RPC.ANSWER,
      ]);
      expect(inventory.send.mock.calls[0][1]).toEqual({
        shipmentId: '14',
        text: '  Video tekshirildi  ',
      });
      const storeCalls = files.send.mock.calls as unknown as Array<
        [{ cmd: string }, { data: Record<string, unknown>; options: unknown }]
      >;
      expect(storeCalls.map(([pattern]) => pattern.cmd)).toEqual([
        INBOUND_DISPUTE_RPC.STORE_FILE,
        INBOUND_DISPUTE_RPC.STORE_FILE,
      ]);
      expect(storeCalls[0][1]).toMatchObject({
        data: {
          shipmentId: '14',
          fileName: 'kadr.jpg',
          base64: JPEG.toString('base64'),
        },
        options: { persistent: false },
      });
      expect(storeCalls[1][1].data.fileName).toBe('Акт №2.pdf');
      const answerCall = inventory.send.mock.calls[1][1];
      expect(answerCall).toEqual({
        shipmentId: '14',
        actorId: '3',
        actorRole: Role.ADMIN,
        text: '  Video tekshirildi  ',
        files: [stored(1), stored(2)],
        deadline: expect.any(Number),
      });
      expect(answerCall.deadline as number).toBeGreaterThanOrEqual(
        before + RPC_TIMEOUT_MS - DISPUTE_RPC_MARGIN_MS,
      );
      expect(answerCall.deadline as number).toBeLessThanOrEqual(
        after + RPC_TIMEOUT_MS - DISPUTE_RPC_MARGIN_MS,
      );
      expect(result).toMatchObject({
        id: '12',
        status: InboundDisputeStatus.ANSWERED,
        wholesalerName: 'Gadget Trade MChJ',
        createdByName: 'Akmal Karimov',
        answer: {
          author: { id: '3', name: 'Nodira Karimova', role: Role.ADMIN },
          attachments: [
            { id: '40', name: 'fayl-1.jpg' },
            { id: '41', name: 'fayl-2.jpg' },
          ],
          actChanged: false,
        },
      });
      expect(audits(identity)).toEqual([
        {
          actorId: '3',
          action: 'inventory.inbound.dispute.answer',
          entityType: 'InboundShipment',
          entityId: '14',
          meta: { disputeId: '12', files: 2, ip: '10.0.0.3' },
        },
      ]);
      expect(removed(files)).toEqual([]);
    });

    it('superadmin — actorRole SUPERADMIN; faylsiz — STORE yo‘q, ANSWER files [] bilan', async () => {
      const { controller, inventory, files } = answering();
      await controller.answerDispute(
        '14',
        { text: 'Javob' },
        undefined,
        { sub: '2', role: Role.SUPERADMIN } as never,
        '',
      );
      expect(files.send).not.toHaveBeenCalled();
      expect(inventory.send.mock.calls[1][1]).toMatchObject({
        actorId: '2',
        actorRole: Role.SUPERADMIN,
        files: [],
      });
    });

    it('ANSWER_CHECK xatosi (404 postavka, 404 e’tiroz, 409 javob bor, 400 matn) — o‘zgarmay; fayl saqlanmaydi, audit yo‘q', async () => {
      for (const error of [
        new NotFoundException(INBOUND_DISPUTE_MESSAGES.SHIPMENT_NOT_FOUND),
        new NotFoundException(INBOUND_DISPUTE_MESSAGES.DISPUTE_NOT_FOUND),
        new ConflictException(INBOUND_DISPUTE_MESSAGES.ALREADY_ANSWERED),
        new BadRequestException({
          message: INBOUND_DISPUTE_MESSAGES.ANSWER_REQUIRED,
          details: [
            { field: 'text', error: INBOUND_DISPUTE_MESSAGES.ANSWER_REQUIRED },
          ],
        }),
      ]) {
        const { controller, inventory, files, identity } = make({
          inventory: () => rpcError(error),
        });
        const failed = await controller
          .answerDispute('14', { text: '' }, [upload('a.jpg', JPEG)], admin, '')
          .catch((e: unknown) => e);
        expect(body(failed)).toMatchObject({
          statusCode: error.getStatus(),
          message: error.message,
        });
        expect(cmds(inventory)).toEqual([INBOUND_DISPUTE_RPC.ANSWER_CHECK]);
        expect(files.send).not.toHaveBeenCalled();
        expect(audits(identity)).toEqual([]);
      }
    });

    it('fayl oldindan tekshiruvi: GIF «.jpg» nomi bilan — 400 FILE_TYPE_INVALID (nom xabarda), STORE va ANSWER yo‘q', async () => {
      const { controller, inventory, files } = answering();
      const failed = await controller
        .answerDispute(
          '14',
          { text: 'Javob' },
          [upload('kadr.jpg', JPEG), upload('rasm.jpg', GIF)],
          admin,
          '',
        )
        .catch((e: unknown) => e);
      expect(body(failed)).toMatchObject({
        statusCode: 400,
        errorCode: 'FILE_TYPE_INVALID',
        message: '«rasm.jpg» — JPG, PNG yoki PDF emas',
        details: [{ field: 'files' }],
      });
      expect(files.send).not.toHaveBeenCalled();
      expect(cmds(inventory)).toEqual([INBOUND_DISPUTE_RPC.ANSWER_CHECK]);
    });

    it('ANSWER rad etsa (409 ikkinchi javob, 503 kechikdi) — saqlangan fayllar o‘chiriladi, audit yo‘q', async () => {
      for (const error of [
        new ConflictException(INBOUND_DISPUTE_MESSAGES.ALREADY_ANSWERED),
        new ServiceUnavailableException(INBOUND_DISPUTE_MESSAGES.LATE),
      ]) {
        const { controller, files, identity } = make({
          inventory: (cmd) =>
            cmd === INBOUND_DISPUTE_RPC.ANSWER_CHECK
              ? of({ shipmentId: '14', disputeId: '12' })
              : rpcError(error),
        });
        const failed = await controller
          .answerDispute(
            '14',
            { text: 'Javob' },
            [upload('1.jpg', JPEG), upload('2.pdf', PDF)],
            admin,
            '',
          )
          .catch((e: unknown) => e);
        expect(body(failed).statusCode).toBe(error.getStatus());
        expect(removed(files)).toEqual([
          stored(1).objectKey,
          stored(2).objectKey,
        ]);
        expect(audits(identity)).toEqual([]);
      }
    });

    it('ANSWER javobi kelmasa (504, 500) — fayllar qoladi, «noma’lum» audit (e’tiroz ID si tekshiruvdan)', async () => {
      for (const error of [
        'timeout' as const,
        new InternalServerErrorException('ulanish uzildi'),
      ]) {
        const { controller, files, identity } = make({
          inventory: (cmd) =>
            cmd === INBOUND_DISPUTE_RPC.ANSWER_CHECK
              ? of({ shipmentId: '14', disputeId: '12' })
              : error === 'timeout'
                ? throwError(() => new TimeoutError())
                : rpcError(error),
        });
        const failed = await controller
          .answerDispute(
            '14',
            { text: 'Javob' },
            [upload('1.jpg', JPEG)],
            admin,
            '10.0.0.4',
          )
          .catch((e: unknown) => e);
        expect(body(failed).statusCode).toBe(error === 'timeout' ? 504 : 500);
        expect(removed(files)).toEqual([]);
        expect(audits(identity)).toEqual([
          {
            actorId: '3',
            action: 'inventory.inbound.dispute.answer',
            entityType: 'InboundShipment',
            entityId: '14',
            meta: { disputeId: '12', files: 1, unknown: true, ip: '10.0.0.4' },
          },
        ]);
      }
    });

    it('tana (global ValidationPipe): `actChanged` — 400 «should not exist»; matn massiv — 400; matnsiz — o‘tadi (xizmat 400 beradi)', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      });
      const run = (value: Record<string, unknown>) =>
        pipe.transform(Object.assign(Object.create(null), value), {
          type: 'body',
          metatype: AdminShipmentDisputeAnswerCreateDto,
        });
      const extra = await run({ text: 'x', actChanged: 'true' }).catch(
        (e: unknown) => e,
      );
      expect(body(extra)).toMatchObject({
        statusCode: 400,
        details: [
          {
            field: 'actChanged',
            error: 'property actChanged should not exist',
          },
        ],
      });
      await expect(run({ text: ['a', 'b'] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(run({})).resolves.toEqual({});
    });

    it('yo‘l metadata: faqat ADMIN va SUPERADMIN (omborchi — 403), 200, DisputeUploadInterceptor (multer + o‘zbekcha xatolar)', () => {
      const handler = AdminInventoryController.prototype.answerDispute;
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
        Role.ADMIN,
        Role.SUPERADMIN,
      ]);
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
      expect(Reflect.getMetadata(INTERCEPTORS_METADATA, handler)).toEqual([
        DisputeUploadInterceptor,
      ]);
    });

    it('Swagger misoli — xom javobdan ismlar bilan (withDisputeNames) o‘zgarmay chiqadi', async () => {
      const example = ADMIN_SHIPMENT_DISPUTE_ANSWERED_EXAMPLE;
      const { controller } = make({
        inventory: (cmd) =>
          cmd === INBOUND_DISPUTE_RPC.ANSWER_CHECK
            ? of({ shipmentId: '14', disputeId: '12' })
            : of({
                ...example,
                wholesalerName: null,
                createdByName: null,
                answer: {
                  ...example.answer!,
                  author: { ...example.answer!.author!, name: null },
                },
              }),
      });
      await expect(
        controller.answerDispute('14', { text: 'Javob' }, [], admin, ''),
      ).resolves.toEqual(example);
      expect(ADMIN_SHIPMENT_DISPUTES_PAGE_EXAMPLE.items[0].answer).toBeNull();
    });
  });

  describe('POST /admin/inventory/shipments/{id}/dispute/files/{fileId}/link', () => {
    const file = (over: Record<string, unknown> = {}) => ({
      id: '31',
      disputeId: '12',
      shipmentId: '14',
      wholesalerId: '15',
      side: 'WHOLESALER',
      objectKey:
        'private/inbound-disputes/14/00000000-0000-4000-8000-000000000001.jpg',
      fileName: 'qopqoq.jpg',
      contentType: 'image/jpeg',
      size: 8,
      ...over,
    });

    it('fayl shu postavka e’tirozidan (ikkala tomon) — imzolangan havola `dispute-file`; audit (fayl, tomon, IP)', async () => {
      const { controller, inventory, identity } = make({
        inventory: () => of(file({ id: '33', side: 'STAFF' })),
      });
      const link = await controller.disputeFileLink(
        '14',
        '33',
        { sub: '5', role: Role.WAREHOUSE } as never,
        '10.0.0.5',
      );
      expect(inventory.send).toHaveBeenCalledWith(
        { cmd: INBOUND_DISPUTE_RPC.FILE_GET },
        { fileId: '33', shipmentId: '14' },
      );
      expect(links.verify(tokenOf(link.url))).toEqual({
        t: 'dispute-file',
        id: '33',
      });
      expect(audits(identity)).toEqual([
        {
          actorId: '5',
          action: 'inventory.inbound.dispute.file.link',
          entityType: 'InboundShipment',
          entityId: '14',
          meta: { fileId: '33', side: 'STAFF', ip: '10.0.0.5' },
        },
      ]);
    });

    it('audit yozilmasa ham (xato yoki darhol tashlangan) — havola beriladi', async () => {
      for (const auditFail of ['error', 'throw'] as const) {
        const { controller } = make({
          inventory: () => of(file()),
          auditFail,
        });
        await expect(
          controller.disputeFileLink('14', '31', admin, ''),
        ).resolves.toMatchObject({ url: expect.any(String) });
      }
    });

    it('boshqa postavkaning fayli yoki yo‘q — 404 «Fayl topilmadi», havola va audit yo‘q', async () => {
      const missing = make({
        inventory: () =>
          rpcError(
            new NotFoundException(INBOUND_DISPUTE_MESSAGES.FILE_NOT_FOUND),
          ),
      });
      const error = await missing.controller
        .disputeFileLink('14', '31', admin, '')
        .catch((e: unknown) => e);
      expect(body(error)).toMatchObject({
        statusCode: 404,
        message: 'Fayl topilmadi',
      });
      expect(audits(missing.identity)).toEqual([]);
      // ikkinchi qavat: ombor boshqa postavka yozuvini qaytarsa ham — 404
      const other = make({ inventory: () => of(file({ shipmentId: '15' })) });
      await expect(
        other.controller.disputeFileLink('14', '31', admin, ''),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(audits(other.identity)).toEqual([]);
    });

    it('yo‘l metadata: sinf rollari (admin, omborchi, superadmin), 200', () => {
      const handler = AdminInventoryController.prototype.disputeFileLink;
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
    });
  });
});
