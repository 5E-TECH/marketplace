import { Readable } from 'node:stream';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  HTTP_CODE_METADATA,
  INTERCEPTORS_METADATA,
} from '@nestjs/common/constants';
import { lastValueFrom, of, throwError, TimeoutError } from 'rxjs';
import {
  AllExceptionsFilter,
  INBOUND_DISPUTE_MESSAGES,
  INBOUND_DISPUTE_RPC,
  INBOUND_RPC,
  InboundDisputeStatus,
  PRIVATE_DOCUMENT_MAX_BYTES,
  Role,
  RPC_TIMEOUT_MS,
  RpcHttpExceptionFilter,
  ShipmentDisputeDto,
  ShopStatus,
  StoredInboundDisputeFile,
  WHOLESALER_CABINET_RPC,
  WholesalerShipmentDisputeCreateDto,
} from '@app/common';
import {
  checkDisputeUploads,
  DISPUTE_RPC_MARGIN_MS,
  DISPUTE_UPLOAD_MESSAGES,
  DisputeUploadInterceptor,
  isRejected,
  translateDisputeUploadError,
} from './dispute-uploads';
import {
  DISPUTE_IMPERSONATION_MESSAGE,
  WholesalerShipmentsController,
} from './wholesaler-shipments.controller';
import {
  WHOLESALER_SHIPMENT_DISPUTE_ANSWERED_EXAMPLE,
  WHOLESALER_SHIPMENT_DISPUTE_EXAMPLE,
} from './wholesaler.examples';
import { cabinetDispute } from './wholesaler-views';
import { SignedLinkService } from './signed-link';

/**
 * BE-25 13-tur (FE-23 §6.5): optovik qabul aktiga e’tiroz — gateway. Ombor, file-service va identity — soxta ClientProxy;
 * multipart — haqiqiy multer (DisputeUploadInterceptor) orqali.
 */

const user = { sub: '501', role: Role.WHOLESALER } as never;
const MiB10 = PRIVATE_DOCUMENT_MAX_BYTES;

const PDF = (size = 64) => {
  const body = Buffer.alloc(size, 0x20);
  body.write('%PDF-1.7\n');
  return body;
};
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');

/** multer fayli: nom multer kabi latin1 ko‘rinishida. */
const upload = (name: string, buffer: Buffer) =>
  ({
    fieldname: 'files',
    originalname: Buffer.from(name, 'utf8').toString('latin1'),
    mimetype: 'image/jpeg',
    size: buffer.length,
    buffer,
  }) as Express.Multer.File;

/** Ombor xatosi RMQ dagi kabi — RpcHttpExceptionFilter seriyalagan ko‘rinishda (sendRpc qayta tiklaydi). */
const rpcError = (error: HttpException) =>
  new RpcHttpExceptionFilter().catch(error, {} as never);

/** Gateway xato javobi (`AllExceptionsFilter`) — frontend `message` ni ko‘rsatadi, `details` ni o‘qiydi. */
function body(error: unknown) {
  const json = jest.fn();
  new AllExceptionsFilter().catch(
    error as HttpException,
    {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json }) }),
        getRequest: () => ({
          method: 'POST',
          url: '/wholesaler/shipments/9/disputes',
        }),
      }),
    } as never,
  );
  return json.mock.calls[0][0] as {
    statusCode: number;
    message: string;
    errorCode: string;
    details?: Array<{ field: string; error: string }>;
  };
}

/** Ombor qaytaradigan xom e’tiroz (ID lar bilan). */
const rawDispute = (
  over: Partial<ShipmentDisputeDto> = {},
): ShipmentDisputeDto => ({
  id: '12',
  number: 'E-000012',
  status: InboundDisputeStatus.OPEN,
  text: 'Qopqoqlar sanalmagan',
  createdAt: new Date('2027-01-15T06:20:00.000Z'),
  createdBy: '501',
  createdByName: null,
  attachments: [],
  answer: null,
  ...over,
});

const stored = (n: number, contentType = 'image/jpeg') =>
  ({
    objectKey: `private/inbound-disputes/9/00000000-0000-4000-8000-00000000000${n}.jpg`,
    fileName: `fayl-${n}.jpg`,
    contentType,
    size: 100 + n,
  }) as StoredInboundDisputeFile;

interface MakeOptions {
  shopStatus?: ShopStatus;
  noRecord?: boolean;
  checkError?: HttpException;
  createError?: HttpException | 'timeout';
  /** STORE shu tartib raqamida (1 dan) xato beradi. */
  storeFailsAt?: number;
  storeError?: HttpException;
  created?: ShipmentDisputeDto;
}

