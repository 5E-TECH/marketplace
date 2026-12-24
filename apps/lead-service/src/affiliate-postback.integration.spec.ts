import dns, { LookupAddress } from 'dns';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import {
  AffiliateDeliveryView,
  AffiliatePostbackEvent,
  CheckoutDeliveryDestination,
  encryptSecret,
  LeadSource,
  verifyHmacSha256,
} from '@app/common';
import { LeadTestDb, openLeadTestDb, truncateLead } from '../test/lead-test-db';
import { ApiKeyService } from './api-key.service';
import { CapiResponse, CapiService } from './capi.service';
import {
  AffiliateApiKey,
  CapiDelivery,
  Click,
  Lead,
  PostbackDelivery,
  Stream,
} from './entities';
import {
  POSTBACK_RULES,
  POSTBACK_TEST_RULES,
  PostbackResponse,
  PostbackService,
} from './postback.service';
import { StreamService } from './stream.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const SECRET_KEY = 'isolated-test-encryption-key-0001';
const SECRET = 'sir-123';
const TOKEN = 'EAAtoken-secret';

/** Xato statusi: 404, 409, 429 … (xato bo‘lmasa — test yiqiladi). */
async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (error) {
    return (error as HttpException).getStatus();
  }
  throw new Error('xato kutilgan edi');
}

/**
 * BE-25 / FE-28 («Sotuvchi → Postback va API») haqiqiy PostgreSQL da: sinov postback (§1), qator tafsiloti (§2),
 * «Qayta yuborish» (§3), xato matni, filtrlar va sanoq (§4–§5), kalit nomi / oxirgi 4 belgi / 429 sanog‘i (§6),
 * sir va token saqlangan sana (§7). Boshqa sotuvchining qatori — 404; ichki manzilga so‘rov ketmaydi (SSRF, BE-14).
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test jest affiliate-postback.integration --runInBand
 */
