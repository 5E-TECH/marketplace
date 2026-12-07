import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  INBOUND_DISPUTE_ANSWERED_EVENT,
  INBOUND_DISPUTE_OPENED_EVENT,
  InboundDisputeFileSide,
  InboundDisputeStatus,
  InboundShipmentDto,
  InboundShipmentStatus,
  Role,
  StoredInboundDisputeFile,
} from '@app/common';
import { INVENTORY_DB } from './database';
import { InboundDisputeService } from './inbound-dispute.service';
import { InboundService } from './inbound.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inbound, attention, qoldiq va qaytarib olish integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const W = '25';
/** Admin ro‘yxati testi optovigi (boshqa testlar e’tirozlari aralashmasin). */
const W2 = '27';
const OTHER = '26';
const ACTOR = '501';
const STAFF = '7';
const DAY_MS = 24 * 60 * 60 * 1000;
const TEXT_REQUIRED = 'E’tiroz matnini yozing';

const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** Mahsulot → optovik: 99 — boshqa optovik, 7x — W2, qolgani — W. */
const ownerOf = (productId: string) =>
  productId === '99' ? OTHER : productId.startsWith('7') ? W2 : W;

const EXT = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
} as const;

/** file-service saqlagan fayl ko‘rinishi (shu postavka papkasida). */
const fileOf = (
  shipmentId: string,
  fileName: string,
  contentType: keyof typeof EXT = 'application/pdf',
  size = 1234,
): StoredInboundDisputeFile => ({
  objectKey: `private/inbound-disputes/${shipmentId}/${randomUUID()}.${EXT[contentType]}`,
  fileName,
  contentType,
  size,
});

/**
 * BE-25 13-tur (FE-23 §6.5) haqiqiy PostgreSQL da: qabul aktiga e’tiroz — tekshiruv tartibi (404 → 409 → 409 → 409
 * muddat → 400 matn), fayl ma’lumoti, kechikkan buyruq (503), bir vaqtdagi so‘rovlar, kartada e’tiroz va muddat, javob
 * (faqat admin/superadmin, bitta), admin ro‘yxati, fayl (havola uchun), outbox va jadval CHECK lari.
 */
