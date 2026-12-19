import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AffiliateStreamStatus,
  CheckoutDeliveryDestination,
  ComplaintErrorCode,
  ComplaintMeasure,
  ComplaintSource,
  ComplaintStatus,
  CREATIVE_RPC,
  FraudActionType,
  FraudIncidentStatus,
  FraudRule,
  LEAD_EVENTS,
  LeadSource,
  LeadStatus,
  OutboxEvent,
} from '@app/common';
import { adminStreamFixture } from '../test/admin-stream.fixture';
import { LeadTestDb, openLeadTestDb, truncateLead } from '../test/lead-test-db';
import { COMPLAINT_SIGNAL, ComplaintService } from './complaint.service';
import { FraudIncident, Lead, Stream } from './entities';
import { FraudService } from './fraud.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const DAY = 24 * 3_600_000;

/** Xato sinfi va javobi (RpcHttpExceptionFilter gateway ga shu holat va kodni beradi). */
async function failure(
  promise: Promise<unknown>,
): Promise<{ status: number; code?: string; message: unknown }> {
  try {
    await promise;
  } catch (e) {
    const err = e as { getStatus(): number; getResponse(): unknown };
    const body = err.getResponse() as { errorCode?: string; message?: unknown };
    return { status: err.getStatus(), code: body?.errorCode, message: body };
  }
  throw new Error('xato kutilgan edi');
}

/**
 * BE-67 — mijoz shikoyatlari (PostgreSQL): lid/buyurtmadan yozish (sotuvchi, sahifa, mahsulot liddan), admin ro‘yxati
 * (niqoblangan raqam, filtrlar), «ko‘rilmoqda», izoh bilan yopish va choralar firibgarlik tarixida (TC1, TC2, TC4),
 * firibgarlik markaziga signal [taklif].
 */
