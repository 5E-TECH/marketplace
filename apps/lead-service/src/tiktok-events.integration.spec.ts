import { createHash } from 'crypto';
import { createServer, IncomingHttpHeaders, Server } from 'http';
import { AddressInfo } from 'net';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AffiliateCapiEvent,
  AffiliateDeliveryView,
  AffiliatePostbackStatus,
  CheckoutDeliveryDestination,
  CreateLeadDto,
  decryptSecret,
  encryptSecret,
  LeadOrderStatus,
  LeadSource,
} from '@app/common';
import { orderEvent } from '../../finance-service/src/ledger/order-events.samples';
import {
  LeadTestDb,
  offerSnapshot,
  openLeadTestDb,
  truncateLead,
} from '../test/lead-test-db';
import { CapiService } from './capi.service';
import {
  CapiDelivery,
  Click,
  Lead,
  OfferContent,
  Stream,
  TiktokDelivery,
} from './entities';
import { LandingService } from './landing.service';
import { LeadAddressService } from './lead-address.service';
import { LeadIntakeService } from './lead-intake.service';
import { LeadModule } from './lead.module';
import { LeadOrderService } from './lead-order.service';
import { Be111TiktokEvents1800000011100 } from './migrations/1800000011100-be111-tiktok-events';
import { StreamService } from './stream.service';
import { TiktokEventsController } from './tiktok-events.controller';
import {
  buildTiktokEvent,
  hashTiktokPhone,
  isPermanentTiktokError,
  sendTiktok,
  TIKTOK_EVENTS_URL,
  tiktokRequestLog,
  TiktokEventsService,
} from './tiktok-events.service';

const PHONE = '+998901234567';
const PHONE_HASH = createHash('sha256').update(PHONE).digest('hex');

