import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AffiliatePostbackEvent,
  CheckoutDeliveryDestination,
  LEAD_EVENTS,
  LeadOrderStatus,
  LeadRuleSettingKey as K,
  LeadSource,
  LeadStatus,
  OperatorWorkState,
  OutboxEvent,
  SiteConfirmMode,
} from '@app/common';
import {
  offerSnapshot,
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { orderEvent } from '../../finance-service/src/ledger/order-events.samples';
import { Lead, LeadHistory, LeadItem, Stream } from './entities';
import { LeadAddressService } from './lead-address.service';
import { LeadIntakeService } from './lead-intake.service';
import { LeadOrderService } from './lead-order.service';
import { LeadQueueService } from './lead-queue.service';
import { LeadRuleSettingsService } from './lead-rule-settings.service';
import { afterOrderNote, repeatLeadNote } from './lead-rules';
import { SiteOrderService } from './site-order.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const CONFIRM_URL = 'https://elchimarket.uz/buyurtma/tasdiq';
/** Buyurtma yo‘li (TZ T5): tasdiqlangandan «Yo‘lda» gacha. */
const TO_TRANSIT = [
  LeadOrderStatus.CONFIRMED,
  LeadOrderStatus.PICKING,
  LeadOrderStatus.PACKED,
  LeadOrderStatus.HANDED_TO_ELCHI,
  LeadOrderStatus.IN_TRANSIT,
];

/**
 * BE-50 (TZ 5-bo‘lim 9-qoida; EQ-04 [taklif]) — haqiqiy PostgreSQL (hamma lead migratsiyasi), buyurtma holati
 * checkout hodisasidan (`order.status.changed` → `LeadOrderService`, BE-28): posilkasi yetkazilgan, rad etilgan yoki
 * buyurtmasi bekor qilingan mijozning 30 kun ichidagi yangi arizasi yangi lid ochadi (arizani keltirgan sotuvchiga,
 * operator navbatiga), buyurtmasi ochiq (yo‘lda) — shu sotuvchining arizasi qo‘shiladi, boshqa sotuvchiniki — bog‘langan
 * yangi lid (BE-141, `lead-links.integration.spec.ts`). Ikkala yo‘l: `POST /leads` va sayt buyurtmasi.
 * TC1 (yetkazildi, 10 kundan keyin), TC2 (yo‘lda), TC3 (bekor), sozlama o‘chirilganda eski tartib.
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest lead-finished-order.integration --runInBand
 */
describeWithPostgres(
  'BE-50 buyurtmasi yakunlangan liddan keyingi ariza — yangi lid (PostgreSQL)',
  () => {
    let testDb: LeadTestDb;
    let db: DataSource;
    let settings: LeadRuleSettingsService;
    /** Birinchi sotuvchi sahifasi va keyingi arizani yuborgan boshqa sotuvchi sahifasi (bir mahsulot). */
    let streamA: Stream;
    let streamB: Stream;
    let seq = 0;
    /** «lid» postback hodisalari (`<lid>:<hodisa>`). */
    const postbacks: string[] = [];

    const geo = {
      ok: true,
      regionSoato: '1726',
      regionName: 'Toshkent shahri',
      districtSoato: '1726266',
      districtName: 'Yunusobod tumani',
      elchiRegionId: '1',
      elchiDistrictId: '10',
    };
    const config = (extra: Record<string, string> = {}) =>
      new ConfigService({
        LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
        ...extra,
      });
    const postback = {
      enqueue: async (_m: unknown, lead: Lead, event: string) => {
        postbacks.push(`${lead.id}:${event}`);
      },
    };
    const address = () =>
      new LeadAddressService(db, { send: jest.fn(() => of(geo)) } as never);
    const catalog = {
      get: jest.fn(async () => offerSnapshot('501')),
      list: jest.fn(async ({ productIds }: { productIds: string[] }) =>
        productIds.map((id) => offerSnapshot(id)),
      ),
      orderSnapshotMany: jest.fn(async () => ({
        items: [],
        delivery: { mode: 'PARTIAL', shown: 50_000, elchiTariff: 60_000 },
      })),
    };
    const intake = (cfg = config()) =>
      new LeadIntakeService(
        db,
        db.getRepository(Stream),
        catalog as never,
        address(),
        cfg,
        postback as never,
        undefined,
        undefined,
        settings,
      );
    const queue = () =>
      new LeadQueueService(
        db,
        address(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        settings,
      );
    /** Sotuvchi sahifasi formasi (`POST /leads`); har ariza o‘z IP sidan (IP qoidasi aralashmasin). */
    const submit = (phone: string, stream: Stream = streamA) =>
      intake().create({
        lead: {
          code: stream.code,
          name: 'Gulchehra',
          phone,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          consentVersion: '2026-11-16',
        } as never,
        ip: `198.51.100.${(++seq % 250) + 1}`,
        userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile',
      });
    /** Saytdan buyurtma (`POST /storefront/orders`). */
    const siteOrder = (
      phone: string,
      productIds: string[] = ['501'],
      confirmMode = SiteConfirmMode.CALL,
    ) => {
      const cfg = config({ SITE_ORDER_CONFIRM_URL: CONFIRM_URL });
      return new SiteOrderService(
        db,
        catalog as never,
        address(),
        intake(cfg),
        cfg,
      ).create({
        order: {
          name: 'Aziza',
          phone,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          confirmMode,
          consentVersion: '2026-11-16',
        } as never,
        lines: productIds.map((productId) => ({ productId, quantity: 1 })),
        ip: `192.0.2.${(++seq % 250) + 1}`,
        userAgent: 'Mozilla/5.0',
      });
    };
    /**
     * Lid tasdiqlandi (operator natijasi o‘rniga — BE-28 holati) va checkout buyurtma holatlarini yubordi
     * (`order.status.changed`, ketma-ket); oxirgisi lidda qoladi.
     */
    const confirmWithOrder = async (
      leadId: string,
      statuses: LeadOrderStatus[],
      orderId = String(9000 + ++seq),
    ) => {
      await db.query(
        `UPDATE lead.lead SET status = 'CONFIRMED', confirmed_at = now(), confirmed_by = 41,
                operator_id = NULL, booked_until = NULL, next_attempt_at = NULL
          WHERE id = $1`,
        [leadId],
      );
      const orders = new LeadOrderService(db);
      let previousStatus: LeadOrderStatus | null = null;
      for (const [i, status] of statuses.entries()) {
        await orders.onOrderStatusChanged(
          orderEvent({
            eventId: `evt-${orderId}-${i}`,
            orderId,
            leadId,
            status,
            previousStatus,
            occurredAt: new Date(
              Date.now() - (statuses.length - i) * 60_000,
            ).toISOString(),
          }),
        );
        previousStatus = status;
      }
      return orderId;
    };
    /** Hamma ariza va tarixni `days` kun orqaga surish (9-qoida oynasi — oxirgi arizadan 30 kun). */
    const ageAll = async (days: number) => {
      await db.query(
        `UPDATE lead.lead SET created_at = created_at - make_interval(days => $1)`,
        [days],
      );
      await db.query(
        `UPDATE lead.lead_history SET created_at = created_at - make_interval(days => $1)`,
        [days],
      );
    };
    const reload = (id: string) =>
      db.getRepository(Lead).findOneByOrFail({ id });
    const historyOf = (leadId: string) =>
      db
        .getRepository(LeadHistory)
        .find({ where: { leadId }, order: { id: 'ASC' } });
    const linkRows = () =>
      db.getRepository(LeadHistory).find({
        where: [{ field: 'previous_lead' }, { field: 'repeat_lead' }],
        order: { id: 'ASC' },
      });
    const reasked = () =>
      db.getRepository(OutboxEvent).count({
        where: { eventType: LEAD_EVENTS.ORDER_REASKED },
      });
    const online = (op: string) =>
      queue().setState(op, OperatorWorkState.ONLINE);
    const setRule = (value: number) =>
      settings.set({
        key: K.FINISHED_ORDER_NEW_LEAD,
        value,
        actorId: '1',
        comment: 'Sinov: 9-qoida yakunlangan buyurtma tarmog‘i',
      });

    beforeAll(async () => {
      testDb = await openLeadTestDb(testDatabaseUrl!);
      db = testDb.db;
    });
    afterAll(async () => {
      await testDb?.close();
    });
    beforeEach(async () => {
      await truncateLead(db);
      // boshlang‘ich (migratsiya) qatorlari qoladi; testlar kiritganlari o‘chadi
      await db.query(
        `DELETE FROM lead.lead_rule_setting WHERE changed_by IS NOT NULL`,
      );
      postbacks.length = 0;
      settings = new LeadRuleSettingsService(db);
      streamA = await db.getRepository(Stream).save({
        code: 'k7Qm2x',
        affiliateId: '42',
        productId: '501',
        salePrice: '189000',
      });
      streamB = await db.getRepository(Stream).save({
        code: 'p3Rt8z',
        affiliateId: '43',
        productId: '501',
        salePrice: '199000',
      });
    });

    it('sozlama: `finished_order_new_lead` — 9-qoida, FLAG, sukut 1 (qatori yo‘q — kod sukuti); 2 — 400', async () => {
      const state = (await settings.list()).find(
        (s) => s.key === K.FINISHED_ORDER_NEW_LEAD,
      );
      expect(state).toMatchObject({
        rule: 9,
        unit: 'FLAG',
        min: 0,
        max: 1,
        defaultValue: 1,
        value: 1,
        current: null,
      });
      expect((await settings.rulesAt()).finishedOrderNewLead).toBe(true);
      await expect(setRule(2)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('TC1 (POST /leads): buyurtma «Yetkazildi», 10 kundan keyin boshqa sotuvchidan ariza → yangi lid yangi sotuvchiga, operator navbatida; ikkala lid tarixida havola', async () => {
      const phone = '+998901110001';
      const first = await submit(phone);
      const orderId = await confirmWithOrder(first.leadId, [
        ...TO_TRANSIT,
        LeadOrderStatus.DELIVERED,
      ]);
      await ageAll(10);
      postbacks.length = 0;

      const again = await submit(phone, streamB);
      expect(again).toEqual({ leadId: expect.any(String), duplicate: false });
      expect(again.leadId).not.toBe(first.leadId);
      const lead = await reload(again.leadId);
      expect(lead).toMatchObject({
        status: LeadStatus.NEW,
        source: LeadSource.LANDING,
        streamId: streamB.id,
        affiliateId: '43',
        mergedIntoId: null,
        reviewReason: null,
      });
      expect(lead.nextAttemptAt!.getTime()).toBeLessThanOrEqual(Date.now());
      // avvalgi lid va buyurtmasi o‘zgarmadi
      expect(await reload(first.leadId)).toMatchObject({
        status: LeadStatus.CONFIRMED,
        orderId,
        orderStatus: LeadOrderStatus.DELIVERED,
      });
      const link = {
        leadId: first.leadId,
        orderId,
        orderStatus: LeadOrderStatus.DELIVERED,
      };
      expect(
        (await historyOf(lead.id)).map((h) => [
          h.fromStatus,
          h.toStatus,
          h.field,
          h.newValue,
          h.note,
        ]),
      ).toEqual([
        [null, LeadStatus.NEW, null, null, 'Sotuvchi sahifasidan ariza'],
        [
          LeadStatus.NEW,
          LeadStatus.NEW,
          'previous_lead',
          link,
          'Avvalgi lid #1 buyurtmasi yakunlangan (Yetkazildi) — yangi ariza yangi lid (9-qoida)',
        ],
      ]);
      const [repeat] = (await historyOf(first.leadId)).filter(
        (h) => h.field === 'repeat_lead',
      );
      expect(repeat).toMatchObject({
        fromStatus: LeadStatus.CONFIRMED,
        toStatus: LeadStatus.CONFIRMED,
        newValue: { leadId: lead.id, streamId: streamB.id },
        note: repeatLeadNote(link, lead.id),
      });
      // SOT-5: yangi sotuvchiga «lid» hodisasi; BE-96 signali yo‘q (buyurtma ochiq emas)
      expect(postbacks).toEqual([`${lead.id}:${AffiliatePostbackEvent.LEAD}`]);
      expect(await reasked()).toBe(0);

      // operator navbatida: «Keyingi lid» shu lidni beradi
      await online('41');
      expect(await queue().takeNext('41')).toBe(lead.id);

      // shu sotuvchining keyingi arizasi faol yangi lidga qo‘shiladi — ikkita faol lid yo‘q (LID-4)
      const third = await submit(phone, streamB);
      expect(third.duplicate).toBe(true);
      expect(await reload(third.leadId)).toMatchObject({
        status: LeadStatus.MERGED,
        mergedIntoId: lead.id,
      });
    });

    it('TC2 (POST /leads): buyurtma «Yo‘lda» → avvalgi lidga qo‘shiladi (navbat bo‘sh), nazoratchiga «Mijoz qayta so‘ragan»', async () => {
      const phone = '+998901110002';
      const first = await submit(phone);
      await confirmWithOrder(first.leadId, TO_TRANSIT);
      await ageAll(10);

      const again = await submit(phone);
      expect(again.duplicate).toBe(true);
      expect(await reload(again.leadId)).toMatchObject({
        status: LeadStatus.MERGED,
        mergedIntoId: first.leadId,
        affiliateId: '42',
      });
      expect(await reload(first.leadId)).toMatchObject({
        status: LeadStatus.CONFIRMED,
        orderStatus: LeadOrderStatus.IN_TRANSIT,
      });
      expect(
        (await historyOf(first.leadId)).filter((h) => h.field === 'duplicate'),
      ).toHaveLength(1);
      expect(await linkRows()).toEqual([]);
      expect(await reasked()).toBe(1);
      await online('41');
      await expect(queue().takeNext('41')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('ochiq: tasdiqlangan, buyurtma holati hali kelmagan (yoki «Tasdiqlandi», «Elchi’ga topshirildi») → qo‘shiladi', async () => {
      const cases: Array<[string, LeadOrderStatus[]]> = [
        ['+998901110011', []],
        ['+998901110012', [LeadOrderStatus.CONFIRMED]],
        ['+998901110013', TO_TRANSIT.slice(0, 4)],
      ];
      for (const [phone, statuses] of cases) {
        const first = await submit(phone);
        await confirmWithOrder(first.leadId, statuses);
        const again = await submit(phone);
        expect([phone, again.duplicate]).toEqual([phone, true]);
        expect((await reload(again.leadId)).mergedIntoId).toBe(first.leadId);
      }
      expect(await linkRows()).toEqual([]);
    });

    it('TC3 (POST /leads): bekor qilingan buyurtma → yangi lid; posilka rad etilib qaytgan va pul o‘tkazilgan buyurtma ham', async () => {
      const cases: Array<[string, LeadOrderStatus[], string]> = [
        [
          '+998901110003',
          [LeadOrderStatus.CONFIRMED, LeadOrderStatus.CANCELLED],
          'Bekor qilindi',
        ],
        [
          '+998901110004',
          [
            ...TO_TRANSIT,
            LeadOrderStatus.REFUSED,
            LeadOrderStatus.RETURNING,
            LeadOrderStatus.RETURNED_GRADED,
          ],
          'Qaytib keldi',
        ],
        [
          '+998901110005',
          [...TO_TRANSIT, LeadOrderStatus.DELIVERED, LeadOrderStatus.REMITTED],
          'Pul o‘tkazildi',
        ],
      ];
      for (const [phone, statuses, label] of cases) {
        const first = await submit(phone);
        const orderId = await confirmWithOrder(first.leadId, statuses);
        const again = await submit(phone, streamB);
        expect([phone, again.duplicate]).toEqual([phone, false]);
        const lead = await reload(again.leadId);
        expect(lead).toMatchObject({
          status: LeadStatus.NEW,
          affiliateId: '43',
          mergedIntoId: null,
        });
        const [row] = (await historyOf(lead.id)).filter(
          (h) => h.field === 'previous_lead',
        );
        expect(row.newValue).toEqual({
          leadId: first.leadId,
          orderId,
          orderStatus: statuses[statuses.length - 1],
        });
        expect(row.note).toContain(`(${label})`);
      }
      expect(await reasked()).toBe(0);
    });

    it('sozlama o‘chirilsa (0) — shu sotuvchining arizasi yetkazilgan buyurtmali lidga qo‘shiladi; qayta yoqilsa — yangi lid', async () => {
      const phone = '+998901110006';
      const first = await submit(phone);
      await confirmWithOrder(first.leadId, [
        ...TO_TRANSIT,
        LeadOrderStatus.DELIVERED,
      ]);
      await expect(setRule(0)).resolves.toMatchObject({
        key: K.FINISHED_ORDER_NEW_LEAD,
        before: 1,
        after: 0,
      });
      const merged = await submit(phone);
      expect(merged.duplicate).toBe(true);
      expect((await reload(merged.leadId)).mergedIntoId).toBe(first.leadId);
      expect(await linkRows()).toEqual([]);

      await setRule(1);
      const fresh = await submit(phone);
      expect(fresh.duplicate).toBe(false);
      expect((await reload(fresh.leadId)).status).toBe(LeadStatus.NEW);
    });

    it('30 kundan eski yakunlangan lid — oddiy yangi lid, havolasiz (9-qoida oynasidan tashqari)', async () => {
      const phone = '+998901110007';
      const first = await submit(phone);
      await confirmWithOrder(first.leadId, [
        ...TO_TRANSIT,
        LeadOrderStatus.DELIVERED,
      ]);
      await ageAll(31);
      const again = await submit(phone, streamB);
      expect(again.duplicate).toBe(false);
      expect(await linkRows()).toEqual([]);
    });

    describe('sayt buyurtmasi (POST /storefront/orders)', () => {
      it('TC1: sahifa lidi buyurtmasi «Yetkazildi» → saytdan buyurtma yangi SITE lid, qo‘ng‘iroqqa, havola bilan', async () => {
        const phone = '+998901110021';
        const first = await submit(phone);
        const orderId = await confirmWithOrder(first.leadId, [
          ...TO_TRANSIT,
          LeadOrderStatus.DELIVERED,
        ]);
        await ageAll(10);

        const order = await siteOrder(phone);
        expect(order.confirmMode).toBe(SiteConfirmMode.CALL);
        expect(order.leadId).not.toBe(first.leadId);
        const lead = await reload(order.leadId);
        expect(lead).toMatchObject({
          status: LeadStatus.NEW,
          source: LeadSource.SITE,
          affiliateId: null,
          mergedIntoId: null,
          reviewReason: null,
        });
        expect(lead.nextAttemptAt!.getTime()).toBeLessThanOrEqual(Date.now());
        const link = {
          leadId: first.leadId,
          orderId,
          orderStatus: LeadOrderStatus.DELIVERED,
        };
        const history = await historyOf(lead.id);
        expect(history[0].note).toBe(
          'Saytdan buyurtma: 1 xil tovar, tasdiqlash — qo‘ng‘iroq',
        );
        expect(history[1]).toMatchObject({
          field: 'previous_lead',
          newValue: link,
          note: afterOrderNote(link),
        });
        expect(
          (await historyOf(first.leadId)).find(
            (h) => h.field === 'repeat_lead',
          ),
        ).toMatchObject({
          newValue: { leadId: lead.id, streamId: null },
          note: repeatLeadNote(link, lead.id),
        });
        await online('41');
        expect(await queue().takeNext('41')).toBe(lead.id);
      });

      it('TC2: sayt buyurtmasi «Yo‘lda» → avvalgi lidga qo‘shiladi; TC3: sahifa lidi bekor qilingan → yangi lid', async () => {
        const transit = '+998901110022';
        const a = await siteOrder(transit);
        await confirmWithOrder(a.leadId, TO_TRANSIT);
        const merged = await siteOrder(transit);
        expect(await reload(merged.leadId)).toMatchObject({
          status: LeadStatus.MERGED,
          mergedIntoId: a.leadId,
        });
        expect(await reasked()).toBe(1);

        const cancelled = '+998901110023';
        const b = await submit(cancelled);
        await confirmWithOrder(b.leadId, [
          LeadOrderStatus.CONFIRMED,
          LeadOrderStatus.CANCELLED,
        ]);
        const fresh = await siteOrder(cancelled);
        expect(await reload(fresh.leadId)).toMatchObject({
          status: LeadStatus.NEW,
          mergedIntoId: null,
        });
        expect(
          (await linkRows()).map((h) => [h.leadId, h.field, h.newValue]),
        ).toEqual([
          [
            fresh.leadId,
            'previous_lead',
            {
              leadId: b.leadId,
              orderId: expect.any(String),
              orderStatus: LeadOrderStatus.CANCELLED,
            },
          ],
          [b.leadId, 'repeat_lead', { leadId: fresh.leadId, streamId: null }],
        ]);
      });

      it('ko‘p tovarli savat: bir tovar bo‘yicha yetkazilgan lid — yangi lid, havola; «boshqa lid bor» deb belgilanmaydi', async () => {
        const phone = '+998901110024';
        const first = await submit(phone);
        await confirmWithOrder(first.leadId, [
          ...TO_TRANSIT,
          LeadOrderStatus.DELIVERED,
        ]);
        const order = await siteOrder(phone, ['501', '502']);
        const lead = await reload(order.leadId);
        expect(lead).toMatchObject({
          status: LeadStatus.NEW,
          productId: '501',
        });
        const history = await historyOf(lead.id);
        expect(history[0].note).toBe(
          'Saytdan buyurtma: 2 xil tovar, tasdiqlash — qo‘ng‘iroq',
        );
        expect(history.filter((h) => h.field === 'previous_lead')).toEqual([
          expect.objectContaining({
            newValue: expect.objectContaining({ leadId: first.leadId }),
          }),
        ]);
        expect(
          await db.getRepository(LeadItem).count({
            where: { leadId: lead.id },
          }),
        ).toBe(2);
      });

      it('SMS tasdiq: yetkazilgan buyurtmadan keyingi yangi buyurtma oddiy yangi buyurtmadek SMS havola oladi [taklif]', async () => {
        const phone = '+998901110025';
        const first = await submit(phone);
        await confirmWithOrder(first.leadId, [
          ...TO_TRANSIT,
          LeadOrderStatus.DELIVERED,
        ]);
        const order = await siteOrder(phone, ['501'], SiteConfirmMode.SMS);
        expect(order.confirmMode).toBe(SiteConfirmMode.SMS);
        expect(await reload(order.leadId)).toMatchObject({
          status: LeadStatus.NEW,
          confirmMode: SiteConfirmMode.SMS,
        });
      });
    });
  },
);