describeWithPostgres('BE-67 mijoz shikoyatlari (PostgreSQL)', () => {
  let t: LeadTestDb;
  const db = (): DataSource => t.db;
  const f = adminStreamFixture(db);
  /** Katalog: mahsulot kreativlari (o‘chirilmaganlari). 404 — mahsulot yo‘q; `down` — katalog ishlamayapti. */
  const creatives = new Map<string, string[]>();
  let catalogDown = false;
  const catalogRmq = {
    send: jest.fn(({ cmd }: { cmd: string }, data: { productId: string }) => {
      if (cmd !== CREATIVE_RPC.LIST)
        return throwError(() => new Error(`kutilmagan: ${cmd}`));
      if (catalogDown) return throwError(() => new Error('ECONNREFUSED'));
      const list = creatives.get(String(data.productId));
      return list
        ? of(list.map((id) => ({ id, productId: data.productId })))
        : throwError(() => ({ status: 404, message: 'Mahsulot topilmadi' }));
    }),
  };
  const fraud = () => new FraudService(db());
  const service = () =>
    new ComplaintService(
      db(),
      fraud(),
      catalogRmq as never,
      f.catalog as never,
      f.names as never,
    );
  let seq = 0;
  const addLead = (extra: Partial<Lead> = {}) =>
    db()
      .getRepository(Lead)
      .save(
        db()
          .getRepository(Lead)
          .create({
            source: LeadSource.LANDING,
            affiliateId: '42',
            productId: '501',
            name: 'Aziza',
            phoneE164: `+99890${String(4_000_000 + ++seq)}`,
            regionSoato: '1726',
            districtSoato: '1726266',
            addressLine: 'Turkiston ko‘chasi, 27-uy',
            whereDeliver: CheckoutDeliveryDestination.CENTER,
            salePrice: '189000',
            status: LeadStatus.BOOKED,
            operatorId: '41',
            ...extra,
          }),
      );
  const fraudActions = () =>
    db().query(
      `SELECT action, rule, target_type AS "targetType", target_id AS "targetId", affiliate_id::text AS "affiliateId",
              incident_id::text AS "incidentId", actor_id::text AS "actorId", reason, evidence
         FROM lead.fraud_action ORDER BY id`,
    ) as Promise<
      Array<{
        action: string;
        rule: string | null;
        targetType: string;
        targetId: string;
        affiliateId: string | null;
        incidentId: string | null;
        actorId: string | null;
        reason: string;
        evidence: Record<string, unknown>;
      }>
    >;
  const incidents = () =>
    db()
      .getRepository(FraudIncident)
      .find({ order: { id: 'ASC' } });
  const write = (leadId: string, extra: Record<string, unknown> = {}) =>
    service().create({
      actorId: '41',
      source: ComplaintSource.OPERATOR_CALL,
      leadId,
      text: 'Reklamada «3 ta oling — 1 tasi bepul» deyilgan, sahifada yo‘q',
      ...extra,
    });

  let stream: Stream;
  let lead: Lead;

  beforeAll(async () => {
    t = await openLeadTestDb(testDatabaseUrl!);
  }, 300_000); // lead sxemasi qulfini boshqa spec’lar ushlab turishi mumkin

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await truncateLead(db()); // lead.complaint — lead.lead ga FK, CASCADE bilan tozalanadi
    f.reset();
    creatives.clear();
    creatives.set('501', ['31', '32']);
    creatives.set('502', ['77']);
    catalogDown = false;
    catalogRmq.send.mockClear();
    stream = await f.mkStream('k7Qm2x', '42', '501');
    lead = await addLead({ streamId: stream.id });
  });

  describe('yozish (TC1)', () => {
    it('TC1: operator lid kartasidan yozdi → admin ro‘yxatida sotuvchi sahifasi bilan, raqam niqoblangan', async () => {
      const created = await write(lead.id, { creativeId: '31' });
      expect(created).toMatchObject({
        status: ComplaintStatus.NEW,
        source: ComplaintSource.OPERATOR_CALL,
        leadId: lead.id,
        orderId: null,
        affiliateId: '42',
        affiliateName: 'Bobur Yusupov',
        stream: { id: stream.id, code: 'k7Qm2x' },
        productId: '501',
        productName: 'Simsiz quloqchinlar',
        creativeId: '31',
        createdBy: '41',
        customerName: 'Aziza',
        customerPhone: `****${lead.phoneE164.slice(-4)}`,
        measures: [],
        fraudIncidentId: null,
        closedAt: null,
      });

      const page = await service().list({});
      expect(page).toMatchObject({ total: 1, page: 1, limit: 20 });
      expect(page.items[0]).toMatchObject({
        id: created.id,
        affiliateId: '42',
        stream: { id: stream.id, code: 'k7Qm2x' },
        customerPhone: `****${lead.phoneE164.slice(-4)}`,
      });
      // Qabul mezoni: admin ro‘yxatida mijoz raqami niqoblangan — to‘liq raqam javobda hech qayerda yo‘q
      expect(JSON.stringify(page)).not.toContain(lead.phoneE164.slice(4));
    });

    it('buyurtma bo‘yicha: liddan yaratilgan buyurtma — lid, sotuvchi va sahifa topiladi', async () => {
      const ordered = await addLead({
        streamId: stream.id,
        status: LeadStatus.CONFIRMED,
        orderId: '8801',
      });
      const c = await service().create({
        actorId: '9',
        source: ComplaintSource.SUPERVISOR,
        orderId: '8801',
        text: 'Mahsulot reklamadagidan kichik keldi',
      });
      expect(c).toMatchObject({
        leadId: ordered.id,
        orderId: '8801',
        affiliateId: '42',
        stream: { code: 'k7Qm2x' },
        source: ComplaintSource.SUPERVISOR,
      });
      // lid orqali yozilsa ham buyurtma ID si liddan olinadi
      const byLead = await write(ordered.id);
      expect(byLead.orderId).toBe('8801');
    });

    it('rad etiladi: lid/buyurtma yo‘q, ikkalasi birga, matnsiz, sotuvchisiz lid, boshqa mahsulot kreativi', async () => {
      expect((await failure(write('999999'))).status).toBe(404);
      expect(
        (
          await failure(
            service().create({
              actorId: '41',
              source: ComplaintSource.OPERATOR_CALL,
              orderId: '424242',
              text: 'x',
            }),
          )
        ).status,
      ).toBe(404);
      expect((await failure(write(lead.id, { orderId: '8801' }))).status).toBe(
        400,
      );
      expect(
        (
          await failure(
            service().create({
              actorId: '41',
              source: ComplaintSource.OPERATOR_CALL,
              text: 'x',
            }),
          )
        ).status,
      ).toBe(400);
      expect((await failure(write(lead.id, { text: '   ' }))).status).toBe(400);
      expect((await failure(write(lead.id, { source: 'EMAIL' }))).status).toBe(
        400,
      );
      const site = await addLead({
        affiliateId: null,
        source: LeadSource.SITE,
      });
      expect(await failure(write(site.id))).toMatchObject({
        status: 409,
        code: ComplaintErrorCode.COMPLAINT_NO_AFFILIATE,
      });
      expect((await failure(write(lead.id, { creativeId: '77' }))).status).toBe(
        400,
      );
      catalogDown = true;
      expect((await failure(write(lead.id, { creativeId: '31' }))).status).toBe(
        503,
      );
      const deleted = await addLead({ streamId: stream.id, isDeleted: true });
      expect((await failure(write(deleted.id))).status).toBe(404);
      expect(await db().query(`SELECT 1 FROM lead.complaint`)).toEqual([]);
    });
  });

  describe('admin ro‘yxati va «ko‘rilmoqda»', () => {
    it('filtr: holat, sotuvchi, sana (Toshkent kuni); yangi birinchi', async () => {
      const other = await f.mkStream('zz9900', '43', '502');
      const otherLead = await addLead({
        streamId: other.id,
        affiliateId: '43',
        productId: '502',
      });
      const a = await write(lead.id);
      const b = await write(otherLead.id);
      const c = await write(lead.id);
      await db().query(
        `UPDATE lead.complaint SET created_at = '2026-12-10T05:00:00Z' WHERE id = $1`,
        [a.id],
      ); // Toshkent 10.12 10:00
      await db().query(
        `UPDATE lead.complaint SET created_at = '2026-12-12T20:30:00Z' WHERE id = $1`,
        [b.id],
      ); // Toshkent 13.12 01:30
      await service().review({ id: c.id, actorId: '7' });

      const ids = async (query: Record<string, unknown>) =>
        (await service().list(query)).items.map((i) => i.id);
      expect(await ids({})).toEqual([c.id, b.id, a.id]);
      expect(await ids({ affiliateId: '43' })).toEqual([b.id]);
      expect(await ids({ status: ComplaintStatus.IN_REVIEW })).toEqual([c.id]);
      expect(await ids({ status: ComplaintStatus.NEW })).toEqual([b.id, a.id]);
      expect(await ids({ from: '2026-12-13', to: '2026-12-13' })).toEqual([
        b.id,
      ]);
      expect(await ids({ from: '2026-12-10', to: '2026-12-12' })).toEqual([
        a.id,
      ]);
      const paged = await service().list({ limit: 2, page: 2 });
      expect(paged).toMatchObject({ total: 3, totalPages: 2 });
      expect(paged.items.map((i) => i.id)).toEqual([a.id]);
      for (const bad of [
        { status: 'OPEN' },
        { affiliateId: 'abc' },
        { from: '13.01.2027' },
        { from: '2027-01-14', to: '2027-01-13' },
        { limit: 101 },
      ])
        expect((await failure(service().list(bad))).status).toBe(400);
    });

    it('«ko‘rilmoqda»: faqat yangi shikoyat; ikkinchi marta va yopilgandan keyin — 409', async () => {
      const c = await write(lead.id);
      const taken = await service().review({ id: c.id, actorId: '7' });
      expect(taken).toMatchObject({
        status: ComplaintStatus.IN_REVIEW,
        reviewedBy: '7',
      });
      expect(taken.reviewedAt).toBeInstanceOf(Date);
      expect(
        await failure(service().review({ id: c.id, actorId: '9' })),
      ).toMatchObject({
        status: 409,
        code: ComplaintErrorCode.COMPLAINT_STATUS_CONFLICT,
      });
      expect(
        (await failure(service().review({ id: '999999', actorId: '7' })))
          .status,
      ).toBe(404);
      // ko‘rilayotgan shikoyat yopiladi
      const closed = await service().close({
        id: c.id,
        actorId: '7',
        comment: 'Mijozga tushuntirildi: aksiya boshqa mahsulotga edi',
      });
      expect(closed.status).toBe(ComplaintStatus.CLOSED);
      expect(
        (await failure(service().review({ id: c.id, actorId: '7' }))).status,
      ).toBe(409);
    });
  });

  describe('izoh bilan yopish va chora (TC2, TC4)', () => {
    it('TC2: «Kreativni o‘chirish» bilan yopildi → chora sotuvchining firibgarlik tarixida', async () => {
      const c = await write(lead.id, { creativeId: '31' });
      const closed = await service().close({
        id: c.id,
        actorId: '7',
        comment: 'Yozuv tinglandi: reklamadagi aksiya sahifada yo‘q',
        measures: [ComplaintMeasure.REMOVE_CREATIVE],
      });
      expect(closed).toMatchObject({
        status: ComplaintStatus.CLOSED,
        closedBy: '7',
        closedByName: 'Akmal Sobirov',
        closeComment: 'Yozuv tinglandi: reklamadagi aksiya sahifada yo‘q',
        measures: [ComplaintMeasure.REMOVE_CREATIVE],
      });
      expect(closed.closedAt).toBeInstanceOf(Date);
      expect(closed.fraudIncidentId).not.toBeNull();

      // firibgarlik markazi: MISLEADING_AD hodisasi shu admin nomidan yopilgan, dalil — shikoyat
      const [incident] = await incidents();
      expect(incident).toMatchObject({
        id: closed.fraudIncidentId,
        rule: FraudRule.MISLEADING_AD,
        status: FraudIncidentStatus.RESOLVED,
        subjectKey: `complaint:${c.id}`,
        affiliateId: '42',
        streamId: stream.id,
        leadId: lead.id,
        detectedBy: '7',
        closedBy: '7',
      });
      expect(incident.evidence).toMatchObject({
        complaintId: c.id,
        creativeId: '31',
        comment: 'Yozuv tinglandi: reklamadagi aksiya sahifada yo‘q',
      });
      expect(await fraudActions()).toEqual([
        expect.objectContaining({
          action: FraudActionType.REMOVE_CREATIVE,
          rule: FraudRule.MISLEADING_AD,
          targetType: 'CREATIVE',
          targetId: '31',
          affiliateId: '42',
          incidentId: closed.fraudIncidentId,
          actorId: '7',
          reason: `Mijoz shikoyati #${c.id}: Yozuv tinglandi: reklamadagi aksiya sahifada yo‘q`,
        }),
      ]);
      // sotuvchi kartasi va firibgarlik markazidagi «Choralar tarixi» shu yerdan o‘qiydi (BE-35, BE-55)
      const history = await fraud().actions({ affiliateId: '42' });
      expect(history.items.map((a) => a.action)).toEqual([
        FraudActionType.REMOVE_CREATIVE,
      ]);
      const detail = await fraud().get(closed.fraudIncidentId!);
      expect(detail.actions.map((a) => a.action)).toEqual([
        FraudActionType.REMOVE_CREATIVE,
      ]);
      // takror yopish — 409, tarix o‘zgarmaydi
      expect(
        await failure(
          service().close({
            id: c.id,
            actorId: '9',
            comment: 'yana',
            measures: [ComplaintMeasure.REMOVE_CREATIVE],
          }),
        ),
      ).toMatchObject({
        status: 409,
        code: ComplaintErrorCode.COMPLAINT_STATUS_CONFLICT,
      });
      expect(await fraudActions()).toHaveLength(1);
    });

    it('TC4: izohsiz yopish → 400, hech narsa o‘zgarmaydi (bazada ham CHECK)', async () => {
      const c = await write(lead.id, { creativeId: '31' });
      for (const comment of [undefined, '', '   ', 42])
        expect(
          (
            await failure(
              service().close({
                id: c.id,
                actorId: '7',
                comment,
                measures: [ComplaintMeasure.BLOCK_AFFILIATE],
              }),
            )
          ).status,
        ).toBe(400);
      expect((await service().get({ id: c.id })).status).toBe(
        ComplaintStatus.NEW,
      );
      expect(await fraudActions()).toEqual([]);
      expect(await incidents()).toEqual([]);
      expect((await f.row(stream.id)).status).toBe(
        AffiliateStreamStatus.ACTIVE,
      );
      await expect(
        db().query(
          `UPDATE lead.complaint SET status = 'CLOSED', closed_at = now(), closed_by = 7, close_comment = ' '
            WHERE id = $1`,
          [c.id],
        ),
      ).rejects.toThrow(/chk_lead_complaint_closed/);
    });

    it('kreativsiz shikoyatda «Kreativni o‘chirish» — 400; noma’lum chora — 400', async () => {
      const c = await write(lead.id);
      expect(
        await failure(
          service().close({
            id: c.id,
            actorId: '7',
            comment: 'Kreativ o‘chirilsin',
            measures: [ComplaintMeasure.REMOVE_CREATIVE],
          }),
        ),
      ).toMatchObject({
        status: 400,
        code: ComplaintErrorCode.COMPLAINT_MEASURE_NOT_APPLICABLE,
      });
      for (const measures of [
        ['WARN'],
        'MISLEADING_AD',
        ['MISLEADING_AD', 'MISLEADING_AD'],
      ])
        expect(
          (
            await failure(
              service().close({
                id: c.id,
                actorId: '7',
                comment: 'izoh',
                measures,
              }),
            )
          ).status,
        ).toBe(400);
      expect((await service().get({ id: c.id })).status).toBe(
        ComplaintStatus.NEW,
      );
      expect(await incidents()).toEqual([]);
    });

    it('chorasiz yopish: firibgarlik markaziga hech narsa yozilmaydi', async () => {
      const c = await write(lead.id);
      const closed = await service().close({
        id: c.id,
        actorId: '7',
        comment: 'Asossiz: mijoz boshqa sahifani nazarda tutgan',
        measures: [],
      });
      expect(closed).toMatchObject({
        status: ComplaintStatus.CLOSED,
        measures: [],
        fraudIncidentId: null,
      });
      expect(await incidents()).toEqual([]);
      expect(await fraudActions()).toEqual([]);
    });

    it('MISLEADING_AD: hodisa firibgarlik markazida ochiq qoladi — keyingi qaror o‘sha yerda', async () => {
      const c = await write(lead.id);
      const closed = await service().close({
        id: c.id,
        actorId: '7',
        comment: 'Aldovli va’da tasdiqlandi',
        measures: [ComplaintMeasure.MISLEADING_AD],
      });
      const [incident] = await incidents();
      expect(incident).toMatchObject({
        id: closed.fraudIncidentId,
        rule: FraudRule.MISLEADING_AD,
        status: FraudIncidentStatus.OPEN,
        proposedAction: FraudActionType.WARN,
        affiliateId: '42',
        streamId: stream.id,
      });
      expect(await fraudActions()).toEqual([]);
      // firibgarlik markazi odatdagidek qaror qiladi (ogohlantirish)
      await fraud().decide('9', incident.id, {
        action: FraudActionType.WARN,
        reason: 'Birinchi ogohlantirish',
      });
      expect((await fraudActions()).map((a) => a.action)).toEqual([
        FraudActionType.WARN,
      ]);
    });

    it('BLOCK_AFFILIATE: admin qaroridagi bilan bir yo‘l — sahifalar to‘xtaydi, tarixda, sotuvchiga xabar', async () => {
      const second = await f.mkStream('k7Qm2y', '42', '502');
      const other = await f.mkStream('zz9900', '43', '501');
      const c = await write(lead.id, { creativeId: '32' });
      const closed = await service().close({
        id: c.id,
        actorId: '7',
        comment: 'Uchinchi aldovli reklama — bloklash',
        measures: [
          ComplaintMeasure.REMOVE_CREATIVE,
          ComplaintMeasure.MISLEADING_AD,
          ComplaintMeasure.BLOCK_AFFILIATE,
        ],
      });
      expect(closed.measures).toEqual([
        ComplaintMeasure.REMOVE_CREATIVE,
        ComplaintMeasure.MISLEADING_AD,
        ComplaintMeasure.BLOCK_AFFILIATE,
      ]);
      for (const s of [stream, second])
        expect((await f.row(s.id)).status).toBe(AffiliateStreamStatus.STOPPED);
      expect((await f.row(other.id)).status).toBe(AffiliateStreamStatus.ACTIVE);
      const actions = await fraudActions();
      expect(actions.map((a) => [a.action, a.targetType, a.targetId])).toEqual([
        [FraudActionType.REMOVE_CREATIVE, 'CREATIVE', '32'],
        [FraudActionType.BLOCK_AFFILIATE, 'AFFILIATE', '42'],
      ]);
      expect(actions[1]).toMatchObject({
        incidentId: closed.fraudIncidentId,
        rule: FraudRule.MISLEADING_AD,
        actorId: '7',
        evidence: { streamsStopped: 2, cancelledLeadIds: [] },
      });
      const [incident] = await incidents();
      expect(incident.status).toBe(FraudIncidentStatus.RESOLVED); // blok — oxirgi qadam
      const events = await db()
        .getRepository(OutboxEvent)
        .find({ where: { eventType: LEAD_EVENTS.FRAUD_MEASURE } });
      expect(events.map((e) => e.payload)).toEqual([
        expect.objectContaining({
          action: FraudActionType.BLOCK_AFFILIATE,
          affiliateId: '42',
          incidentId: closed.fraudIncidentId,
          eventId: expect.any(String),
        }),
      ]);
    });
  });

  describe('firibgarlik markaziga signal [taklif]', () => {
    it(`sotuvchi bo‘yicha ${COMPLAINT_SIGNAL.windowDays} kunda ${COMPLAINT_SIGNAL.minComplaints} ta shikoyat — bitta ochiq hodisa, keyingisi dalilni yangilaydi`, async () => {
      const other = await f.mkStream('zz9900', '43', '502');
      const otherLead = await addLead({
        streamId: other.id,
        affiliateId: '43',
        productId: '502',
      });
      const old = await write(lead.id);
      await db().query(
        `UPDATE lead.complaint SET created_at = $2 WHERE id = $1`,
        [old.id, new Date(Date.now() - 31 * DAY)],
      ); // davrdan tashqarida
      await write(lead.id);
      await write(otherLead.id);
      await write(otherLead.id);
      const second = await write(lead.id);
      expect(await incidents()).toEqual([]); // 42 da davrda 2 ta (+ eski), 43 da 2 ta
      const third = await write(lead.id);
      const [signal] = await incidents();
      expect(signal).toMatchObject({
        rule: FraudRule.MISLEADING_AD,
        status: FraudIncidentStatus.OPEN,
        subjectKey: 'complaints:affiliate:42',
        affiliateId: '42',
        proposedAction: FraudActionType.WARN,
      });
      expect(signal.evidence).toMatchObject({ complaints: 3 });
      expect(signal.evidence.complaintIds).toEqual(
        expect.arrayContaining([second.id, third.id]),
      );
      expect(signal.evidence.complaintIds).not.toContain(old.id);
      await write(lead.id);
      const after = await incidents();
      expect(after).toHaveLength(1);
      expect(after[0].evidence).toMatchObject({ complaints: 4 });
    });
  });
});