describe('BE-111: TikTok hodisasi (sof funksiyalar)', () => {
  const base = {
    event: AffiliateCapiEvent.LEAD,
    leadId: '7001',
    orderId: null,
    productId: '501',
    quantity: 1,
    eventTime: new Date('2027-01-14T09:32:00.500Z'),
    sourceUrl: 'https://land.example.uz/k7Qm2x',
    ip: '203.0.113.7',
    userAgent: 'Mozilla/5.0',
    ttclid: 'E.C.P.abc',
    ttp: '2abcDEF',
    phoneE164: PHONE,
    sendPhone: false,
    value: null,
  };

  it('TC4: Lead — event_id = lid ID, vaqt soniyada; telefon sukut bo‘yicha yuborilmaydi (EQ-10)', () => {
    expect(buildTiktokEvent(base)).toEqual({
      event: 'Lead',
      event_time: 1799919120,
      event_id: '7001',
      user: {
        ttclid: 'E.C.P.abc',
        ttp: '2abcDEF',
        ip: '203.0.113.7',
        user_agent: 'Mozilla/5.0',
      },
      page: { url: 'https://land.example.uz/k7Qm2x' },
      properties: {
        content_type: 'product',
        contents: [{ content_id: '501', quantity: 1 }],
      },
    });
  });

  it('TC2: Purchase — summa, valyuta va buyurtma raqami', () => {
    expect(
      buildTiktokEvent({
        ...base,
        event: AffiliateCapiEvent.PURCHASE,
        orderId: '9001',
        quantity: 2,
        value: 292000,
      }),
    ).toMatchObject({
      event: 'Purchase',
      event_id: '7001',
      properties: {
        contents: [{ content_id: '501', quantity: 2 }],
        value: 292000,
        currency: 'UZS',
        order_id: '9001',
      },
    });
  });

  it('telefon: «+» bilan E.164 dan SHA-256; jurnalda xesh ham, IP ham yo‘q', () => {
    expect(hashTiktokPhone(PHONE)).toBe(PHONE_HASH);
    const event = buildTiktokEvent({ ...base, sendPhone: true });
    expect((event.user as { phone: string[] }).phone).toEqual([PHONE_HASH]);
    const log = tiktokRequestLog('https://x.test/', {
      event_source_id: 'C4ABC',
      data: [event],
    });
    expect(log.body).not.toContain(PHONE_HASH);
    expect(log.body).not.toContain('203.0.113.7');
    expect(JSON.parse(log.body!).data[0].user).toMatchObject({
      ip: '***',
      phone: ['***'],
      ttclid: 'E.C.P.abc',
    });
    // yuboriladigan hodisaning o‘zi o‘zgarmaydi
    expect((event.user as { ip: string }).ip).toBe('203.0.113.7');
  });

  it('qayta urinilmaydigan kodlar — token, ruxsat va noto‘g‘ri maydon', () => {
    for (const c of [40001, 40002, 40104, 40105])
      expect(isPermanentTiktokError(c)).toBe(true);
    for (const c of [40100, 40016, 40133, 50000, 60001, undefined])
      expect(isPermanentTiktokError(c)).toBe(false);
  });

  it('LeadModule: servis va jurnal controlleri ulangan; Nest DI baza, sozlama va TikTok navbatini haqiqatan beradi', async () => {
    expect(Reflect.getMetadata('providers', LeadModule)).toContain(
      TiktokEventsService,
    );
    expect(Reflect.getMetadata('controllers', LeadModule)).toContain(
      TiktokEventsController,
    );
    const db = {};
    const config = new ConfigService({});
    const module = await Test.createTestingModule({
      controllers: [TiktokEventsController],
      providers: [
        CapiService,
        TiktokEventsService,
        { provide: DataSource, useValue: db },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();
    const service = module.get(TiktokEventsService);
    const capi = module.get(CapiService);
    for (const svc of [service, capi]) {
      expect(svc['db']).toBe(db);
      expect(svc['config']).toBe(config);
    }
    // `@Optional()`: topilmasa xato bermay, TikTok jim o‘chib qolardi
    expect(capi['tiktok']).toBe(service);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

describeWithPostgres(
  'BE-111: TikTok navbati, yuborish va jurnal (PostgreSQL, soxta HTTP server)',
  () => {
    const SECRET = 'isolated-test-encryption-key-0001';
    const TOKEN = 'tt-access-token-secret';
    let t: LeadTestDb;
    let db: DataSource;

    /** Soxta TikTok: javoblar navbat bilan, oxiri — 500. Haqiqiy TikTok ga so‘rov ketmaydi. */
    let server: Server;
    let baseUrl: string;
    let replies: Array<{
      status?: number;
      json?: unknown;
      headers?: Record<string, string>;
    }> = [];
    let calls: Array<{
      method: string;
      path: string;
      headers: IncomingHttpHeaders;
      body: Record<string, unknown>;
    }> = [];
    const ok = {
      json: { code: 0, message: 'OK', request_id: 'req-1', data: {} },
    };
    const badToken = {
      json: {
        code: 40105,
        message: `Access token is incorrect or has been revoked. (${TOKEN})`,
        request_id: 'req-2',
      },
    };

    const config = (extra: Record<string, string> = {}) =>
      new ConfigService({
        INTEGRATION_CREDENTIAL_SECRET: SECRET,
        LEAD_LANDING_BASE_URL: 'https://land.example.uz/',
        LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
        ...extra,
      });
    /** Haqiqiy `sendTiktok`, faqat domen soxta serverga almashtiriladi. */
    const tiktok = (extra: Record<string, string> = {}) => {
      const svc = new TiktokEventsService(db, config(extra));
      svc.sender = (url, body, token) => {
        expect(url).toBe(TIKTOK_EVENTS_URL);
        return sendTiktok(
          url.replace('https://business-api.tiktok.com', baseUrl),
          body,
          token,
        );
      };
      return svc;
    };
    const rows = () =>
      db.getRepository(TiktokDelivery).find({ order: { id: 'ASC' } });
    const eventOf = (i = 0) =>
      (calls[i].body.data as Array<Record<string, unknown>>)[0];

    const mkStream = (extra: Partial<Stream> = {}) =>
      db.getRepository(Stream).save({
        code: 'k7Qm2x',
        affiliateId: '77',
        productId: '501',
        salePrice: '262000',
        tiktokPixelId: 'C4ABC123XYZ',
        tiktokTokenEnc: encryptSecret(TOKEN, SECRET),
        ...extra,
      });
    const mkLead = (stream: Stream, extra: Partial<Lead> = {}) =>
      db.getRepository(Lead).save(
        db.getRepository(Lead).create({
          source: LeadSource.LANDING,
          streamId: stream.id,
          affiliateId: stream.affiliateId,
          productId: '501',
          name: 'Aziza',
          phoneE164: PHONE,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
          salePrice: '262000',
          ip: '203.0.113.7',
          userAgent: 'Mozilla/5.0',
          ...extra,
        }),
      );
    /** Navbatda turgan Lead hodisasi. */
    const due = async (eventTime = new Date(), extra: Partial<Stream> = {}) => {
      const stream = await mkStream(extra);
      const lead = await mkLead(stream);
      await db.transaction((m) =>
        tiktok().enqueueLead(m, { ...lead, createdAt: eventTime }),
      );
      return { stream, lead };
    };

    beforeAll(async () => {
      server = createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          calls.push({
            method: req.method!,
            path: req.url!,
            headers: req.headers,
            body: raw ? JSON.parse(raw) : {},
          });
          const r = replies.shift() ?? { status: 500 };
          res.writeHead(r.status ?? 200, {
            'content-type': 'application/json',
            ...r.headers,
          });
          res.end(r.json === undefined ? 'xato' : JSON.stringify(r.json));
        });
      });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      t = await openLeadTestDb(testDatabaseUrl!);
      db = t.db;
    }, 300_000);

    afterAll(async () => {
      await t?.close();
      await new Promise((done) => server.close(done));
    });

    beforeEach(async () => {
      replies = [];
      calls = [];
      await truncateLead(db);
      await db.query('TRUNCATE lead.processed_event');
    });

    describe('sahifadan yetkazilgungacha', () => {
      const intake = (capi: CapiService) =>
        new LeadIntakeService(
          db,
          db.getRepository(Stream),
          { get: jest.fn(async () => offerSnapshot()) } as never,
          new LeadAddressService(db, {
            send: jest.fn(() =>
              of({
                ok: true,
                regionSoato: '1726',
                regionName: 'T',
                districtSoato: '1726266',
                districtName: 'Y',
                elchiRegionId: '1',
                elchiDistrictId: '10',
              }),
            ),
          } as never),
          config(),
          undefined,
          capi,
        );
      const form = (clickId?: string) =>
        ({
          code: 'k7Qm2x',
          name: 'Aziza',
          phone: PHONE,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          consentVersion: '2026-11-16',
          clickId,
        }) as CreateLeadDto;
      const meta = { ip: '203.0.113.7', userAgent: 'Mozilla/5.0' };

      it('TC1, TC2, TC4: klik (ttclid, _ttp) → lid → Lead test kodida; yetkazildi → Purchase summa bilan; event_id — javobdagi leadId', async () => {
        await mkStream();
        const svc = tiktok({ LEAD_TIKTOK_TEST_EVENT_CODE: 'TEST12345' });
        const capi = new CapiService(db, config(), svc);
        const landing = new LandingService(
          db.getRepository(Stream),
          db.getRepository(Click),
          db.getRepository(OfferContent),
          { get: jest.fn() } as never,
        );
        const { clickId } = await landing.createClick(
          { code: 'k7Qm2x', ttclid: 'E.C.P.abc', ttp: '2abcDEF' },
          meta,
        );
        const created = await intake(capi).create({
          lead: form(clickId),
          ...meta,
        });
        const again = await intake(capi).create({
          lead: form(clickId),
          ...meta,
        });
        expect(again.duplicate).toBe(true);
        expect((await rows()).map((r) => [r.leadId, r.event])).toEqual([
          [created.leadId, 'LEAD'],
        ]);

        replies = [ok, ok];
        expect(await svc.sendDue()).toBe(1);
        expect(calls[0]).toMatchObject({
          method: 'POST',
          path: '/open_api/v1.3/event/track/',
          body: {
            event_source: 'web',
            event_source_id: 'C4ABC123XYZ',
            test_event_code: 'TEST12345',
          },
        });
        expect(calls[0].headers['access-token']).toBe(TOKEN);
        expect(eventOf()).toMatchObject({
          event: 'Lead',
          event_id: created.leadId,
          user: {
            ttclid: 'E.C.P.abc',
            ttp: '2abcDEF',
            ip: '203.0.113.7',
            user_agent: 'Mozilla/5.0',
          },
          page: { url: 'https://land.example.uz/k7Qm2x' },
        });
        expect(JSON.stringify(calls[0].body)).not.toContain(PHONE_HASH);

        const at = new Date(Date.now() - 60_000);
        const orders = new LeadOrderService(db, capi);
        const delivered = orderEvent({
          eventId: 'e-del',
          orderId: '9001',
          leadId: created.leadId,
          status: LeadOrderStatus.DELIVERED,
          codAmount: 292000,
          occurredAt: at.toISOString(),
        });
        await orders.onOrderStatusChanged(delivered);
        await orders.onOrderStatusChanged({
          ...delivered,
          eventId: 'e-rem',
          status: LeadOrderStatus.REMITTED,
        });
        expect(await rows()).toHaveLength(2);
        expect(await svc.sendDue()).toBe(1);
        expect(eventOf(1)).toMatchObject({
          event: 'Purchase',
          event_id: created.leadId,
          event_time: Math.floor(at.getTime() / 1000),
          properties: { value: 292000, currency: 'UZS', order_id: '9001' },
        });
        expect(await svc.sendDue()).toBe(0);
        expect((await svc.journal('77', {})).summary).toEqual({
          SENT: 2,
          PENDING: 0,
          FAILED: 0,
        });
        // Meta sozlanmagan — uning navbati bo‘sh
        expect(await db.getRepository(CapiDelivery).count()).toBe(0);
      });

      it('faqat Meta sozlangan sahifa — faqat capi_delivery; ikkalasi sozlangan — ikkala navbat', async () => {
        const capi = new CapiService(db, config(), tiktok());
        const meta1 = {
          metaPixelId: '123456789012345',
          capiTokenEnc: encryptSecret('EAA', SECRET),
        };
        const onlyMeta = await mkLead(
          await mkStream({
            code: 'aaaaaa',
            ...meta1,
            tiktokPixelId: null,
            tiktokTokenEnc: null,
          }),
        );
        const both = await mkLead(await mkStream({ code: 'bbbbbb', ...meta1 }));
        await db.transaction(async (m) => {
          await capi.enqueueLead(m, onlyMeta);
          await capi.enqueueLead(m, both);
          await capi.enqueuePurchase(m, both, 292000, new Date());
        });
        const capiRows = await db
          .getRepository(CapiDelivery)
          .find({ order: { id: 'ASC' } });
        expect(capiRows.map((r) => [r.leadId, r.event])).toEqual([
          [onlyMeta.id, 'LEAD'],
          [both.id, 'LEAD'],
          [both.id, 'PURCHASE'],
        ]);
        expect((await rows()).map((r) => [r.leadId, r.event, r.value])).toEqual(
          [
            [both.id, 'LEAD', null],
            [both.id, 'PURCHASE', '292000'],
          ],
        );
      });

      it('piksel bor, token yo‘q; API lidi — navbatga tushmaydi', async () => {
        const noToken = await mkStream({
          code: 'nnnnnn',
          tiktokTokenEnc: null,
        });
        const s = await mkStream();
        const api = await mkLead(s);
        await db.transaction(async (m) => {
          await tiktok().enqueueLead(m, await mkLead(noToken));
          await tiktok().enqueueLead(m, { ...api, source: LeadSource.API });
        });
        expect(await rows()).toEqual([]);
      });
    });

    describe('yuborish', () => {
      it('TC3: token xato (HTTP 200, code 40105) → darhol FAILED; sabab jurnalda faqat o‘z sotuvchisiga; token hech qayerda yo‘q', async () => {
        const { lead } = await due();
        const svc = tiktok();
        replies = [badToken];
        expect(await svc.sendDue()).toBe(0);
        const [row] = await rows();
        expect(row).toMatchObject({
          attempts: 1,
          responseCode: 200,
          deliveredAt: null,
          nextAttemptAt: null,
          lastError:
            '40105: Access token is incorrect or has been revoked. (***)',
        });
        const page = await svc.journal('77', {
          status: AffiliateDeliveryView.FAILED,
        });
        expect(page).toMatchObject({
          total: 1,
          items: [
            {
              leadId: lead.id,
              streamCode: 'k7Qm2x',
              event: AffiliateCapiEvent.LEAD,
              status: AffiliatePostbackStatus.FAILED,
              lastError: expect.stringContaining('40105'),
            },
          ],
        });
        expect(await svc.journal('78', {})).toMatchObject({ total: 0 });

        const detail = await svc.detail('77', row.id);
        expect(detail.request?.url).toBe(TIKTOK_EVENTS_URL);
        expect(detail.request?.body).toContain(`"event_id": "${lead.id}"`);
        expect(detail.response?.status).toBe(200);
        await expect(svc.detail('78', row.id)).rejects.toThrow(
          'Yozuv topilmadi',
        );
        const [dump] = await db.query(
          'SELECT d::text AS all FROM lead.tiktok_delivery d',
        );
        expect(dump.all).not.toContain(TOKEN);
        expect(dump.all).not.toContain('203.0.113.7');
      });

      it('vaqtinchalik xato (so‘rov chegarasi, 5xx, tarmoq) → qayta urinish; 5 urinishdan keyin FAILED', async () => {
        await due();
        const svc = tiktok();
        const send = svc.sender;
        let n = 0;
        svc.sender = (...args) => {
          if (++n === 3) throw new Error('timeout');
          return send(...args);
        };
        replies = [
          { json: { code: 40100, message: 'Too many requests' } },
          { status: 503 },
          { json: { code: 50000, message: 'System error' } },
          { json: {} },
        ];
        const errors: Array<string | null> = [];
        let now = new Date();
        for (let i = 0; i < 5; i++) {
          await svc.sendDue(now);
          const [row] = await rows();
          errors.push(row.lastError);
          if (i < 4) {
            expect(row.nextAttemptAt!.getTime() - now.getTime()).toBe(
              2 ** i * 60_000,
            );
            now = new Date(row.nextAttemptAt!.getTime() + 1);
          }
        }
        expect(errors).toEqual([
          '40100: Too many requests',
          'HTTP 503',
          'Tarmoq: timeout',
          '50000: System error',
          'HTTP 200',
        ]);
        const [row] = await rows();
        expect(row).toMatchObject({
          attempts: 5,
          nextAttemptAt: null,
          deliveredAt: null,
        });
        expect(row.attemptLog).toHaveLength(5);
      });

      it('yo‘naltirishga ergashmaydi: token boshqa manzilga ketmaydi', async () => {
        await due();
        replies = [
          { status: 307, headers: { location: `${baseUrl}/other` }, json: {} },
          ok,
        ];
        expect(await tiktok().sendDue()).toBe(0);
        expect(calls.map((c) => c.path)).toEqual([
          '/open_api/v1.3/event/track/',
        ]);
        expect((await rows())[0].lastError).toMatch(/^Tarmoq: /);
      });

      it('telefon xeshi faqat LEAD_TIKTOK_SEND_PHONE=on da ketadi, jurnalda esa yashirilgan', async () => {
        await due();
        replies = [ok];
        await tiktok({ LEAD_TIKTOK_SEND_PHONE: 'on' }).sendDue();
        expect((eventOf().user as { phone: string[] }).phone).toEqual([
          PHONE_HASH,
        ]);
        expect(calls[0].body.test_event_code).toBeUndefined();
        const [row] = await rows();
        expect(row.deliveredAt).toBeInstanceOf(Date);
        expect(row.request?.body).not.toContain(PHONE_HASH);
      });

      it('48 soatdan kech Lead, 7 kundan eski hodisa, ochilmaydigan token, noto‘g‘ri piksel — so‘rovsiz FAILED', async () => {
        const hours = (h: number) => new Date(Date.now() - h * 3600 * 1000);
        await due(hours(49), { code: 'aaaaaa' });
        await due(hours(8 * 24), { code: 'bbbbbb' });
        await due(new Date(), { code: 'cccccc' });
        await due(new Date(), { code: 'dddddd' });
        await db.query(
          `UPDATE lead.stream SET tiktok_token_enc = 'buzuq' WHERE code = 'cccccc'`,
        );
        await db.query(
          `UPDATE lead.stream SET tiktok_pixel_id = 'C4/../x' WHERE code = 'dddddd'`,
        );
        const svc = tiktok();
        await svc.sendDue();
        expect(calls).toHaveLength(0);
        expect((await rows()).map((r) => r.lastError)).toEqual([
          expect.stringContaining('48 soatdan kech'),
          'Hodisa 7 kundan eski — yuborilmadi',
          'TikTok tokenini ochib bo‘lmadi — tokenni qayta kiriting',
          'Piksel ID noto‘g‘ri',
        ]);
        expect(
          (await svc.journal('77', { status: AffiliateDeliveryView.SKIPPED }))
            .total,
        ).toBe(4);
      });

      it('LEAD_TIKTOK o‘chiq — cron yubormaydi (LEAD_CAPI=on bo‘lsa ham), navbat saqlanadi', async () => {
        await due();
        replies = [ok];
        await tiktok({ LEAD_CAPI: 'on' }).run();
        expect(calls).toHaveLength(0);
        expect((await rows())[0].nextAttemptAt).not.toBeNull();
        await tiktok({ LEAD_TIKTOK: 'on' }).run();
        expect(calls).toHaveLength(1);
      });

      it('parallel ikki nusxa bitta hodisani bir marta yuboradi', async () => {
        await due();
        replies = [ok, ok];
        const sent = await Promise.all([
          tiktok().sendDue(),
          tiktok().sendDue(),
        ]);
        expect(sent.sort()).toEqual([0, 1]);
        expect(calls).toHaveLength(1);
      });
    });

    describe('sotuvchi sozlamasi va migratsiya', () => {
      const streams = () =>
        new StreamService(
          db.getRepository(Stream),
          db.getRepository(Click),
          db.getRepository(Lead),
          {
            get: jest.fn(async () => offerSnapshot()),
            list: jest.fn(async () => [offerSnapshot()]),
          } as never,
          config(),
        );

      it('token shifrlanib saqlanadi, javobda qaytmaydi; bo‘sh satr — o‘chadi; CAPI tokeniga tegmaydi', async () => {
        const s = await mkStream({
          tiktokTokenEnc: null,
          capiTokenEnc: encryptSecret('EAA', SECRET),
        });
        const saved = await streams().update('77', s.id, {
          tiktokToken: TOKEN,
        });
        expect(saved).toMatchObject({
          tiktokPixelId: 'C4ABC123XYZ',
          hasTiktokToken: true,
          tiktokTokenSetAt: expect.any(String),
          hasCapiToken: true,
        });
        expect(JSON.stringify(saved)).not.toContain(TOKEN);
        const row = await db.getRepository(Stream).findOneByOrFail({
          id: s.id,
        });
        expect(row.tiktokTokenEnc).not.toContain(TOKEN);
        expect(decryptSecret(row.tiktokTokenEnc!, SECRET)).toBe(TOKEN);
        expect((await streams().list('77')).items[0].tiktokTokenSetAt).toBe(
          saved.tiktokTokenSetAt,
        );
        expect(
          await streams().update('77', s.id, { tiktokToken: '' }),
        ).toMatchObject({
          hasTiktokToken: false,
          tiktokTokenSetAt: null,
          hasCapiToken: true,
        });
      });

      it('migratsiya: down ustun va jadvalni olib tashlaydi, up qaytaradi', async () => {
        const present = async () => {
          const [r] = await db.query(`
            SELECT to_regclass('lead.tiktok_delivery') IS NOT NULL AS delivery,
                   (SELECT count(*)::int FROM information_schema.columns
                     WHERE table_schema = 'lead'
                       AND ((table_name = 'stream' AND column_name IN ('tiktok_token_enc', 'tiktok_token_set_at'))
                         OR (table_name = 'click' AND column_name IN ('ttclid', 'ttp')))) AS columns`);
          return r;
        };
        expect(await present()).toEqual({ delivery: true, columns: 4 });
        // To‘g‘ridan-to‘g‘ri: `undoLastMigration` keyinroq qo‘shilgan boshqa kartaning migratsiyasini qaytarardi
        const migration = new Be111TiktokEvents1800000011100();
        const runner = db.createQueryRunner();
        try {
          await migration.down(runner);
          expect(await present()).toEqual({ delivery: false, columns: 0 });
          await migration.up(runner);
        } finally {
          await runner.release();
        }
        expect(await present()).toEqual({ delivery: true, columns: 4 });
      });
    });
  },
);
