import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CatalogOfferSnapshot,
  CheckoutDeliveryDestination,
  LeadExportColumn,
  LeadPhoneViewer,
  LeadRejectReason,
  LeadSource,
  LeadStatus,
  OPERATOR_TEAM_RPC,
  OperatorPhoneKind,
  OperatorWorkState,
  Role,
} from '@app/common';
import { LEAD_DB } from '../database';
import {
  Lead,
  LeadAttempt,
  LeadHistory,
  OfferContent,
  OperatorPhone,
  OperatorState,
  Stream,
} from '../entities';
import { LeadAddressService } from '../lead-address.service';
import { LeadAdminController } from '../lead-admin.controller';
import { LeadAdminService } from '../lead-admin.service';
import { LeadCardService } from '../lead-card.service';
import { LeadQueueController } from '../lead-queue.controller';
import { LeadQueueService } from '../lead-queue.service';
import { LeadUpsellController } from '../lead-upsell.controller';
import { LeadUpsellService } from '../lead-upsell.service';
import { CallService } from './call.service';
import { PhoneRevealService } from './phone-reveal.service';
import { TelephonyProvider } from './telephony.provider';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** lead sxemasini qayta yaratadigan integratsiya testlari ketma-ket (BE-31). */
const LEAD_SCHEMA_TEST_LOCK = 2_304_002;

const PHONE = '+998901234567';
const MASKED = '****4567';
const ON = { OPERATOR_PHONE_REVEAL: 'on' };

/**
 * BE-139 haqiqiy PostgreSQL da: RPC controllerlari haqiqiy servislar bilan, identity (audit, jamoa) — soxta.
 * Operator 41 nazoratchi 9 jamoasida, operator 42 — nazoratchi 10 jamoasida.
 *   TEST_DATABASE_URL=postgresql://.../elchi_lead_test npx jest phone-reveal.integration
 */