const make = (options: MakeOptions = {}) => {
  const catalog = {
    send: jest.fn(() =>
      options.noRecord
        ? throwError(() => new NotFoundException('Optovik topilmadi'))
        : of({ id: '15', status: options.shopStatus ?? ShopStatus.ACTIVE }),
    ),
  };
  const inventory = {
    send: jest.fn(
      (pattern: { cmd: string }, data: { files?: unknown[] } | undefined) => {
        if (pattern.cmd === INBOUND_DISPUTE_RPC.CHECK)
          return options.checkError
            ? rpcError(options.checkError)
            : of({ shipmentId: '9' });
        if (pattern.cmd === INBOUND_DISPUTE_RPC.CREATE) {
          if (options.createError === 'timeout')
            return throwError(() => new TimeoutError());
          if (options.createError) return rpcError(options.createError);
          return of(
            options.created ??
              rawDispute({
                attachments: (data?.files ?? []).map((file, i) => ({
                  id: String(31 + i),
                  name: (file as StoredInboundDisputeFile).fileName,
                  contentType: (file as StoredInboundDisputeFile).contentType,
                  size: (file as StoredInboundDisputeFile).size,
                })),
              }),
          );
        }
        return of(undefined);
      },
    ),
  };
  let stores = 0;
  const files = {
    send: jest.fn((pattern: { cmd: string }) => {
      if (pattern.cmd === INBOUND_DISPUTE_RPC.STORE_FILE) {
        stores += 1;
        if (stores === options.storeFailsAt)
          return rpcError(
            options.storeError ?? new ServiceUnavailableException('MinIO yo‘q'),
          );
        return of(stored(stores));
      }
      return of({ removed: true });
    }),
  };
  const identity = { send: jest.fn(() => of(undefined)) };
  return {
    controller: new WholesalerShipmentsController(
      catalog as never,
      inventory as never,
      identity as never,
      files as never,
      {} as never,
    ),
    catalog,
    inventory,
    files,
    identity,
  };
};

const cmds = (client: { send: jest.Mock }) =>
  client.send.mock.calls.map(([pattern]) => (pattern as { cmd: string }).cmd);
const removed = (files: { send: jest.Mock }) =>
  files.send.mock.calls
    .filter(([pattern]) => pattern.cmd === INBOUND_DISPUTE_RPC.REMOVE_FILE)
    .map(([, data]) => (data as { objectKey: string }).objectKey);
const audits = (identity: { send: jest.Mock }) =>
  identity.send.mock.calls
    .filter(([pattern]) => pattern.cmd === 'identity.audit.log')
    .map(([, data]) => data as Record<string, unknown>);

