import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  ELCHI_FORECAST_FAILED_EVENT,
  ELCHI_FORECAST_METHOD,
  ElchiForecastDispatchStatus,
  ElchiForecastDto,
  OutboxEvent,
  OutboxService,
  runAsLeader,
} from '@app/common';
import { CheckoutOutboxRelayService } from './checkout-outbox-relay.service';
import { CHECKOUT_DB } from './database';
import { ElchiForecastChannel } from './elchi-forecast.channel';
import {
  ELCHI_FORECAST_JOB,
  ElchiForecastService,
} from './elchi-forecast.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** checkout sxemasini DROP/CREATE qiladigan spec’lar ketma-ket. */
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;

const MIN = 60 * 1000;
const H = 60 * MIN;
/** Seshanba, Toshkent 2027-01-12 18:00 — yuborish vaqti [taklif]. */
const NOW = new Date('2027-01-12T13:00:00.000Z');
const TASHKENT = '1726';
const SAMARQAND = '1718';
const GEO = [
  { satoCode: TASHKENT, name: 'Toshkent shahri', districts: [] },
  { satoCode: SAMARQAND, name: 'Samarqand viloyati', districts: [] },
];

/** Sinov kanali: yuborilganlarni yig‘adi; `failures` ta chaqiruv xato bilan tugaydi. */
class FakeChannel implements ElchiForecastChannel {
  readonly name: string = 'fake';
  enabled = true;
  failures = 0;
  sent: ElchiForecastDto[] = [];
  calls = 0;
  send(forecast: ElchiForecastDto) {
    this.calls++;
    if (this.failures > 0) {
      this.failures--;
      return Promise.reject(new Error('Elchi kanali javob bermadi (503)'));
    }
    this.sent.push(forecast);
    return Promise.resolve({ reference: `ref-${forecast.asOfDate}` });
  }
}

/**
 * BE-101 (TZ 6.7 ELC-7) haqiqiy PostgreSQL da: viloyatlar bo‘yicha prognoz (tasdiqlangan + 4 hafta o‘rtachasi), kunlik
 * yuborish (bir kunga bir marta), kanal xatosida qayta urinish va adminga xabar (outbox), kanal o‘chiq — saqlanadi.
 */