describeWithPostgres('BE-25 / FE-28: postback va API (PostgreSQL)', () => {
  let t: LeadTestDb;
  let db: DataSource;
  const config = new ConfigService({
    INTEGRATION_CREDENTIAL_SECRET: SECRET_KEY,
  });

  /** Soxta treker: javoblar navbat bilan, oxiri — 500. */
  const postbacks = (
    replies: Array<PostbackResponse | Error> = [],
  ): {
    svc: PostbackService;
    calls: Array<{ url: string; headers: Record<string, string> }>;
  } => {
    const svc = new PostbackService(db, config);
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    svc.sender = async (url, headers) => {
      calls.push({ url, headers });
      const r = replies.shift() ?? { status: 500, body: 'Server xatosi' };
      if (r instanceof Error) throw r;
      return r;
    };
    return { svc, calls };
  };
  const ok = (body = 'OK'): PostbackResponse => ({ status: 200, body });

  let codeSeq = 0;
  const mkStream = (affiliateId = '77', extra: Partial<Stream> = {}) =>
    db.getRepository(Stream).save(
      db.getRepository(Stream).create({
        code: `pb${String(++codeSeq).padStart(4, '0')}`,
        affiliateId,
        productId: '501',
        salePrice: '262000',
        sub1: 'kampaniya-1',
        postbackUrl:
          'https://tracker.example.com/pb?status={status}&lead={lead_id}&click={click_id}&p={product_id}&sub1={sub1}',
        postbackSecretEnc: encryptSecret(SECRET, SECRET_KEY),
        ...extra,
      }),
    );
  let phoneSeq = 0;
  const mkLead = (stream: Stream, extra: Partial<Lead> = {}) =>
    db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        source: LeadSource.LANDING,
        streamId: stream.id,
        affiliateId: stream.affiliateId,
        productId: '501',
        name: 'Aziza',
        phoneE164: `+99890${String(1234567 + phoneSeq++).padStart(7, '0')}`,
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
  const enqueue = (
    svc: PostbackService,
    lead: Lead,
    event = AffiliatePostbackEvent.LEAD,
  ) => db.transaction((m) => svc.enqueue(m, lead, event));
  /** Navbatdagilarni hozir yuborishga tayyorlaydi va bir aylanish. */
  const tick = async (svc: { sendDue(now?: Date): Promise<number> }) => {
    await db.query(
      `UPDATE lead.postback_delivery SET next_attempt_at = now() - interval '1 second' WHERE next_attempt_at IS NOT NULL`,
    );
    await db.query(
      `UPDATE lead.capi_delivery SET next_attempt_at = now() - interval '1 second' WHERE next_attempt_at IS NOT NULL`,
    );
    return svc.sendDue();
  };
  const pbRows = () =>
    db.getRepository(PostbackDelivery).find({ order: { id: 'ASC' } });

  beforeAll(async () => {
    t = await openLeadTestDb(testDatabaseUrl!);
    db = t.db;
  }, 300_000);

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await truncateLead(db);
  });

  describe('§1 «Sinov postback»', () => {
    it('o‘z sahifasi: lidsiz «test», makrolar, imzo, treker javobi; jurnalda qoladi', async () => {
      const stream = await mkStream();
      const { svc, calls } = postbacks([ok('accepted')]);
      const res = await svc.test('77', stream.id);
      expect(res).toMatchObject({
        event: 'test',
        leadId: null,
        streamCode: stream.code,
        status: 'SENT',
        attempts: 1,
        responseCode: 200,
        lastError: null,
        nextAttemptAt: null,
        url: 'https://tracker.example.com/pb?status=test&lead=&click=&p=501&sub1=kampaniya-1',
        responseBody: 'accepted',
      });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(res.url);
      const sig = calls[0].headers['x-elchi-signature'].replace('sha256=', '');
      expect(
        verifyHmacSha256(
          `${calls[0].headers['x-elchi-timestamp']}.${calls[0].url}`,
          sig,
          SECRET,
        ),
      ).toBe(true);
      const journal = await svc.journal('77', {
        event: AffiliatePostbackEvent.TEST,
      });
      expect(journal.items.map((i) => i.id)).toEqual([res.id]);
      expect(journal.summary).toEqual({ SENT: 1, PENDING: 0, FAILED: 0 });
    });

    it('boshqa sotuvchining sahifasi va o‘chirilgan sahifa — 404, manzil yo‘q — 409; so‘rov ketmaydi', async () => {
      const own = await mkStream('77');
      const other = await mkStream('78');
      const bare = await mkStream('77', { postbackUrl: null });
      const deleted = await mkStream('77', { isDeleted: true });
      const { svc, calls } = postbacks([ok(), ok(), ok()]);
      expect(await statusOf(svc.test('77', other.id))).toBe(404);
      expect(await statusOf(svc.test('78', own.id))).toBe(404);
      expect(await statusOf(svc.test('77', deleted.id))).toBe(404);
      expect(await statusOf(svc.test('77', '999999'))).toBe(404);
      expect(await statusOf(svc.test('77', 'abc'))).toBe(404);
      expect(await statusOf(svc.test('77', bare.id))).toBe(409);
      expect(calls).toEqual([]);
      expect(await pbRows()).toEqual([]);
    });

    it('birinchi urinish o‘tmasa — odatdagi navbat; cron lidsiz qatorni ham yetkazadi', async () => {
      const stream = await mkStream();
      const { svc, calls } = postbacks([
        { status: 503, body: 'Service Unavailable' },
        ok(),
      ]);
      const before = Date.now();
      const res = await svc.test('77', stream.id);
      expect(res).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        responseCode: 503,
        lastError: 'HTTP 503',
        responseBody: 'Service Unavailable',
      });
      const next = Date.parse(res.nextAttemptAt!);
      expect(next - before).toBeGreaterThanOrEqual(59_000);
      expect(next - before).toBeLessThan(5 * 60_000);
      await expect(tick(svc)).resolves.toBe(1);
      expect(calls.map((c) => c.url)).toEqual([res.url, res.url]);
      const detail = await svc.detail('77', res.id);
      expect(
        detail.attempts.map((a) => [a.number, a.responseCode, a.error]),
      ).toEqual([
        [1, 503, 'HTTP 503'],
        [2, 200, null],
      ]);
      const [row] = (await svc.journal('77', {})).items;
      expect(row).toMatchObject({
        status: 'SENT',
        attempts: 2,
        lastError: null,
      });
    });

    it('tarmoq xatosi matni jurnalda: «Javob kelmadi», «Domen topilmadi»', async () => {
      const stream = await mkStream();
      const { svc } = postbacks([
        Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
        Object.assign(new Error('getaddrinfo ENOTFOUND'), {
          code: 'ENOTFOUND',
        }),
      ]);
      expect((await svc.test('77', stream.id)).lastError).toBe(
        'Javob kelmadi (10 soniya)',
      );
      expect((await svc.test('77', stream.id)).lastError).toBe(
        'Domen topilmadi',
      );
    });

    describe('SSRF (BE-14): haqiqiy yuboruvchi bilan', () => {
      let server: Server;
      let port: number;
      let hits = 0;
      beforeAll(async () => {
        server = createServer((_req, res) => {
          hits++;
          res.end('OK');
        });
        await new Promise<void>((resolve) =>
          server.listen(0, '127.0.0.1', resolve),
        );
        port = (server.address() as AddressInfo).port;
      });
      afterAll(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      );
      beforeEach(() => {
        hits = 0;
      });

      it('saqlangandan keyin ichki manzilga o‘zgargan URL (to‘g‘ridan-to‘g‘ri bazada) — so‘rov ketmaydi', async () => {
        const stream = await mkStream('77', {
          postbackUrl: `http://127.0.0.1:${port}/pb?s={status}`,
        });
        const svc = new PostbackService(db, config); // haqiqiy sendPostback
        const res = await svc.test('77', stream.id);
        expect(hits).toBe(0);
        expect(res).toMatchObject({
          status: 'PENDING',
          attempts: 1,
          responseCode: null,
          responseBody: null,
        });
        expect(res.lastError).toContain('SSRF');
      });

      it('tashqi domen ichki IP ga ochilsa (DNS rebinding) — so‘rov ketmaydi', async () => {
        jest
          .spyOn(dns, 'lookup')
          .mockImplementation(((
            _host: string,
            _opts: unknown,
            cb: (err: null, addresses: LookupAddress[]) => void,
          ) => cb(null, [{ address: '10.0.0.5', family: 4 }])) as never);
        const stream = await mkStream('77', {
          postbackUrl: `http://tracker.example.com:${port}/pb`,
        });
        const svc = new PostbackService(db, config);
        const res = await svc.test('77', stream.id);
        expect(hits).toBe(0);
        expect(res.lastError).toContain('SSRF');
      });
    });

    it(`cheklov [taklif]: sahifaga daqiqasiga ${POSTBACK_TEST_RULES.perMinute} ta, soatiga ${POSTBACK_TEST_RULES.perHour} ta — keyin 429`, async () => {
      const stream = await mkStream();
      const other = await mkStream();
      const { svc, calls } = postbacks(Array.from({ length: 10 }, () => ok()));
      for (let i = 0; i < POSTBACK_TEST_RULES.perMinute; i++)
        await svc.test('77', stream.id);
      expect(await statusOf(svc.test('77', stream.id))).toBe(429);
      expect(calls).toHaveLength(POSTBACK_TEST_RULES.perMinute);
      // boshqa sahifa — alohida hisob
      await expect(svc.test('77', other.id)).resolves.toMatchObject({
        status: 'SENT',
      });
      // daqiqa o‘tdi — yana mumkin; soatlik chegara ham sanaladi
      await db.query(
        `UPDATE lead.postback_delivery SET created_at = now() - interval '2 minutes' WHERE stream_id = $1`,
        [stream.id],
      );
      await expect(svc.test('77', stream.id)).resolves.toMatchObject({
        status: 'SENT',
      });
      await db.query(
        `INSERT INTO lead.postback_delivery (stream_id, event, attempts, delivered_at, created_at)
         SELECT $1, 'test', 1, now(), now() - interval '30 minutes' FROM generate_series(1, $2)`,
        [stream.id, POSTBACK_TEST_RULES.perHour],
      );
      await db.query(
        `UPDATE lead.postback_delivery SET created_at = now() - interval '2 minutes' WHERE stream_id = $1 AND created_at > now() - interval '1 minute'`,
        [stream.id],
      );
      expect(await statusOf(svc.test('77', stream.id))).toBe(429);
    });
  });

  describe('§2 qator tafsiloti', () => {
    it('postback: urinishlar, so‘rov (imzo bor, sir yo‘q), treker javobi; boshqa sotuvchiga 404', async () => {
      const stream = await mkStream();
      const lead = await mkLead(stream);
      const { svc } = postbacks([
        { status: 502, body: 'Bad gateway' },
        ok('{"ok":true}'),
      ]);
      await enqueue(svc, lead, AffiliatePostbackEvent.CONFIRMED);
      await tick(svc);
      await tick(svc);
      const [row] = await pbRows();
      const detail = await svc.detail('77', row.id);
      expect(detail.attempts.map((a) => [a.number, a.responseCode])).toEqual([
        [1, 502],
        [2, 200],
      ]);
      expect(detail.request).toMatchObject({
        method: 'GET',
        // lid hodisasida sub — lidning o‘zidan (bu lidda yo‘q)
        url: `https://tracker.example.com/pb?status=confirmed&lead=${lead.id}&click=&p=501&sub1=`,
        body: null,
      });
      expect(Object.keys(detail.request!.headers).sort()).toEqual([
        'User-Agent',
        'X-Elchi-Signature',
        'X-Elchi-Timestamp',
      ]);
      expect(detail.response).toEqual({ status: 200, body: '{"ok":true}' });
      const raw = JSON.stringify(detail);
      expect(raw).not.toContain(SECRET);
      expect(raw).not.toContain(stream.postbackSecretEnc!);
      expect(raw).not.toContain(lead.phoneE164);
      // boshqa sotuvchi, yo‘q yoki noto‘g‘ri ID — bir xil 404
      expect(await statusOf(svc.detail('78', row.id))).toBe(404);
      expect(await statusOf(svc.detail('77', '999999'))).toBe(404);
      expect(await statusOf(svc.detail('77', 'x'))).toBe(404);
    });

    it('«O‘tkazib yuborildi» (manzil hodisadan keyin o‘chirilgan): so‘rov va javob yo‘q, sababi bor', async () => {
      const stream = await mkStream();
      const lead = await mkLead(stream);
      const { svc, calls } = postbacks();
      await enqueue(svc, lead);
      await db.getRepository(Stream).update(stream.id, { postbackUrl: null });
      await tick(svc);
      expect(calls).toEqual([]);
      const [row] = await pbRows();
      expect(await svc.detail('77', row.id)).toEqual({
        attempts: [],
        request: null,
        response: null,
      });
      expect((await svc.journal('77', {})).items[0]).toMatchObject({
        status: 'FAILED',
        attempts: 0,
        lastError: 'Sahifada postback manzili yo‘q — yuborilmadi',
      });
    });

    it('Meta CAPI: so‘rov tanasida token yo‘q, telefon va IP ochiq emas; Meta javobidagi token yashirilgan', async () => {
      const stream = await mkStream('77', {
        metaPixelId: '123456789012345',
        capiTokenEnc: encryptSecret(TOKEN, SECRET_KEY),
      });
      const click = await db
        .getRepository(Click)
        .save({ streamId: stream.id, fbp: 'fb.1.1700000000000.555' });
      const lead = await mkLead(stream, { clickId: click.id });
      const capi = new CapiService(
        db,
        new ConfigService({
          INTEGRATION_CREDENTIAL_SECRET: SECRET_KEY,
          LEAD_CAPI_SEND_PHONE: 'on',
        }),
      );
      const replies: CapiResponse[] = [
        {
          status: 400,
          body: {
            error: {
              code: 190,
              message: `Invalid OAuth access token ${TOKEN}`,
            },
          },
        },
      ];
      const sent: Array<Record<string, unknown>> = [];
      capi.sender = async (_url, body) => {
        sent.push(body);
        return replies.shift()!;
      };
      await db.transaction((m) => capi.enqueueLead(m, lead));
      await tick(capi);
      expect(sent[0].access_token).toBe(TOKEN); // Meta ga — token bilan
      const [row] = await db.getRepository(CapiDelivery).find();
      const detail = await capi.detail('77', row.id);
      expect(detail.request).toMatchObject({
        method: 'POST',
        url: 'https://graph.facebook.com/v26.0/123456789012345/events',
        headers: { 'Content-Type': 'application/json' },
      });
      const raw = JSON.stringify(detail);
      for (const hidden of [
        TOKEN,
        'access_token',
        '203.0.113.7',
        lead.phoneE164,
        lead.phoneE164.slice(1),
      ])
        expect(raw).not.toContain(hidden);
      expect(detail.request!.body).toContain('"ph"');
      expect(detail.response!.status).toBe(400);
      expect(detail.response!.body).toContain('***');
      expect(detail.attempts).toEqual([
        {
          number: 1,
          at: expect.any(String),
          responseCode: 400,
          error: '190: Invalid OAuth access token ***',
        },
      ]);
      expect(await statusOf(capi.detail('78', row.id))).toBe(404);
      expect(await statusOf(capi.detail('77', '999999'))).toBe(404);
    });
  });

  describe('§3 «Qayta yuborish»', () => {
    const failFive = async () => {
      const stream = await mkStream();
      const lead = await mkLead(stream);
      const { svc, calls } = postbacks([]);
      await enqueue(svc, lead, AffiliatePostbackEvent.REJECTED);
      for (let i = 0; i < POSTBACK_RULES.maxAttempts; i++) await tick(svc);
      const [row] = await pbRows();
      expect(row).toMatchObject({ attempts: 5, nextAttemptAt: null });
      return { svc, calls, row, stream };
    };

    it('5 urinishdan keyin «Xato» → yangi 5 urinish, imzo yangi vaqt bilan; tarix saqlanadi', async () => {
      const { svc, calls, row } = await failFive();
      expect(await statusOf(svc.retry('78', row.id))).toBe(404);
      const now = new Date();
      const res = await svc.retry('77', row.id, now);
      expect(res).toMatchObject({
        id: row.id,
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: now.toISOString(),
        lastError: null,
      });
      // navbatda turgan qator — 409
      expect(await statusOf(svc.retry('77', row.id))).toBe(409);
      const later = new Date(Date.now() + 120_000);
      svc.sender = async (url, headers) => {
        calls.push({ url, headers });
        return ok();
      };
      await expect(svc.sendDue(later)).resolves.toBe(1);
      const last = calls.at(-1)!;
      expect(last.headers['x-elchi-timestamp']).toBe(
        String(Math.floor(later.getTime() / 1000)),
      );
      expect(
        verifyHmacSha256(
          `${last.headers['x-elchi-timestamp']}.${last.url}`,
          last.headers['x-elchi-signature'].replace('sha256=', ''),
          SECRET,
        ),
      ).toBe(true);
      const detail = await svc.detail('77', row.id);
      expect(detail.attempts.map((a) => a.number)).toEqual([1, 2, 3, 4, 5, 6]);
      // yetkazilgan — 409
      expect(await statusOf(svc.retry('77', row.id))).toBe(409);
    });

    it('«Sinov», «O‘tkazib yuborildi», 5 dan kam urinish va o‘chirilgan manzil — 409', async () => {
      const { svc, row, stream } = await failFive();
      const lead2 = await mkLead(stream);
      const repo = db.getRepository(PostbackDelivery);
      const testRow = await repo.save(
        repo.create({
          leadId: null,
          streamId: stream.id,
          event: AffiliatePostbackEvent.TEST,
          attempts: 5,
          nextAttemptAt: null,
        }),
      );
      const skipped = await repo.save(
        repo.create({
          leadId: lead2.id,
          streamId: stream.id,
          event: AffiliatePostbackEvent.LEAD,
          attempts: 0,
          nextAttemptAt: null,
        }),
      );
      const secretBroken = await repo.save(
        repo.create({
          leadId: lead2.id,
          streamId: stream.id,
          event: AffiliatePostbackEvent.CONFIRMED,
          attempts: 1,
          nextAttemptAt: null,
        }),
      );
      for (const id of [testRow.id, skipped.id, secretBroken.id])
        expect(await statusOf(svc.retry('77', id))).toBe(409);
      await db.getRepository(Stream).update(stream.id, { postbackUrl: null });
      expect(await statusOf(svc.retry('77', row.id))).toBe(409);
      expect(await statusOf(svc.retry('77', 'abc'))).toBe(404);
    });
  });

  describe('§4–§5 jurnal: xato matni, filtrlar, sanoq', () => {
    it('postback: hodisa, holat (SKIPPED alohida), Toshkent kuni, lid raqami; sanoq holat filtrisiz', async () => {
      const stream = await mkStream();
      const otherStream = await mkStream('78');
      const [l1, l2, l3, l4] = [
        await mkLead(stream),
        await mkLead(stream),
        await mkLead(stream),
        await mkLead(stream),
      ];
      const foreign = await mkLead(otherStream);
      const repo = db.getRepository(PostbackDelivery);
      const base = { streamId: stream.id, attemptLog: [] };
      const [sent, pending, failed, skipped] = await repo.save([
        repo.create({
          ...base,
          leadId: l1.id,
          event: 'lead',
          attempts: 1,
          responseCode: 200,
          deliveredAt: new Date(),
          nextAttemptAt: null,
        }),
        repo.create({
          ...base,
          leadId: l2.id,
          event: 'confirmed',
          attempts: 2,
          responseCode: 503,
          lastError: 'HTTP 503',
          nextAttemptAt: new Date(Date.now() + 3_600_000),
        }),
        repo.create({
          ...base,
          leadId: l3.id,
          event: 'rejected',
          attempts: 5,
          responseCode: 500,
          lastError: 'HTTP 500',
          nextAttemptAt: null,
        }),
        repo.create({
          ...base,
          leadId: l4.id,
          event: 'delivered',
          attempts: 0,
          lastError: 'Sahifada postback manzili yo‘q — yuborilmadi',
          nextAttemptAt: null,
        }),
        repo.create({
          streamId: otherStream.id,
          leadId: foreign.id,
          event: 'lead',
          attempts: 5,
          nextAttemptAt: null,
          attemptLog: [],
        }),
      ]);
      // 2025-01-01T20:30Z = Toshkent 2025-01-02 01:30 (qolganlari — bugun)
      await db.query(
        `UPDATE lead.postback_delivery SET created_at = '2025-01-01T20:30:00Z' WHERE id = $1`,
        [failed.id],
      );
      const { svc } = postbacks();
      const ids = async (q: Parameters<PostbackService['journal']>[1]) =>
        (await svc.journal('77', q)).items.map((i) => i.id);

      const all = await svc.journal('77', {});
      expect(all.total).toBe(4);
      expect(all.summary).toEqual({ SENT: 1, PENDING: 1, FAILED: 2 });
      expect(all.items.find((i) => i.id === failed.id)?.lastError).toBe(
        'HTTP 500',
      );
      expect(all.items.find((i) => i.id === sent.id)?.lastError).toBeNull();

      expect(await ids({ status: AffiliateDeliveryView.FAILED })).toEqual([
        failed.id,
      ]);
      expect(await ids({ status: AffiliateDeliveryView.SKIPPED })).toEqual([
        skipped.id,
      ]);
      expect(await ids({ status: AffiliateDeliveryView.PENDING })).toEqual([
        pending.id,
      ]);
      expect(
        (await svc.journal('77', { status: AffiliateDeliveryView.SENT }))
          .summary,
      ).toEqual({ SENT: 1, PENDING: 1, FAILED: 2 });
      expect(await ids({ event: AffiliatePostbackEvent.CONFIRMED })).toEqual([
        pending.id,
      ]);
      expect(await ids({ leadId: l3.id })).toEqual([failed.id]);
      expect(await ids({ from: '2025-01-02', to: '2025-01-02' })).toEqual([
        failed.id,
      ]);
      expect(await ids({ from: '2025-01-01', to: '2025-01-01' })).toEqual([]);
      const ranged = await svc.journal('77', { to: '2025-01-02' });
      expect(ranged.summary).toEqual({ SENT: 0, PENDING: 0, FAILED: 1 });
      expect((await svc.journal('77', { from: '2025-01-03' })).summary).toEqual(
        { SENT: 1, PENDING: 1, FAILED: 1 },
      );
      // boshqa sotuvchining qatori hech qaysi filtrda yo‘q
      expect(await ids({ leadId: foreign.id })).toEqual([]);
      expect(
        (await svc.journal('77', { streamId: otherStream.id })).total,
      ).toBe(0);

      for (const bad of [
        { leadId: 'L-1' },
        { event: 'LEAD' },
        { from: '02.01.2027' },
        { status: 'DONE' as AffiliateDeliveryView },
      ])
        expect(await statusOf(svc.journal('77', bad))).toBe(400);
    });

    it('Meta CAPI: hodisa va holat filtri, sanoq', async () => {
      const stream = await mkStream();
      const [l1, l2] = [await mkLead(stream), await mkLead(stream)];
      const repo = db.getRepository(CapiDelivery);
      await repo.save([
        repo.create({
          streamId: stream.id,
          leadId: l1.id,
          event: 'LEAD',
          attempts: 1,
          deliveredAt: new Date(),
          nextAttemptAt: null,
        }),
        repo.create({
          streamId: stream.id,
          leadId: l1.id,
          event: 'PURCHASE',
          attempts: 0,
          value: '292000',
          lastError: 'Hodisa 7 kundan eski — Meta qabul qilmaydi',
          nextAttemptAt: null,
        }),
        repo.create({
          streamId: stream.id,
          leadId: l2.id,
          event: 'LEAD',
          attempts: 1,
          lastError: '190: Invalid OAuth access token.',
          nextAttemptAt: null,
        }),
      ]);
      const capi = new CapiService(db, config);
      const page = await capi.journal('77', { event: 'PURCHASE' });
      expect(page.items.map((i) => [i.event, i.value])).toEqual([
        ['PURCHASE', 292000],
      ]);
      expect(page.summary).toEqual({ SENT: 0, PENDING: 0, FAILED: 1 });
      expect(
        (await capi.journal('77', { status: AffiliateDeliveryView.SKIPPED }))
          .items[0].event,
      ).toBe('PURCHASE');
      expect(
        (await capi.journal('77', { status: AffiliateDeliveryView.FAILED }))
          .items[0].lastError,
      ).toBe('190: Invalid OAuth access token.');
      expect((await capi.journal('77', {})).summary).toEqual({
        SENT: 1,
        PENDING: 0,
        FAILED: 2,
      });
      expect(await statusOf(capi.journal('77', { event: 'test' }))).toBe(400);
    });
  });

  describe('§6 lid API kaliti: nom, oxirgi 4 belgi, 429 sanog‘i', () => {
    const keys = () => new ApiKeyService(db.getRepository(AffiliateApiKey));

    it('nom va oxirgi 4 belgi saqlanadi; to‘liq kalit ro‘yxatda yo‘q', async () => {
      const created = await keys().create('77', '  Asosiy landing  ');
      expect(created).toMatchObject({
        name: 'Asosiy landing',
        last4: created.key.slice(-4),
        throttledToday: 0,
        lastThrottledAt: null,
      });
      const unnamed = await keys().create('77');
      expect(unnamed.name).toBeNull();
      expect(await statusOf(keys().create('77', 'a'.repeat(61)))).toBe(400);
      const list = await keys().list('77');
      expect(list.map((k) => k.name)).toEqual([null, 'Asosiy landing']);
      expect(JSON.stringify(list)).not.toContain(created.key);
      expect(await keys().list('78')).toEqual([]);
      // BE-25 FE-28 dan oldingi kalit: oxirgi 4 belgi noma’lum
      await db.query(
        'UPDATE lead.affiliate_api_key SET key_last4 = NULL WHERE id = $1',
        [created.id],
      );
      expect((await keys().list('77'))[1].last4).toBeNull();
    });

    it('chegaradan oshgan so‘rov bugungi sanoqqa tushadi; yangi kunda — 0', async () => {
      const svc = keys();
      const created = await svc.create('77', 'Landing');
      await db.query(
        'UPDATE lead.affiliate_api_key SET rate_limit_per_minute = 1 WHERE id = $1',
        [created.id],
      );
      await svc.authenticate(created.key);
      expect(await statusOf(svc.authenticate(created.key))).toBe(429);
      expect(await statusOf(svc.authenticate(created.key))).toBe(429);
      const [key] = await svc.list('77');
      expect(key.throttledToday).toBe(2);
      expect(key.lastThrottledAt).not.toBeNull();
      await db.query(
        `UPDATE lead.affiliate_api_key SET throttled_day = throttled_day - 1 WHERE id = $1`,
        [created.id],
      );
      expect((await svc.list('77'))[0]).toMatchObject({ throttledToday: 0 });
      expect(await statusOf(svc.authenticate(created.key))).toBe(429);
      expect((await svc.list('77'))[0]).toMatchObject({ throttledToday: 1 });
    });
  });

  describe('§7 sir va token saqlangan sana', () => {
    it('saqlanganda — vaqt, o‘chirilganda — bo‘sh; boshqa maydon o‘zgarsa vaqt o‘zgarmaydi', async () => {
      const streams = new StreamService(
        db.getRepository(Stream),
        db.getRepository(Click),
        db.getRepository(Lead),
        {
          get: jest.fn(async () => null),
          list: jest.fn(async () => []),
        } as never,
        config,
      );
      const stream = await mkStream('77', { postbackSecretEnc: null });
      const before = Date.now();
      const saved = await streams.update('77', stream.id, {
        postbackSecret: 'pbs_yangi',
        capiToken: TOKEN,
      });
      expect(Date.parse(saved.postbackSecretSetAt!)).toBeGreaterThanOrEqual(
        before - 1000,
      );
      expect(saved.capiTokenSetAt).toBe(saved.postbackSecretSetAt);
      const same = await streams.update('77', stream.id, { sub2: 'x' });
      expect(same.postbackSecretSetAt).toBe(saved.postbackSecretSetAt);
      const cleared = await streams.update('77', stream.id, {
        postbackSecret: '',
      });
      expect(cleared).toMatchObject({
        hasPostbackSecret: false,
        postbackSecretSetAt: null,
        hasCapiToken: true,
        capiTokenSetAt: saved.capiTokenSetAt,
      });
      const [listed] = (await streams.list('77')).items;
      expect(listed.capiTokenSetAt).toBe(saved.capiTokenSetAt);
    });
  });

  it('migratsiya: down (sinov qatorlari o‘chadi, lead_id yana majburiy) va qayta up', async () => {
    const stream = await mkStream();
    const { svc } = postbacks([ok()]);
    await svc.test('77', stream.id);
    // FE-28 migratsiyasidan keyin ham lead migratsiyalari bor (BE-65 va keyingilari) — FE-28 nikigacha hammasi orqaga
    const idx = db.migrations.findIndex(
      (m) => m.name === 'PostbackTestDetail1800000010310',
    );
    expect(idx).toBeGreaterThanOrEqual(0);
    for (let i = idx; i < db.migrations.length; i++)
      await db.undoLastMigration();
    const [col] = (await db.query(
      `SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = 'lead' AND table_name = 'postback_delivery' AND column_name = 'lead_id'`,
    )) as Array<{ is_nullable: string }>;
    expect(col.is_nullable).toBe('NO');
    expect(
      await db.query('SELECT count(*)::int AS n FROM lead.postback_delivery'),
    ).toEqual([{ n: 0 }]);
    await db.runMigrations();
    // lidsiz qator faqat «test» bo‘la oladi
    await expect(
      db.query(
        `INSERT INTO lead.postback_delivery (stream_id, event) VALUES ($1, 'lead')`,
        [stream.id],
      ),
    ).rejects.toThrow(/chk_lead_postback_delivery_lead/);
  });
});
