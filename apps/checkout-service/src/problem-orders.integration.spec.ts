import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LeadOrderReaskedEvent,
  OutboxEvent,
  OutboxService,
  PROBLEM_ORDERS_DAILY_EVENT,
  ProblemOrderReason,
  ProblemOrderSource,
} from '@app/common';
import { addLeadOrder, PATH } from '../test/lead-order.fixture';
import { CheckoutOutboxRelayService } from './checkout-outbox-relay.service';
import { CHECKOUT_DB } from './database';
import {
  ORDER_REASKED_CONSUMER,
  ProblemOrdersService,
  STALE_AFTER_MS,
} from './problem-orders.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** checkout sxemasini DROP/CREATE qiladigan spec’lar ketma-ket. */
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;

const H = 60 * 60 * 1000;
const D = 24 * H;
/** Toshkent 2027-01-10 08:00 — kunlik jarayon vaqti. */
const NOW = new Date('2027-01-10T03:00:00.000Z');
const OPERATOR = '41';
const SUPERVISOR = { id: '9', role: 'SUPERVISOR' };
const NAMES: Record<string, string> = { '9': 'Nodira S.', '41': 'Bekzod O.' };

/**
 * BE-96 (TZ 6.5 BUY-7) haqiqiy PostgreSQL da: muammoli buyurtmalar ro‘yxati (checkout holat jurnali, Elchi posilkasi,
 * operator belgisi, lead-service qayta so‘rov hodisasi), «Hal qilindi» va kunlik xabar (outbox, kuniga bir marta).
 */
