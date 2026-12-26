import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CallChannel,
  CallEndReason,
  CallErrorCode,
  CallRecordingCopyStatus,
  CallRecordingDisputeReason,
  CallRecordingState,
  CallStatus,
  CheckoutDeliveryDestination,
  decryptRecording,
  FraudRule,
  LeadOrderStatus,
  LeadSource,
  LeadStatus,
  MemoryRecordingStore,
  parseRecordingKey,
  RecordingMode,
  Role,
} from '@app/common';
import { orderEvent } from '../../../finance-service/src/ledger/order-events.samples';
import { LEAD_DB } from '../database';
import { Call, Lead, Stream } from '../entities';
import { LeadOrderService } from '../lead-order.service';
import { CallRecordingRetention1800000005210 } from '../migrations/1800000005210-call-recording-retention';
import { CallRecordingRetentionService } from './call-recording-retention.service';
import { CallService } from './call.service';
import { TelephonyProvider } from './telephony.provider';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** lead sxemasini qayta yaratadigan spec’lar ketma-ket (lead.integration.spec.ts dagi qulf). */
const LEAD_SCHEMA_TEST_LOCK = 2_304_002;
const DAY = 86_400_000;
const OPERATOR = '41';
const KEY = randomBytes(32).toString('base64');
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * BE-52 (TEL-6): yozuv muddati, nizo va shifrlangan nusxa — haqiqiy PostgreSQL, HTTP provayder stubi (EQ-02 dan
 * oldin) va MinIO o‘rniga xotira saqlovchisi bilan.
 */