describe('BE-25 13-tur (FE-23 §6.5): POST /wholesaler/shipments/{id}/disputes', () => {
  it('ikki fayl: CHECK → STORE (ketma-ket, nom UTF-8, navbatda diskka yozilmaydi, deadline) → CREATE; 201 — kabinet ko‘rinishi; audit', async () => {
    const { controller, catalog, inventory, files, identity } = make();
    const before = Date.now();
    const result = await controller.dispute(
      '9',
      { text: '  Qopqoqlar sanalmagan  ' },
      [upload('qopqoq.jpg', JPEG), upload('Юк хати ʻ1.pdf', PDF())],
      user,
      '10.0.0.7',
    );
    const after = Date.now();
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.ME },
      { ownerUserId: '501' },
    );
    expect(cmds(inventory)).toEqual([
      INBOUND_DISPUTE_RPC.CHECK,
      INBOUND_DISPUTE_RPC.CREATE,
    ]);
    // matn o‘zgarmay — qirqish va NUL ombor qoidasi
    expect(inventory.send.mock.calls[0][1]).toEqual({
      shipmentId: '9',
      wholesalerId: '15',
      text: '  Qopqoqlar sanalmagan  ',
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
        shipmentId: '9',
        fileName: 'qopqoq.jpg',
        base64: JPEG.toString('base64'),
      },
      options: { persistent: false },
    });
    expect(storeCalls[1][1].data.fileName).toBe('Юк хати ʻ1.pdf');
    for (const [, record] of storeCalls) {
      const deadline = record.data.deadline as number;
      expect(deadline).toBeGreaterThanOrEqual(
        before + RPC_TIMEOUT_MS - DISPUTE_RPC_MARGIN_MS,
      );
      expect(deadline).toBeLessThanOrEqual(
        after + RPC_TIMEOUT_MS - DISPUTE_RPC_MARGIN_MS,
      );
    }
    expect(inventory.send.mock.calls[1][1]).toEqual({
      shipmentId: '9',
      wholesalerId: '15',
      actorId: '501',
      text: '  Qopqoqlar sanalmagan  ',
      files: [stored(1), stored(2)],
      deadline: expect.any(Number),
    });
    expect(result).toEqual({
      id: '12',
      number: 'E-000012',
      status: InboundDisputeStatus.OPEN,
      text: 'Qopqoqlar sanalmagan',
      createdAt: new Date('2027-01-15T06:20:00.000Z'),
      createdBy: null,
      createdByName: null,
      attachments: [
        { id: '31', name: 'fayl-1.jpg', contentType: 'image/jpeg', size: 101 },
        { id: '32', name: 'fayl-2.jpg', contentType: 'image/jpeg', size: 102 },
      ],
      answer: null,
    });
    expect(audits(identity)).toEqual([
      {
        actorId: '501',
        action: 'inventory.inbound.dispute',
        entityType: 'InboundShipment',
        entityId: '9',
        meta: {
          wholesalerId: '15',
          disputeId: '12',
          number: 'E-000012',
          files: 2,
          ip: '10.0.0.7',
        },
      },
    ]);
    // ism so‘ralmaydi (javob yo‘q); fayl o‘chirilmaydi
    expect(cmds(identity)).toEqual(['identity.audit.log']);
    expect(removed(files)).toEqual([]);
  });

  it('frontend o‘qishi (shipmentCardApi readDispute): JSON da text va createdAt — satr, attachments[].name, answer null', async () => {
    const { controller } = make();
    const json = JSON.parse(
      JSON.stringify(
        await controller.dispute(
          '9',
          { text: 'Qopqoqlar' },
          [upload('qopqoq.jpg', JPEG)],
          user,
          '',
        ),
      ),
    ) as Record<string, unknown>;
    expect(typeof json.text).toBe('string');
    expect(json.createdAt).toBe('2027-01-15T06:20:00.000Z');
    expect(json.attachments).toEqual([
      expect.objectContaining({ name: 'fayl-1.jpg' }),
    ]);
    expect(json.answer).toBeNull();
  });

  it('faylsiz: STORE yo‘q, CREATE files [] bilan; audit files 0', async () => {
    const { controller, inventory, files, identity } = make();
    await expect(
      controller.dispute('9', { text: 'Sanoq xato' }, undefined, user, ''),
    ).resolves.toMatchObject({ attachments: [], createdBy: null });
    expect(files.send).not.toHaveBeenCalled();
    expect(inventory.send.mock.calls[1][1]).toMatchObject({ files: [] });
    expect(audits(identity)[0].meta).toMatchObject({ files: 0 });
  });

  it('superadmin «nomidan kirish» — 403, hech qaysi RPC chaqirilmaydi', async () => {
    const { controller, catalog, inventory, files, identity } = make();
    const failed = await controller
      .dispute(
        '9',
        { text: 'x' },
        [upload('a.jpg', JPEG)],
        { sub: '501', role: Role.WHOLESALER, impersonatedBy: '1' } as never,
        '',
      )
      .catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ForbiddenException);
    expect((failed as Error).message).toBe(DISPUTE_IMPERSONATION_MESSAGE);
    for (const client of [catalog, inventory, files, identity])
      expect(client.send).not.toHaveBeenCalled();
  });

  it('optovik yozuvi yo‘q — 403; faol emas (SUSPENDED, PENDING) — o‘tadi [taklif: holat tekshirilmaydi]', async () => {
    const none = make({ noRecord: true });
    await expect(
      none.controller.dispute('9', { text: 'x' }, [], user, ''),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(none.inventory.send).not.toHaveBeenCalled();
    for (const shopStatus of [ShopStatus.SUSPENDED, ShopStatus.PENDING]) {
      const { controller, inventory } = make({ shopStatus });
      await expect(
        controller.dispute('9', { text: 'x' }, [], user, ''),
      ).resolves.toMatchObject({ id: '12' });
      expect(cmds(inventory)).toEqual([
        INBOUND_DISPUTE_RPC.CHECK,
        INBOUND_DISPUTE_RPC.CREATE,
      ]);
    }
  });

  it('CHECK xatosi (404, 409 ×3, 400 details[text]) — o‘zgarmay qaytadi; fayl saqlanmaydi, CREATE va audit yo‘q', async () => {
    const M = INBOUND_DISPUTE_MESSAGES;
    for (const error of [
      new NotFoundException(M.SHIPMENT_NOT_FOUND),
      new ConflictException(M.NOT_RECEIVED),
      new ConflictException(M.DUPLICATE),
      new ConflictException(M.WINDOW_PASSED),
      new BadRequestException({
        message: M.TEXT_REQUIRED,
        details: [{ field: 'text', error: M.TEXT_REQUIRED }],
      }),
      new BadRequestException({
        message: M.TEXT_TOO_LONG,
        details: [{ field: 'text', error: M.TEXT_TOO_LONG }],
      }),
    ]) {
      const { controller, inventory, files, identity } = make({
        checkError: error,
      });
      const failed = await controller
        .dispute('9', { text: '' }, [upload('a.jpg', JPEG)], user, '')
        .catch((e: unknown) => e);
      expect(body(failed)).toMatchObject({
        statusCode: error.getStatus(),
        message: error.message,
      });
      if (error instanceof BadRequestException)
        expect(body(failed).details).toEqual([
          { field: 'text', error: error.message },
        ]);
      expect(cmds(inventory)).toEqual([INBOUND_DISPUTE_RPC.CHECK]);
      expect(files.send).not.toHaveBeenCalled();
      expect(identity.send).not.toHaveBeenCalled();
    }
  });

  it('oldindan tekshiruv (yuklangan tartibda): bo‘sh — FILE_REQUIRED, GIF «.jpg» nomi bilan — FILE_TYPE_INVALID, 10 MB + 1 — FILE_TOO_LARGE; nom xabarda, details[files]; STORE yo‘q', async () => {
    const cases: Array<[Express.Multer.File[], string, string]> = [
      [
        [upload('qopqoq.jpg', JPEG), upload('bo‘sh.pdf', Buffer.alloc(0))],
        'FILE_REQUIRED',
        '«bo‘sh.pdf» — bo‘sh fayl',
      ],
      [
        [upload('a.jpg', GIF), upload('b.pdf', Buffer.alloc(0))],
        'FILE_TYPE_INVALID',
        '«a.jpg» — JPG, PNG yoki PDF emas',
      ],
      [
        [upload('katta.pdf', PDF(MiB10 + 1))],
        'FILE_TOO_LARGE',
        '«katta.pdf» — 10 MB dan katta',
      ],
    ];
    for (const [uploads, errorCode, message] of cases) {
      const { controller, files, inventory } = make();
      const failed = await controller
        .dispute('9', { text: 'x' }, uploads, user, '')
        .catch((e: unknown) => e);
      expect(body(failed)).toEqual({
        statusCode: 400,
        message,
        errorCode,
        details: [{ field: 'files', error: message }],
      });
      expect(files.send).not.toHaveBeenCalled();
      expect(cmds(inventory)).toEqual([INBOUND_DISPUTE_RPC.CHECK]);
    }
  });

  it('aynan 10 MB — o‘tadi; PNG ham; brauzer MIME hisobga olinmaydi', async () => {
    const { controller, files } = make();
    await controller.dispute(
      '9',
      { text: 'x' },
      [upload('scan.pdf', PDF(MiB10)), upload('rasm.png', PNG)],
      user,
      '',
    );
    expect(cmds(files)).toEqual([
      INBOUND_DISPUTE_RPC.STORE_FILE,
      INBOUND_DISPUTE_RPC.STORE_FILE,
    ]);
  });

  it('xabardagi nom: yo‘lsiz, yo‘nalish va boshqaruv belgilarisiz, 60 belgigacha; xabar 160 dan qisqa', () => {
    const message = (name: string) =>
      body(
        (() => {
          try {
            checkDisputeUploads([upload(name, GIF)]);
          } catch (e) {
            return e;
          }
        })(),
      ).message;
    expect(message('C:\\fakepath\\rasm.gif')).toBe(
      '«rasm.gif» — JPG, PNG yoki PDF emas',
    );
    expect(message('a\u202Efdp.exe\u0007')).toBe(
      '«afdp.exe» — JPG, PNG yoki PDF emas',
    );
    expect(message('')).toBe('«fayl» — JPG, PNG yoki PDF emas');
    const long = message(`${'я'.repeat(200)}.jpg`);
    expect(long).toBe(`«${'я'.repeat(59)}…» — JPG, PNG yoki PDF emas`);
    expect(long.length).toBeLessThan(160);
    // 5 tadan ko‘p (multer chegarasidan o‘tib kelsa ham)
    expect(() =>
      checkDisputeUploads(
        Array.from({ length: 6 }, (_, i) => upload(`${i}.jpg`, JPEG)),
      ),
    ).toThrow(DISPUTE_UPLOAD_MESSAGES.FILES);
  });

  it('3-fayl saqlanmasa — oldingi ikkitasi o‘chiriladi, xato o‘zgarmay qaytadi, CREATE va audit yo‘q', async () => {
    const { controller, inventory, files, identity } = make({
      storeFailsAt: 3,
      storeError: new BadRequestException({
        message: 'Faqat PDF, JPG yoki PNG',
        errorCode: 'FILE_TYPE_INVALID',
      }),
    });
    const failed = await controller
      .dispute(
        '9',
        { text: 'x' },
        [upload('1.jpg', JPEG), upload('2.jpg', JPEG), upload('3.jpg', JPEG)],
        user,
        '',
      )
      .catch((e: unknown) => e);
    expect(body(failed)).toMatchObject({
      statusCode: 400,
      errorCode: 'FILE_TYPE_INVALID',
    });
    expect(removed(files)).toEqual([stored(1).objectKey, stored(2).objectKey]);
    expect(cmds(inventory)).toEqual([INBOUND_DISPUTE_RPC.CHECK]);
    expect(audits(identity)).toEqual([]);
  });

  it('CREATE rad etsa (409, 400 details[files], 503) — hamma fayl o‘chiriladi, xato qaytadi, audit yo‘q; 503 matni — umumiy', async () => {
    for (const error of [
      new ConflictException(INBOUND_DISPUTE_MESSAGES.DUPLICATE),
      new BadRequestException({
        message: INBOUND_DISPUTE_MESSAGES.FILES_INVALID,
        details: [
          { field: 'files', error: INBOUND_DISPUTE_MESSAGES.FILES_INVALID },
        ],
      }),
      new ServiceUnavailableException(INBOUND_DISPUTE_MESSAGES.LATE),
    ]) {
      const { controller, files, identity } = make({ createError: error });
      const failed = await controller
        .dispute(
          '9',
          { text: 'x' },
          [upload('1.jpg', JPEG), upload('2.pdf', PDF())],
          user,
          '',
        )
        .catch((e: unknown) => e);
      expect(body(failed).statusCode).toBe(error.getStatus());
      if (error.getStatus() < 500)
        expect(body(failed).message).toBe(error.message);
      // 5xx matni mijozga chiqmaydi (sendRpc) — holat 503 qoladi
      else
        expect(body(failed).message).toBe(
          'Ichki xato. Birozdan so‘ng qayta urinib ko‘ring',
        );
      expect(removed(files)).toEqual([
        stored(1).objectKey,
        stored(2).objectKey,
      ]);
      expect(audits(identity)).toEqual([]);
    }
  });

  it('CREATE javobi kelmasa (504 vaqt, 500) — fayllar qoladi (yozilgan bo‘lishi mumkin), «noma’lum» audit', async () => {
    for (const createError of [
      'timeout' as const,
      new InternalServerErrorException('ulanish uzildi'),
    ]) {
      const { controller, files, identity } = make({ createError });
      const failed = await controller
        .dispute(
          '9',
          { text: 'x' },
          [upload('1.jpg', JPEG), upload('2.pdf', PDF())],
          user,
          '10.0.0.9',
        )
        .catch((e: unknown) => e);
      expect(body(failed).statusCode).toBe(
        createError === 'timeout' ? 504 : 500,
      );
      expect(removed(files)).toEqual([]);
      expect(audits(identity)).toEqual([
        {
          actorId: '501',
          action: 'inventory.inbound.dispute',
          entityType: 'InboundShipment',
          entityId: '9',
          meta: {
            wholesalerId: '15',
            files: 2,
            unknown: true,
            ip: '10.0.0.9',
          },
        },
      ]);
    }
  });

  it('isRejected: 4xx va 503 — rad (o‘chirish mumkin); 500, 504 va boshqa xato — noma’lum', () => {
    expect(isRejected(new BadRequestException())).toBe(true);
    expect(isRejected(new ConflictException())).toBe(true);
    expect(isRejected(new ServiceUnavailableException())).toBe(true);
    expect(isRejected(new HttpException('x', 504))).toBe(false);
    expect(isRejected(new InternalServerErrorException())).toBe(false);
    expect(isRejected(new Error('x'))).toBe(false);
  });

  it('tana (global ValidationPipe, multer `Object.create(null)` tanasi): ortiqcha maydon — 400 «should not exist»; matn massiv — 400; matnsiz — o‘tadi (xizmat 400 beradi)', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const run = (value: Record<string, unknown>) =>
      pipe.transform(Object.assign(Object.create(null), value), {
        type: 'body',
        metatype: WholesalerShipmentDisputeCreateDto,
      });
    const extra = await run({ text: 'x', foo: '1' }).catch((e: unknown) => e);
    expect(body(extra)).toMatchObject({
      statusCode: 400,
      details: [{ field: 'foo', error: 'property foo should not exist' }],
    });
    await expect(run({ text: ['a', 'b'] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(run({})).resolves.toEqual({});
    await expect(run({ text: 'Sanoq' })).resolves.toEqual({ text: 'Sanoq' });
  });

  it('yo‘l metadata: DisputeUploadInterceptor (multer + tarjima) ulangan', () => {
    expect(
      Reflect.getMetadata(
        INTERCEPTORS_METADATA,
        WholesalerShipmentsController.prototype.dispute,
      ),
    ).toEqual([DisputeUploadInterceptor]);
  });

  it('Swagger misoli — kabinet ko‘rinishi bilan bir xil (cabinetDispute dan o‘zgarmay o‘tadi)', () => {
    for (const example of [
      WHOLESALER_SHIPMENT_DISPUTE_EXAMPLE,
      WHOLESALER_SHIPMENT_DISPUTE_ANSWERED_EXAMPLE,
    ])
      expect(
        cabinetDispute(
          {
            ...example,
            answer: example.answer && {
              ...example.answer,
              author: { id: '3', name: null, role: Role.ADMIN },
            },
          },
          new Map([
            ['3', { id: '3', name: 'Nodira Karimova', role: Role.ADMIN }],
          ]),
        ),
      ).toEqual(example);
  });
});

/** Haqiqiy multer: multipart tanasi soxta so‘rov oqimi bilan. */
describe('BE-25 13-tur (FE-23 §6.5): DisputeUploadInterceptor — multer xatolari o‘zbekcha 400', () => {
  const BOUNDARY = 'elchi-test-boundary';
  type Part = { name: string; filename?: string; content: Buffer | string };
  const multipart = (parts: Part[], { close = true } = {}) =>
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
      Buffer.from(close ? `--${BOUNDARY}--\r\n` : ''),
    ]);
  const request = (
    payload: Buffer,
    contentType = `multipart/form-data; boundary=${BOUNDARY}`,
  ) =>
    Object.assign(Readable.from([payload], { objectMode: false }), {
      headers: {
        'content-type': contentType,
        'content-length': String(payload.length),
      },
    }) as Readable & {
      headers: Record<string, string>;
      files?: Express.Multer.File[];
      body?: Record<string, unknown>;
    };
  const context = (req: object) =>
    ({
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => ({}),
      }),
    }) as never;
  const run = async (req: object, handle = () => of('handled')) =>
    lastValueFrom(
      await new DisputeUploadInterceptor().intercept(context(req), { handle }),
    );
  const fail = (req: object) =>
    run(req).then(
      () => {
        throw new Error('xato kutilgan edi');
      },
      (e: unknown) => body(e),
    );

  it('matn va fayllar o‘qiladi: req.files (yuklangan tartibda, aynan 10 MB ham), req.body.text; handler chaqiriladi', async () => {
    const req = request(
      multipart([
        { name: 'text', content: 'Qopqoqlar ʻsanalmagan' },
        { name: 'files', filename: 'qopqoq.jpg', content: JPEG },
        { name: 'files', filename: 'Юк хати.pdf', content: PDF(MiB10) },
      ]),
    );
    await expect(run(req)).resolves.toBe('handled');
    expect(req.body?.text).toBe('Qopqoqlar ʻsanalmagan');
    expect(req.files?.map((file) => file.size)).toEqual([JPEG.length, MiB10]);
    // multer nomni latin1 deb o‘qiydi — gateway UTF-8 ga qaytaradi
    expect(checkDisputeUploads(req.files).map((file) => file.fileName)).toEqual(
      ['qopqoq.jpg', 'Юк хати.pdf'],
    );
  });

  it('6 ta fayl yoki `files` dan boshqa maydon — 400 details[files]', async () => {
    for (const parts of [
      Array.from({ length: 6 }, (_, i) => ({
        name: 'files',
        filename: `${i}.jpg`,
        content: JPEG,
      })),
      [{ name: 'file', filename: 'a.jpg', content: JPEG }],
      [{ name: 'files[]', filename: 'a.jpg', content: JPEG }],
    ]) {
      expect(await fail(request(multipart(parts)))).toEqual({
        statusCode: 400,
        message: DISPUTE_UPLOAD_MESSAGES.FILES,
        errorCode: 'VALIDATION_ERROR',
        details: [{ field: 'files', error: DISPUTE_UPLOAD_MESSAGES.FILES }],
      });
    }
  });

  it('10 MB + 1 — 400 FILE_TOO_LARGE (413 emas), qaysi fayl ekani xabarda', async () => {
    expect(
      await fail(
        request(
          multipart([
            { name: 'files', filename: 'kichik.jpg', content: JPEG },
            {
              name: 'files',
              filename: 'katta скан.pdf',
              content: PDF(MiB10 + 1),
            },
          ]),
        ),
      ),
    ).toEqual({
      statusCode: 400,
      message: '«katta скан.pdf» — 10 MB dan katta',
      errorCode: 'FILE_TOO_LARGE',
      details: [
        { field: 'files', error: '«katta скан.pdf» — 10 MB dan katta' },
      ],
    });
  });

  it('matn 16 KB dan uzun — 400 details[text]', async () => {
    expect(
      await fail(
        request(
          multipart([{ name: 'text', content: 'a'.repeat(16 * 1024 + 1) }]),
        ),
      ),
    ).toEqual({
      statusCode: 400,
      message: DISPUTE_UPLOAD_MESSAGES.TEXT_TOO_LONG,
      errorCode: 'VALIDATION_ERROR',
      details: [
        { field: 'text', error: DISPUTE_UPLOAD_MESSAGES.TEXT_TOO_LONG },
      ],
    });
  });

  it('maydonlar ko‘p, multipart buzilgan, boundary yo‘q — umumiy 400 (inglizcha matn chiqmaydi)', async () => {
    const malformed = {
      statusCode: 400,
      message: DISPUTE_UPLOAD_MESSAGES.MALFORMED,
      errorCode: 'VALIDATION_ERROR',
    };
    expect(
      await fail(
        request(
          multipart(
            Array.from({ length: 5 }, (_, i) => ({
              name: `f${i}`,
              content: 'x',
            })),
          ),
        ),
      ),
    ).toEqual(malformed);
    expect(
      await fail(
        request(
          multipart([{ name: 'files', filename: 'a.jpg', content: JPEG }], {
            close: false,
          }),
        ),
      ),
    ).toEqual(malformed);
    expect(await fail(request(multipart([]), 'multipart/form-data'))).toEqual(
      malformed,
    );
    // multer har qanday multipart/* ni o‘tkazadi, busboy esa faqat form-data ni — oddiy Error, 500 emas
    for (const type of [
      'multipart/mixed; boundary=x',
      'multipart/related; boundary=x',
    ])
      expect(
        await fail(request(multipart([{ name: 'text', content: 'x' }]), type)),
      ).toEqual(malformed);
  });

  it('handler, ValidationPipe va RPC xatolari tarjima qilinmaydi (faqat multer qadami)', async () => {
    const own = new BadRequestException('Too many files');
    const req = request(multipart([{ name: 'text', content: 'x' }]));
    await expect(run(req, () => throwError(() => own))).rejects.toBe(own);
  });

  it('tarjima jadvali: nomsiz 10 MB, boshqa maydon uzun, MulterError, boshqa xato', () => {
    expect(
      body(translateDisputeUploadError(new PayloadTooLargeException())),
    ).toMatchObject({
      statusCode: 400,
      message: DISPUTE_UPLOAD_MESSAGES.TOO_LARGE,
      errorCode: 'FILE_TOO_LARGE',
    });
    expect(
      body(
        translateDisputeUploadError(
          new BadRequestException('Field value too long - comment'),
        ),
      ).message,
    ).toBe(DISPUTE_UPLOAD_MESSAGES.MALFORMED);
    const nesting = Object.assign(new Error('Field name nesting too deep'), {
      name: 'MulterError',
    });
    expect(body(translateDisputeUploadError(nesting)).message).toBe(
      DISPUTE_UPLOAD_MESSAGES.MALFORMED,
    );
    expect(
      body(
        translateDisputeUploadError(
          new Error('Unsupported content type: multipart/mixed; boundary=x'),
        ),
      ).message,
    ).toBe(DISPUTE_UPLOAD_MESSAGES.MALFORMED);
    const aborted = new Error('Request aborted');
    expect(translateDisputeUploadError(aborted)).toBe(aborted);
  });
});