describeWithPostgres(
  'BE-101: Elchi quvvat prognozi — checkout (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let db: DataSource;
    let service: ElchiForecastService;
    let channel: FakeChannel;
    let now: Date;
    let geo: { send: jest.Mock };
    let seq = 0;

    /** `n` ta lid buyurtmasi: holat, viloyat, yaratilgan vaqt (tasdiqlangan vaqt). */
    const orders = async (
      n: number,
      status: string,
      region: string,
      createdAt: string,
    ) => {
      const start = seq + 1;
      seq += n;
      await db.query(
        `INSERT INTO checkout.sales_order
         (buyer_name, status, payment_method, total_amount, delivery_fee, delivery_address, where_deliver, source,
          lead_id, stream_id, affiliate_id, wholesaler_id, customer_phone, region_soato, district_soato,
          delivery_mode, delivery_shown, delivery_cost, delivery_embedded, weight_grams, cod_amount, created_at)
       SELECT 'Aziza', $1, 'COD', 292000, 30000, 'Navoiy 12', 'ADDRESS', 'LANDING', 7000 + g, 301, 77, 15,
              '+998901234567', $2::text, $2::text || '266', 'PARTIAL', 30000, 40000, 10000, 300, 292000, $3
         FROM generate_series($4::int, $5::int) g`,
        [status, region, createdAt, start, seq],
      );
    };

    const rows = () =>
      db.query(
        `SELECT to_char(forecast_date, 'YYYY-MM-DD') AS date, status, attempts, channel, last_error AS "lastError",
              next_attempt_at AS "nextAttemptAt", sent_at AS "sentAt", alerted_at AS "alertedAt", reference
         FROM checkout.elchi_forecast_dispatch ORDER BY forecast_date`,
      ) as Promise<Array<Record<string, any>>>;
    const alerts = () =>
      db.getRepository(OutboxEvent).find({
        where: { eventType: ELCHI_FORECAST_FAILED_EVENT },
        order: { id: 'ASC' },
      });

    const build = (ch: ElchiForecastChannel) => {
      const s = new ElchiForecastService(
        db,
        new OutboxService(db.getRepository(OutboxEvent)),
        ch,
        undefined,
        geo as never,
      );
      s.clock = () => now;
      return s;
    };

    beforeAll(async () => {
      if (!new URL(url!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      lock = new Client({ connectionString: url });
      await lock.connect();
      await lock.query('SELECT pg_advisory_lock($1)', [
        CHECKOUT_SCHEMA_TEST_LOCK,
      ]);
      await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
      await lock.query('CREATE SCHEMA checkout');
      db = await new DataSource({
        type: 'postgres',
        url,
        schema: 'checkout',
        entities: CHECKOUT_DB.entities as never,
        migrations: CHECKOUT_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
    }, 120_000);

    beforeEach(async () => {
      await db.query(
        `TRUNCATE checkout.elchi_forecast_dispatch, checkout.outbox_event, checkout.order_status_history,
                checkout.sales_order_item, checkout.parcel, checkout.sales_order
       RESTART IDENTITY CASCADE`,
      );
      seq = 0;
      now = NOW;
      geo = { send: jest.fn(() => of(GEO)) };
      channel = new FakeChannel();
      service = build(channel);
    });

    afterAll(async () => {
      if (db?.isInitialized) await db.destroy();
      if (lock) {
        await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
        await lock.end();
      }
    });

    it('TC1: Toshkent 120, Samarqand 40 tasdiqlangan → ertangi prognoz shu sonlardan kam emas (+ 4 hafta o‘rtachasi)', async () => {
      // bugun tasdiqlangan, hali Elchi’ga topshirilmagan: Toshkent 100 + 15 + 5 = 120, Samarqand 40
      await orders(100, 'CONFIRMED', TASHKENT, '2027-01-12T05:00:00Z');
      await orders(15, 'PICKING', TASHKENT, '2027-01-12T04:00:00Z');
      await orders(5, 'PACKED', TASHKENT, '2027-01-11T09:00:00Z');
      await orders(40, 'CONFIRMED', SAMARQAND, '2027-01-12T06:00:00Z');
      // topshirilgan / yopilgan — kutilayotganlarga kirmaydi
      await orders(30, 'HANDED_TO_ELCHI', TASHKENT, '2027-01-11T05:00:00Z');
      await orders(7, 'CANCELLED', TASHKENT, '2027-01-12T05:00:00Z');

      // tarix: ertaga (chorshanba 13.01) uchun 06.01, 30.12, 23.12, 16.12 chorshanbalari
      await orders(12, 'DELIVERED', TASHKENT, '2027-01-06T07:00:00Z');
      await orders(8, 'IN_TRANSIT', TASHKENT, '2026-12-30T07:00:00Z');
      await orders(2, 'REFUSED', TASHKENT, '2026-12-23T07:00:00Z');
      // Toshkent kuni chegarasi: 05.01 19:30 UTC = 06.01 00:30 Toshkent → chorshanba
      await orders(3, 'SETTLED', SAMARQAND, '2027-01-05T19:30:00Z');
      // kirmaydi: bekor qilingan, 5 hafta oldin, boshqa kun (seshanba 05.01 18:59 UTC = 23:59 Toshkent)
      await orders(50, 'CANCELLED', TASHKENT, '2027-01-06T07:00:00Z');
      await orders(50, 'DELIVERED', TASHKENT, '2026-12-09T07:00:00Z');
      await orders(50, 'DELIVERED', SAMARQAND, '2027-01-05T18:59:00Z');
      // payshanba 14.01 uchun: 07.01 da Samarqand 6
      await orders(6, 'DELIVERED', SAMARQAND, '2027-01-07T07:00:00Z');

      const forecast = await service.preview();
      expect(forecast).toMatchObject({
        key: 'elchi-forecast:2027-01-12',
        asOfDate: '2027-01-12',
        generatedAt: NOW.toISOString(),
        method: ELCHI_FORECAST_METHOD,
        weeks: 4,
      });
      expect(forecast.days.map((d) => d.date)).toEqual([
        '2027-01-13',
        '2027-01-14',
        '2027-01-15',
      ]);
      const [tomorrow, thursday, friday] = forecast.days;
      expect(tomorrow).toEqual({
        date: '2027-01-13',
        total: 167,
        regions: [
          {
            regionSoato: SAMARQAND,
            regionName: 'Samarqand viloyati',
            pending: 40,
            average: 0.75,
            forecast: 41,
          },
          {
            regionSoato: TASHKENT,
            regionName: 'Toshkent shahri',
            pending: 120,
            average: 5.5,
            forecast: 126,
          },
        ],
      });
      const by = (day: typeof tomorrow, region: string) =>
        day.regions.find((r) => r.regionSoato === region)!;
      expect(by(tomorrow, TASHKENT).forecast).toBeGreaterThanOrEqual(120);
      expect(by(tomorrow, SAMARQAND).forecast).toBeGreaterThanOrEqual(40);
      // keyingi kunlar — faqat o‘rtacha (kutilayotganlar ertangi kunda)
      expect(by(thursday, SAMARQAND)).toMatchObject({
        pending: 0,
        average: 1.5,
        forecast: 2,
      });
      expect(by(thursday, TASHKENT)).toMatchObject({ pending: 0, forecast: 0 });
      expect(friday.total).toBe(0);
      expect(geo.send).toHaveBeenCalledWith(
        { cmd: 'integration.geo.region-tree' },
        {},
      );

      // geo javob bermasa — prognoz nomsiz, baribir chiqadi
      geo.send.mockImplementation(() => throwError(() => new Error('timeout')));
      const nameless = await service.preview();
      expect(nameless.days[0].regions.map((r) => r.regionName)).toEqual([
        null,
        null,
      ]);
      expect(nameless.days[0].total).toBe(167);
    });

    it('har kuni belgilangan vaqtdan keyin yuboriladi; vaqtdan oldin — hech narsa', async () => {
      await orders(3, 'CONFIRMED', TASHKENT, '2027-01-12T05:00:00Z');
      now = new Date(NOW.getTime() - MIN); // 17:59
      await expect(service.tick()).resolves.toEqual({
        date: '2027-01-12',
        outcome: 'BEFORE_TIME',
      });
      await service.scheduled();
      expect(await rows()).toEqual([]);
      expect(channel.calls).toBe(0);

      now = NOW; // 18:00
      await service.scheduled();
      expect(channel.sent).toHaveLength(1);
      expect(channel.sent[0].key).toBe('elchi-forecast:2027-01-12');
      expect(channel.sent[0].days[0].regions[0]).toMatchObject({
        regionSoato: TASHKENT,
        pending: 3,
        forecast: 3,
      });
      expect(await rows()).toEqual([
        {
          date: '2027-01-12',
          status: 'SENT',
          attempts: 1,
          channel: 'fake',
          lastError: null,
          nextAttemptAt: null,
          sentAt: NOW,
          alertedAt: null,
          reference: 'ref-2027-01-12',
        },
      ]);

      // ertasi kuni — yangi kun, yana yuboriladi
      now = new Date(NOW.getTime() + 24 * H + 30 * MIN);
      await service.scheduled();
      expect(channel.sent.map((f) => f.asOfDate)).toEqual([
        '2027-01-12',
        '2027-01-13',
      ]);
      expect((await rows()).map((r) => [r.date, r.status])).toEqual([
        ['2027-01-12', 'SENT'],
        ['2027-01-13', 'SENT'],
      ]);
    });

    it('TC3: bir kunga ikki marta yuborilmaydi — qayta tick, keyinroq va parallel nusxalar', async () => {
      await orders(5, 'CONFIRMED', SAMARQAND, '2027-01-12T05:00:00Z');
      await expect(service.tick()).resolves.toMatchObject({ outcome: 'SENT' });
      await expect(service.tick()).resolves.toMatchObject({ outcome: 'DONE' });
      now = new Date(NOW.getTime() + 5 * H); // 23:00 — hali shu kun
      await expect(service.tick()).resolves.toMatchObject({ outcome: 'DONE' });

      // ikkinchi nusxa (alohida servis, o‘sha kanal) — yetakchi qulf va kun kaliti
      const other = build(channel);
      await Promise.all([
        service.scheduled(),
        other.scheduled(),
        service.scheduled(),
      ]);
      expect(channel.calls).toBe(1);
      expect(await rows()).toHaveLength(1);

      // yangi kun, ikki nusxa bir vaqtda — baribir bitta yuborish
      now = new Date(NOW.getTime() + 24 * H);
      await Promise.all([service.scheduled(), other.scheduled()]);
      expect(channel.calls).toBe(2);
      expect((await rows()).map((r) => r.status)).toEqual(['SENT', 'SENT']);
    });

    it('yetakchi qulf band bo‘lsa (boshqa nusxa ishlayapti) — bu nusxa o‘tkazib yuboradi', async () => {
      await orders(1, 'CONFIRMED', TASHKENT, '2027-01-12T05:00:00Z');
      let inner: unknown;
      await runAsLeader(db, ELCHI_FORECAST_JOB, async () => {
        inner = await runAsLeader(db, ELCHI_FORECAST_JOB, () => service.tick());
      });
      expect(inner).toEqual({ ran: false });
      expect(channel.calls).toBe(0);
    });

    it('TC2: kanal xatosi → 15 daqiqadan keyin qayta urinish; urinishlar tugasa — FAILED va adminga xabar (bir marta)', async () => {
      await orders(4, 'CONFIRMED', TASHKENT, '2027-01-12T05:00:00Z');
      channel.failures = 10;

      await expect(service.tick()).resolves.toMatchObject({ outcome: 'RETRY' });
      let [row] = await rows();
      expect(row).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        lastError: 'Elchi kanali javob bermadi (503)',
        nextAttemptAt: new Date(NOW.getTime() + 15 * MIN),
        alertedAt: null,
      });
      // kutish vaqti tugamagan — urinish yo‘q
      now = new Date(NOW.getTime() + 10 * MIN);
      await expect(service.tick()).resolves.toMatchObject({
        outcome: 'WAITING',
      });
      expect(channel.calls).toBe(1);

      now = new Date(NOW.getTime() + 15 * MIN);
      await expect(service.tick()).resolves.toMatchObject({ outcome: 'RETRY' });
      now = new Date(NOW.getTime() + 30 * MIN);
      await expect(service.tick()).resolves.toMatchObject({ outcome: 'RETRY' });
      expect(await alerts()).toEqual([]);
      now = new Date(NOW.getTime() + 45 * MIN);
      await expect(service.tick()).resolves.toMatchObject({
        outcome: 'FAILED',
      });
      [row] = await rows();
      expect(row).toMatchObject({
        status: 'FAILED',
        attempts: 4,
        nextAttemptAt: null,
        sentAt: null,
        alertedAt: now,
      });

      const events = await alerts();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        aggregateType: 'elchi_forecast',
        aggregateId: '2027-01-12',
        payload: {
          eventId: 'elchi-forecast-failed:2027-01-12',
          date: '2027-01-12',
          channel: 'fake',
          attempts: 4,
          error: 'Elchi kanali javob bermadi (503)',
          occurredAt: now.toISOString(),
        },
      });

      // shu kun boshqa urinish va xabar yo‘q
      now = new Date(NOW.getTime() + 3 * H);
      await expect(service.tick()).resolves.toMatchObject({ outcome: 'DONE' });
      expect(channel.calls).toBe(4);
      expect(await alerts()).toHaveLength(1);

      // relay: hodisa notification-service ga (admin va superadmin)
      const emit = jest.fn(() => of(undefined));
      const none = { emit: jest.fn(), send: jest.fn() };
      const relay = new CheckoutOutboxRelayService(
        new OutboxService(db.getRepository(OutboxEvent)),
        none as never,
        none as never,
        none as never,
        none as never,
        { emit } as never,
      );
      await expect(relay.relayPending()).resolves.toBe(1);
      expect(emit).toHaveBeenCalledWith(
        ELCHI_FORECAST_FAILED_EVENT,
        events[0].payload,
      );
      expect(none.emit).not.toHaveBeenCalled();

      // admin tarixi
      const page = await service.dispatches({});
      expect(page).toMatchObject({
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
      expect(page.items[0]).toMatchObject({
        date: '2027-01-12',
        status: ElchiForecastDispatchStatus.FAILED,
        attempts: 4,
        lastError: 'Elchi kanali javob bermadi (503)',
        alertedAt: '2027-01-12T13:45:00.000Z',
        nextDayTotal: 4,
      });
      expect(page.items[0].forecast.key).toBe('elchi-forecast:2027-01-12');
    });

    it('TC2: bir xatodan keyin qayta urinish muvaffaqiyatli — SENT, adminga xabar yo‘q; nusxa o‘zgarmaydi', async () => {
      await orders(2, 'CONFIRMED', TASHKENT, '2027-01-12T05:00:00Z');
      channel.failures = 1;
      await expect(service.tick()).resolves.toMatchObject({ outcome: 'RETRY' });
      // urinishlar orasida yangi buyurtma — yuboriladigan nusxa muzlatilgan (kun boshidagi)
      await orders(9, 'CONFIRMED', TASHKENT, '2027-01-12T13:05:00Z');
      now = new Date(NOW.getTime() + 15 * MIN);
      await expect(service.tick()).resolves.toMatchObject({ outcome: 'SENT' });
      expect(channel.sent).toHaveLength(1);
      expect(channel.sent[0].days[0].total).toBe(2);
      expect(await rows()).toEqual([
        expect.objectContaining({
          status: 'SENT',
          attempts: 2,
          lastError: 'Elchi kanali javob bermadi (503)',
          sentAt: now,
          alertedAt: null,
        }),
      ]);
      expect(await alerts()).toEqual([]);
    });

    it('kanal o‘chiq (EQ-06 gacha sukut): prognoz saqlanadi (SKIPPED), yuborilmaydi, xabar yo‘q', async () => {
      await orders(7, 'CONFIRMED', SAMARQAND, '2027-01-12T05:00:00Z');
      channel.enabled = false;
      await expect(service.tick()).resolves.toMatchObject({
        outcome: 'SKIPPED',
      });
      await expect(service.tick()).resolves.toMatchObject({ outcome: 'DONE' });
      expect(channel.calls).toBe(0);
      expect(await alerts()).toEqual([]);
      const page = await service.dispatches({ page: 1, limit: 5 });
      expect(page.items).toEqual([
        expect.objectContaining({
          date: '2027-01-12',
          status: ElchiForecastDispatchStatus.SKIPPED,
          channel: 'fake',
          attempts: 0,
          nextDayTotal: 7,
          sentAt: null,
        }),
      ]);
    });
  },
);
