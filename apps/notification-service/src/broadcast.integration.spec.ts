import { BadRequestException, ConflictException } from '@nestjs/common';
import { Client } from 'pg';
import { Observable, of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  BroadcastSendDto,
  LEAD_CATALOG_RPC,
  SELLER_SEGMENT_RPC,
  SellerSegmentIdentityQuery,
} from '@app/common';
import { NOTIFICATION_DB } from './database';
import { Broadcast } from './entities/broadcast.entity';
import {
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { Notification } from './entities/notification.entity';
import {
  BROADCAST_BATCH,
  BROADCAST_MAX_ATTEMPTS,
  BROADCAST_OFFER_ACTION,
  BroadcastService,
} from './broadcast.service';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';
import { NotificationTemplateService } from './notification-template.service';
import { SellerSegmentService } from './seller-segment.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
let schemaLock: Client | undefined;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/** 120 ta sotuvchi — BROADCAST_BATCH (50) bo'yicha 3 bo'lak. */
const SELLERS = Array.from({ length: 120 }, (_, index) => ({
  id: String(1000 + index),
  phone: `+998900000${String(index).padStart(3, '0')}`,
  email: null,
}));
/** Toshkent (UTC+5) vaqti → UTC lahza. */
const tashkent = (iso: string) => new Date(`${iso}+05:00`);

/**
 * Soxta servislar. identity: segment (lid tomonidan kelgan include/exclude bilan) va bo‘lak aloqasi (`blocked` —
 * shu orada bloklanganlar; `failContactsFrom` — shu id dan boshlanadigan bo‘lak so‘ralganda `failTimes` marta xato).
 * lead: `lead` — lid tomoni javobi. catalog: offerlar va kategoriya mahsulotlari.
 */
function fakeServices() {
  const state = {
    sellers: [...SELLERS],
    blocked: new Set<string>(),
    failContactsFrom: null as string | null,
    failTimes: 0,
    lead: { include: null as string[] | null, exclude: [] as string[] },
    calls: [] as Array<{ cmd: string; data: unknown }>,
  };
  const offers: Record<string, unknown> = {
    '501': {
      productId: '501',
      name: 'Bluetooth quloqchin',
      cpaAvailable: true,
      withdrawn: false,
    },
    '502': {
      productId: '502',
      name: 'Sotuvdan olingan',
      cpaAvailable: true,
      withdrawn: true,
    },
  };
  const send = (pattern: { cmd: string }, data: any): Observable<unknown> => {
    state.calls.push({ cmd: pattern.cmd, data });
    switch (pattern.cmd) {
      case SELLER_SEGMENT_RPC.IDENTITY_IDS: {
        const q = data as SellerSegmentIdentityQuery;
        const ids = state.sellers
          .map((s) => s.id)
          .filter((id) => !q.ids || q.ids.includes(id))
          .filter((id) => !(q.excludeIds ?? []).includes(id));
        return of({ ids });
      }
      case SELLER_SEGMENT_RPC.IDENTITY_CONTACTS: {
        const ids = data.ids as string[];
        if (state.failTimes > 0 && ids[0] === state.failContactsFrom) {
          state.failTimes--;
          return throwError(() => new Error('identity vaqtincha ishlamayapti'));
        }
        return of(
          state.sellers.filter(
            (s) => ids.includes(s.id) && !state.blocked.has(s.id),
          ),
        );
      }
      case SELLER_SEGMENT_RPC.LEAD_AFFILIATES:
        return of(state.lead);
      case SELLER_SEGMENT_RPC.CATEGORY_PRODUCTS:
        return of({ productIds: ['501'] });
      case LEAD_CATALOG_RPC.OFFER_GET:
        return of(offers[data.productId] ?? null);
      default:
        return throwError(() => new Error(`kutilmagan RPC ${pattern.cmd}`));
    }
  };
  return { client: { send }, state };
}

/**
 * C6.8 + BE-87 (ADM-7) — ommaviy xabar sotuvchilar segmentiga, HAQIQIY Postgres'da: segment soni preview da, token
 * himoyasi, bir xabar bir sotuvchiga bir marta (token, `broadcast_recipient`, `processOnce`), SMS tinch oynasi, uzilgan
 * yuborishni davom ettirish.
 *
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest broadcast.integration
 */
describeWithPostgres('BroadcastService PostgreSQL (C6.8, BE-87)', () => {
  let dataSource: DataSource;
  let fake: ReturnType<typeof fakeServices>;
  let notifications: NotificationService;
  let broadcasts: BroadcastService;
  let templates: NotificationTemplateService;
  const sms = {
    channel: NotificationChannel.SMS,
    isConfigured: () => true,
    send: jest.fn(() => Promise.resolve()),
  };

  const message = {
    segment: {},
    channels: [],
    title: 'Aksiya',
    body: 'Bugun barcha tovarlarga 20% chegirma',
  };
  const sendWith = async (
    dto: Omit<BroadcastSendDto, 'previewToken'>,
    actorId?: string,
  ) =>
    broadcasts.send(
      { ...dto, previewToken: (await broadcasts.preview(dto)).previewToken },
      actorId,
    );

  /** Fondagi yuborish shartga yetguncha kutadi (test undan oldin tugamasin). */
  const waitUntil = async (id: string, done: (row: Broadcast) => boolean) => {
    for (let i = 0; i < 400; i++) {
      const row = await dataSource
        .getRepository(Broadcast)
        .findOneByOrFail({ id });
      if (done(row)) return row;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Broadcast ${id} kutilgan holatga yetmadi`);
  };
  const finished = (row: Broadcast) => row.status === 'DONE';
  /** Urinish xato bilan tugadi — cron qayta olishini kutyapti. */
  const stopped = (row: Broadcast) =>
    row.status === 'SENDING' && row.lastError !== null;

  const notificationsPerUser = async (broadcastId: string) =>
    (await dataSource.query(
      `SELECT user_id::text AS "userId", COUNT(*)::int AS count
         FROM notification.notification
        WHERE type='broadcast' AND data->>'broadcastId'=$1
        GROUP BY user_id ORDER BY user_id`,
      [broadcastId],
    )) as Array<{ userId: string; count: number }>;
  const once = (rows: Array<{ count: number }>) =>
    rows.every((row) => row.count === 1);

  beforeAll(async () => {
    const databaseUrl = new URL(testDatabaseUrl!);
    if (!databaseUrl.pathname.toLowerCase().includes('test')) {
      throw new Error(
        'TEST_DATABASE_URL faqat nomida "test" bor alohida bazaga ishora qilishi kerak',
      );
    }
    // BE-24: notification sxemasini tashlaydigan spec’lar ketma-ket (order-sms.integration.spec bilan bir qulf)
    schemaLock = new Client({ connectionString: testDatabaseUrl });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      NOTIFICATION_SCHEMA_TEST_LOCK,
    ]);
    const admin = new Client({ connectionString: testDatabaseUrl });
    await admin.connect();
    await admin.query('DROP SCHEMA IF EXISTS notification CASCADE');
    await admin.query('CREATE SCHEMA notification');
    await admin.end();

    dataSource = new DataSource({
      type: 'postgres',
      url: testDatabaseUrl,
      schema: 'notification',
      entities: NOTIFICATION_DB.entities,
      // BE-87: hamma notification migratsiyasi (processed_event va broadcast_recipient bilan)
      migrations: NOTIFICATION_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();
  });

  beforeEach(async () => {
    await dataSource.query(
      // RESTART IDENTITY yo'q: id qayta ishlatilmasin — oldingi testning fon
      // jarayoni yangi yozuvga aralashib ketmasin.
      `TRUNCATE notification.broadcast, notification.broadcast_recipient, notification.notification,
                notification.notification_delivery, notification.notification_template,
                notification.processed_event CASCADE`,
    );
    fake = fakeServices();
    sms.send.mockClear();
    notifications = new NotificationService(
      dataSource.getRepository(Notification),
      dataSource.getRepository(NotificationDelivery),
      [sms],
    );
    // kunduzi — SMS darhol (tinch oyna testlari o‘zi almashtiradi)
    notifications.clock = () => tashkent('2026-12-19T12:00:00');
    broadcasts = new BroadcastService(
      dataSource.getRepository(Broadcast),
      notifications,
      new SellerSegmentService(
        fake.client as never,
        fake.client as never,
        fake.client as never,
      ),
    );
    templates = new NotificationTemplateService(
      dataSource.getRepository(NotificationTemplate),
    );
  });

  afterAll(async () => {
    try {
      if (dataSource?.isInitialized) await dataSource.destroy();
    } finally {
      if (schemaLock) {
        await schemaLock.query('SELECT pg_advisory_unlock($1)', [
          NOTIFICATION_SCHEMA_TEST_LOCK,
        ]);
        await schemaLock.end();
      }
    }
  });

  it('TC1: «oxirgi 7 kunda lidi bor» — preview soni = shunday sotuvchilar, xabar aynan ularga boradi', async () => {
    const active = SELLERS.filter((_, i) => i % 2 === 0).map((s) => s.id);
    fake.state.lead = { include: active, exclude: [] };
    const dto = { ...message, segment: { activeDays: 7 } };

    const preview = await broadcasts.preview(dto);
    expect(preview).toMatchObject({
      segment: { activeDays: 7 },
      offer: null,
      recipientsCount: 60,
      smsDeferredUntil: null,
      smsAvailable: true,
    });
    expect(fake.state.calls).toEqual(
      expect.arrayContaining([
        {
          cmd: SELLER_SEGMENT_RPC.LEAD_AFFILIATES,
          data: { activeDays: 7, productIds: undefined, quality: undefined },
        },
        {
          cmd: SELLER_SEGMENT_RPC.IDENTITY_IDS,
          data: expect.objectContaining({ ids: active, excludeIds: [] }),
        },
      ]),
    );

    const sent = await broadcasts.send(
      { ...dto, previewToken: preview.previewToken },
      '1',
    );
    expect(sent).toMatchObject({
      status: 'QUEUED',
      audience: 'sellers',
      segment: { activeDays: 7 },
      recipientsCount: 60,
      createdBy: '1',
    });
    const done = await waitUntil(sent.id, finished);
    expect(done).toMatchObject({ sentCount: 60, attempts: 0 });
    const perUser = await notificationsPerUser(sent.id);
    expect(perUser.map((row) => row.userId)).toEqual(active);
    expect(once(perUser)).toBe(true);
  });

  it('kategoriya segmenti: katalog mahsulotlari lid tomoniga uzatiladi', async () => {
    fake.state.lead = { include: ['1003', '1007'], exclude: [] };
    const preview = await broadcasts.preview({
      ...message,
      segment: { categoryId: '12' },
    });
    expect(preview.recipientsCount).toBe(2);
    expect(fake.state.calls[0]).toEqual({
      cmd: SELLER_SEGMENT_RPC.CATEGORY_PRODUCTS,
      data: { categoryId: '12' },
    });
    expect(
      fake.state.calls.find((c) => c.cmd === SELLER_SEGMENT_RPC.LEAD_AFFILIATES)
        ?.data,
    ).toMatchObject({ productIds: ['501'] });
  });

  it('offer bilan xabar: kabinetda faqat xabar va offer («Sahifa yaratish»), mijoz ma’lumoti yo‘q', async () => {
    fake.state.sellers = SELLERS.slice(0, 3);
    const sent = await sendWith({ ...message, offerId: '501' });
    expect(sent.offer).toEqual({ id: '501', name: 'Bluetooth quloqchin' });
    await waitUntil(sent.id, finished);

    const rows = await dataSource.getRepository(Notification).find({
      where: { type: 'broadcast' },
      order: { userId: 'ASC' },
    });
    expect(rows.map((row) => row.userId)).toEqual(['1000', '1001', '1002']);
    for (const row of rows) {
      expect(row.title).toBe(message.title);
      expect(row.body).toBe(message.body);
      expect(row.data).toStrictEqual({
        broadcastId: sent.id,
        offerId: '501',
        offerName: 'Bluetooth quloqchin',
        action: BROADCAST_OFFER_ACTION,
      });
      // telefon, manzil, lid — hech biri yo‘q
      expect(JSON.stringify(row.data)).not.toMatch(/\+998|phone|address|lead/i);
    }

    // offersiz xabarda — faqat xabar id
    const plain = await sendWith({ ...message, title: 'Boshqa' });
    await waitUntil(plain.id, finished);
    const [first] = await dataSource
      .getRepository(Notification)
      .find({ where: { title: 'Boshqa' }, take: 1 });
    expect(first.data).toStrictEqual({ broadcastId: plain.id });
  });

  it('sotuvchilarga ochiq bo‘lmagan offer — 400, hech narsa yozilmaydi', async () => {
    await expect(
      broadcasts.preview({ ...message, offerId: '502' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      broadcasts.preview({ ...message, offerId: '999' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(dataSource.getRepository(Broadcast).count()).resolves.toBe(0);
  });

  it('TC2: bir token bilan ikki marta (ketma-ket va bir vaqtda) yuborish — bir marta', async () => {
    const preview = await broadcasts.preview(message);
    const dto = { ...message, previewToken: preview.previewToken };
    const [a, b] = await Promise.all([
      broadcasts.send(dto),
      broadcasts.send(dto),
    ]);
    expect(a.id).toBe(b.id);
    expect([a.idempotent, b.idempotent].filter(Boolean)).toHaveLength(1);
    await waitUntil(a.id, finished);

    const again = await broadcasts.send(dto);
    expect(again).toMatchObject({ id: a.id, idempotent: true });
    await expect(dataSource.getRepository(Broadcast).count()).resolves.toBe(1);
    const perUser = await notificationsPerUser(a.id);
    expect(perUser).toHaveLength(120);
    expect(once(perUser)).toBe(true);
  });

  it('preview’siz yoki noto‘g‘ri token — 400; eski token (segment yoki matn o‘zgargan) — 409', async () => {
    await expect(
      broadcasts.send({ ...message } as unknown as BroadcastSendDto),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      broadcasts.send({ ...message, previewToken: 'abc' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const preview = await broadcasts.preview(message);
    // preview dan keyin segmentga yangi sotuvchi qo‘shildi
    fake.state.sellers.push({
      id: '5000',
      phone: '+998901112233',
      email: null,
    });
    await expect(
      broadcasts.send({ ...message, previewToken: preview.previewToken }),
    ).rejects.toBeInstanceOf(ConflictException);
    // boshqa segment yoki matn — boshqa token
    await expect(
      broadcasts.send({
        ...message,
        segment: { activeDays: 7 },
        previewToken: (await broadcasts.preview(message)).previewToken,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      broadcasts.send({
        ...message,
        body: 'Boshqa matn',
        previewToken: (await broadcasts.preview(message)).previewToken,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(dataSource.getRepository(Broadcast).count()).resolves.toBe(0);
  });

  it('segmentda sotuvchi yo‘q — 400', async () => {
    fake.state.lead = { include: [], exclude: [] };
    const dto = { ...message, segment: { activeDays: 1 } };
    const preview = await broadcasts.preview(dto);
    expect(preview.recipientsCount).toBe(0);
    await expect(
      broadcasts.send({ ...dto, previewToken: preview.previewToken }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('takror hodisa: uzilgan bo‘lak qayta ishlansa ikkinchi xabar yo‘q (processOnce, eventId)', async () => {
    const sent = await sendWith(message);
    await waitUntil(sent.id, finished);
    // kursor yozilmay qolgan holat — hamma bo‘lak boshidan qayta ishlanadi
    await dataSource.query(
      `UPDATE notification.broadcast SET status='QUEUED', cursor=NULL, sent_count=0, finished_at=NULL WHERE id=$1`,
      [sent.id],
    );
    await broadcasts.process(sent.id);

    const row = await dataSource
      .getRepository(Broadcast)
      .findOneByOrFail({ id: sent.id });
    expect(row).toMatchObject({ status: 'DONE', sentCount: 120 });
    const perUser = await notificationsPerUser(sent.id);
    expect(perUser).toHaveLength(120);
    expect(once(perUser)).toBe(true);
    const [{ count }] = (await dataSource.query(
      `SELECT count(*)::int AS count FROM notification.processed_event WHERE consumer = $1`,
      [EVENT_CONSUMERS.BROADCAST],
    )) as Array<{ count: number }>;
    expect(count).toBe(120);
    // bir sotuvchiga qabul qiluvchi qatori ham bitta
    await expect(
      dataSource.query(
        `INSERT INTO notification.broadcast_recipient (broadcast_id, user_id) VALUES ($1, 1000)`,
        [sent.id],
      ),
    ).rejects.toThrow(/pk_broadcast_recipient/);
  });

  it('TC3: 19:00 da SMS kanali → ertasi 09:00 ga suriladi; kabinet xabari darhol', async () => {
    fake.state.sellers = SELLERS.slice(0, 3);
    notifications.clock = () => tashkent('2026-12-19T19:00:00');
    const dto = { ...message, channels: ['sms' as const] };
    const preview = await broadcasts.preview(dto);
    const nineAm = tashkent('2026-12-20T09:00:00');
    expect(preview.smsDeferredUntil).toBe(nineAm.toISOString());

    const sent = await broadcasts.send({
      ...dto,
      previewToken: preview.previewToken,
    });
    await waitUntil(sent.id, finished);
    expect(await notificationsPerUser(sent.id)).toHaveLength(3);
    const deliveries = await dataSource
      .getRepository(NotificationDelivery)
      .find({ order: { id: 'ASC' } });
    expect(deliveries).toHaveLength(3);
    for (const delivery of deliveries)
      expect(delivery).toMatchObject({
        channel: NotificationChannel.SMS,
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: nineAm,
      });
    expect(sms.send).not.toHaveBeenCalled();

    // vaqt yetib keldi: qayta urinish ishi 09:00 da yuboradi
    notifications.clock = () => nineAm;
    await dataSource.query(
      `UPDATE notification.notification_delivery SET next_retry_at = now() - INTERVAL '1 second'`,
    );
    await notifications.retryDue();
    expect(sms.send).toHaveBeenCalledTimes(3);
    expect(sms.send).toHaveBeenCalledWith({
      recipient: '+998900000000',
      title: message.title,
      body: message.body,
    });
    const sentRows = await dataSource
      .getRepository(NotificationDelivery)
      .find();
    expect(sentRows.every((d) => d.status === 'SENT')).toBe(true);
  });

  it('kunduzi SMS darhol ketadi', async () => {
    fake.state.sellers = SELLERS.slice(0, 2);
    const sent = await sendWith({ ...message, channels: ['sms'] });
    await waitUntil(sent.id, finished);
    expect(sms.send).toHaveBeenCalledTimes(2);
  });

  it('shu orada bloklangan sotuvchiga yuborilmaydi va sanalmaydi', async () => {
    fake.state.blocked.add('1005');
    const sent = await sendWith(message);
    const done = await waitUntil(sent.id, finished);
    expect(done).toMatchObject({ recipientsCount: 120, sentCount: 119 });
    const perUser = await notificationsPerUser(sent.id);
    expect(perUser.map((row) => row.userId)).not.toContain('1005');
    expect(perUser).toHaveLength(119);
  });

  it('identity yarim yo‘lda yiqilsa — to‘xtagan joyidan davom etadi, takrorsiz', async () => {
    fake.state.failContactsFrom = SELLERS[BROADCAST_BATCH].id; // 2-bo'lak
    fake.state.failTimes = 1;
    const sent = await sendWith(message);

    const halfway = await waitUntil(sent.id, stopped);
    expect(halfway).toMatchObject({
      status: 'SENDING',
      sentCount: BROADCAST_BATCH,
      cursor: SELLERS[BROADCAST_BATCH - 1].id,
      attempts: 1,
      // Ichki xato matni sendRpc'da umumiy xabarga almashadi (asl sabab log'da).
      lastError: expect.any(String),
    });

    // Cron to'xtab qolganini (2 daqiqa yangilanmagan) qayta oladi.
    await dataSource.query(
      `UPDATE notification.broadcast SET updated_at = now() - INTERVAL '5 minutes' WHERE id=$1`,
      [sent.id],
    );
    await broadcasts.resumeStale();

    const done = await dataSource
      .getRepository(Broadcast)
      .findOneByOrFail({ id: sent.id });
    expect(done).toMatchObject({
      status: 'DONE',
      sentCount: 120,
      attempts: 0,
      lastError: null,
    });
    const perUser = await notificationsPerUser(sent.id);
    expect(perUser).toHaveLength(120);
    expect(once(perUser)).toBe(true);
  });

  it(`${BROADCAST_MAX_ATTEMPTS} marta ketma-ket xatodan keyin FAILED`, async () => {
    fake.state.failContactsFrom = SELLERS[0].id;
    fake.state.failTimes = 1000;
    const sent = await sendWith(message);
    await waitUntil(sent.id, stopped); // 1-urinish send() dan keyin fonda
    for (let i = 1; i < BROADCAST_MAX_ATTEMPTS; i++) {
      await dataSource.query(
        `UPDATE notification.broadcast SET updated_at = now() - INTERVAL '5 minutes' WHERE id=$1 AND status='SENDING'`,
        [sent.id],
      );
      await broadcasts.resumeStale();
    }
    const failed = await dataSource
      .getRepository(Broadcast)
      .findOneByOrFail({ id: sent.id });
    expect(failed).toMatchObject({
      status: 'FAILED',
      attempts: BROADCAST_MAX_ATTEMPTS,
      sentCount: 0,
    });
    expect(failed.finishedAt).not.toBeNull();
  });

  it('BE-87 dan oldingi (segmentsiz) navbatdagi xabar davom ettirilmaydi — FAILED, hech kimga ketmaydi', async () => {
    const [legacy] = (await dataSource.query(
      `INSERT INTO notification.broadcast (audience, channels, title, body, recipients_count, preview_token, status)
       VALUES ('all', '[]', 'Eski', 'Eski matn', 10, $1, 'QUEUED') RETURNING id::text AS id`,
      ['f'.repeat(64)],
    )) as Array<{ id: string }>;
    await broadcasts.process(legacy.id);
    const row = await dataSource
      .getRepository(Broadcast)
      .findOneByOrFail({ id: legacy.id });
    expect(row).toMatchObject({
      status: 'FAILED',
      segment: null,
      lastError: expect.stringContaining('BE-87'),
    });
    await expect(dataSource.getRepository(Notification).count()).resolves.toBe(
      0,
    );
    // tarixda eski xabar ham ko‘rinadi
    const page = await broadcasts.list({});
    expect(page.items[0]).toMatchObject({
      audience: 'all',
      segment: null,
      offer: null,
    });
  });

  it('TC2: tahrirlangan shablon bazadan o‘qiladi, standartga qaytariladi', async () => {
    await templates.update(
      'shop_approved',
      {
        title: 'Tabriklaymiz!',
        body: '{shopName} endi sotuvda',
      },
      '1',
    );
    await expect(
      templates.render('shop_approved', { shopName: 'Ali Shop' }),
    ).resolves.toEqual({
      title: 'Tabriklaymiz!',
      body: 'Ali Shop endi sotuvda',
    });

    await templates.reset('shop_approved');
    await expect(
      templates.render('shop_approved', { shopName: 'Ali Shop' }),
    ).resolves.toEqual({
      title: 'Do‘kon tasdiqlandi',
      body: 'Ali Shop do‘koningiz faol holatga o‘tdi.',
    });
  });
});