describeWithPostgres(
  'BE-96: muammoli buyurtmalar — checkout (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let db: DataSource;
    let service: ProblemOrdersService;
    let now: Date;
    let seq = 0;

    const at = (ms: number) => new Date(now.getTime() + ms);
    const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

    /** Lid buyurtmasi: `status` ga `since` da o‘tgan (CONFIRMED — yaratilgan vaqt). */
    const add = async (
      status: keyof typeof PATH,
      since: string,
      over: { confirmedBy?: string; phone?: string } = {},
    ) => {
      const createdAt =
        status === 'CONFIRMED'
          ? since
          : new Date(new Date(since).getTime() - D).toISOString();
      const id = await addLeadOrder(
        db,
        {
          shop: '15',
          status: status === 'REFUSED_GRADED' ? 'RETURNED_GRADED' : status,
          createdAt,
          history: PATH[status](since),
        },
        ++seq,
      );
      await db.query(
        `UPDATE checkout.sales_order SET confirmed_by = $2, customer_phone = COALESCE($3, customer_phone) WHERE id = $1`,
        [id, over.confirmedBy ?? OPERATOR, over.phone ?? null],
      );
      return id;
    };

    /** Holat o‘tishi (jurnal + buyurtma) — `when` da. */
    const move = async (orderId: string, to: string, when: Date) => {
      const [{ status }] = (await db.query(
        `SELECT status FROM checkout.sales_order WHERE id = $1`,
        [orderId],
      )) as Array<{ status: string }>;
      await db.query(
        `INSERT INTO checkout.order_status_history (order_id, from_status, to_status, accepted, actor_type, created_at)
       VALUES ($1, $2, $3, true, 'SYSTEM', $4)`,
        [orderId, status, to, when],
      );
      await db.query(
        `UPDATE checkout.sales_order SET status = $2 WHERE id = $1`,
        [orderId, to],
      );
    };

    const elchiFailed = (orderId: string, error: string, when: Date) =>
      db.query(
        `UPDATE checkout.parcel SET elchi_state = 'FAILED', elchi_error = $2, updated_at = $3
        WHERE sales_order_id = $1`,
        [orderId, error, when],
      );

    const reasked = (
      orderId: string,
      leadId: string,
      when: Date,
      over: Partial<LeadOrderReaskedEvent> = {},
    ): LeadOrderReaskedEvent => ({
      eventId: `order-reasked:${orderId}:lead:${leadId}`,
      orderId,
      leadId,
      orderLeadId: '1',
      occurredAt: when.toISOString(),
      ...over,
    });

    const list = (reason?: ProblemOrderReason, page?: number, limit?: number) =>
      service.list({ reason, page, limit });
    const keys = async (reason?: ProblemOrderReason) =>
      (await list(reason)).items.map((row) => `${row.orderId}:${row.reason}`);
    const outboxRows = () =>
      db.getRepository(OutboxEvent).find({
        where: { eventType: PROBLEM_ORDERS_DAILY_EVENT },
        order: { id: 'ASC' },
      });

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
        `TRUNCATE checkout.order_problem_signal, checkout.problem_order_resolution, checkout.problem_order_run,
                checkout.outbox_event, checkout.processed_event, checkout.order_status_history,
                checkout.sales_order_item, checkout.parcel, checkout.sales_order
       RESTART IDENTITY CASCADE`,
      );
      seq = 0;
      now = NOW;
      service = new ProblemOrdersService(
        db,
        new OutboxService(db.getRepository(OutboxEvent)),
        {
          resolve: async () => (id: string) => NAMES[id] ?? `#${id}`,
        } as never,
      );
      service.clock = () => now;
    });

    afterAll(async () => {
      if (db?.isInitialized) await db.destroy();
      if (lock) {
        await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
        await lock.end();
      }
    });

    it('TC1: 4 kun «Yo‘lda» → «3 kundan ortiq»; 3 kun 23 soat — kirmaydi, 4 × 24 soat — kiradi', async () => {
      const transit4 = await add('IN_TRANSIT', ago(4 * D + 2 * H));
      const transit3d23h = await add('IN_TRANSIT', ago(3 * D + 23 * H));
      const packedExact = await add('PACKED', ago(4 * D));
      expect(STALE_AFTER_MS).toBe(4 * D);

      const page = await list(ProblemOrderReason.STALE_STATUS);
      expect(page.items.map((row) => row.orderId)).toEqual([
        transit4,
        packedExact,
      ]);
      expect(page.total).toBe(2);
      expect(page.items[0]).toEqual({
        orderId: transit4,
        orderNumber: `L-${transit4}`,
        reason: ProblemOrderReason.STALE_STATUS,
        status: 'IN_TRANSIT',
        statusSince: ago(4 * D + 2 * H),
        daysInStatus: 4,
        problemSince: ago(4 * D + 2 * H),
        signal: {
          source: ProblemOrderSource.STATUS_HISTORY,
          at: ago(4 * D + 2 * H),
          note: null,
          leadId: null,
          actorId: null,
        },
        signalCount: 1,
        // BE-28 / FE-26 qoidasi: ro‘yxatda telefon niqoblangan, manzil satri — faqat «Manzil noto‘g‘ri» da
        customer: {
          name: 'Aziza Karimova',
          phoneMasked: '****4567',
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: null,
        },
        leadId: '7001',
        source: 'LANDING',
        confirmedById: OPERATOR,
        createdAt: ago(5 * D + 2 * H),
      });
      expect(page.asOf).toBe(NOW.toISOString());

      // bir soatdan keyin 3 kun 23 soatlik ham 4 kunga yetadi
      now = at(H);
      expect(
        (await list(ProblemOrderReason.STALE_STATUS)).items.map(
          (r) => r.orderId,
        ),
      ).toEqual([transit4, packedExact, transit3d23h]);
    });

    it('istisno holatlar kirmaydi (Yopildi, Bekor qilindi, Qaytib keldi); yetkazilgan va rad etilgan — kiradi; rad etilgan o‘tish holatni yangilamaydi', async () => {
      await add('SETTLED', ago(10 * D));
      await add('CANCELLED', ago(10 * D));
      await add('REFUSED_GRADED', ago(10 * D));
      const delivered = await add('DELIVERED', ago(6 * D));
      const refused = await add('REFUSED', ago(5 * D));
      const confirmed = await add('CONFIRMED', ago(4 * D + H));
      // Elchi’dan kech kelgan, rad etilgan o‘tish (BUY-2 jurnali) — buyurtma hali ham shu holatda
      await db.query(
        `INSERT INTO checkout.order_status_history (order_id, from_status, to_status, accepted, actor_type, created_at)
       VALUES ($1, 'CONFIRMED', 'DELIVERED', false, 'ELCHI', $2)`,
        [confirmed, ago(H)],
      );

      expect(await keys(ProblemOrderReason.STALE_STATUS)).toEqual([
        `${delivered}:STALE_STATUS`,
        `${refused}:STALE_STATUS`,
        `${confirmed}:STALE_STATUS`,
      ]);
      expect(await keys()).toHaveLength(3);
    });

    it('«Manzil noto‘g‘ri» — Elchi tuman topmadi (posilka FAILED): manzil satri shu qatorda; boshqa Elchi xatosi kirmaydi; posilka yaratilsa — chiqadi', async () => {
      const district = await add('CONFIRMED', ago(2 * H));
      const rejected = await add('CONFIRMED', ago(2 * H));
      await elchiFailed(
        district,
        'DISTRICT_NOT_FOUND: Tuman topilmadi: SOATO 1726266 (viloyat 1726)',
        new Date(ago(H)),
      );
      await elchiFailed(
        rejected,
        'ELCHI_REJECTED: 422 og‘irlik',
        new Date(ago(H)),
      );

      const page = await list(ProblemOrderReason.ADDRESS_INVALID);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        orderId: district,
        reason: ProblemOrderReason.ADDRESS_INVALID,
        status: 'CONFIRMED',
        daysInStatus: 0,
        problemSince: ago(H),
        signal: {
          source: ProblemOrderSource.ELCHI,
          at: ago(H),
          note: 'DISTRICT_NOT_FOUND: Tuman topilmadi: SOATO 1726266 (viloyat 1726)',
        },
        customer: {
          phoneMasked: '****4567',
          addressLine: 'Navoiy ko‘chasi 12-uy',
        },
      });
      expect(page.counts).toEqual({
        STALE_STATUS: 0,
        ADDRESS_INVALID: 1,
        CUSTOMER_REASKED: 0,
        orders: 1,
      });

      // manzil tuzatildi, Elchi posilkani yaratdi
      await db.query(
        `UPDATE checkout.parcel SET elchi_state = 'CREATED', elchi_error = NULL WHERE sales_order_id = $1`,
        [district],
      );
      expect(await keys(ProblemOrderReason.ADDRESS_INVALID)).toEqual([]);
    });

    it('«Manzil noto‘g‘ri» operator belgisi: o‘zi tasdiqlagan buyurtmaga; boshqa operatorniki 404; nazoratchi — har qandayiga; yetkazilgan — 409; izohsiz — 400', async () => {
      const own = await add('PICKING', ago(H));
      const foreign = await add('PICKING', ago(H), { confirmedBy: '42' });
      const delivered = await add('DELIVERED', ago(H));
      const operator = { kind: 'OPERATOR' as const, userId: OPERATOR };
      const actor = { id: OPERATOR, role: 'OPERATOR_LEAD' };

      await expect(
        service.flagAddress({
          orderId: own,
          note: '  ',
          actor,
          viewer: operator,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.flagAddress({
          orderId: foreign,
          note: 'Mijoz boshqa tumanda',
          actor,
          viewer: operator,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.flagAddress({
          orderId: delivered,
          note: 'Mijoz boshqa tumanda',
          actor: SUPERVISOR,
          viewer: { kind: 'SUPERVISOR', userId: SUPERVISOR.id },
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      await expect(
        service.flagAddress({
          orderId: own,
          note: ' Mijoz boshqa tumanda yashaydi ',
          actor,
          viewer: operator,
        }),
      ).resolves.toEqual({
        orderId: own,
        reason: ProblemOrderReason.ADDRESS_INVALID,
        source: ProblemOrderSource.OPERATOR,
        at: NOW.toISOString(),
      });
      await service.flagAddress({
        orderId: foreign,
        note: 'Uy raqami yo‘q',
        actor: SUPERVISOR,
        viewer: { kind: 'SUPERVISOR', userId: SUPERVISOR.id },
      });

      const page = await list(ProblemOrderReason.ADDRESS_INVALID);
      expect(page.items.map((row) => [row.orderId, row.signal])).toEqual([
        [
          own,
          {
            source: ProblemOrderSource.OPERATOR,
            at: NOW.toISOString(),
            note: 'Mijoz boshqa tumanda yashaydi',
            leadId: null,
            actorId: OPERATOR,
          },
        ],
        [
          foreign,
          {
            source: ProblemOrderSource.OPERATOR,
            at: NOW.toISOString(),
            note: 'Uy raqami yo‘q',
            leadId: null,
            actorId: SUPERVISOR.id,
          },
        ],
      ]);
    });

    it('TC2: ochiq buyurtmali raqamdan yangi ariza → «Mijoz qayta so‘ragan»; takror hodisa bir marta; yetkazilgan buyurtma, o‘z lidi va noma’lum buyurtma — yo‘q', async () => {
      const open = await add('HANDED_TO_ELCHI', ago(D));
      const delivered = await add('DELIVERED', ago(D));
      const [{ leadId: ownLead }] = (await db.query(
        `SELECT lead_id::text AS "leadId" FROM checkout.sales_order WHERE id = $1`,
        [open],
      )) as Array<{ leadId: string }>;

      await service.onReasked(reasked(open, '9120', new Date(ago(3 * H))));
      await service.onReasked(reasked(open, '9120', new Date(ago(3 * H)))); // takror (outbox qayta yubordi)
      await service.onReasked(reasked(delivered, '9121', new Date(ago(H))));
      await service.onReasked(reasked(open, ownLead, new Date(ago(H))));
      await service.onReasked(reasked('999999', '9122', new Date(ago(H))));
      await service.onReasked({ eventId: 'x' } as never); // buzilgan hodisa — tashlanadi

      let page = await list(ProblemOrderReason.CUSTOMER_REASKED);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        orderId: open,
        reason: ProblemOrderReason.CUSTOMER_REASKED,
        status: 'HANDED_TO_ELCHI',
        problemSince: ago(3 * H),
        signal: {
          source: ProblemOrderSource.LEAD,
          at: ago(3 * H),
          leadId: '9120',
        },
        signalCount: 1,
        customer: { addressLine: null },
      });
      expect(
        await db.query(
          `SELECT count(*)::int AS n FROM checkout.processed_event WHERE consumer = $1`,
          [ORDER_REASKED_CONSUMER],
        ),
      ).toEqual([{ n: 4 }]);

      // yana bir ariza — o‘sha qator, signallar soni 2, ko‘rsatiladigani oxirgisi
      await service.onReasked(reasked(open, '9130', new Date(ago(H))));
      page = await list(ProblemOrderReason.CUSTOMER_REASKED);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        problemSince: ago(3 * H),
        signal: { leadId: '9130', at: ago(H) },
        signalCount: 2,
      });

      // yetkazildi — qayta so‘rov endi ro‘yxatda emas
      await move(open, 'IN_TRANSIT', now);
      await move(open, 'DELIVERED', now);
      expect(await keys(ProblemOrderReason.CUSTOMER_REASKED)).toEqual([]);
    });

    it('TC3: «Hal qilindi» izohsiz → 400 (yozilmaydi); izoh bilan — tarixda kim, qachon, holat; takroriy — 409', async () => {
      const order = await add('IN_TRANSIT', ago(5 * D));
      for (const note of [undefined, '', '   ', 'ok'])
        await expect(
          service.resolve({
            orderId: order,
            reason: ProblemOrderReason.STALE_STATUS,
            note: note as never,
            actor: SUPERVISOR,
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.resolve({
          orderId: order,
          reason: 'LATE' as never,
          note: 'Elchi bilan gaplashildi',
          actor: SUPERVISOR,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(
        await db.query(
          'SELECT count(*)::int AS n FROM checkout.problem_order_resolution',
        ),
      ).toEqual([{ n: 0 }]);

      const resolved = await service.resolve({
        orderId: order,
        reason: ProblemOrderReason.STALE_STATUS,
        note: '  Elchi bilan gaplashildi, ertaga yetkaziladi ',
        actor: SUPERVISOR,
      });
      expect(resolved).toEqual({
        id: '1',
        orderId: order,
        reason: ProblemOrderReason.STALE_STATUS,
        note: 'Elchi bilan gaplashildi, ertaga yetkaziladi',
        orderStatus: 'IN_TRANSIT',
        resolvedBy: '9',
        resolvedByName: 'Nodira S.',
        resolvedRole: 'SUPERVISOR',
        resolvedAt: NOW.toISOString(),
      });
      expect(await keys()).toEqual([]);

      await expect(
        service.resolve({
          orderId: order,
          reason: ProblemOrderReason.STALE_STATUS,
          note: 'Yana bir bor',
          actor: SUPERVISOR,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      // ro‘yxatda yo‘q sabab va yo‘q buyurtma
      await expect(
        service.resolve({
          orderId: order,
          reason: ProblemOrderReason.ADDRESS_INVALID,
          note: 'Manzil to‘g‘ri',
          actor: SUPERVISOR,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        service.resolve({
          orderId: '999999',
          reason: ProblemOrderReason.STALE_STATUS,
          note: 'Elchi bilan gaplashildi',
          actor: SUPERVISOR,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);

      await service.flagAddress({
        orderId: order,
        note: 'Mahalla nomi noto‘g‘ri',
        actor: { id: OPERATOR, role: 'OPERATOR_LEAD' },
        viewer: { kind: 'OPERATOR', userId: OPERATOR },
      });
      const history = await service.history(order);
      expect(history).toEqual({
        orderId: order,
        orderNumber: `L-${order}`,
        status: 'IN_TRANSIT',
        resolutions: [resolved],
        signals: [
          {
            reason: ProblemOrderReason.ADDRESS_INVALID,
            source: ProblemOrderSource.OPERATOR,
            at: NOW.toISOString(),
            note: 'Mahalla nomi noto‘g‘ri',
            leadId: null,
            actorId: OPERATOR,
            actorName: 'Bekzod O.',
          },
        ],
      });
      await expect(service.history('999999')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('hal qilingan qayta chiqmaydi: holat o‘zgarmasa keyingi 3 kun (4-kun — qaytadi); holat o‘zgarsa — yangi hisob; signal — yangisi kelmaguncha', async () => {
      const stuck = await add('IN_TRANSIT', ago(5 * D));
      const moved = await add('IN_TRANSIT', ago(5 * D));
      const flagged = await add('PACKED', ago(H));
      await service.flagAddress({
        orderId: flagged,
        note: 'Tuman noto‘g‘ri',
        actor: SUPERVISOR,
        viewer: { kind: 'SUPERVISOR', userId: SUPERVISOR.id },
      });
      for (const [orderId, reason] of [
        [stuck, ProblemOrderReason.STALE_STATUS],
        [moved, ProblemOrderReason.STALE_STATUS],
        [flagged, ProblemOrderReason.ADDRESS_INVALID],
      ] as const)
        await service.resolve({
          orderId,
          reason,
          note: 'Mijoz bilan gaplashildi',
          actor: SUPERVISOR,
        });
      const resolvedAt = now;
      expect(await keys()).toEqual([]);

      // belgi hal qilingan — eski belgi qaytmaydi, yangi belgi kelsa qaytadi
      now = at(60_000);
      expect(await keys()).toEqual([]);
      await service.flagAddress({
        orderId: flagged,
        note: 'Mijoz yana boshqa manzil aytdi',
        actor: SUPERVISOR,
        viewer: { kind: 'SUPERVISOR', userId: SUPERVISOR.id },
      });
      expect(
        (await list(ProblemOrderReason.ADDRESS_INVALID)).items.map((r) => [
          r.orderId,
          r.signalCount,
          r.signal.note,
        ]),
      ).toEqual([[flagged, 1, 'Mijoz yana boshqa manzil aytdi']]);
      await move(flagged, 'CANCELLED', now); // keyingi kunlarda xalaqit bermasin

      await move(moved, 'DELIVERED', new Date(resolvedAt.getTime() + H));
      now = new Date(resolvedAt.getTime() + D);
      expect(await keys()).toEqual([]); // ertasi kuni — yo‘q
      now = new Date(resolvedAt.getTime() + 3 * D + 23 * H);
      expect(await keys()).toEqual([]);
      now = new Date(resolvedAt.getTime() + 4 * D);
      expect(await keys()).toEqual([`${stuck}:STALE_STATUS`]);
      const [row] = (await list()).items;
      expect(row).toMatchObject({
        problemSince: resolvedAt.toISOString(),
        statusSince: ago(5 * D),
        daysInStatus: 9,
      });
      // holat o‘zgargan buyurtma — yangi holat 4 × 24 soatdan keyin
      now = new Date(resolvedAt.getTime() + H + 4 * D);
      expect(await keys()).toEqual([
        `${stuck}:STALE_STATUS`,
        `${moved}:STALE_STATUS`,
      ]);
    });

    it('tablar soni, sabab filtri va sahifalash; ikki sababli buyurtma bir marta sanaladi', async () => {
      const a = await add('IN_TRANSIT', ago(6 * D));
      const b = await add('PACKED', ago(5 * D));
      const c = await add('CONFIRMED', ago(4 * D + H));
      await service.onReasked(reasked(a, '9120', new Date(ago(H))));
      await elchiFailed(
        c,
        'DISTRICT_NOT_FOUND: Tuman topilmadi',
        new Date(ago(2 * H)),
      );

      const all = await list(undefined, 1, 2);
      expect(all.counts).toEqual({
        STALE_STATUS: 3,
        ADDRESS_INVALID: 1,
        CUSTOMER_REASKED: 1,
        orders: 3,
      });
      expect(all).toMatchObject({ total: 5, page: 1, limit: 2, totalPages: 3 });
      expect(all.items.map((r) => `${r.orderId}:${r.reason}`)).toEqual([
        `${a}:STALE_STATUS`,
        `${b}:STALE_STATUS`,
      ]);
      expect(
        (await list(undefined, 3, 2)).items.map(
          (r) => `${r.orderId}:${r.reason}`,
        ),
      ).toEqual([`${a}:CUSTOMER_REASKED`]);
      const stale = await list(ProblemOrderReason.STALE_STATUS, 2, 2);
      expect(stale).toMatchObject({ total: 3, totalPages: 2 });
      expect(stale.items.map((r) => r.orderId)).toEqual([c]);
      expect(await keys(ProblemOrderReason.ADDRESS_INVALID)).toEqual([
        `${c}:ADDRESS_INVALID`,
      ]);
      await expect(list('LATE' as never)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('kunlik xabar bir marta: belgi va outbox hodisasi bitta tranzaksiyada; qayta urinish va ikki nusxa — ikkinchi xabar yo‘q; muammo yo‘q — xabar yo‘q', async () => {
      const a = await add('IN_TRANSIT', ago(6 * D));
      await add('PACKED', ago(5 * D));
      await service.onReasked(reasked(a, '9120', new Date(ago(H))));

      // ikki nusxa bir vaqtda (cron): yetakchi qulf + kun belgisi
      await Promise.all([service.daily(), service.daily()]);
      await expect(service.runDaily()).resolves.toMatchObject({
        date: '2027-01-10',
        recorded: false,
      });
      const rows = await outboxRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        aggregateType: 'problem_orders',
        aggregateId: '2027-01-10',
        payload: {
          eventId: 'problem-orders:2027-01-10',
          date: '2027-01-10',
          total: 2,
          counts: { STALE_STATUS: 2, ADDRESS_INVALID: 0, CUSTOMER_REASKED: 1 },
          occurredAt: NOW.toISOString(),
        },
      });
      expect(
        await db.query(
          `SELECT run_date::text AS date, total FROM checkout.problem_order_run`,
        ),
      ).toEqual([{ date: '2027-01-10', total: 2 }]);

      // relay: hodisa notification-service ga (nazoratchi paneli)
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
        PROBLEM_ORDERS_DAILY_EVENT,
        rows[0].payload,
      );

      // ertasi kuni muammo yo‘q (yopildi) — belgi bor, xabar yo‘q
      await db.query(`UPDATE checkout.sales_order SET status = 'CANCELLED'`);
      now = at(D);
      await expect(service.runDaily()).resolves.toEqual({
        date: '2027-01-11',
        recorded: true,
        total: 0,
        counts: {
          STALE_STATUS: 0,
          ADDRESS_INVALID: 0,
          CUSTOMER_REASKED: 0,
          orders: 0,
        },
      });
      expect(await outboxRows()).toHaveLength(1);
    });

    it('migratsiya qaytariladi va qayta o‘tadi', async () => {
      await db.undoLastMigration(); // BE-142 (takroriy webhook jurnali)
      await db.undoLastMigration(); // BE-127
      await db.undoLastMigration(); // BE-95 (ikki posilka)
      await db.undoLastMigration(); // BE-60 (yig‘ish sanasi, faqat ma’lumot)
      await db.undoLastMigration(); // BE-110 (takroriy xarid belgisi)
      await db.undoLastMigration(); // qaytganlarni qabul akti (BE-25, FE-18)
      await db.undoLastMigration(); // BE-70 (eski do‘kon nomlari)
      await db.undoLastMigration(); // BE-101 (Elchi prognozi)
      await db.undoLastMigration();
      expect(
        await db.query(
          `SELECT to_regclass('checkout.order_problem_signal') AS t`,
        ),
      ).toEqual([{ t: null }]);
      await db.runMigrations();
      expect(
        await db.query(
          `SELECT to_regclass('checkout.problem_order_resolution')::text AS t`,
        ),
      ).toEqual([{ t: 'checkout.problem_order_resolution' }]);
    });
  },
);