describeWithPostgres('BE-139 operatorga to‘liq raqam (PostgreSQL)', () => {
  let db: DataSource;
  let lock: Client | undefined;
  let stream: Stream;
  let audit: Array<Record<string, unknown>>;
  let teamCalls: number;
  let auditReply: () => Observable<unknown>;
  let teamReply: ((supervisorId: string) => Observable<unknown>) | null;
  const teams: Record<string, string> = { '9': '41', '10': '42' };

  const identity = {
    send: (pattern: { cmd: string }, data: Record<string, unknown>) => {
      if (pattern.cmd === 'identity.audit.log') {
        audit.push(data);
        return auditReply();
      }
      if (pattern.cmd === OPERATOR_TEAM_RPC.OF_SUPERVISOR) {
        teamCalls++;
        const supervisorId = String(data.supervisorId);
        if (teamReply) return teamReply(supervisorId);
        const member = teams[supervisorId];
        return of({
          team: member ? { id: '3' } : null,
          operators: member ? [{ id: member }] : [],
        });
      }
      return throwError(() => new Error(`kutilmagan identity: ${pattern.cmd}`));
    },
  };
  const offer = {
    productId: '512',
    name: 'Tarozi',
    weightGrams: 300,
    cpaAvailable: true,
    withdrawn: false,
    approvedPrice: 85_000,
    centerDeliveryFee: 30_000,
    addressDeliveryFee: 50_000,
    stock: 45,
  } as CatalogOfferSnapshot;
  const catalog = {
    get: async (id: string) => ({ ...offer, productId: String(id) }),
    list: async () => [],
    orderSnapshotMany: async () => null,
  } as never;

  /** Sozlama bilan lead-service RPC lari (gateway shularni chaqiradi). */
  const rpc = (env: Record<string, string>) => {
    const config = new ConfigService(env);
    const phones = new PhoneRevealService(
      db.getRepository(Lead),
      config,
      new TelephonyProvider(config),
      identity as never,
    );
    const integration = { send: () => of([]) } as never;
    const cards = new LeadCardService(
      db.getRepository(Lead),
      db.getRepository(LeadAttempt),
      db.getRepository(LeadHistory),
      db.getRepository(OfferContent),
      catalog,
      {
        send: () => of({ deliveryFee: 30_000, deliveryMode: 'PARTIAL' }),
      } as never,
      integration,
    );
    const upsell = new LeadUpsellService(db, catalog, cards);
    const address = {
      confirmByOperator: async () => undefined,
    } as unknown as LeadAddressService;
    const adminService = new LeadAdminService(
      db.getRepository(Lead),
      catalog,
      cards,
    );
    return {
      queue: new LeadQueueController(
        new LeadQueueService(
          db,
          address,
          undefined,
          undefined,
          undefined,
          new CallService(
            db,
            new TelephonyProvider(config),
            config,
            {} as never,
          ),
          undefined,
          undefined,
          phones,
        ),
        cards,
        address,
        {} as never,
        phones,
      ),
      upsell: new LeadUpsellController(upsell, {} as never, phones),
      admin: new LeadAdminController(adminService, phones),
      adminService,
    };
  };
  const viewer = (
    userId: string,
    role: Role = Role.OPERATOR_LEAD,
  ): LeadPhoneViewer => ({ userId, role, ip: '10.0.0.1' });

  const addLead = (over: Partial<Lead> = {}) =>
    db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        source: LeadSource.LANDING,
        streamId: stream.id,
        affiliateId: '77',
        productId: '501',
        name: 'Aziza',
        phoneE164: PHONE,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
        salePrice: '189000',
        status: LeadStatus.BOOKED,
        operatorId: '41',
        bookedUntil: new Date(Date.now() + 10 * 60_000),
        ...over,
      }),
    );
  const operatorCard = (
    env: Record<string, string>,
    leadId: string,
    userId = '41',
    role: Role = Role.OPERATOR_LEAD,
  ) =>
    rpc(env).queue.card({
      operatorId: userId,
      leadId,
      phoneViewer: viewer(userId, role),
    });
  const adminCard = (
    env: Record<string, string>,
    leadId: string,
    userId: string,
    role: Role,
  ) =>
    rpc(env).admin.card({
      leadId,
      viewer: { admin: role !== Role.SUPERVISOR },
      phoneViewer: viewer(userId, role),
    });
  const hidden = (card: { phone: string | null; phoneMasked: string }) => {
    expect(card.phone).toBeNull();
    expect(card.phoneMasked).toBe(MASKED);
    expect(JSON.stringify(card)).not.toContain('901234567');
  };

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [LEAD_SCHEMA_TEST_LOCK]);
    db = new DataSource({
      type: 'postgres',
      url,
      schema: 'lead',
      entities: LEAD_DB.entities,
      migrations: LEAD_DB.migrations,
      synchronize: false,
      logging: false,
    });
    await db.initialize();
    await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
    await db.query('CREATE SCHEMA lead');
    await db.runMigrations();
    stream = await db.getRepository(Stream).save({
      code: 'ph1',
      affiliateId: '77',
      productId: '501',
      salePrice: '189000',
    });
  }, 300_000);

  afterAll(async () => {
    if (db?.isInitialized) {
      await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
      await db.destroy();
    }
    await lock?.end();
  });

  beforeEach(async () => {
    await db.query('TRUNCATE lead.lead CASCADE');
    audit = [];
    teamCalls = 0;
    auditReply = () => of({ id: '1' });
    teamReply = null;
  });
  afterEach(() => jest.restoreAllMocks());

  it('TC1, TC5: yoqilgan — bron qilgan operator to‘liq raqamni ko‘radi; har berilish auditda, raqamsiz', async () => {
    await db.getRepository(OperatorState).save({
      operatorId: '41',
      state: OperatorWorkState.ONLINE,
      stateSince: new Date(),
    });
    const lead = await addLead({
      status: LeadStatus.NEW,
      operatorId: null,
      bookedUntil: null,
    });
    const taken = await rpc(ON).queue.next({
      operatorId: '41',
      phoneViewer: viewer('41'),
    });
    expect(taken).toMatchObject({
      id: lead.id,
      status: LeadStatus.BOOKED,
      phone: PHONE,
      phoneMasked: MASKED,
    });
    expect((await operatorCard(ON, lead.id)).phone).toBe(PHONE);
    const entry = {
      actorId: '41',
      action: 'lead.phone.reveal',
      entityType: 'Lead',
      entityId: lead.id,
      meta: { role: Role.OPERATOR_LEAD, operatorId: '41', ip: '10.0.0.1' },
    };
    expect(audit).toEqual([entry, entry]); // vaqt — identity `created_at`
    expect(JSON.stringify(audit)).not.toMatch(/901234567|4567/);
  });

  it('manzil saqlash, qo‘shimcha tovar qo‘shish va olib tashlash javobida ham raqam bor va har biri auditda', async () => {
    const lead = await addLead();
    const { queue, upsell } = rpc(ON);
    const base = {
      operatorId: '41',
      leadId: lead.id,
      phoneViewer: viewer('41'),
    };
    const saved = await queue.updateAddress({ ...base, address: {} as never });
    const added = await upsell.add({ ...base, productId: '512', quantity: 1 });
    const itemId = added.items.find((i) => i.upsell)!.itemId;
    const removed = await upsell.remove({ ...base, itemId });
    expect([saved.phone, added.phone, removed.phone]).toEqual(
      Array(3).fill(PHONE),
    );
    expect(audit).toHaveLength(3);
  });

  it('TC2: boshqa operator bron qilgan lid — operatorga 404, raqam ham, audit ham yo‘q', async () => {
    const lead = await addLead({ operatorId: '42' });
    await expect(operatorCard(ON, lead.id)).rejects.toMatchObject({
      status: 404,
    });
    expect(audit).toEqual([]);
  });

  it.each([
    ['TC3: sozlama yo‘q', {}],
    ['TC3: sozlama off', { OPERATOR_PHONE_REVEAL: 'off' }],
    ['TC3: sozlama bo‘sh', { OPERATOR_PHONE_REVEAL: '' }],
    [
      'TC4: telefoniya ulangan',
      { ...ON, TELEPHONY_API_URL: 'https://pbx.example.com/api' },
    ],
  ])(
    '%s — operator va nazoratchiga faqat yashirin raqam, audit yo‘q',
    async (_name, env) => {
      const lead = await addLead();
      hidden(await operatorCard(env as Record<string, string>, lead.id));
      hidden(
        await adminCard(
          env as Record<string, string>,
          lead.id,
          '9',
          Role.SUPERVISOR,
        ),
      );
      expect(audit).toEqual([]);
      expect(teamCalls).toBe(0);
    },
  );

  it.each([
    ['sozlama yo‘q', {}, false, false],
    ['sozlama off', { OPERATOR_PHONE_REVEAL: 'off' }, false, false],
    ['yoqilgan, telefoniya yo‘q', ON, true, false],
    [
      'yoqilgan, lekin telefoniya ulangan',
      { ...ON, TELEPHONY_API_URL: 'https://pbx.example.com/api' },
      false,
      true,
    ],
  ])(
    'FE-106: holatdagi `phoneReveal` — %s: o‘qishda ham, o‘zgartirishda ham bir xil, faqat rejim belgisi',
    async (_name, env, phoneReveal, callEnabled) => {
      await db.query('TRUNCATE lead.operator_state, lead.operator_phone');
      // telefon biriktirilgan: `callEnabled` avvalgidek faqat telefoniya ulanganda true
      await db.getRepository(OperatorPhone).save({
        operatorId: '41',
        kind: OperatorPhoneKind.EXTENSION,
        value: '101',
        updatedBy: '1',
      });
      await addLead();
      const { queue } = rpc(env as Record<string, string>);
      const mode = { phoneReveal, callEnabled };
      const before = await queue.getState({ operatorId: '41' }); // holat hali tanlanmagan
      expect(before).toMatchObject({
        state: OperatorWorkState.OFFLINE,
        ...mode,
      });
      const changed = await queue.state({
        operatorId: '41',
        state: OperatorWorkState.ONLINE,
      });
      expect(changed).toMatchObject({
        state: OperatorWorkState.ONLINE,
        activeBookings: 1,
        ...mode,
      });
      expect(await queue.getState({ operatorId: '41' })).toEqual(changed);
      // raqam ham, audit ham yo‘q
      expect(JSON.stringify([before, changed])).not.toMatch(/4567/);
      expect(audit).toEqual([]);
    },
  );

  it('bron muddati o‘tgan (navbatga hali qaytmagan), rejalashtirilgan yoki tasdiqlangan lid — faqat yashirin raqam', async () => {
    const expired = await addLead({
      bookedUntil: new Date(Date.now() - 1_000),
    });
    hidden(await operatorCard(ON, expired.id));
    hidden(await adminCard(ON, expired.id, '9', Role.SUPERVISOR));
    const callback = await addLead({
      status: LeadStatus.CALLBACK,
      bookedUntil: null,
      nextAttemptAt: new Date(Date.now() + 3_600_000),
    });
    hidden(await operatorCard(ON, callback.id));
    const confirmed = await addLead({
      status: LeadStatus.CONFIRMED,
      bookedUntil: null,
    });
    hidden(await adminCard(ON, confirmed.id, '9', Role.SUPERVISOR));
    expect(audit).toEqual([]);
  });

  it('karta yig‘ilayotganda lid boshqa operatorga o‘tdi — raqam berilmaydi', async () => {
    const lead = await addLead();
    const { queue } = rpc(ON);
    const cards = (queue as unknown as { cards: LeadCardService }).cards;
    const build = cards.build.bind(cards);
    jest.spyOn(cards, 'build').mockImplementation(async (row) => {
      const card = await build(row);
      await db
        .getRepository(Lead)
        .update({ id: lead.id }, { operatorId: '42' });
      return card;
    });
    hidden(
      await queue.card({
        operatorId: '41',
        leadId: lead.id,
        phoneViewer: viewer('41'),
      }),
    );
    expect(audit).toEqual([]);
  });

  it('nazoratchi: o‘z jamoasi operatori bronidagi lid — to‘liq, boshqa jamoaniki — yashirin; o‘zi bron qilgani — to‘liq', async () => {
    const mine = await addLead();
    const other = await addLead({ operatorId: '42' });
    const own = await addLead({ operatorId: '9' });
    expect((await adminCard(ON, mine.id, '9', Role.SUPERVISOR)).phone).toBe(
      PHONE,
    );
    expect(audit).toEqual([
      expect.objectContaining({
        actorId: '9',
        entityId: mine.id,
        meta: { role: Role.SUPERVISOR, operatorId: '41', ip: '10.0.0.1' },
      }),
    ]);
    hidden(await adminCard(ON, other.id, '9', Role.SUPERVISOR));
    hidden(await adminCard(ON, mine.id, '11', Role.SUPERVISOR)); // jamoasi yo‘q
    expect(audit).toHaveLength(1);
    expect((await operatorCard(ON, own.id, '9', Role.SUPERVISOR)).phone).toBe(
      PHONE,
    );
    expect(audit).toHaveLength(2);
  });

  it('boshqa rollar (admin, superadmin — o‘zi bron qilgan bo‘lsa ham) va kim ekani aytilmagan so‘rov — yashirin', async () => {
    const lead = await addLead();
    hidden(await adminCard(ON, lead.id, '1', Role.ADMIN));
    hidden(await adminCard(ON, lead.id, '1', Role.SUPERADMIN));
    const own = await addLead({ operatorId: '1' });
    hidden(await operatorCard(ON, own.id, '1', Role.SUPERADMIN));
    // buyurtma kartasi (`order-view`) va eski gateway `phoneViewer` yubormaydi
    hidden(
      await rpc(ON).admin.card({ leadId: lead.id, viewer: { admin: false } }),
    );
    hidden(await rpc(ON).queue.card({ operatorId: '41', leadId: lead.id }));
    expect(audit).toEqual([]);
  });

  it('ro‘yxatlar, CSV eksport, qo‘shimcha taklif va shu raqamdagi oldingi lidlar — sozlama yoqilganda ham raqamsiz', async () => {
    const lead = await addLead();
    const rejected = await addLead({
      status: LeadStatus.REJECTED,
      rejectReason: LeadRejectReason.TOO_EXPENSIVE,
      bookedUntil: null,
    });
    const { queue, admin, adminService, upsell } = rpc(ON);
    // har javobda shu lid haqiqatan bor (bo‘sh ro‘yxat testni aldamasin), to‘liq raqam esa yo‘q
    const mine = await queue.mine({ operatorId: '41' });
    expect(mine.map((i) => i.id)).toEqual([lead.id]);
    const list = await admin.list({ query: {}, viewer: { admin: true } });
    expect(list.items.map((i) => i.phoneMasked)).toEqual([MASKED, MASKED]);
    const csv = await adminService.exportChunk({
      filters: {},
      columns: Object.values(LeadExportColumn),
      until: new Date(Date.now() + 60_000).toISOString(),
      afterId: null,
    });
    expect(csv.lines.filter((line) => line.includes(MASKED))).toHaveLength(2);
    const offer = await upsell.get({ operatorId: '41', leadId: lead.id });
    expect(audit).toEqual([]);
    const { previousLeads } = await operatorCard(ON, lead.id);
    expect(previousLeads.map((l) => l.id)).toEqual([rejected.id]);
    expect(
      JSON.stringify([mine, list, csv, offer, previousLeads]),
    ).not.toContain('901234567');
  });

  it('audit yozilmasa yoki jamoa olinmasa — karta ochiladi, raqam berilmaydi; logda raqam yo‘q', async () => {
    const lead = await addLead();
    const logged: unknown[] = [];
    for (const level of ['error', 'warn'] as const)
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => void logged.push(args));
    auditReply = () => throwError(() => new Error('identity yo‘q'));
    hidden(await operatorCard(ON, lead.id));
    teamReply = () => throwError(() => new Error('identity yo‘q'));
    hidden(await adminCard(ON, lead.id, '9', Role.SUPERVISOR));
    expect(audit).toHaveLength(1); // jamoa olinmasa auditgacha yetmaydi
    const text = JSON.stringify(logged);
    expect(text).toContain('audit yozilmadi');
    expect(text).toContain('jamoasi olinmadi');
    expect(text).not.toMatch(/901234567|\*{4}4567/);
  });

  it('identity javob bermay osilib qolsa — karta 2 soniyada raqamsiz ochiladi (gateway 10 s kutadi)', async () => {
    const lead = await addLead();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    auditReply = () => NEVER;
    const startedAt = Date.now();
    hidden(await operatorCard(ON, lead.id));
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });
});
