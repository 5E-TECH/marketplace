import { Client } from 'pg';
import { defer, from, of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AffiliateStatsGroupBy,
  CheckoutDeliveryDestination,
  isPiiPhoneToken,
  LEAD_PII_MASKED,
  LEADER_LOCK_CLASS,
  LeadSource,
  LeadStatus,
  PII_RETENTION_RPC,
  piiPhoneToken,
  PlatformMetricsGroupBy,
} from '@app/common';
import {
  addLeadOrder,
  PATH,
} from '../apps/checkout-service/test/lead-order.fixture';
import { CHECKOUT_DB } from '../apps/checkout-service/src/database';
import { OrderPiiMaskController } from '../apps/checkout-service/src/pii/order-pii-mask.controller';
import { OrderPiiMaskService } from '../apps/checkout-service/src/pii/order-pii-mask.service';
import { seedPlatformStats } from '../apps/lead-service/test/platform-stats.fixture';
import { BlacklistService } from '../apps/lead-service/src/blacklist.service';
import { countRejections } from '../apps/lead-service/src/blacklist';
import { LEAD_DB } from '../apps/lead-service/src/database';
import { Lead } from '../apps/lead-service/src/entities';
import { GateStatsService } from '../apps/lead-service/src/gate-stats.service';
import { LeadAdminService } from '../apps/lead-service/src/lead-admin.service';
import { LeadStatsService } from '../apps/lead-service/src/lead-stats.service';
import { LeadPiiMaskScheduler } from '../apps/lead-service/src/pii/lead-pii-mask.scheduler';
import {
  LEAD_PII_MASK_JOB,
  LeadPiiMaskService,
} from '../apps/lead-service/src/pii/lead-pii-mask.service';
import { PiiRetentionController } from '../apps/lead-service/src/pii/pii-retention.controller';
import { PiiRetentionSettingService } from '../apps/lead-service/src/pii/pii-retention-setting.service';
import { PlatformStatsService } from '../apps/lead-service/src/platform-stats.service';
import { VariantReportService } from '../apps/lead-service/src/variant-report.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Tartib boshqa ikki sxemali testlar bilan bir xil: lead, keyin checkout. */
const LOCKS = [2_304_002, 2_304_006];
const SECRET = 'be127-isolated-test-secret-0001';
const DAY = 86_400_000;
const NOW = new Date('2028-06-01T23:10:00.000Z');
const ago = (days: number) =>
  new Date(NOW.getTime() - days * DAY).toISOString();
const PHONE = '+998901234567';
const ADDRESS = 'Turkiston ko‘chasi, 27-uy';
const TERMS = { leadRetentionDays: 365, orderRetentionDays: 730 };

/**
 * BE-127 haqiqiy PostgreSQL da: lead va checkout jarayonlari birga — RPC lar o‘rnida servis controllerlari (JSON orqali).
 * Muddat: buyurtmasiz lid 365 kun, buyurtma 730 kun.
 */