describe('BE-25 13-tur (FE-23 §6.5): kartadagi e’tiroz — xodim ID si yo‘q, qisqa ism', () => {
  const answered = rawDispute({
    status: InboundDisputeStatus.ANSWERED,
    attachments: [
      { id: '31', name: 'qopqoq.jpg', contentType: 'image/jpeg', size: 10 },
    ],
    answer: {
      text: 'Video tekshirildi',
      at: new Date('2027-01-16T09:30:00.000Z'),
      author: { id: '3', name: null, role: Role.ADMIN },
      attachments: [
        { id: '33', name: 'kadr.png', contentType: 'image/png', size: 20 },
      ],
      actChanged: false,
    },
  });
  const shipment = (over: Record<string, unknown> = {}) => ({
    id: '9',
    wholesalerId: '15',
    status: 'DISCREPANCY',
    declaredBy: '501',
    receivedBy: '12',
    inTransitBy: null,
    items: [],
    disputeUntil: new Date('2027-01-29T06:00:00.000Z'),
    dispute: answered,
    ...over,
  });
  const make = (
    card: Record<string, unknown>,
    identityReply: 'ok' | 'fail' = 'ok',
  ) => {
    const catalog = {
      send: jest.fn(() => of({ id: '15', status: ShopStatus.ACTIVE })),
    };
    const inventory = {
      send: jest.fn((pattern: { cmd: string }) =>
        pattern.cmd === INBOUND_RPC.LIST
          ? of({ items: [card], total: 1, page: 1 })
          : of(card),
      ),
    };
    const identity = {
      send: jest.fn(() =>
        identityReply === 'fail'
          ? throwError(() => new Error('identity yo‘q'))
          : of([
              { id: '12', name: 'Jasur Toshmatov', role: Role.WAREHOUSE },
              { id: '3', name: 'Nodira Karimova', role: Role.ADMIN },
            ]),
      ),
    };
    return {
      controller: new WholesalerShipmentsController(
        catalog as never,
        inventory as never,
        identity as never,
        { send: jest.fn() } as never,
        {} as never,
      ),
      identity,
    };
  };

  it('javob muallifi {id: null, name: «Nodira K.», role}; createdBy null; bitta ism so‘rovi; to‘liq ism va xodim ID si yo‘q', async () => {
    const { controller, identity } = make(shipment());
    const card = await controller.get('9', user);
    expect(card.dispute?.answer?.author).toEqual({
      id: null,
      name: 'Nodira K.',
      role: Role.ADMIN,
    });
    expect(card.dispute?.createdBy).toBeNull();
    expect(card.dispute?.createdByName).toBeNull();
    expect(Object.keys(card.dispute!.answer!).sort()).toEqual([
      'actChanged',
      'at',
      'attachments',
      'author',
      'text',
    ]);
    expect(card.dispute?.answer?.attachments).toEqual([
      { id: '33', name: 'kadr.png', contentType: 'image/png', size: 20 },
    ]);
    expect(card.dispute?.attachments).toEqual(answered.attachments);
    expect(card.disputeUntil).toEqual(new Date('2027-01-29T06:00:00.000Z'));
    expect(JSON.stringify(card.dispute)).not.toMatch(/Karimova|"3"|"501"/);
    expect(identity.send).toHaveBeenCalledTimes(1);
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.user.names' },
      { ids: ['12', '3'] },
    );
  });

  it('identity javob bermasa — muallif {id: null, name: null, role}, karta baribir ochiladi', async () => {
    const { controller } = make(shipment(), 'fail');
    const card = await controller.get('9', user);
    expect(card.dispute?.answer?.author).toEqual({
      id: null,
      name: null,
      role: Role.ADMIN,
    });
    expect(card.receivedByName).toBeNull();
  });

  it('e’tiroz yo‘q — null; ochiq e’tirozda javob null va muallif so‘ralmaydi; ro‘yxatda `dispute` kaliti qo‘shilmaydi', async () => {
    expect(
      (await make(shipment({ dispute: null })).controller.get('9', user))
        .dispute,
    ).toBeNull();
    const open = make(shipment({ dispute: rawDispute(), receivedBy: null }));
    expect((await open.controller.get('9', user)).dispute).toMatchObject({
      answer: null,
      createdBy: null,
    });
    expect(open.identity.send).not.toHaveBeenCalled();
    const { dispute: _omit, ...listed } = shipment();
    const page = await make(listed).controller.list({} as never, user);
    expect(Object.keys(page.items[0])).not.toContain('dispute');
  });
});