describeWithPostgres('BE-25 13-tur: qabul aktiga e’tiroz (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let inbound: InboundService;
  let disputes: InboundDisputeService;
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: Record<string, unknown>) => {
      if (pattern.cmd === 'catalog.inventory.products')
        return of(
          (data.productIds as string[]).map((productId) => ({
            productId,
            productName: `Mahsulot ${productId}`,
            variantId: String(Number(productId) + 800),
            sku: `SKU-${productId}`,
            barcode: null,
            wholesalerId: ownerOf(productId),
            isBad: false,
          })),
        );
      throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
    }),
  };

  const declare = (productId = '41', quantity = 10) =>
    inbound.declare({
      wholesalerId: ownerOf(productId),
      expectedAt: inDays(1),
      items: [{ productId, quantity }],
      actorId: '61',
    });
  /** E’lon qilib qabul qiladi: `lines` — mahsulot → [e’lon, kelgan, brak]. */
  const receive = async (
    lines: Record<string, [number, number, number]> = { '41': [10, 9, 1] },
  ): Promise<InboundShipmentDto> => {
    const productIds = Object.keys(lines);
    const declared = await inbound.declare({
      wholesalerId: ownerOf(productIds[0]),
      expectedAt: inDays(1),
      items: productIds.map((productId) => ({
        productId,
        quantity: lines[productId][0],
      })),
      actorId: '61',
    });
    return inbound.receive({
      id: declared.id,
      items: declared.items.map((item) => {
        const [, got, bad] = lines[item.productId];
        return {
          itemId: item.id,
          receivedQty: got,
          defectiveQty: bad,
          cell: 'A-01',
        };
      }),
      actorId: '61',
    });
  };
  const create = (
    shipmentId: string,
    text: unknown = 'Qopqoqlar kam',
    files: unknown = [],
    over: Record<string, unknown> = {},
  ) =>
    disputes.create({
      shipmentId,
      wholesalerId: W,
      actorId: ACTOR,
      text,
      files,
      deadline: Date.now() + 10_000,
      ...over,
    } as never);
  const check = (
    shipmentId: string,
    text: unknown = 'Qopqoqlar kam',
    wholesalerId = W,
  ) => disputes.check({ shipmentId, wholesalerId, text });
  const answer = (
    shipmentId: string,
    text: unknown = 'Video tekshirildi',
    files: unknown = [],
    over: Record<string, unknown> = {},
  ) =>
    disputes.answer({
      shipmentId,
      actorId: STAFF,
      actorRole: Role.ADMIN,
      text,
      files,
      deadline: Date.now() + 10_000,
      ...over,
    } as never);
  const rowsOf = (shipmentId: string) =>
    ds.query(
      `SELECT id::text, wholesaler_id::text AS "wholesalerId", status, text, created_by::text AS "createdBy",
              answer_text AS "answerText", answered_by::text AS "answeredBy", answered_by_role AS "answeredByRole",
              answered_at AS "answeredAt"
         FROM inventory.inbound_dispute WHERE shipment_id = $1 ORDER BY id`,
      [shipmentId],
    ) as Promise<Array<Record<string, unknown>>>;
  const filesOf = (disputeId: string) =>
    ds.query(
      `SELECT side, object_key AS "objectKey", file_name AS "fileName", content_type AS "contentType", size,
              uploaded_by::text AS "uploadedBy"
         FROM inventory.inbound_dispute_file WHERE dispute_id = $1 ORDER BY id`,
      [disputeId],
    ) as Promise<Array<Record<string, unknown>>>;
  const events = (eventType: string, aggregateId?: string) =>
    ds.query(
      `SELECT aggregate_type AS "aggregateType", aggregate_id AS "aggregateId", payload
         FROM inventory.outbox_event
        WHERE event_type = $1 AND ($2::text IS NULL OR aggregate_id = $2::text) ORDER BY id`,
      [eventType, aggregateId ?? null],
    ) as Promise<
      Array<{
        aggregateType: string;
        aggregateId: string;
        payload: Record<string, unknown>;
      }>
    >;
  const counts = async () =>
    (
      (await ds.query(
        `SELECT (SELECT count(*) FROM inventory.inbound_dispute)::int AS disputes,
                (SELECT count(*) FROM inventory.inbound_dispute_file)::int AS files,
                (SELECT count(*) FROM inventory.outbox_event WHERE event_type IN ($1, $2))::int AS events`,
        [INBOUND_DISPUTE_OPENED_EVENT, INBOUND_DISPUTE_ANSWERED_EVENT],
      )) as Array<{ disputes: number; files: number; events: number }>
    )[0];
  const receivedAgo = (shipmentId: string, interval: string) =>
    ds.query(
      `UPDATE inventory.inbound_shipment SET received_at = now() - $2::interval WHERE id = $1`,
      [shipmentId, interval],
    );
  const textError = (error: string) => ({
    status: 400,
    response: { message: error, details: [{ field: 'text', error }] },
  });

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [
      INVENTORY_SCHEMA_TEST_LOCK,
    ]);
    await lock.query('DROP SCHEMA IF EXISTS inventory CASCADE');
    await lock.query('CREATE SCHEMA inventory');
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'inventory',
      entities: INVENTORY_DB.entities as never,
      migrations: INVENTORY_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    inbound = new InboundService(
      ds,
      catalog as never,
      { emit: jest.fn(() => of(undefined)) } as never,
    );
    disputes = new InboundDisputeService(ds);
  }, 300_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  it('farqli akt: 201 E-000001, matn qirqiladi, optovik ko‘chiriladi; fayllar yuklangan tartibda; outbox — matnsiz', async () => {
    const shipment = await receive({ '41': [10, 9, 1] });
    expect(shipment.status).toBe(InboundShipmentStatus.DISCREPANCY);
    const files = [
      fileOf(shipment.id, 'qopqoq.jpg', 'image/jpeg', 245678),
      fileOf(shipment.id, 'yuk-xati.pdf', 'application/pdf', 1024),
      fileOf(shipment.id, 'rasm.png', 'image/png', 5),
    ];
    await expect(check(shipment.id, '  Qopqoqlar kam  ')).resolves.toEqual({
      shipmentId: shipment.id,
    });
    const dispute = await create(shipment.id, '  Qopqoqlar kam  ', files);
    expect(dispute).toEqual({
      id: '1',
      number: 'E-000001',
      status: InboundDisputeStatus.OPEN,
      text: 'Qopqoqlar kam',
      createdAt: expect.any(Date),
      createdBy: ACTOR,
      createdByName: null,
      attachments: [
        {
          id: expect.any(String),
          name: 'qopqoq.jpg',
          contentType: 'image/jpeg',
          size: 245678,
        },
        {
          id: expect.any(String),
          name: 'yuk-xati.pdf',
          contentType: 'application/pdf',
          size: 1024,
        },
        {
          id: expect.any(String),
          name: 'rasm.png',
          contentType: 'image/png',
          size: 5,
        },
      ],
      answer: null,
    });
    const ids = dispute.attachments.map((file) => Number(file.id));
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
    expect(await rowsOf(shipment.id)).toEqual([
      {
        id: '1',
        wholesalerId: W,
        status: 'OPEN',
        text: 'Qopqoqlar kam',
        createdBy: ACTOR,
        answerText: null,
        answeredBy: null,
        answeredByRole: null,
        answeredAt: null,
      },
    ]);
    expect(await filesOf('1')).toEqual(
      files.map((file) => ({
        side: InboundDisputeFileSide.WHOLESALER,
        objectKey: file.objectKey,
        fileName: file.fileName,
        contentType: file.contentType,
        size: file.size,
        uploadedBy: ACTOR,
      })),
    );
    expect(await events(INBOUND_DISPUTE_OPENED_EVENT)).toEqual([
      {
        aggregateType: 'inbound_dispute',
        aggregateId: '1',
        payload: {
          disputeId: '1',
          number: 'E-000001',
          shipmentId: shipment.id,
          shipmentNumber: shipment.number,
          wholesalerId: W,
          files: 3,
          createdAt: dispute.createdAt.toISOString(),
        },
      },
    ]);
  });

  it('farqsiz akt (RECEIVED) ham qabul qilinadi; faylsiz — attachments []', async () => {
    const shipment = await receive({ '42': [5, 5, 0] });
    expect(shipment.status).toBe(InboundShipmentStatus.RECEIVED);
    const dispute = await create(shipment.id, 'Farq yo‘q deyilgan, lekin bor');
    expect(dispute).toMatchObject({
      status: InboundDisputeStatus.OPEN,
      attachments: [],
      answer: null,
    });
    const [event] = await events(INBOUND_DISPUTE_OPENED_EVENT, dispute.id);
    expect(event.payload).toMatchObject({ files: 0 });
    // `files` berilmasa ham — bo‘sh
    const other = await receive({ '43': [5, 5, 0] });
    await expect(
      disputes.create({
        shipmentId: other.id,
        wholesalerId: W,
        actorId: ACTOR,
        text: 'Matn',
        deadline: Date.now() + 10_000,
      }),
    ).resolves.toMatchObject({ attachments: [] });
  });

  it('tartib: boshqaniki/noma’lum — 404 (matn xato bo‘lsa ham) → aktsiz — 409 → takror — 409 → muddat — 409 → matn — 400', async () => {
    const before = await counts();
    const theirs = await receive({ '99': [3, 3, 0] });
    for (const call of [
      () => check(theirs.id, ''),
      () => create(theirs.id, ''),
      () => check('999999', ''),
      () => create('999999', ''),
    ])
      await expect(call()).rejects.toMatchObject({
        status: 404,
        message: 'Postavka topilmadi',
      });

    const declared = await declare('44');
    const inTransit = await declare('44');
    await inbound.inTransit({ id: inTransit.id });
    const cancelled = await declare('44');
    await inbound.cancel({
      id: cancelled.id,
      wholesalerId: W,
      reason: 'Kerak emas',
      actorId: ACTOR,
    });
    for (const id of [declared.id, inTransit.id, cancelled.id]) {
      await expect(check(id, '')).rejects.toMatchObject({
        status: 409,
        message: 'E’tiroz faqat qabul aktiga bildiriladi',
      });
      await expect(create(id, '')).rejects.toMatchObject({
        status: 409,
        message: 'E’tiroz faqat qabul aktiga bildiriladi',
      });
    }

    // muddat: 14 kun + 1 daqiqa — 409; 13 kun 23 soat — o‘tadi
    const old = await receive({ '45': [4, 4, 0] });
    await receivedAgo(old.id, '14 days 1 minute');
    for (const call of [() => check(old.id, ''), () => create(old.id, '')])
      await expect(call()).rejects.toMatchObject({
        status: 409,
        message: 'E’tiroz muddati o‘tgan — akt 14 kun ichida e’tiroz qilinadi',
      });
    const recent = await receive({ '46': [4, 4, 0] });
    await receivedAgo(recent.id, '13 days 23 hours');
    await expect(check(recent.id, '')).rejects.toMatchObject(
      textError(TEXT_REQUIRED),
    );
    const accepted = await create(recent.id, 'Kechroq sezdik');

    // takror: ochiqqa ham, javoblisiga ham; muddati o‘tgan takror — takror xabari
    await answer(recent.id);
    await receivedAgo(recent.id, '20 days');
    for (const call of [() => check(recent.id, ''), () => create(recent.id)])
      await expect(call()).rejects.toMatchObject({
        status: 409,
        message: 'Bu aktga e’tiroz allaqachon yuborilgan',
      });
    const open = await receive({ '47': [4, 3, 0] });
    await create(open.id);
    await expect(create(open.id)).rejects.toMatchObject({
      status: 409,
      message: 'Bu aktga e’tiroz allaqachon yuborilgan',
    });

    // noto‘g‘ri ID — 400 (bazaga yetmaydi, 500 emas)
    for (const shipmentId of ['9999999999999999999', 'x', '0'])
      await expect(check(shipmentId)).rejects.toMatchObject({
        status: 400,
        message: 'Postavka ID si noto‘g‘ri',
      });
    await expect(
      create(recent.id, 'a', [], { actorId: undefined }),
    ).rejects.toMatchObject({ status: 400 });

    // faqat ikki e’tiroz yozildi (accepted va open), har biri bitta hodisa bilan; javob — bitta
    const after = await counts();
    expect(after.disputes - before.disputes).toBe(2);
    expect(after.events - before.events).toBe(3);
    expect(accepted.number).toMatch(/^E-\d{6}$/);
  });

  it('matn: bo‘sh va bo‘shliq — 400 details[text]; 1001 — 400; aynan 1000 — o‘tadi; matn emas — bo‘sh kabi; NUL olib tashlanadi', async () => {
    const shipment = await receive({ '41': [6, 6, 0] });
    // `undefined` — yordamchining standart matniga aylanmasin: to‘g‘ridan-to‘g‘ri, kalitsiz
    await expect(
      disputes.check({ shipmentId: shipment.id, wholesalerId: W } as never),
    ).rejects.toMatchObject(textError(TEXT_REQUIRED));
    for (const text of ['', '   ', '\n\t', null, 5, ['a'], {}])
      for (const call of [
        () => check(shipment.id, text),
        () => create(shipment.id, text),
      ])
        await expect(call()).rejects.toMatchObject(textError(TEXT_REQUIRED));
    for (const call of [
      () => check(shipment.id, 'a'.repeat(1001)),
      () => create(shipment.id, 'a'.repeat(1001)),
    ])
      await expect(call()).rejects.toMatchObject(
        textError('E’tiroz matni 1000 belgigacha'),
      );
    // 1000 belgi + chetidagi bo‘shliqlar — qirqilgandan keyin 1000
    await expect(check(shipment.id, ` ${'ы'.repeat(1000)} `)).resolves.toEqual({
      shipmentId: shipment.id,
    });
    const nul = await receive({ '42': [6, 6, 0] });
    expect((await create(nul.id, 'a\u0000b')).text).toBe('ab');
    const exact = await create(shipment.id, 'ы'.repeat(1000));
    expect(exact.text).toHaveLength(1000);
  });

  it('qator oxiri: brauzer multipart da `\\r\\n` yuboradi — `\\n` deb sanaladi va saqlanadi (e’tiroz 1000, javob 2000); yolg‘iz `\\r` — `\\n`', async () => {
    /** `max` belgi (`\n` bilan sanalganda), har 10-belgi — qator oxiri. */
    const withBreaks = (max: number) =>
      `${'ы'.repeat(9)}\n`.repeat(max / 10 - 1) + 'ы'.repeat(10);
    const crlf = (text: string) => text.replace(/\n/g, '\r\n');
    const lf = withBreaks(1000);
    expect(lf).toHaveLength(1000);
    expect(crlf(lf)).toHaveLength(1099);

    const shipment = await receive({ '41': [6, 6, 0] });
    await expect(check(shipment.id, crlf(lf))).resolves.toEqual({
      shipmentId: shipment.id,
    });
    expect((await create(shipment.id, crlf(lf))).text).toBe(lf);
    expect((await rowsOf(shipment.id))[0].text).toBe(lf);

    // bitta belgi ortiq — baribir 400
    const other = await receive({ '42': [6, 6, 0] });
    for (const call of [
      () => check(other.id, `ы${crlf(lf)}`),
      () => create(other.id, `ы${crlf(lf)}`),
    ])
      await expect(call()).rejects.toMatchObject(
        textError('E’tiroz matni 1000 belgigacha'),
      );
    // yolg‘iz `\r` (eski Mac) va aralash; NUL `\r` bilan `\n` orasida — ikki qator
    expect((await create(other.id, 'a\rb\r\nc\n\rd\r\u0000\ne')).text).toBe(
      'a\nb\nc\n\nd\n\ne',
    );

    // javob: 2000 belgi `\n` bilan, `\r\n` bilan yuborilgan — o‘tadi va `\n` bilan saqlanadi
    const answerLf = withBreaks(2000);
    expect(answerLf).toHaveLength(2000);
    for (const call of [
      () =>
        disputes.answerCheck({
          shipmentId: shipment.id,
          text: `ы${crlf(answerLf)}`,
        }),
      () => answer(shipment.id, `ы${crlf(answerLf)}`),
    ])
      await expect(call()).rejects.toMatchObject(
        textError('Javob matni 2000 belgigacha'),
      );
    await expect(
      disputes.answerCheck({ shipmentId: shipment.id, text: crlf(answerLf) }),
    ).resolves.toMatchObject({ shipmentId: shipment.id });
    expect((await answer(shipment.id, crlf(answerLf))).answer!.text).toBe(
      answerLf,
    );
    expect((await rowsOf(shipment.id))[0].answerText).toBe(answerLf);
    expect((await answer(other.id, ' a\rb\r\n ')).answer!.text).toBe('a\nb');
  });

  it('fayl ma’lumoti: 6 ta, boshqa postavka papkasi, begona papka, GIF, hajm 0 va 10 MB+1, nom, takror kalit — 400; hech narsa yozilmaydi', async () => {
    const shipment = await receive({ '41': [6, 5, 0] });
    const other = await receive({ '42': [6, 6, 0] });
    const good = () => fileOf(shipment.id, 'a.pdf');
    const uuid = randomUUID();
    const same = fileOf(shipment.id, 'b.pdf');
    const cases: unknown[] = [
      Array.from({ length: 6 }, good),
      [fileOf(other.id, 'a.pdf')],
      [{ ...good(), objectKey: `private/wholesaler/${W}/${uuid}.pdf` }],
      [
        {
          ...good(),
          objectKey: `private/inbound-disputes/${shipment.id}/../${other.id}/${uuid}.pdf`,
        },
      ],
      [{ ...good(), contentType: 'image/gif' }],
      [{ ...good(), contentType: 'image/png' }],
      [{ ...good(), size: 0 }],
      [{ ...good(), size: 10 * 1024 * 1024 + 1 }],
      [{ ...good(), size: '10' }],
      [{ ...good(), fileName: '   ' }],
      [{ ...good(), fileName: 'a'.repeat(161) }],
      [{ ...good(), fileName: 'a\u0000.pdf' }],
      [same, same],
      'fayl',
      [null],
    ];
    const before = await counts();
    for (const files of cases)
      await expect(create(shipment.id, 'Matn', files)).rejects.toMatchObject({
        status: 400,
        response: {
          message: 'Fayl ma’lumoti noto‘g‘ri',
          details: [{ field: 'files', error: 'Fayl ma’lumoti noto‘g‘ri' }],
        },
      });
    expect(await counts()).toEqual(before);
    // aynan 5 ta, aynan 10 MB — o‘tadi
    const five = Array.from({ length: 5 }, (_, i) =>
      fileOf(shipment.id, `f${i}.pdf`, 'application/pdf', 10 * 1024 * 1024),
    );
    expect((await create(shipment.id, 'Matn', five)).attachments).toHaveLength(
      5,
    );
    // boshqa e’tirozdagi kalit qayta ishlatilmaydi (UNIQUE) — 400, 500 emas
    await expect(
      create(other.id, 'Matn', [
        {
          ...five[0],
          objectKey: five[0].objectKey.replace(
            `/${shipment.id}/`,
            `/${other.id}/`,
          ),
        },
      ]),
    ).resolves.toBeDefined();
    const third = await receive({ '43': [6, 6, 0] });
    const reused = fileOf(third.id, 'x.pdf');
    await ds.query(
      `INSERT INTO inventory.inbound_dispute_file (dispute_id, side, object_key, file_name, content_type, size, uploaded_by)
       SELECT id, 'STAFF', $2, 'x.pdf', 'application/pdf', 1, 1 FROM inventory.inbound_dispute WHERE shipment_id = $1`,
      [other.id, reused.objectKey],
    );
    await expect(create(third.id, 'Matn', [reused])).rejects.toMatchObject({
      status: 400,
      response: { details: [{ field: 'files' }] },
    });
    expect(await rowsOf(third.id)).toEqual([]);
  });

  it('kechikkan buyruq — 503, yozuv va hodisa yo‘q; bir vaqtdagi uchta — bittasi o‘tadi, ikkitasi 409', async () => {
    const shipment = await receive({ '41': [6, 6, 0] });
    const before = await counts();
    await expect(
      create(shipment.id, 'Matn', [fileOf(shipment.id, 'a.pdf')], {
        deadline: Date.now() - 1,
      }),
    ).rejects.toMatchObject({
      status: 503,
      message: 'So‘rov kech yetib keldi — qayta yuboring',
    });
    await expect(
      create(shipment.id, 'Matn', [], { deadline: undefined }),
    ).rejects.toMatchObject({ status: 503 });
    expect(await counts()).toEqual(before);

    const results = await Promise.allSettled(
      [1, 2, 3].map((n) =>
        create(shipment.id, `Matn ${n}`, [fileOf(shipment.id, `${n}.pdf`)]),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(rejected).toHaveLength(2);
    for (const r of rejected)
      expect(r.reason).toMatchObject({
        status: 409,
        message: 'Bu aktga e’tiroz allaqachon yuborilgan',
      });
    const after = await counts();
    expect(after.disputes - before.disputes).toBe(1);
    expect(after.files - before.files).toBe(1);
    expect(after.events - before.events).toBe(1);
  });

  it('karta: e’tirozsiz — null; keyin fayllar bilan; javobdan keyin — muallif {id, name: null, role}, fayllar tomonga ko‘ra, actChanged false; muddat', async () => {
    const shipment = await receive({ '41': [6, 5, 1] });
    const card = await inbound.get({ id: shipment.id, wholesalerId: W });
    expect(card.dispute).toBeNull();
    expect(card.disputeUntil).toEqual(
      new Date(new Date(card.receivedAt!).getTime() + 14 * DAY_MS),
    );
    expect(card.actAt).toEqual(card.receivedAt);

    const created = await create(shipment.id, 'Qopqoq', [
      fileOf(shipment.id, 'qopqoq.jpg', 'image/jpeg'),
    ]);
    const opened = await inbound.get({ id: shipment.id, wholesalerId: W });
    expect(opened.dispute).toEqual(created);
    expect(opened.disputeUntil).toEqual(card.disputeUntil);

    const answered = await answer(shipment.id, '  Video tekshirildi  ', [
      fileOf(shipment.id, 'video-kadr.png', 'image/png', 77),
      fileOf(shipment.id, 'akt.pdf'),
    ]);
    const final = await inbound.get({ id: shipment.id });
    expect(final.dispute).toEqual({
      ...created,
      status: InboundDisputeStatus.ANSWERED,
      answer: {
        text: 'Video tekshirildi',
        at: expect.any(Date),
        author: { id: STAFF, name: null, role: Role.ADMIN },
        attachments: [
          {
            id: expect.any(String),
            name: 'video-kadr.png',
            contentType: 'image/png',
            size: 77,
          },
          {
            id: expect.any(String),
            name: 'akt.pdf',
            contentType: 'application/pdf',
            size: 1234,
          },
        ],
        actChanged: false,
      },
    });
    expect(final.dispute!.answer!.at).toEqual(answered.answer!.at);
    // muddat e’tirozdan keyin ham keladi
    expect(final.disputeUntil).toEqual(card.disputeUntil);

    // aktsiz holatlarda muddat yo‘q; ro‘yxatda e’tiroz kaliti yo‘q, muddat bor
    const declared = await declare('42');
    expect(declared.disputeUntil).toBeNull();
    expect(declared.dispute).toBeNull();
    await inbound.cancel({
      id: declared.id,
      wholesalerId: W,
      reason: 'Kerak emas',
      actorId: ACTOR,
    });
    expect((await inbound.get({ id: declared.id })).disputeUntil).toBeNull();
    const page = await inbound.list({ wholesalerId: W, limit: 100 });
    for (const item of page.items) expect(item).not.toHaveProperty('dispute');
    expect(
      page.items.find((item) => item.id === shipment.id)?.disputeUntil,
    ).toEqual(card.disputeUntil);
    expect(
      page.items.find((item) => item.id === declared.id)?.disputeUntil,
    ).toBeNull();
  });

  it('javob: OPEN → ANSWERED, xodim fayllari, outbox; tartib 404 → 404 → 409 → 400; omborchi — 400; ikki bir vaqtda — bittasi', async () => {
    const shipment = await receive({ '41': [6, 6, 0] });
    // e’tiroz yo‘q
    for (const call of [
      () => disputes.answerCheck({ shipmentId: shipment.id, text: '' }),
      () => answer(shipment.id, ''),
    ])
      await expect(call()).rejects.toMatchObject({
        status: 404,
        message: 'E’tiroz topilmadi',
      });
    // postavka yo‘q
    for (const call of [
      () => disputes.answerCheck({ shipmentId: '999999', text: '' }),
      () => answer('999999', ''),
    ])
      await expect(call()).rejects.toMatchObject({
        status: 404,
        message: 'Postavka topilmadi',
      });
    const created = await create(shipment.id, 'Kam keldi');
    // matn
    for (const [text, error] of [
      ['', 'Javob matnini yozing'],
      ['   ', 'Javob matnini yozing'],
      [7, 'Javob matnini yozing'],
      ['a'.repeat(2001), 'Javob matni 2000 belgigacha'],
    ] as Array<[unknown, string]>) {
      await expect(
        disputes.answerCheck({ shipmentId: shipment.id, text }),
      ).rejects.toMatchObject(textError(error));
      await expect(answer(shipment.id, text)).rejects.toMatchObject(
        textError(error),
      );
    }
    // rol: omborchi va boshqalar — 400 (bazaga yetmaydi)
    for (const actorRole of [Role.WAREHOUSE, Role.WHOLESALER, 'X', undefined])
      await expect(
        answer(shipment.id, 'Javob', [], { actorRole }),
      ).rejects.toMatchObject({
        status: 400,
        response: { details: [{ field: 'actorRole' }] },
      });
    // fayl ma’lumoti va kechikish
    await expect(
      answer(shipment.id, 'Javob', [fileOf('999999', 'a.pdf')]),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      answer(shipment.id, 'Javob', [], { deadline: Date.now() - 1 }),
    ).rejects.toMatchObject({ status: 503 });
    expect((await rowsOf(shipment.id))[0]).toMatchObject({ status: 'OPEN' });
    await expect(
      disputes.answerCheck({ shipmentId: shipment.id, text: ' Javob ' }),
    ).resolves.toEqual({ shipmentId: shipment.id, disputeId: created.id });

    const before = await counts();
    const results = await Promise.allSettled([
      answer(shipment.id, 'Birinchi', [fileOf(shipment.id, 'a.pdf')], {
        actorRole: Role.SUPERADMIN,
      }),
      answer(shipment.id, 'Ikkinchi', [fileOf(shipment.id, 'b.pdf')], {
        actorRole: Role.SUPERADMIN,
      }),
    ]);
    const ok = results.filter(
      (
        r,
      ): r is PromiseFulfilledResult<
        Awaited<ReturnType<InboundDisputeService['answer']>>
      > => r.status === 'fulfilled',
    );
    expect(ok).toHaveLength(1);
    expect(
      results.find((r) => r.status === 'rejected') as PromiseRejectedResult,
    ).toMatchObject({
      reason: {
        status: 409,
        message: 'E’tirozga allaqachon javob berilgan',
      },
    });
    const result = ok[0].value;
    expect(result).toMatchObject({
      id: created.id,
      status: InboundDisputeStatus.ANSWERED,
      shipmentId: shipment.id,
      shipmentNumber: shipment.number,
      shipmentStatus: InboundShipmentStatus.RECEIVED,
      wholesalerId: W,
      wholesalerName: null,
      createdBy: ACTOR,
      createdByName: null,
      actAt: shipment.receivedAt,
      declaredQty: 6,
      receivedQty: 6,
      defectiveQty: 0,
      answer: {
        author: { id: STAFF, name: null, role: Role.SUPERADMIN },
        actChanged: false,
      },
    });
    expect(result.answer!.attachments).toHaveLength(1);
    const [row] = await rowsOf(shipment.id);
    expect(row).toMatchObject({
      status: 'ANSWERED',
      answerText: result.answer!.text,
      answeredBy: STAFF,
      answeredByRole: Role.SUPERADMIN,
      answeredAt: expect.any(Date),
    });
    expect(
      (await filesOf(created.id)).map((file) => [file.side, file.uploadedBy]),
    ).toEqual([[InboundDisputeFileSide.STAFF, STAFF]]);
    const after = await counts();
    expect(after.files - before.files).toBe(1);
    expect(await events(INBOUND_DISPUTE_ANSWERED_EVENT, created.id)).toEqual([
      {
        aggregateType: 'inbound_dispute',
        aggregateId: created.id,
        payload: {
          disputeId: created.id,
          number: created.number,
          shipmentId: shipment.id,
          shipmentNumber: shipment.number,
          wholesalerId: W,
          answeredAt: result.answer!.at.toISOString(),
        },
      },
    ]);
    // javobdan keyin: tekshiruv ham, javob ham — 409
    for (const call of [
      () => disputes.answerCheck({ shipmentId: shipment.id, text: '' }),
      () => answer(shipment.id, ''),
    ])
      await expect(call()).rejects.toMatchObject({
        status: 409,
        message: 'E’tirozga allaqachon javob berilgan',
      });
  });

  it('takror yetkazilgan buyruq (yozilgan, javob yo‘qolgan): o‘sha kalitlar — o‘sha natija, yozuv va hodisa yo‘q (muddat va deadline o‘tgan bo‘lsa ham); boshqa, qisman, boshqa tomon yoki faylsiz — 409', async () => {
    const DUPLICATE = {
      status: 409,
      message: 'Bu aktga e’tiroz allaqachon yuborilgan',
    };
    const ANSWERED = {
      status: 409,
      message: 'E’tirozga allaqachon javob berilgan',
    };
    const shipment = await receive({ '41': [6, 5, 1] });
    const files = [
      fileOf(shipment.id, 'qopqoq.jpg', 'image/jpeg'),
      fileOf(shipment.id, 'yuk-xati.pdf'),
    ];
    const created = await create(shipment.id, 'Qopqoq kam', files);
    const stored = await filesOf(created.id);
    const before = await counts();

    // o‘sha xabar qayta: o‘sha e’tiroz (create qaytaradigan xom shakl)
    await expect(create(shipment.id, 'Qopqoq kam', files)).resolves.toEqual(
      created,
    );
    // kalitlar boshqa tartibda yoki bittasi — hammasi shu e’tirozniki (409 bo‘lsa gateway ularni o‘chirardi)
    await expect(
      create(shipment.id, 'Qopqoq kam', [files[1], files[0]]),
    ).resolves.toEqual(created);
    await expect(
      create(shipment.id, 'Qopqoq kam', [files[1]]),
    ).resolves.toEqual(created);
    // takror muddat va deadline dan keyin kelsa ham — o‘sha e’tiroz (yozilmaydi)
    await receivedAgo(shipment.id, '20 days');
    await expect(
      create(shipment.id, 'Qopqoq kam', files, { deadline: Date.now() - 1 }),
    ).resolves.toEqual(created);
    // takror emas: boshqa kalitlar (bir vaqtdagi yutqazgan so‘rov), qisman mos, faylsiz — 409 takror (muddat xabari emas)
    for (const other of [
      [fileOf(shipment.id, 'boshqa.pdf')],
      [files[0], fileOf(shipment.id, 'boshqa.pdf')],
      [],
      null,
    ])
      await expect(
        create(shipment.id, 'Qopqoq kam', other),
      ).rejects.toMatchObject(DUPLICATE);
    // boshqa optovik — takror emas, 404
    await expect(
      create(shipment.id, 'Qopqoq kam', files, { wholesalerId: OTHER }),
    ).rejects.toMatchObject({ status: 404 });
    expect(await counts()).toEqual(before);
    expect(await filesOf(created.id)).toEqual(stored);
    expect(await events(INBOUND_DISPUTE_OPENED_EVENT, created.id)).toHaveLength(
      1,
    );

    // javob takrori
    const staffFiles = [
      fileOf(shipment.id, 'video-kadr.png', 'image/png'),
      fileOf(shipment.id, 'akt.pdf'),
    ];
    const answered = await answer(shipment.id, 'Video tekshirildi', staffFiles);
    const afterAnswer = await counts();
    const storedAfterAnswer = await filesOf(created.id);
    await expect(
      answer(shipment.id, 'Video tekshirildi', staffFiles),
    ).resolves.toEqual(answered);
    await expect(
      answer(shipment.id, 'Video tekshirildi', [staffFiles[1]], {
        deadline: Date.now() - 1,
      }),
    ).resolves.toEqual(answered);
    // takror emas: boshqa kalitlar, qisman mos, optovik tomoni fayllari, faylsiz — 409
    for (const other of [
      [fileOf(shipment.id, 'boshqa.pdf')],
      [staffFiles[0], fileOf(shipment.id, 'boshqa.pdf')],
      files,
      [],
    ])
      await expect(
        answer(shipment.id, 'Boshqa javob', other),
      ).rejects.toMatchObject(ANSWERED);
    // optovik takrori javobdan keyin ham — o‘sha e’tiroz (javobi bilan); xodim fayllari bilan — takror emas
    const card = await inbound.get({ id: shipment.id });
    await expect(create(shipment.id, 'Qopqoq kam', files)).resolves.toEqual(
      card.dispute,
    );
    await expect(
      create(shipment.id, 'Qopqoq kam', staffFiles),
    ).rejects.toMatchObject(DUPLICATE);
    expect(await counts()).toEqual(afterAnswer);
    expect(await filesOf(created.id)).toEqual(storedAfterAnswer);
    expect(
      await events(INBOUND_DISPUTE_ANSWERED_EVENT, created.id),
    ).toHaveLength(1);
  });

  it('admin ro‘yxati: ochiqlari tepada, keyin yangisi; holat va optovik filtri, sahifa; qator yig‘indilari; noto‘g‘ri filtr — 400', async () => {
    const a = await receive({ '71': [10, 9, 1], '72': [5, 5, 0] });
    const b = await receive({ '73': [3, 3, 0] });
    const c = await receive({ '74': [4, 2, 2] });
    const create2 = (
      shipmentId: string,
      files: StoredInboundDisputeFile[] = [],
    ) => create(shipmentId, 'Matn', files, { wholesalerId: W2 });
    const da = await create2(a.id, [fileOf(a.id, 'a.pdf')]);
    const db = await create2(b.id);
    const dc = await create2(c.id);
    await answer(a.id, 'Javob', [fileOf(a.id, 'j.png', 'image/png')]);

    const page = await disputes.list({ wholesalerId: W2 });
    expect(page).toMatchObject({ total: 3, page: 1, limit: 20 });
    expect(page.items.map((item) => item.id)).toEqual([dc.id, db.id, da.id]);
    expect(page.items[2]).toMatchObject({
      id: da.id,
      number: da.number,
      status: InboundDisputeStatus.ANSWERED,
      shipmentId: a.id,
      shipmentNumber: a.number,
      shipmentStatus: InboundShipmentStatus.DISCREPANCY,
      wholesalerId: W2,
      wholesalerName: null,
      createdBy: ACTOR,
      createdByName: null,
      actAt: a.receivedAt,
      declaredQty: 15,
      receivedQty: 14,
      defectiveQty: 1,
      attachments: [{ name: 'a.pdf' }],
      answer: {
        text: 'Javob',
        author: { id: STAFF, name: null, role: Role.ADMIN },
        attachments: [{ name: 'j.png', contentType: 'image/png' }],
        actChanged: false,
      },
    });
    expect(page.items[0]).toMatchObject({
      declaredQty: 4,
      receivedQty: 2,
      defectiveQty: 2,
      answer: null,
      attachments: [],
    });

    expect(
      (await disputes.list({ wholesalerId: W2, status: 'ANSWERED' })).items.map(
        (item) => item.id,
      ),
    ).toEqual([da.id]);
    const open = await disputes.list({ wholesalerId: W2, status: 'OPEN' });
    expect(open).toMatchObject({ total: 2 });
    expect(open.items.map((item) => item.id)).toEqual([dc.id, db.id]);
    const second = await disputes.list({ wholesalerId: W2, page: 2, limit: 2 });
    expect(second).toMatchObject({ total: 3, page: 2, limit: 2 });
    expect(second.items.map((item) => item.id)).toEqual([da.id]);
    // filtrsiz: hamma optoviklar, ochiqlari tepada
    const all = await disputes.list({ limit: 100 });
    const statuses = all.items.map((item) => item.status);
    expect(statuses.lastIndexOf(InboundDisputeStatus.OPEN)).toBeLessThan(
      statuses.indexOf(InboundDisputeStatus.ANSWERED),
    );
    expect(all.total).toBe(all.items.length);

    for (const [input, field] of [
      [{ status: 'CLOSED' }, 'status'],
      [{ wholesalerId: '9999999999999999999' }, 'wholesalerId'],
      [{ wholesalerId: 'x' }, 'wholesalerId'],
      [{ page: 0 }, 'page'],
      [{ limit: 101 }, 'limit'],
      [{ limit: 1.5 }, 'limit'],
    ] as Array<[Record<string, unknown>, string]>)
      await expect(disputes.list(input as never)).rejects.toMatchObject({
        status: 400,
        response: { details: [{ field }] },
      });
  });

  it('fayl (havola uchun): postavka va optovik mos — topiladi (ikkala tomon); mos emas yoki noma’lum — 404; jadval CHECK lari', async () => {
    const shipment = await receive({ '41': [6, 6, 0] });
    const other = await receive({ '42': [6, 6, 0] });
    const created = await create(shipment.id, 'Matn', [
      fileOf(shipment.id, 'qopqoq.jpg', 'image/jpeg', 99),
    ]);
    const answered = await answer(shipment.id, 'Javob', [
      fileOf(shipment.id, 'javob.pdf'),
    ]);
    const mine = created.attachments[0];
    const staff = answered.answer!.attachments[0];
    const [stored] = await filesOf(created.id);
    await expect(
      disputes.file({
        fileId: mine.id,
        shipmentId: shipment.id,
        wholesalerId: W,
      }),
    ).resolves.toEqual({
      id: mine.id,
      disputeId: created.id,
      shipmentId: shipment.id,
      wholesalerId: W,
      side: InboundDisputeFileSide.WHOLESALER,
      objectKey: stored.objectKey,
      fileName: 'qopqoq.jpg',
      contentType: 'image/jpeg',
      size: 99,
    });
    await expect(
      disputes.file({
        fileId: staff.id,
        shipmentId: shipment.id,
        wholesalerId: W,
      }),
    ).resolves.toMatchObject({ side: InboundDisputeFileSide.STAFF });
    // imzolangan havola — faqat fayl ID si bilan
    await expect(disputes.file({ fileId: staff.id })).resolves.toMatchObject({
      id: staff.id,
      fileName: 'javob.pdf',
    });
    for (const input of [
      { fileId: mine.id, shipmentId: other.id },
      { fileId: mine.id, shipmentId: shipment.id, wholesalerId: OTHER },
      { fileId: mine.id, wholesalerId: W2 },
      { fileId: '999999' },
      { fileId: '9999999999999999999' },
      { fileId: 'x' },
      { fileId: mine.id, shipmentId: 'x' },
      { fileId: mine.id, wholesalerId: null },
    ])
      await expect(disputes.file(input as never)).rejects.toMatchObject({
        status: 404,
        message: 'Fayl topilmadi',
      });

    // CHECK: javobsiz ANSWERED, javobli OPEN, bo‘sh matn, noma’lum tomon
    const fresh = await receive({ '43': [6, 6, 0] });
    const open = await create(fresh.id, 'Matn');
    await expect(
      ds.query(
        `UPDATE inventory.inbound_dispute SET status = 'ANSWERED' WHERE id = $1`,
        [open.id],
      ),
    ).rejects.toMatchObject({
      driverError: expect.objectContaining({
        code: '23514',
        constraint: 'chk_inventory_inbound_dispute_answer',
      }),
    });
    await expect(
      ds.query(
        `UPDATE inventory.inbound_dispute SET answer_text = 'x', answered_by = 1, answered_by_role = 'ADMIN',
                answered_at = now() WHERE id = $1`,
        [open.id],
      ),
    ).rejects.toMatchObject({
      driverError: expect.objectContaining({
        constraint: 'chk_inventory_inbound_dispute_answer',
      }),
    });
    await expect(
      ds.query(
        `UPDATE inventory.inbound_dispute SET text = '   ' WHERE id = $1`,
        [open.id],
      ),
    ).rejects.toMatchObject({
      driverError: expect.objectContaining({
        constraint: 'chk_inventory_inbound_dispute_text',
      }),
    });
    await expect(
      ds.query(
        `INSERT INTO inventory.inbound_dispute_file (dispute_id, side, object_key, file_name, content_type, size, uploaded_by)
         VALUES ($1, 'ADMIN', 'k', 'a.pdf', 'application/pdf', 1, 1)`,
        [open.id],
      ),
    ).rejects.toMatchObject({
      driverError: expect.objectContaining({
        constraint: 'chk_inventory_inbound_dispute_file_side',
      }),
    });
  });
});