describeWithPostgres('BE-127: muddati o‘tgan shaxsiy ma’lumot', () => {
  let lock: Client | undefined;
  let lead: DataSource;
  let checkout: DataSource;
  let settings: PiiRetentionSettingService;
  let leadMask: LeadPiiMaskService;
  let orderMask: OrderPiiMaskService;
  let leadDown = false;
  let checkoutDown = false;
  const audit = jest.fn((..._args: unknown[]) => of({ id: '1' }));
  const config = { getOrThrow: () => SECRET, get: () => undefined } as never;
  let seq = 0;

  const client = (
    down: () => boolean,
    handle: (cmd: string, data: any) => Promise<unknown>,
  ) =>
    ({
      send: ({ cmd }: { cmd: string }, data: unknown) =>
        down()
          ? throwError(() => new Error('servis o‘chiq'))
          : defer(() =>
              from(
                handle(cmd, JSON.parse(JSON.stringify(data))).then(
                  (r) => JSON.parse(JSON.stringify(r)) as unknown,
                ),
              ),
            ),
    }) as never;

  const connect = async (def: typeof LEAD_DB) => {
    await lock!.query(`DROP SCHEMA IF EXISTS ${def.schema} CASCADE`);
    await lock!.query(`CREATE SCHEMA ${def.schema}`);
    return new DataSource({
      type: 'postgres',
      url,
      schema: def.schema,
      entities: def.entities as never,
      migrations: def.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
  };

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    for (const key of LOCKS)
      await lock.query('SELECT pg_advisory_lock($1)', [key]);
    lead = await connect(LEAD_DB);
    checkout = await connect(CHECKOUT_DB);
    settings = new PiiRetentionSettingService(lead);
    const leadRpc = new PiiRetentionController(settings);
    orderMask = new OrderPiiMaskService(
      checkout,
      config,
      client(
        () => leadDown,
        (cmd) => {
          expect(cmd).toBe(PII_RETENTION_RPC.GET);
          return leadRpc.get();
        },
      ),
      { send: audit } as never,
    );
    const orderRpc = new OrderPiiMaskController(orderMask);
    leadMask = new LeadPiiMaskService(
      lead,
      config,
      settings,
      client(
        () => checkoutDown,
        (cmd, data) => {
          expect(cmd).toBe(PII_RETENTION_RPC.MASKED_LEADS);
          return orderRpc.maskedLeads(data);
        },
      ),
      { send: audit } as never,
    );
  }, 90_000);

  afterAll(async () => {
    if (lead?.isInitialized) await lead.destroy();
    if (checkout?.isInitialized) await checkout.destroy();
    if (lock) {
      await lock.query('DROP SCHEMA IF EXISTS lead CASCADE');
      await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
      await lock.end();
    }
  });

  const tablesOf = async (db: DataSource, schema: string) =>
    (
      (await db.query(
        `SELECT table_name AS t FROM information_schema.tables
          WHERE table_schema = $1 AND table_name <> 'migrations' ORDER BY 1`,
        [schema],
      )) as Array<{ t: string }>
    ).map((r) => `${schema}.${r.t}`);

  beforeEach(async () => {
    leadDown = false;
    checkoutDown = false;
    seq = 0;
    audit.mockClear();
    for (const [db, schema] of [
      [lead, 'lead'],
      [checkout, 'checkout'],
    ] as const)
      await db.query(
        `TRUNCATE ${(await tablesOf(db, schema)).join(', ')} RESTART IDENTITY CASCADE`,
      );
  });
  afterEach(() => jest.restoreAllMocks());

  /** Ikkala sxemaning hamma qatori, qator versiyasi (`xmin`) bilan: bir xil qiymatga UPDATE ham farq bo‘lib chiqadi. */
  const dump = async () => {
    const out: Record<string, unknown> = {};
    for (const [db, schema] of [
      [lead, 'lead'],
      [checkout, 'checkout'],
    ] as const)
      for (const table of await tablesOf(db, schema))
        out[table] = await db.query(
          `SELECT t.xmin::text AS version, to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
        );
    return out;
  };
  const enable = (
    terms: Partial<typeof TERMS | Record<keyof typeof TERMS, null>> = {},
    enabled = true,
  ) =>
    settings.set({
      enabled,
      ...TERMS,
      comment: 'EQ-35 test',
      actorId: '1',
      ...terms,
    } as never);
  /** Bir kecha: avval checkout (03:40), keyin lead (04:10). */
  const night = async (now = NOW) => ({
    orders: await orderMask.runDaily(now),
    leads: await leadMask.runDaily(now),
  });

  const addLead = async (
    status: LeadStatus,
    ageDays: number,
    extra: Partial<Lead> = {},
  ): Promise<string> => {
    const repo = lead.getRepository(Lead);
    const row = await repo.save(
      repo.create({
        source: LeadSource.SITE,
        productId: '501',
        name: 'Aziza Karimova',
        phoneE164: PHONE,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: ADDRESS,
        whereDeliver: CheckoutDeliveryDestination.ADDRESS,
        salePrice: '189000',
        status,
        rejectReason: status === LeadStatus.REJECTED ? 'OTHER' : null,
        ...extra,
      } as never),
    );
    const id = (row as unknown as Lead).id;
    await lead.query(
      `UPDATE lead.lead SET created_at = $2, updated_at = $2 WHERE id = $1`,
      [id, ago(ageDays)],
    );
    return id;
  };
  const history = (
    leadId: string,
    ageDays: number,
    row: { field?: string; old?: unknown; next?: unknown; note?: string } = {},
  ) =>
    lead.query(
      `INSERT INTO lead.lead_history (lead_id, to_status, field, old_value, new_value, note, created_at)
       VALUES ($1, 'REJECTED', $2, $3::jsonb, $4::jsonb, $5, $6)`,
      [
        leadId,
        row.field ?? null,
        row.old === undefined ? null : JSON.stringify(row.old),
        row.next === undefined ? null : JSON.stringify(row.next),
        row.note ?? null,
        ago(ageDays),
      ],
    );
  const outbox = (
    db: DataSource,
    schema: string,
    aggregate: [type: string, id: string],
    type: string,
    payload: unknown,
    status = 'PROCESSED',
  ) =>
    db.query(
      `INSERT INTO ${schema}.outbox_event (aggregate_type, aggregate_id, event_type, payload, status, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
      [...aggregate, type, JSON.stringify(payload), status, ago(1000)],
    );
  const leadRow = async (id: string) =>
    (
      (await lead.query(`SELECT * FROM lead.lead WHERE id = $1`, [
        id,
      ])) as Array<Record<string, any>>
    )[0];

  /** Buyurtma va uning tasdiqlangan lidi; mijoz ma’lumoti hamma nusxasi bilan. */
  const addOrder = async (
    status: string,
    ageDays: number,
    path: keyof typeof PATH = status,
  ) => {
    const leadId = await addLead(LeadStatus.CONFIRMED, ageDays);
    const at = ago(ageDays);
    const orderId = await addLeadOrder(
      checkout,
      { shop: '9', status, createdAt: at, history: PATH[path](at) },
      ++seq,
    );
    await checkout.query(
      `UPDATE checkout.sales_order SET lead_id = $2 WHERE id = $1`,
      [orderId, leadId],
    );
    await lead.query(`UPDATE lead.lead SET order_id = $2 WHERE id = $1`, [
      leadId,
      orderId,
    ]);
    await checkout.query(
      `INSERT INTO checkout.lead_order_request (event_id, lead_id, order_id, payload, status, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, 'DONE', $5)`,
      [
        `ev-${orderId}`,
        leadId,
        orderId,
        JSON.stringify({
          customerName: 'Aziza Karimova',
          customerPhone: PHONE,
          addressLine: ADDRESS,
          salePrice: 189000,
        }),
        at,
      ],
    );
    await outbox(
      checkout,
      'checkout',
      ['sales_order', orderId],
      'order.status.changed',
      {
        orderId,
        codAmount: 292000,
        recipient: {
          name: 'Aziza Karimova',
          phone: PHONE,
          regionSoato: '1726',
          addressLine: ADDRESS,
        },
      },
    );
    return { orderId, leadId };
  };
  const orderRow = async (id: string) =>
    (
      (await checkout.query(
        `SELECT * FROM checkout.sales_order WHERE id = $1`,
        [id],
      )) as Array<Record<string, any>>
    )[0];
  const dispute = (orderId: string, openedAgo: number, closedAgo?: number) =>
    checkout.query(
      `INSERT INTO checkout.order_dispute (order_id, reason, opened_by, opened_at, keep_until, closed_by, closed_at)
       VALUES ($1, 'Mijoz pul qaytarishni so‘radi', 7, $2::timestamptz, $2::timestamptz + interval '1 year', $3, $4)`,
      [
        orderId,
        ago(openedAgo),
        closedAgo === undefined ? null : 7,
        closedAgo === undefined ? null : ago(closedAgo),
      ],
    );

  describe('sukutda o‘chiq (qabul mezoni 3)', () => {
    /** Muddati ancha o‘tgan yozuvlar: yoqilsa — hammasi niqoblanadi (oxirgi test shuni ko‘rsatadi). */
    const seed = async () => {
      const id = await addLead(LeadStatus.REJECTED, 2000);
      await history(id, 2000, {
        field: 'address_line',
        old: { value: null },
        next: { value: ADDRESS },
      });
      await outbox(lead, 'lead', ['lead', id], 'lead.no_answer.sms', {
        leadId: id,
        phone: PHONE,
      });
      await addOrder('SETTLED', 2000);
      await addOrder('CANCELLED', 2000);
    };
    const off: Array<[string, () => Promise<unknown>]> = [
      ['sozlama hech qachon kiritilmagan', async () => undefined],
      ['muddat bor, lekin o‘chiq', () => enable({}, false)],
      [
        'o‘chiq va muddat bo‘sh',
        () =>
          enable({ leadRetentionDays: null, orderRetentionDays: null }, false),
      ],
      [
        'yoqilgan, keyin o‘chirilgan',
        () => enable().then(() => enable({}, false)),
      ],
    ];

    it.each(off)(
      '%s — ikkala sxemada bitta ham qator o‘zgarmaydi',
      async (_name, prepare) => {
        await seed();
        await prepare();
        const before = await dump();
        await expect(night()).resolves.toEqual({ orders: null, leads: null });
        await orderMask.daily();
        await new LeadPiiMaskScheduler(leadMask).daily();
        await expect(dump()).resolves.toEqual(before);
        expect(audit).not.toHaveBeenCalled();
      },
    );

    it('checkout sozlamani ola olmasa — buyurtmalar o‘zgarmaydi', async () => {
      await seed();
      await enable();
      leadDown = true;
      const before = await dump();
      await expect(orderMask.runDaily(NOW)).resolves.toBeNull();
      await expect(dump()).resolves.toEqual(before);
    });

    it('yoqish: muddatsiz, chegaradan tashqari yoki asossiz — 400 va yozilmaydi', async () => {
      for (const bad of [
        { leadRetentionDays: null, orderRetentionDays: null },
        { leadRetentionDays: 89 },
        { orderRetentionDays: 3651 },
        { comment: ' ' },
        { enabled: 'true' },
      ])
        await expect(enable(bad as never)).rejects.toMatchObject({
          status: 400,
        });
      await expect(settings.state()).resolves.toEqual({
        enabled: false,
        leadRetentionDays: null,
        orderRetentionDays: null,
        comment: null,
        updatedBy: null,
        updatedAt: null,
      });
      const { before, after } = await enable();
      expect(before.enabled).toBe(false);
      expect(after).toMatchObject({ enabled: true, ...TERMS, updatedBy: '1' });
    });

    it('nazorat: aynan shu yozuvlar yoqilganda niqoblanadi; faqat berilgan muddat qismi ishlaydi', async () => {
      await seed();
      await enable({ orderRetentionDays: null });
      await expect(night()).resolves.toMatchObject({
        orders: { orders: 0 },
        leads: { leads: 1 },
      });
      await enable();
      await expect(night()).resolves.toMatchObject({
        orders: { orders: 2 },
        leads: { leads: 2 },
      });
      const text = JSON.stringify(await dump());
      for (const secret of [PHONE.slice(1), 'Aziza', 'Turkiston', 'Navoiy'])
        expect(text).not.toContain(secret);
    });
  });

  it('TC1: muddati o‘tgan rad etilgan lid — telefon niqoblandi, manzil o‘chdi, nusxalari ham; audit soni bilan', async () => {
    const id = await addLead(LeadStatus.REJECTED, 366);
    await history(id, 366, {
      field: 'address_line',
      old: { value: 'Eski ko‘cha 1' },
      next: { value: ADDRESS },
      note: 'Operator manzilni tuzatdi',
    });
    await history(id, 366, {
      field: 'reopen',
      next: { reason: 'Mijoz 90 123-45-67 dan so‘radi' },
      note: 'Admin qayta ochdi: mijoz +998 90 123 45 67 dan so‘radi, buyurtma #1183, 2027-05-01',
    });
    await lead.query(
      `INSERT INTO lead.lead_attempt (lead_id, operator_id, outcome, comment) VALUES ($1, 41, 'REJECTED', 'Akasi 901234567')`,
      [id],
    );
    await outbox(lead, 'lead', ['lead', id], 'lead.confirmed', {
      leadId: id,
      customerName: 'Aziza Karimova',
      customerPhone: PHONE,
      addressLine: ADDRESS,
      salePrice: 189000,
    });
    const [stream] = (await lead.query(
      `INSERT INTO lead.stream (code, affiliate_id, product_id, sale_price) VALUES ('c1', 42, 501, 189000) RETURNING id`,
    )) as Array<{ id: string }>;
    await lead.query(
      `INSERT INTO lead.capi_delivery (lead_id, stream_id, event, request) VALUES ($1, $2, 'Lead', $3::jsonb)`,
      [
        id,
        stream.id,
        JSON.stringify({
          url: 'https://graph.facebook.com',
          body: JSON.stringify(
            { data: [{ user_data: { ph: ['a'.repeat(64)] } }] },
            null,
            2,
          ),
        }),
      ],
    );
    const before = await leadRow(id);
    await enable();
    const { leads } = await night();
    expect(leads).toMatchObject({ leads: 1, copies: 6 });

    const token = piiPhoneToken(PHONE, SECRET);
    const after = await leadRow(id);
    expect(after).toEqual({
      ...before,
      name: '***',
      phone_e164: token,
      address_line: null,
      pii_masked_at: NOW,
    });
    const text = JSON.stringify(await dump());
    for (const secret of [
      '901234567',
      '90 123',
      'Aziza',
      'Turkiston',
      'Eski ko‘cha',
      'a'.repeat(64),
    ])
      expect(text).not.toContain(secret);
    // qolgan matn va raqamlar joyida
    expect(text).toContain('buyurtma #1183, 2027-05-01');
    expect(text).toContain('189000');

    const [run] = (await lead.query(
      `SELECT * FROM lead.pii_mask_run`,
    )) as any[];
    expect(run).toMatchObject({ leads: 1, copies: 6, lead_days: 365 });
    expect(audit).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: null,
        action: 'pii.mask.run',
        entityType: 'PiiRetention',
        entityId: run.id,
        meta: { service: 'lead', leads: 1, copies: 6 },
      },
    );
    // baza to‘liq raqam yoki manzilni niqoblangan lidga qaytib yozdirmaydi
    await expect(
      lead.query(`UPDATE lead.lead SET phone_e164 = $2 WHERE id = $1`, [
        id,
        PHONE,
      ]),
    ).rejects.toThrow(/chk_lead_lead_pii_masked/);

    // idempotent: ikkinchi kecha hech narsa o‘zgartirmaydi
    const settled = await dump();
    await expect(night()).resolves.toMatchObject({
      leads: { leads: 0, copies: 0 },
    });
    await expect(dump()).resolves.toEqual(settled);
  });

  it('TC2: muddati o‘tmagan, ochiq yoki yaqinda harakat bo‘lgan lid o‘zgarmaydi', async () => {
    await addLead(LeadStatus.REJECTED, 364);
    await addLead(LeadStatus.NEW, 900);
    await addLead(LeadStatus.CALLBACK, 900);
    await history(await addLead(LeadStatus.REJECTED, 900), 30, {
      field: 'duplicate',
    });
    await enable();
    const before = await dump();
    await expect(night()).resolves.toMatchObject({ leads: { leads: 0 } });
    await expect(dump()).resolves.toEqual(before);
  });

  it('nizoli lid kutadi: ochiq shikoyat, nizoli qo‘ng‘iroq, ochiq firibgarlik (guruh ham), yuborilmagan hodisa', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push(await addLead(LeadStatus.REJECTED, 900));
    const [complaint, call, fraud, group, pending] = ids;
    await lead.query(
      `INSERT INTO lead.complaint (source, lead_id, affiliate_id, product_id, text, created_by, status)
       VALUES ('SUPERVISOR', $1, 42, 501, 'Shikoyat', 7, 'NEW')`,
      [complaint],
    );
    await lead.query(
      `INSERT INTO lead.call (ref, lead_id, operator_id, channel, customer_phone_hash, status, ended_at, end_reason,
                              requested_at, dispute_reason, dispute_at, dispute_until)
       VALUES (gen_random_uuid(), $1, 41, 'OFFICE', 'x', 'ENDED', $2, 'ANSWERED', $2, 'ORDER_DISPUTE', $3, $4)`,
      [call, ago(900), ago(300), ago(-65)],
    );
    await lead.query(
      `INSERT INTO lead.fraud_incident (rule, status, subject_key, lead_id, summary, evidence, detected_at)
       VALUES ('SELF_ORDER', 'OPEN', 'lead:1', $1, 'x', '{}', $3),
              ('SELF_ORDER', 'OPEN', 'address:1', NULL, 'x', jsonb_build_object('address', 'Uy 1', 'leadIds', jsonb_build_array($2::text)), $3)`,
      [fraud, group, ago(900)],
    );
    await outbox(
      lead,
      'lead',
      ['lead', pending],
      'lead.no_answer.sms',
      { phone: PHONE },
      'PENDING',
    );
    await enable();
    const before = await dump();
    await expect(night()).resolves.toMatchObject({ leads: { leads: 0 } });
    await expect(dump()).resolves.toEqual(before);

    // hammasi hal bo‘lib, yana to‘liq muddat o‘tgach — niqoblanadi
    await lead.query(
      `UPDATE lead.complaint SET status = 'CLOSED', closed_at = $1, closed_by = 7, close_comment = 'Hal bo‘ldi'`,
      [ago(10)],
    );
    await lead.query(
      `UPDATE lead.fraud_incident SET status = 'DISMISSED', closed_at = $1`,
      [ago(10)],
    );
    await lead.query(`UPDATE lead.outbox_event SET status = 'PROCESSED'`);
    await expect(night()).resolves.toMatchObject({ leads: { leads: 3 } });
    expect(isPiiPhoneToken((await leadRow(complaint)).phone_e164)).toBe(false);
    await expect(
      night(new Date(NOW.getTime() + 366 * DAY)),
    ).resolves.toMatchObject({ leads: { leads: 2 } });
    const [incident] = (await lead.query(
      `SELECT evidence FROM lead.fraud_incident WHERE subject_key = 'address:1'`,
    )) as any[];
    expect(incident.evidence).toEqual({ address: null, leadIds: [group] });
  });

  it('TC3: nizoli buyurtma o‘zgarmaydi — ochiq nizo, saqlash muddati tugamagan, yaqinda yopilgan; lidi ham', async () => {
    const open = await addOrder('SETTLED', 1500);
    await dispute(open.orderId, 1400);
    const kept = await addOrder('SETTLED', 1500);
    await dispute(kept.orderId, 300, 290);
    const justClosed = await addOrder('SETTLED', 1500);
    await dispute(justClosed.orderId, 1400, 20);
    const conflict = await addOrder('SETTLED', 1500);
    await checkout.query(
      `INSERT INTO checkout.outbox_event (aggregate_type, aggregate_id, event_type, payload, status, created_at)
       VALUES ('elchi_status_conflict', $1, 'elchi.status.conflict', '{}', 'PROCESSED', $2)`,
      [conflict.orderId, ago(200)],
    );
    // yakunlanmagan buyurtma ham
    await addOrder('REMITTED', 1500);
    await addOrder('RETURN_REQUESTED', 1500);
    await addOrder('SETTLED', 729);
    await enable();
    const before = await dump();
    await expect(night()).resolves.toMatchObject({
      orders: { orders: 0, copies: 0 },
      leads: { leads: 0, copies: 0 },
    });
    await expect(dump()).resolves.toEqual(before);

    // nizo ancha oldin yopilgan — oddiy qoida
    const old = await addOrder('SETTLED', 1500);
    await dispute(old.orderId, 1400, 1300);
    await expect(night()).resolves.toMatchObject({
      orders: { orders: 1 },
      leads: { leads: 1 },
    });
    expect((await orderRow(old.orderId)).delivery_address).toBeNull();
    expect((await orderRow(open.orderId)).delivery_address).not.toBeNull();
  });

  it('buyurtma: faqat ism, telefon, manzil o‘zgaradi; nusxalar tozalanadi; lid buyurtmasidan keyin', async () => {
    const { orderId, leadId } = await addOrder('SETTLED', 800);
    await checkout.query(
      `INSERT INTO checkout.order_problem_signal (order_id, reason, source, actor_id, note, occurred_at)
       VALUES ($1, 'ADDRESS_INVALID', 'OPERATOR', 41, 'To‘g‘risi: Turkiston 29-uy', $2)`,
      [orderId, ago(800)],
    );
    const before = await orderRow(orderId);
    await enable();
    checkoutDown = true;
    // buyurtma hali niqoblanmagan (lead jarayoni birinchi ishlasa ham) yoki checkout o‘chiq — lid kutadi
    await expect(leadMask.runDaily(NOW)).resolves.toMatchObject({ leads: 0 });
    checkoutDown = false;
    await expect(leadMask.runDaily(NOW)).resolves.toMatchObject({ leads: 0 });

    await expect(orderMask.runDaily(NOW)).resolves.toMatchObject({
      orders: 1,
      copies: 3,
    });
    const after = await orderRow(orderId);
    expect(after).toEqual({
      ...before,
      buyer_name: '***',
      customer_phone: piiPhoneToken(PHONE, SECRET),
      delivery_address: null,
      pii_masked_at: NOW,
    });
    await expect(leadMask.runDaily(NOW)).resolves.toMatchObject({ leads: 1 });
    expect((await leadRow(leadId)).phone_e164).toBe(after.customer_phone);
    const text = JSON.stringify(await dump());
    for (const secret of ['901234567', 'Aziza', 'Turkiston', 'Navoiy'])
      expect(text).not.toContain(secret);
    expect(text).toContain('"codAmount":292000');
  });

  it('buyurtmasi yaratilmagan lid so‘rovi va eski sayt buyurtmasi', async () => {
    const id = await addLead(LeadStatus.REJECTED, 400);
    const active = await addLead(LeadStatus.REJECTED, 100);
    for (const [leadId, days] of [
      [id, 400],
      [active, 100],
    ] as const)
      await checkout.query(
        `INSERT INTO checkout.lead_order_request (event_id, lead_id, order_id, payload, status, updated_at)
         VALUES ('f-' || $1, $1::bigint, 9000 + $1::bigint, $2::jsonb, 'FAILED', $3)`,
        [
          leadId,
          JSON.stringify({ customerPhone: PHONE, addressLine: ADDRESS }),
          ago(days),
        ],
      );
    const legacy = await addLeadOrder(
      checkout,
      { shop: '9', status: 'FULFILLED', createdAt: ago(800), legacy: true },
      ++seq,
    );
    await enable();
    await expect(night()).resolves.toMatchObject({
      orders: { orders: 1, copies: 1 },
      leads: { leads: 1 },
    });
    expect(await orderRow(legacy)).toMatchObject({
      buyer_name: '***',
      customer_phone: null,
      delivery_address: null,
    });
    const requests = (await checkout.query(
      `SELECT lead_id::text AS id, payload->>'customerPhone' AS phone FROM checkout.lead_order_request ORDER BY id`,
    )) as any[];
    expect(requests).toEqual([
      { id, phone: '***' },
      { id: active, phone: PHONE },
    ]);
  });

  it('TC4: sotuvchi, operator, platforma, variant va darvoza statistikasi oldin va keyin bir xil', async () => {
    await seedPlatformStats(lead);
    // takroriy xarid: birinchi xaridi eski (niqoblanadi), ikkinchisi yangi (niqoblanmaydi)
    const first = await addLead(LeadStatus.CONFIRMED, 800, {
      phoneE164: '+998977777777',
    });
    const second = await addLead(LeadStatus.CONFIRMED, 100, {
      phoneE164: '+998977777777',
    });
    // oxirgi 4 raqami bir xil boshqa mijoz — takroriy emas
    const other = await addLead(LeadStatus.CONFIRMED, 100, {
      phoneE164: '+998937777777',
    });
    for (const [id, at] of [
      [first, '2026-12-05T09:00:00Z'],
      [second, '2028-05-17T09:00:00Z'],
      [other, '2028-05-18T09:00:00Z'],
    ])
      await lead.query(
        `UPDATE lead.lead SET delivered_at = $2, updated_at = created_at WHERE id = $1`,
        [id, at],
      );
    await lead.query(
      `UPDATE lead.lead SET updated_at = '2026-12-03T00:00:00Z' WHERE id < $1`,
      [first],
    );
    // hamma tasdiqlangan lidning buyurtmasi bor
    for (const { id } of (await lead.query(
      `SELECT id FROM lead.lead WHERE status = 'CONFIRMED' AND id <= $1 ORDER BY id`,
      [first],
    )) as Array<{ id: string }>) {
      const at = '2026-12-06T00:00:00.000Z';
      const orderId = await addLeadOrder(
        checkout,
        {
          shop: '9',
          status: 'SETTLED',
          createdAt: at,
          history: PATH.SETTLED(at),
        },
        ++seq,
      );
      await checkout.query(
        `UPDATE checkout.sales_order SET lead_id = $2 WHERE id = $1`,
        [orderId, id],
      );
    }

    const finance = {
      send: () => of({ rows: [], total: 0, lines: [] }),
    } as never;
    const platform = new PlatformStatsService(lead, finance);
    const gates = new GateStatsService(lead, platform, config);
    jest
      .spyOn(gates as never, 'today' as never)
      .mockReturnValue('2028-05-24' as never);
    const period = { from: '2026-12-01', to: '2026-12-31' };
    const snapshot = async () => {
      const seller = new LeadStatsService(lead, finance);
      const affiliate: unknown[] = [];
      for (const affiliateId of ['42', '43'])
        for (const groupBy of Object.values(AffiliateStatsGroupBy))
          affiliate.push(
            await seller.affiliateStats({
              affiliateId,
              query: { ...period, groupBy },
            }),
          );
      return {
        affiliate,
        operator: await seller.operatorStats({
          operatorId: '41',
          query: period,
        } as never),
        platform: await platform.platform({
          ...period,
          groupBy: PlatformMetricsGroupBy.DAY,
        }),
        variant: await new VariantReportService(lead, {
          list: () => Promise.resolve([]),
        } as never).report(period, NOW),
        gates: await gates.gates({ weeks: 2 }),
        // pul va sanalar: shaxsiy ustunlardan boshqa hamma ustun
        leads: await lead.query(
          `SELECT to_jsonb(l) - '{name,phone_e164,address_line,pii_masked_at}'::text[] AS r FROM lead.lead l ORDER BY id`,
        ),
        orders: await checkout.query(
          `SELECT to_jsonb(o) - '{buyer_name,customer_phone,delivery_address,pii_masked_at}'::text[] AS r
             FROM checkout.sales_order o ORDER BY id`,
        ),
        items: await checkout.query(
          `SELECT * FROM checkout.sales_order_item ORDER BY id`,
        ),
        phones: await lead.query(
          `SELECT count(DISTINCT phone_e164)::int AS n FROM lead.lead WHERE created_at < '2027-01-01'`,
        ),
      };
    };
    const before = await snapshot();
    // ko‘rsatkichlar bo‘sh emas; takroriy xarid — 2 tadan 1 tasi
    expect(JSON.stringify(before.affiliate)).toMatch(/"delivered":[1-9]/);
    expect(JSON.stringify(before.gates)).toMatch(/50/);

    await enable({ orderRetentionDays: 365 });
    const result = await night();
    // 4 rad/yaroqsiz/dublikat/aloqasiz + 4 tasdiqlangan (seed) + birinchi xarid
    expect(result.orders!.orders).toBe(5);
    expect(result.leads!.leads).toBe(9);
    await expect(snapshot()).resolves.toEqual(before);
  });

  it('o‘chirilsa — keyingi partiyadan oldin to‘xtaydi; boshqa nusxa ishlayotgan bo‘lsa — ishlamaydi', async () => {
    const id = await addLead(LeadStatus.REJECTED, 900);
    await lead.query(
      `INSERT INTO lead.lead (source, product_id, name, phone_e164, region_soato, district_soato, address_line,
                              where_deliver, sale_price, status, reject_reason, created_at, updated_at)
       SELECT source, product_id, name, '+99890' || lpad(g::text, 7, '0'), region_soato, district_soato, address_line,
              where_deliver, sale_price, status, reject_reason, created_at, updated_at
         FROM lead.lead, generate_series(1, 249) g WHERE id = $1`,
      [id],
    );
    await enable();
    const masked = async () =>
      Number(
        (
          (await lead.query(
            `SELECT count(*) AS n FROM lead.lead WHERE pii_masked_at IS NOT NULL`,
          )) as any[]
        )[0].n,
      );
    await lock!.query('BEGIN');
    await lock!.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
      LEADER_LOCK_CLASS,
      LEAD_PII_MASK_JOB,
    ]);
    await expect(leadMask.runDaily(NOW)).resolves.toBeNull();
    await lock!.query('ROLLBACK');
    expect(await masked()).toBe(0);

    const terms = jest.spyOn(settings, 'terms');
    const on = { leadDays: 365, orderDays: null };
    // ishga tushish va birinchi partiya — yoqilgan, keyin superadmin o‘chirdi
    terms
      .mockResolvedValueOnce(on)
      .mockResolvedValueOnce(on)
      .mockResolvedValue(null);
    await expect(leadMask.runDaily(NOW)).resolves.toMatchObject({ leads: 200 });
    expect(await masked()).toBe(200);
    terms.mockRestore();
    await expect(leadMask.runDaily(NOW)).resolves.toMatchObject({ leads: 50 });
  });

  it('qora ro‘yxat: niqoblangan rad etish sanalmaydi, chora yozuvidagi raqam niqoblanadi, jurnal baribir o‘zgarmas', async () => {
    const blacklist = new BlacklistService(lead);
    const old = [
      await addLead(LeadStatus.REJECTED, 900),
      await addLead(LeadStatus.REJECTED, 800),
    ];
    const recent = '+998935554433';
    await addLead(LeadStatus.REJECTED, 900, { phoneE164: recent });
    await addLead(LeadStatus.REJECTED, 20, { phoneE164: recent });
    await lead.query(
      `INSERT INTO lead.fraud_action (action, rule, target_type, target_id, reason, evidence)
       VALUES ('BLACKLIST', 'BLACKLIST', 'PHONE', $1, 'x', '{"rejections": 2}'),
              ('BLACKLIST', 'BLACKLIST', 'PHONE', $2, 'x', '{"rejections": 2}')`,
      [PHONE, recent],
    );
    await lead.query(
      `INSERT INTO lead.blacklist_release (phone_e164, lead_id, lead_ids, rejections, reason, actor_id)
       VALUES ($1, $2, ARRAY[$2]::bigint[], 1, 'Mijoz uzr so‘radi', 7)`,
      [PHONE, old[0]],
    );
    await enable();
    await expect(night()).resolves.toMatchObject({ leads: { leads: 3 } });

    const token = piiPhoneToken(PHONE, SECRET);
    const targets = (await lead.query(
      `SELECT target_id AS t FROM lead.fraud_action ORDER BY id`,
    )) as Array<{ t: string }>;
    // ikkinchi raqamning muddati o‘tmagan lidi bor — tegilmaydi
    expect(targets.map((r) => r.t)).toEqual([token, recent]);
    const [release] = (await lead.query(
      `SELECT phone_e164 AS phone FROM lead.blacklist_release`,
    )) as any[];
    expect(release.phone).toBe(token);
    await expect(countRejections(lead.manager, token)).resolves.toBe(0);
    await expect(countRejections(lead.manager, recent)).resolves.toBe(1);
    await expect(blacklist.list()).resolves.toMatchObject({ total: 0 });

    // `fraud_action` — faqat niqoblash istisno
    for (const sql of [
      `UPDATE lead.fraud_action SET reason = 'boshqa'`,
      `UPDATE lead.fraud_action SET target_id = '+998900000000' WHERE target_id LIKE '+%'`,
      `UPDATE lead.fraud_action SET target_id = '*AAAAAAAAAAA0000' WHERE target_id LIKE '+%'`,
      `UPDATE lead.fraud_action SET target_id = '${recent}' WHERE target_id LIKE '*%'`,
      `UPDATE lead.fraud_action SET evidence = '{}'`,
      `UPDATE lead.fraud_action SET evidence = evidence || '{"address": null}'`,
      `DELETE FROM lead.fraud_action`,
    ])
      await expect(lead.query(sql)).rejects.toThrow(/faqat qo‘shiladi/);
  });

  it('niqoblangan lid qayta ochilmaydi — 409 LEAD_PII_MASKED', async () => {
    const id = await addLead(LeadStatus.REJECTED, 900);
    await enable();
    await night();
    const admin = new LeadAdminService(
      lead.getRepository(Lead),
      {} as never,
      {} as never,
    );
    await expect(
      admin.reopen('1', id, 'Mijoz qo‘ng‘iroq qildi'),
    ).rejects.toMatchObject({
      response: { errorCode: LEAD_PII_MASKED },
      status: 409,
    });
  });

  it('migratsiya: niqoblangan yozuv bor — qaytarilmaydi; yo‘q — qaytadi va qayta yuriladi', async () => {
    const { orderId } = await addOrder('SETTLED', 900);
    await enable();
    await night();
    await expect(lead.undoLastMigration()).rejects.toThrow(/niqoblangan lid/);
    await expect(checkout.undoLastMigration()).rejects.toThrow(
      /niqoblangan buyurtma/,
    );
    expect((await orderRow(orderId)).pii_masked_at).not.toBeNull();
    for (const [db, schema] of [
      [lead, 'lead'],
      [checkout, 'checkout'],
    ] as const) {
      await db.query(
        `TRUNCATE ${(await tablesOf(db, schema)).join(', ')} RESTART IDENTITY CASCADE`,
      );
      await db.undoLastMigration();
      expect(await db.runMigrations()).toHaveLength(1);
    }
  });
});