describeWithPostgres('BE-52 qo‘ng‘iroq yozuvini saqlash (PostgreSQL)', () => {
  let lock: Client | undefined;
  let db: DataSource;
  let server: Server;
  let providerUrl: string;
  /** Provayderdagi yozuvlar (ref → audio); yo‘q — 404 (provayder saqlash muddati o‘tgan). */
  const provider = new Map<string, Buffer>();
  let providerDown = false;
  const fetched: string[] = [];
  let store: MemoryRecordingStore;
  let audit: jest.Mock;
  let seq = 0;
  let streamId: string;

  const config = (over: Record<string, unknown> = {}) =>
    new ConfigService({
      TELEPHONY_API_URL: providerUrl,
      TELEPHONY_API_TOKEN: 'provider-token',
      TELEPHONY_RECORDING_GRACE_MINUTES: 30,
      INTEGRATION_CREDENTIAL_SECRET: 'isolated-test-secret-0001',
      CALL_RECORDING_ENCRYPTION_KEY: KEY,
      ...over,
    });
  const retention = (over: Record<string, unknown> = {}) => {
    const c = config(over);
    return new CallRecordingRetentionService(
      db,
      new TelephonyProvider(c),
      c,
      store,
      { send: audit } as never,
    );
  };
  const calls = () => {
    const c = config();
    return new CallService(db, new TelephonyProvider(c), c);
  };

  const lead = async (extra: Partial<Lead> = {}) =>
    (
      await db.getRepository(Lead).save(
        db.getRepository(Lead).create({
          source: LeadSource.LANDING,
          streamId,
          affiliateId: '77',
          productId: '501',
          name: 'Aziza',
          phoneE164: `+99890${String(1_000_000 + ++seq).slice(-7)}`,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
          salePrice: '189000',
          status: LeadStatus.CONFIRMED,
          operatorId: OPERATOR,
          expiresAt: new Date(Date.now() + 3 * DAY),
          consentAt: new Date(),
          consentVersion: '1.0',
          ...extra,
        }),
      )
    ).id;
  /** Suhbat bo‘lgan qo‘ng‘iroq; `ageDays` oldin yozuv keldi (provayderda audio bor). */
  const recorded = async (leadId: string, ageDays: number) => {
    const at = new Date(Date.now() - ageDays * DAY);
    const call = await db.getRepository(Call).save(
      db.getRepository(Call).create({
        ref: randomUUID(),
        leadId,
        operatorId: OPERATOR,
        channel: CallChannel.OFFICE,
        customerPhoneHash: 'f'.repeat(64),
        status: CallStatus.ENDED,
        requestedAt: at,
        answeredAt: at,
        endedAt: at,
        endReason: CallEndReason.ANSWERED,
        durationSeconds: 60,
      }),
    );
    const ref = `rec-${call.id}`;
    provider.set(ref, randomBytes(4096 + Number(call.id)));
    await calls().onRecordingReady({
      eventId: `r-${randomUUID()}`,
      callRef: call.ref,
      at: at.toISOString(),
      recordingRef: ref,
    });
    return call.id;
  };
  const row = (id: string) => db.getRepository(Call).findOneByOrFail({ id });
  const copyRow = async (id: string) =>
    (
      (await db.query(
        `SELECT status, object_key AS "objectKey", sha256, size_bytes::int AS size, content_type AS "contentType",
                attempts, last_error AS "lastError"
           FROM lead.call_recording WHERE call_id = $1`,
        [id],
      )) as Array<{
        status: CallRecordingCopyStatus;
        objectKey: string | null;
        sha256: string | null;
        size: number | null;
        contentType: string | null;
        attempts: number;
        lastError: string | null;
      }>
    )[0];
  const log = async (action: string) =>
    (await db.query(
      `SELECT call_id::text AS "callId", actor_id::text AS "actorId", meta FROM lead.call_recording_log
        WHERE action = $1 ORDER BY id`,
      [action],
    )) as Array<{
      callId: string | null;
      actorId: string | null;
      meta: Record<string, unknown>;
    }>;
  const view = async (id: string) =>
    (await calls().list({ leadId: (await row(id)).leadId })).items.find(
      (c) => c.id === id,
    )!;
  const access = (id: string) =>
    calls().recordingAccess({
      callId: id,
      userId: '3',
      role: Role.ADMIN,
      mode: RecordingMode.LISTEN,
    });

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [LEAD_SCHEMA_TEST_LOCK]);
    await lock.query('DROP SCHEMA IF EXISTS lead CASCADE');
    await lock.query('CREATE SCHEMA lead');
    db = await new DataSource({
      type: 'postgres',
      url,
      schema: 'lead',
      entities: LEAD_DB.entities as never,
      migrations: LEAD_DB.migrations as never,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    server = createServer((req, res) => {
      const ref = decodeURIComponent(
        String(req.url).replace(/^\/recordings\//, ''),
      );
      fetched.push(`${req.headers.authorization} ${ref}`);
      if (providerDown) return void res.writeHead(503).end();
      const audio = provider.get(ref);
      if (!audio) return void res.writeHead(404).end();
      res
        .writeHead(200, {
          'content-type': 'audio/mpeg',
          'content-length': audio.length,
        })
        .end(audio);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    providerUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 300_000); // lead sxemasi qulfini boshqa spec’lar ushlab turishi mumkin

  beforeEach(async () => {
    provider.clear();
    providerDown = false;
    fetched.length = 0;
    store = new MemoryRecordingStore();
    audit = jest.fn(() => of({}));
    await db.query(
      `TRUNCATE lead.call_recording, lead.call_recording_log, lead.call_event, lead.call, lead.fraud_incident,
                lead.processed_event, lead.lead_history, lead.lead, lead.stream RESTART IDENTITY CASCADE`,
    );
    await db.query(
      `UPDATE lead.call_recording_setting SET retention_days = 90, updated_by = NULL`,
    );
    streamId = (
      await db.getRepository(Stream).save({
        code: `r${String(++seq).padStart(5, '0')}`,
        affiliateId: '77',
        productId: '501',
        salePrice: '189000',
      })
    ).id;
  });

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((r) => (server ? server.close(r) : r(0)));
    if (db?.isInitialized) {
      await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
      await db.destroy();
    }
    await lock?.end();
  });

  it('TC1: muddat 90 kun, yozuv 91 kunlik — «muddati tugagan», tinglash 404; kunlik jarayon havolani o‘chiradi va auditga yozadi', async () => {
    const leadId = await lead();
    const old = await recorded(leadId, 91);
    const fresh = await recorded(leadId, 89);
    const before = await row(old);
    expect(before.retainUntil!.getTime()).toBe(
      before.recordingReadyAt!.getTime() + 90 * DAY,
    );
    // jarayon hali yurmagan bo‘lsa ham ro‘yxatda tugagan va tinglanmaydi
    expect((await view(old)).recording).toBe(CallRecordingState.EXPIRED);
    expect((await view(fresh)).recording).toBe(CallRecordingState.READY);
    await expect(access(old)).rejects.toMatchObject({
      status: 404,
      response: { errorCode: CallErrorCode.RECORDING_EXPIRED },
    });
    await expect(retention().source(old)).rejects.toMatchObject({
      status: 404,
      response: { errorCode: CallErrorCode.RECORDING_EXPIRED },
    });
    await expect(calls().recordingRef(old)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      calls().list({ recording: CallRecordingState.EXPIRED }),
    ).resolves.toMatchObject({
      total: 1,
      items: [{ id: old }],
    });

    await expect(retention().runDaily()).resolves.toEqual({
      disputed: 0,
      copied: 0,
      expired: 1,
    });
    expect(await row(old)).toMatchObject({
      recordingRef: null,
      recordingExpiredAt: expect.any(Date),
    });
    expect((await row(fresh)).recordingRef).toBe(`rec-${fresh}`);
    expect((await view(old)).recording).toBe(CallRecordingState.EXPIRED);
    await expect(access(old)).rejects.toMatchObject({ status: 404 });
    await expect(access(fresh)).resolves.toMatchObject({ allowed: true });
    // jurnal (bazada) va umumiy audit (identity)
    expect(await log('expire')).toEqual([
      {
        callId: old,
        actorId: null,
        meta: {
          keepUntil: before.retainUntil!.toISOString(),
          ownCopy: false,
        },
      },
    ]);
    expect(audit).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: null,
        action: 'call.recording.expired',
        entityType: 'Call',
        entityId: old,
        meta: { keepUntil: before.retainUntil!.toISOString(), ownCopy: false },
      },
    );
    // takror yurganda — hech narsa
    await expect(retention().runDaily()).resolves.toMatchObject({ expired: 0 });
  });

  it('TC2: qaytarish so‘rovi (order.status.changed RETURN_REQUESTED) — lidning hamma qo‘ng‘irog‘i +1 yil; takror hodisa — bir marta', async () => {
    const leadId = await lead({ orderId: '9001' });
    const first = await recorded(leadId, 10);
    const second = await recorded(leadId, 85);
    const other = await recorded(await lead(), 10);
    const orders = new LeadOrderService(
      db,
      undefined,
      undefined,
      undefined,
      retention(),
    );
    const occurredAt = new Date(Date.now() - 60_000);
    const event = orderEvent({
      eventId: 'evt-return-1',
      orderId: '9001',
      leadId,
      status: LeadOrderStatus.RETURN_REQUESTED,
      previousStatus: LeadOrderStatus.DELIVERED,
      occurredAt: occurredAt.toISOString(),
    });
    await orders.onOrderStatusChanged(event);
    await orders.onOrderStatusChanged(event);
    const until = new Date(occurredAt);
    until.setUTCFullYear(until.getUTCFullYear() + 1);
    for (const id of [first, second]) {
      expect(await row(id)).toMatchObject({
        disputeReason: CallRecordingDisputeReason.RETURN_REQUESTED,
        disputeAt: occurredAt,
        disputeUntil: until,
      });
      expect((await view(id)).retention).toEqual({
        keepUntil: until.toISOString(),
        dispute: {
          reason: CallRecordingDisputeReason.RETURN_REQUESTED,
          note: null,
          at: occurredAt.toISOString(),
          until: until.toISOString(),
        },
        copy: CallRecordingCopyStatus.PENDING,
      });
    }
    expect((await row(other)).disputeReason).toBeNull();
    expect((await view(other)).retention).toMatchObject({
      dispute: null,
      copy: null,
    });
    expect(await log('dispute.set')).toHaveLength(2);
    // 85 kunlik yozuv 90 kundan keyin ham saqlanadi
    await expect(
      retention().expire(new Date(Date.now() + 30 * DAY)),
    ).resolves.toBe(0);
    // boshqa holat (yetkazildi) nizo emas
    await orders.onOrderStatusChanged(
      orderEvent({
        eventId: 'evt-other',
        orderId: '9002',
        leadId: await lead(),
        status: LeadOrderStatus.DELIVERED,
        occurredAt: new Date().toISOString(),
      }),
    );
    expect(await log('dispute.set')).toHaveLength(2);
  });

  it('BE-141: suhbat «Takror» bilan yopilgan bog‘langan ariza kartasidan bo‘lsa — uning yozuvi ham saqlanadi; oddiy dublikatniki — yo‘q', async () => {
    const leadId = await lead({ orderId: '9001' });
    const merged = { status: LeadStatus.MERGED, mergedIntoId: leadId };
    const repeat = await recorded(
      await lead({ ...merged, closedAsRepeat: true }),
      10,
    );
    const duplicate = await recorded(await lead(merged), 10);
    await db.transaction((m) =>
      retention().onOrderStatus(
        m,
        {
          status: LeadOrderStatus.RETURN_REQUESTED,
          occurredAt: new Date().toISOString(),
          orderId: '9001',
        },
        leadId,
      ),
    );
    expect((await row(repeat)).disputeReason).toBe(
      CallRecordingDisputeReason.RETURN_REQUESTED,
    );
    expect((await row(duplicate)).disputeReason).toBeNull();
  });

  it('TC3: muddat 30 ga o‘zgartirildi (superadmin) — yangi qo‘ng‘iroqlarga qo‘llanadi, eskisi o‘zgarmaydi; jurnalda avvalgi va yangi', async () => {
    const leadId = await lead();
    const before = await recorded(leadId, 1);
    const result = await retention().setSetting(30, '1');
    expect(result).toMatchObject({
      before: { retentionDays: 90 },
      after: { retentionDays: 30, disputeKeepDays: 365, updatedBy: '1' },
    });
    const after = await recorded(leadId, 1);
    const [old, fresh] = [await row(before), await row(after)];
    expect(old.retainUntil!.getTime() - old.recordingReadyAt!.getTime()).toBe(
      90 * DAY,
    );
    expect(
      fresh.retainUntil!.getTime() - fresh.recordingReadyAt!.getTime(),
    ).toBe(30 * DAY);
    expect(await log('retention.set')).toEqual([
      { callId: null, actorId: '1', meta: { before: 90, after: 30 } },
    ]);
    await expect(retention().setting()).resolves.toMatchObject({
      retentionDays: 30,
    });
    for (const bad of [0, 3651, 1.5, NaN])
      await expect(retention().setSetting(bad, '1')).rejects.toMatchObject({
        status: 400,
      });
  });

  it('TC4: ikki servis nusxasida kunlik jarayon bir marta ishlaydi (yetakchi qulfi)', async () => {
    const leadId = await lead();
    for (let i = 0; i < 5; i++) await recorded(leadId, 100 + i);
    // birinchi nusxa MinIO bilan sekin ishlayotganini qulf ushlab turishi bilan tekshiramiz
    const holder = await db.createQueryRunner();
    await holder.connect();
    await holder.startTransaction();
    await holder.query(
      `SELECT pg_advisory_xact_lock(2201, hashtext('lead-call-recording-retention'))`,
    );
    await expect(retention().runDaily()).resolves.toBeNull();
    await holder.rollbackTransaction();
    await holder.release();
    const results = await Promise.all([
      retention().runDaily(),
      retention().runDaily(),
    ]);
    const ran = results.filter(Boolean);
    expect(ran.length).toBeGreaterThanOrEqual(1);
    expect(ran.reduce((sum, r) => sum + r!.expired, 0)).toBe(5);
    expect(await log('expire')).toHaveLength(5);
    expect(audit).toHaveBeenCalledTimes(5);
  });

  it('TC6, TC7: nizo ochildi (checkout) — lidning hamma yozuvi MinIO da shifrlangan, sha256 provayder fayli bilan bir xil; kalitsiz ochilmaydi', async () => {
    const leadId = await lead({ orderId: '7001' });
    const ids = [await recorded(leadId, 3), await recorded(leadId, 40)];
    const service = retention();
    const event = {
      eventId: 'd-1',
      orderId: '7001',
      leadId: null, // eski hodisa: lid buyurtma raqami bilan topiladi
      openedAt: new Date().toISOString(),
    };
    await service.onOrderDisputeOpened(event);
    await service.onOrderDisputeOpened(event); // takror — bir marta
    expect(await log('dispute.set')).toHaveLength(2);
    await expect(service.runCopies()).resolves.toBe(2);
    expect(fetched.sort()).toEqual(
      ids.map((id) => `Bearer provider-token rec-${id}`).sort(),
    );
    const key = parseRecordingKey(KEY)!;
    for (const id of ids) {
      const audio = provider.get(`rec-${id}`)!;
      const copy = await copyRow(id);
      expect(copy).toMatchObject({
        status: CallRecordingCopyStatus.STORED,
        sha256: sha(audio),
        size: audio.length,
        contentType: 'audio/mpeg',
        attempts: 1,
      });
      expect(copy.objectKey).toMatch(
        new RegExp(`^calls/${id}/[0-9a-f-]{36}\\.elcr$`),
      );
      const stored = (await store.get(copy.objectKey!))!;
      // TC7: saqlangan bayt — ochiq audio emas; kalit bilan — aynan provayder fayli
      expect(stored.includes(audio.subarray(0, 64))).toBe(false);
      expect(sha(stored)).not.toBe(sha(audio));
      expect(decryptRecording(stored, key, id).equals(audio)).toBe(true);
      expect(() =>
        decryptRecording(
          stored,
          parseRecordingKey(randomBytes(32).toString('base64'))!,
          id,
        ),
      ).toThrow();
      expect((await view(id)).retention.copy).toBe(
        CallRecordingCopyStatus.STORED,
      );
    }
    expect(await log('copy.stored')).toHaveLength(2);
    // qayta yurganda yuklamaydi
    await expect(service.runCopies()).resolves.toBe(0);
    expect(fetched).toHaveLength(2);
  });

  it('TC8: provayder saqlash muddati o‘tib o‘chirgandan keyin ham nizoli yozuv o‘z nusxasidan tinglanadi', async () => {
    const leadId = await lead();
    const id = await recorded(leadId, 5);
    await retention().setDispute(id, 'Mijoz shikoyati', '3');
    await retention().runCopies();
    provider.clear(); // provayder o‘chirdi
    const source = await retention().source(id);
    expect(source.copy).toMatchObject({
      sha256: (await copyRow(id)).sha256,
      sizeBytes: 4096 + Number(id),
      keyVersion: 1,
    });
    // 90 kundan keyin ham (nizo — 1 yil)
    expect(await retention().expire(new Date(Date.now() + 120 * DAY))).toBe(0);
    await expect(access(id)).resolves.toMatchObject({ allowed: true });
    // 1 yildan keyin — o‘z nusxasi ham o‘chadi
    expect(await retention().expire(new Date(Date.now() + 400 * DAY))).toBe(1);
    expect(store.objects.size).toBe(0);
    expect(await copyRow(id)).toMatchObject({
      status: CallRecordingCopyStatus.DELETED,
    });
    expect(await log('expire')).toMatchObject([
      { callId: id, meta: { ownCopy: true } },
    ]);
  });

  it('admin nizosi: qo‘yish, takror — muddat faqat uzayadi; olish — muddat oddiy, kutilayotgan nusxa navbatdan chiqadi; yo‘q — 404/409', async () => {
    const leadId = await lead();
    const id = await recorded(leadId, 5);
    const at = new Date('2026-12-22T09:00:00.000Z');
    await expect(
      retention().setDispute(id, '  Mijoz shikoyati  ', '3', at),
    ).resolves.toMatchObject({
      keepUntil: '2027-12-22T09:00:00.000Z',
      dispute: {
        reason: CallRecordingDisputeReason.ADMIN,
        note: 'Mijoz shikoyati',
        until: '2027-12-22T09:00:00.000Z',
      },
      copy: CallRecordingCopyStatus.PENDING,
    });
    expect((await row(id)).disputeBy).toBe('3');
    await retention().setDispute(
      id,
      'boshqa',
      '4',
      new Date(at.getTime() - DAY),
    );
    expect((await row(id)).disputeUntil).toEqual(
      new Date('2027-12-22T09:00:00.000Z'),
    );
    await expect(retention().clearDispute(id, '3')).resolves.toMatchObject({
      dispute: null,
      copy: null,
    });
    expect((await row(id)).disputeClearedAt).toBeInstanceOf(Date);
    expect(await log('dispute.clear')).toMatchObject([
      { callId: id, actorId: '3', meta: { reason: 'ADMIN' } },
    ]);
    await expect(retention().clearDispute(id, '3')).rejects.toMatchObject({
      status: 409,
      response: { errorCode: CallErrorCode.CALL_DISPUTE_MISSING },
    });
    await expect(
      retention().setDispute('999999', 'Mijoz shikoyati', '3'),
    ).rejects.toMatchObject({ status: 404 });
    await expect(retention().setDispute(id, ' x ', '3')).rejects.toMatchObject({
      status: 400,
    });
    // admin amali auditga gateway yozadi — lead-service takrorlamaydi
    expect(audit).not.toHaveBeenCalled();
  });

  it('Elchi ziddiyati (BE-21) va firibgarlik (BE-35) — nizo; admin olgandan keyin eski hodisa qayta belgilamaydi', async () => {
    const conflictLead = await lead({ orderId: '8001' });
    const conflictCall = await recorded(conflictLead, 2);
    await retention().onElchiConflict({
      eventId: 'elchi-1',
      orderId: '8001',
      shipmentId: '1',
      orderStatus: 'DELIVERED',
      elchiStatus: 'cancelled',
      occurredAt: new Date().toISOString(),
    });
    expect((await row(conflictCall)).disputeReason).toBe(
      CallRecordingDisputeReason.ELCHI_CONFLICT,
    );
    expect(audit).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: 'call.recording.dispute',
        entityId: conflictCall,
      }),
    );

    const fraudLead = await lead();
    const fraudCall = await recorded(fraudLead, 2);
    await db.query(
      `INSERT INTO lead.fraud_incident (rule, subject_key, lead_id, summary, detected_at)
       VALUES ($1, $2, $3, 'test', now() - interval '1 hour')`,
      [Object.values(FraudRule)[0], `lead:${fraudLead}`, fraudLead],
    );
    await expect(retention().runDaily()).resolves.toMatchObject({
      disputed: 1,
      copied: 2,
    });
    expect(await row(fraudCall)).toMatchObject({
      disputeReason: CallRecordingDisputeReason.FRAUD,
    });
    await retention().clearDispute(fraudCall, '3');
    await expect(retention().markFraudDisputes()).resolves.toBe(0);
    // yangi hodisa — yana belgilanadi
    await db.query(
      `INSERT INTO lead.fraud_incident (rule, subject_key, lead_id, summary, status, detected_at)
       VALUES ($1, $2, $3, 'yangi', 'RESOLVED', now() + interval '1 second')`,
      [Object.values(FraudRule)[0], `lead:${fraudLead}:2`, fraudLead],
    );
    await expect(
      retention().markFraudDisputes(new Date(Date.now() + 60_000)),
    ).resolves.toBe(1);
  });

  it('nusxa: provayderda yo‘q — FAILED va jurnalda; provayder vaqtincha ishlamaydi — keyinroq qayta; kalit yoki provayder sozlanmagan — kutadi', async () => {
    const leadId = await lead();
    const gone = await recorded(leadId, 1);
    const later = await recorded(leadId, 1);
    provider.delete(`rec-${gone}`);
    await retention().setDispute(gone, 'Mijoz shikoyati', '3');
    await expect(
      retention({ CALL_RECORDING_ENCRYPTION_KEY: '' }).runCopies(),
    ).resolves.toBe(0);
    await expect(
      retention({ TELEPHONY_API_URL: '' }).runCopies(),
    ).resolves.toBe(0);
    expect(fetched).toEqual([]);
    await retention().runCopies();
    expect(await copyRow(gone)).toMatchObject({
      status: CallRecordingCopyStatus.FAILED,
      attempts: 1,
      lastError: 'provayderda yozuv yo‘q (HTTP 404)',
    });
    expect(await log('copy.failed')).toHaveLength(1);
    providerDown = true;
    await retention().setDispute(later, 'Mijoz shikoyati', '3');
    const now = new Date();
    await retention().copyPending(now);
    expect(await copyRow(later)).toMatchObject({
      status: CallRecordingCopyStatus.PENDING,
      attempts: 1,
    });
    // keyingi urinish vaqti kelmagan
    await expect(retention().copyPending(now)).resolves.toBe(0);
    providerDown = false;
    await retention().copyPending(new Date(now.getTime() + 2 * 60_000));
    expect(await copyRow(later)).toMatchObject({
      status: CallRecordingCopyStatus.STORED,
      attempts: 2,
    });
  });

  it('yozuv nizodan keyin kelsa — darhol nusxa navbatiga', async () => {
    const leadId = await lead({ orderId: '6001' });
    const call = await db.getRepository(Call).save(
      db.getRepository(Call).create({
        ref: randomUUID(),
        leadId,
        operatorId: OPERATOR,
        channel: CallChannel.OFFICE,
        customerPhoneHash: 'f'.repeat(64),
        status: CallStatus.ENDED,
        endedAt: new Date(),
        endReason: CallEndReason.ANSWERED,
      }),
    );
    await retention().onOrderDisputeOpened({
      eventId: 'd-late',
      orderId: '6001',
      leadId,
      openedAt: new Date().toISOString(),
    });
    expect(await copyRow(call.id)).toBeUndefined();
    provider.set('rec-late', Buffer.from('audio'));
    await calls().onRecordingReady({
      eventId: 'r-late',
      callRef: call.ref,
      at: new Date().toISOString(),
      recordingRef: 'rec-late',
    });
    expect(await copyRow(call.id)).toMatchObject({
      status: CallRecordingCopyStatus.PENDING,
    });
  });

  it('migratsiya qaytariladi', async () => {
    const migration = new CallRecordingRetention1800000005210();
    const runner = db.createQueryRunner();
    await migration.down(runner);
    expect(await runner.hasTable('lead.call_recording')).toBe(false);
    expect(await runner.hasColumn('lead.call', 'retain_until')).toBe(false);
    await migration.up(runner);
    expect(await runner.hasTable('lead.call_recording')).toBe(true);
    await runner.release();
  });
});