/** BE-25 13-tur (FE-23 §6.5): optovik e’tiroz faylini ochadi — o‘z postavkasi, ikkala tomon fayli. */
describe('BE-25 13-tur (FE-23 §6.5): POST /wholesaler/shipments/{id}/dispute/files/{fileId}/link', () => {
  const svc = new SignedLinkService(
    new ConfigService({ JWT_SECRET: 'test-secret-0123456789abcdef' }),
  );
  const record = (over: Record<string, unknown> = {}) => ({
    id: '33',
    disputeId: '12',
    shipmentId: '9',
    wholesalerId: '15',
    side: 'STAFF',
    objectKey:
      'private/inbound-disputes/9/00000000-0000-4000-8000-000000000003.png',
    fileName: 'kadr.png',
    contentType: 'image/png',
    size: 20,
    ...over,
  });
  const setup = (
    options: {
      fileError?: HttpException;
      file?: Record<string, unknown>;
      shopStatus?: ShopStatus;
      noRecord?: boolean;
    } = {},
  ) => {
    const catalog = {
      send: jest.fn(() =>
        options.noRecord
          ? throwError(() => new NotFoundException('Optovik topilmadi'))
          : of({ id: '15', status: options.shopStatus ?? ShopStatus.ACTIVE }),
      ),
    };
    const inventory = {
      send: jest.fn(() =>
        options.fileError
          ? rpcError(options.fileError)
          : of(options.file ?? record()),
      ),
    };
    const identity = { send: jest.fn(() => of(undefined)) };
    return {
      controller: new WholesalerShipmentsController(
        catalog as never,
        inventory as never,
        identity as never,
        { send: jest.fn() } as never,
        svc,
      ),
      inventory,
      identity,
    };
  };
  const tokenOf = (url: string) => url.split('/').pop()!;

  it('o‘z postavkasi: ombor fayl, postavka va optovikni (JWT dan) birga tekshiradi; havola 10 daqiqa, `dispute-file`; audit yo‘q', async () => {
    const { controller, inventory, identity } = setup();
    const link = await controller.disputeFileLink('9', '33', user);
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: INBOUND_DISPUTE_RPC.FILE_GET },
      { fileId: '33', shipmentId: '9', wholesalerId: '15' },
    );
    expect(link.url).toMatch(/^\/api\/v1\/signed-files\/[\w-]+\.[\w-]+$/);
    expect(svc.verify(tokenOf(link.url))).toEqual({
      t: 'dispute-file',
      id: '33',
    });
    expect(Date.parse(link.expiresAt) - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('fayl boshqa postavka yoki optovikniki, yo‘q — ombor 404 «Fayl topilmadi» o‘zgarmay; havola yo‘q', async () => {
    const { controller } = setup({
      fileError: new NotFoundException(INBOUND_DISPUTE_MESSAGES.FILE_NOT_FOUND),
    });
    const error = await controller
      .disputeFileLink('9', '33', user)
      .catch((e: unknown) => e);
    expect(body(error)).toMatchObject({
      statusCode: 404,
      message: 'Fayl topilmadi',
    });
    // ikkinchi qavat: ombor boshqa postavka yoki optovik yozuvini qaytarsa ham — 404
    for (const file of [
      record({ shipmentId: '10' }),
      record({ wholesalerId: '16' }),
    ])
      await expect(
        setup({ file }).controller.disputeFileLink('9', '33', user),
      ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('o‘qish: superadmin «nomidan kirish» va to‘xtatilgan optovik — ochiladi; optovik yozuvi yo‘q — 403', async () => {
    const impersonated = {
      sub: '501',
      role: Role.WHOLESALER,
      impersonatedBy: '1',
    } as never;
    await expect(
      setup().controller.disputeFileLink('9', '33', impersonated),
    ).resolves.toMatchObject({ url: expect.any(String) });
    await expect(
      setup({ shopStatus: ShopStatus.SUSPENDED }).controller.disputeFileLink(
        '9',
        '33',
        user,
      ),
    ).resolves.toMatchObject({ url: expect.any(String) });
    const none = setup({ noRecord: true });
    await expect(
      none.controller.disputeFileLink('9', '33', user),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(none.inventory.send).not.toHaveBeenCalled();
  });

  it('yo‘l: 200 (POST, lekin yaratmaydi)', () => {
    expect(
      Reflect.getMetadata(
        HTTP_CODE_METADATA,
        WholesalerShipmentsController.prototype.disputeFileLink,
      ),
    ).toBe(200);
  });
});
