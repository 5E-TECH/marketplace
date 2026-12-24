import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom, of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AdminLeadTab,
  AllExceptionsFilter,
  CheckoutDeliveryDestination,
  LEAD_EVENTS,
  LeadErrorCode,
  LeadOrderStatus,
  LeadOutcome,
  LeadRejectReason,
  LeadReviewDecision,
  LeadReviewReason,
  LeadReviewResult,
  LeadSource,
  LeadStatus,
  LeadVariant,
  OperatorReleaseReason,
  OperatorWorkState,
  OutboxEvent,
  RpcHttpExceptionFilter,
  sendRpc,
  SiteConfirmMode,
  StreamDistributionMode,
} from '@app/common';
import {
  offerSnapshot,
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { BlacklistService } from './blacklist.service';
import {
  AffiliateApiKey,
  Lead,
  LeadAttempt,
  LeadHistory,
  LeadItem,
  OfferContent,
  PostbackDelivery,
  Stream,
} from './entities';
import { FraudService } from './fraud.service';
import { LeadAddressService } from './lead-address.service';
import { LeadAdminService } from './lead-admin.service';
import { LeadCardService } from './lead-card.service';
import { LeadIntakeService } from './lead-intake.service';
import { LeadQueueService } from './lead-queue.service';
import { LEAD_RULES } from './lead-rules';
import { LeadStatsService } from './lead-stats.service';
import { LeadSupervisorService } from './lead-supervisor.service';
import { OperatorReleaseService } from './operator-release.service';
import { PostbackService } from './postback.service';
import { SiteOrderService } from './site-order.service';
import { VariantReportService } from './variant-report.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const PHONE = '+998901234567';
const CONFIRM_URL = 'https://elchimarket.uz/buyurtma/tasdiq';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * BE-141 (TZ 5-bo‘lim 9, 10-qoidalar; ega qarori 2026-12-23) — haqiqiy PostgreSQL, hamma lead migratsiyasi: har
 * sotuvchining arizasi o‘z lidi, bog‘langan lidlar bitta operatorda, tasdiqda qolgani «Takror»; rad etgan mijozning yangi
 * arizasi darhol yangi lid. TC1–TC5, parallel holatlar va pul/statistika chegaralari.
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest lead-links.integration --runInBand
 */
describeWithPostgres(
  'BE-141 bog‘langan lidlar va «Takror» (PostgreSQL)',
  () => {
    let testDb: LeadTestDb;
    let db: DataSource;
    let a: Stream;
    let b: Stream;
    let c: Stream;
    let seq = 0;

    const geo = {
      ok: true,
      regionSoato: '1726',
      regionName: 'Toshkent shahri',
      districtSoato: '1726266',
      districtName: 'Yunusobod tumani',
      elchiRegionId: '1',
      elchiDistrictId: '10',
    };
    const catalog = {
      get: jest.fn(async (id: string) => offerSnapshot(id)),
      list: jest.fn(async ({ productIds }: { productIds: string[] }) =>
        productIds.map((id) => offerSnapshot(id)),
      ),
      orderSnapshotMany: jest.fn(async () => ({
        items: [],
        delivery: { mode: 'PARTIAL', shown: 50_000, elchiTariff: 60_000 },
      })),
    };
    const config = new ConfigService({ SITE_ORDER_CONFIRM_URL: CONFIRM_URL });
    const rmq = { send: () => of(geo) };
    const address = () => new LeadAddressService(db, rmq as never);
    const postback = () => new PostbackService(db, config);
    const intake = () =>
      new LeadIntakeService(
        db,
        db.getRepository(Stream),
        catalog as never,
        address(),
        config,
        postback(),
      );
    const queue = () => new LeadQueueService(db, address(), postback());
    const site = () =>
      new SiteOrderService(db, catalog as never, address(), intake(), config);
    const cards = () =>
      new LeadCardService(
        db.getRepository(Lead),
        db.getRepository(LeadAttempt),
        db.getRepository(LeadHistory),
        db.getRepository(OfferContent),
        catalog as never,
        {
          send: () => of({ deliveryFee: 30000, deliveryMode: 'PARTIAL' }),
        } as never,
        rmq as never,
      );
    const admin = () =>
      new LeadAdminService(
        db.getRepository(Lead),
        catalog as never,
        cards(),
        undefined,
        undefined,
        postback(),
      );
    const supervisor = () => new LeadSupervisorService(db, catalog as never);
    const stats = () =>
      new LeadStatsService(db, { send: () => of({ lines: [] }) } as never);

    const stream = (code: string, affiliateId: string, salePrice: string) =>
      db.getRepository(Stream).save({
        code,
        affiliateId,
        productId: '501',
        salePrice,
        postbackUrl: `https://tracker-${affiliateId}.example/pb?s={status}`,
      });
    /** Har ariza o‘z IP sidan (IP qoidasi aralashmasin). */
    const submit = async (
      page: Stream,
      extra: Record<string, unknown> = {},
      ip = `198.51.${100 + Math.floor(++seq / 250)}.${(seq % 250) + 1}`,
    ) => {
      const created = await intake().create({
        lead: {
          code: page.code,
          name: 'Nodira',
          phone: PHONE,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          consentVersion: '2026-11-16',
          ...extra,
        } as never,
        ip,
        userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile',
      });
      return { ...created, id: created.leadId };
    };
    const siteOrder = (
      productIds: string[] = ['501'],
      confirmMode = SiteConfirmMode.CALL,
    ) =>
      site().create({
        order: {
          name: 'Nodira',
          phone: PHONE,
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
    const reload = (id: string) =>
      db.getRepository(Lead).findOneByOrFail({ id });
    const states = async (...ids: string[]) =>
      (await Promise.all(ids.map(reload))).map((l) => l.status);
    const online = async (...operators: string[]) => {
      for (const op of operators)
        await queue().setState(op, OperatorWorkState.ONLINE);
    };
    const confirmAddress = (id: string) =>
      db.query(
        `UPDATE lead.lead SET address_confirmed_at = now(), address_confirmed_by = 41 WHERE id = $1`,
        [id],
      );
    const result = async (
      operator: string,
      id: string,
      dto: Record<string, unknown>,
    ) => {
      if (dto.outcome === LeadOutcome.CONFIRMED) await confirmAddress(id);
      return queue().submitResult(operator, id, dto as never);
    };
    const reject = (operator: string, id: string) =>
      result(operator, id, {
        outcome: LeadOutcome.REJECTED,
        rejectReason: LeadRejectReason.TOO_EXPENSIVE,
      });
    const confirmedEvents = async () =>
      (
        await db
          .getRepository(OutboxEvent)
          .find({ where: { eventType: LEAD_EVENTS.CONFIRMED } })
      ).map((e) => [
        e.aggregateId,
        (e.payload as { affiliateId: string }).affiliateId,
      ]);
    const postbacks = async () =>
      (
        await db.getRepository(PostbackDelivery).find({ order: { id: 'ASC' } })
      ).map((d) => `${d.leadId}:${d.event}`);
    const notes = async (leadId: string) =>
      (
        await db
          .getRepository(LeadHistory)
          .find({ where: { leadId }, order: { id: 'ASC' } })
      ).map((h) => h.note);
    /** A va B sahifasidan bir raqam, bir tovar; ikkalasi `41` operatorda. */
    const bothBooked = async () => {
      const first = await submit(a);
      const second = await submit(b);
      await online('41');
      expect(await queue().takeNext('41')).toBe(second.id);
      return { first: first.id, second: second.id };
    };

    beforeAll(async () => {
      testDb = await openLeadTestDb(testDatabaseUrl!);
      db = testDb.db;
    });
    afterAll(async () => {
      await testDb?.close();
    });
    beforeEach(async () => {
      await truncateLead(db);
      a = await stream('mn2TGd', '42', '262000');
      b = await stream('rtBcsZ', '43', '255000');
      c = await stream('p3v9tx', '44', '270000');
    });

    describe('qabul mezonlari', () => {
      it('TC1: A va B sahifasidan bir raqam, bir tovar → ikki lid, bog‘langan, bitta operatorda; kartada sahifa kodi va bog‘langan ariza', async () => {
        const first = await submit(a);
        const second = await submit(b);
        expect([first.duplicate, second.duplicate]).toEqual([false, false]);
        expect(await reload(first.id)).toMatchObject({
          status: LeadStatus.NEW,
          affiliateId: '42',
          linkGroupId: first.id,
        });
        expect(await reload(second.id)).toMatchObject({
          status: LeadStatus.NEW,
          affiliateId: '43',
          linkGroupId: first.id,
          mergedIntoId: null,
        });
        // ikkala sotuvchi ham «lid» hodisasini oladi
        expect(await postbacks()).toEqual([
          `${first.id}:lead`,
          `${second.id}:lead`,
        ]);

        await online('41', '42');
        expect(await queue().takeNext('41')).toBe(second.id);
        const [leadA, leadB] = [
          await reload(first.id),
          await reload(second.id),
        ];
        for (const lead of [leadA, leadB])
          expect(lead).toMatchObject({
            status: LeadStatus.BOOKED,
            operatorId: '41',
          });
        expect(leadA.bookedUntil).toEqual(leadB.bookedUntil);
        // ikkinchi operatorga shu mijoz berilmaydi; ikki lid — bitta bron
        await expect(queue().takeNext('42')).rejects.toBeInstanceOf(
          NotFoundException,
        );
        expect((await queue().getState('41')).activeBookings).toBe(1);
        expect((await cards().listMine('41')).map((l) => l.id).sort()).toEqual(
          [first.id, second.id].sort(),
        );

        const card = await cards().forOperator('41', second.id);
        expect(card.streamCode).toBe('rtBcsZ');
        expect(card.linkedLeads).toEqual([
          {
            id: first.id,
            createdAt: leadA.createdAt,
            status: LeadStatus.BOOKED,
            streamCode: 'mn2TGd',
            productName: 'Simsiz quloqchinlar',
            quantity: 1,
            salePrice: 262000,
          },
        ]);
        expect(await notes(first.id)).toEqual([
          'Sotuvchi sahifasidan ariza',
          `Mijoz boshqa sahifadan ham ariza qoldirdi (lid #${second.id}) — bog‘landi (9-qoida)`,
          `Bog‘langan ariza ${second.id} bilan birga berildi (bron 10 daqiqa)`,
        ]);
      });

      it('TC2: operator B ni tasdiqlaydi → A «Takror»; buyurtma, haq va postback faqat B ga; A ga kech natija — 409 LINKED_LEAD_CONFIRMED', async () => {
        const { first, second } = await bothBooked();
        await expect(
          result('41', second, { outcome: LeadOutcome.CONFIRMED }),
        ).resolves.toEqual({
          leadId: second,
          status: LeadStatus.CONFIRMED,
          nextAttemptAt: null,
          closedAsDuplicate: [first],
        });
        expect(await reload(first)).toMatchObject({
          status: LeadStatus.MERGED,
          mergedIntoId: second,
          closedAsRepeat: true,
          bookedUntil: null,
          nextAttemptAt: null,
          confirmedAt: null,
        });
        expect((await notes(first)).pop()).toBe(
          `Takror: mijoz bog‘langan arizani (${second}) tasdiqladi — haq yozilmaydi`,
        );
        expect(await confirmedEvents()).toEqual([[second, '43']]);
        expect(await postbacks()).toEqual([
          `${first}:lead`,
          `${second}:lead`,
          `${second}:confirmed`,
        ]);

        const late = await result('41', first, {
          outcome: LeadOutcome.CONFIRMED,
        }).catch((e: ConflictException) => e);
        expect(late).toBeInstanceOf(ConflictException);
        expect((late as ConflictException).getResponse()).toEqual({
          message: `Mijoz bog‘langan arizasini tasdiqladi (${second}) — bu lid «Takror» bilan yopildi`,
          errorCode: LeadErrorCode.LINKED_LEAD_CONFIRMED,
          extra: { confirmedLeadId: second },
        });
        // RPC filtri → gateway filtri: brauzerga `confirmedLeadId` yuqori darajada yetadi (FE-108 §5)
        const rpc = await firstValueFrom(
          new RpcHttpExceptionFilter().catch(
            late as ConflictException,
            {} as never,
          ),
        ).catch((e: unknown) => e);
        const gateway = await sendRpc(
          { send: () => throwError(() => rpc) } as never,
          { cmd: 'lead.queue.result' },
          {},
        ).catch((e: unknown) => e);
        const json = jest.fn();
        new AllExceptionsFilter().catch(gateway, {
          switchToHttp: () => ({
            getResponse: () => ({ status: () => ({ json }) }),
            getRequest: () => ({ method: 'POST', url: '/' }),
          }),
        } as never);
        expect(json).toHaveBeenCalledWith({
          statusCode: 409,
          message: expect.stringContaining('«Takror» bilan yopildi'),
          errorCode: LeadErrorCode.LINKED_LEAD_CONFIRMED,
          confirmedLeadId: second,
        });
        // boshqa operatorga mijoz tanlovi aytilmaydi
        await expect(
          result('42', first, { outcome: LeadOutcome.CONFIRMED }),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(await confirmedEvents()).toHaveLength(1);
        expect((await cards().listMine('41')).map((l) => l.id)).toEqual([]);
      });

      it('TC2 (teskari): «Mijoz shuni tanladi» — B DUPLICATE → A, bron yangilanadi, A tasdiqlanadi; `closedAsDuplicate` bo‘sh', async () => {
        const { first, second } = await bothBooked();
        await db.query(
          `UPDATE lead.lead SET booked_until = now() + interval '1 minute' WHERE operator_id = 41`,
        );
        await expect(
          result('41', second, {
            outcome: LeadOutcome.DUPLICATE,
            duplicateOfLeadId: first,
          }),
        ).resolves.toMatchObject({
          status: LeadStatus.MERGED,
          closedAsDuplicate: [],
        });
        expect(await reload(second)).toMatchObject({
          mergedIntoId: first,
          closedAsRepeat: true,
        });
        const chosen = await reload(first);
        expect(chosen).toMatchObject({
          status: LeadStatus.BOOKED,
          operatorId: '41',
        });
        expect(chosen.bookedUntil!.getTime()).toBeGreaterThan(
          Date.now() + 9 * MINUTE,
        );
        const card = await cards().forOperator('41', first);
        expect(card.linkedLeads).toEqual([
          expect.objectContaining({ id: second, status: LeadStatus.MERGED }),
        ]);
        await expect(
          result('41', first, { outcome: LeadOutcome.CONFIRMED }),
        ).resolves.toMatchObject({ closedAsDuplicate: [] });
        expect(await confirmedEvents()).toEqual([[first, '42']]);
      });

      it('TC3: A sahifasidan ikki marta → bitta lid; bog‘langan bo‘lsa ham takror ariza o‘z sotuvchisi lidiga', async () => {
        const first = await submit(a);
        const again = await submit(a);
        expect(again.duplicate).toBe(true);
        expect(await reload(again.id)).toMatchObject({
          status: LeadStatus.MERGED,
          mergedIntoId: first.id,
          closedAsRepeat: false,
          linkGroupId: null,
        });
        const other = await submit(b);
        const otherAgain = await submit(b);
        expect(otherAgain.duplicate).toBe(true);
        expect((await reload(otherAgain.id)).mergedIntoId).toBe(other.id);
        expect(
          await db
            .getRepository(Lead)
            .count({ where: { status: LeadStatus.NEW } }),
        ).toBe(2);
      });

      it('TC4: «Rad etildi», bir soatdan keyin yangi ariza → darhol yangi lid; «Oldingi lidlar» da sana, tovar, natija va sabab', async () => {
        const first = await submit(a);
        await online('41');
        await queue().takeNext('41');
        await reject('41', first.id);
        await db.query(
          `UPDATE lead.lead SET created_at = created_at - interval '1 hour'`,
        );
        const again = await submit(a);
        expect(again.duplicate).toBe(false);
        expect(await queue().takeNext('41')).toBe(again.id);
        const card = await cards().forOperator('41', again.id);
        expect(card.linkedLeads).toEqual([]);
        expect(card.previousLeads).toEqual([
          {
            id: first.id,
            createdAt: (await reload(first.id)).createdAt,
            productName: 'Simsiz quloqchinlar',
            status: LeadStatus.REJECTED,
            orderId: null,
            orderStatus: null,
            rejectReason: LeadRejectReason.TOO_EXPENSIVE,
          },
        ]);
        expect(card.history.map((h) => h.note)).toContain(
          `Avvalgi lid #${first.id} rad etilgan («Qimmat») — yangi ariza yangi lid (10-qoida)`,
        );
        expect((await notes(first.id)).pop()).toBe(
          `Mijoz yana ariza qoldirdi — yangi lid #${again.id} ochildi (10-qoida)`,
        );
      });

      it('TC5: A tasdiqlangan (buyurtma yo‘lda), 5 kundan keyin B dan ariza → yangi lid, kartada A buyurtmasi; yangi buyurtma ham, «Takror» ham mumkin', async () => {
        const open = async () => {
          const first = await submit(a);
          await db.query(
            `UPDATE lead.lead SET status = 'CONFIRMED', confirmed_at = now(), confirmed_by = 41, order_id = 9001,
                  order_status = 'IN_TRANSIT', created_at = now() - interval '5 days' WHERE id = $1`,
            [first.id],
          );
          const second = await submit(b);
          expect(second.duplicate).toBe(false);
          await online('41');
          expect(await queue().takeNext('41')).toBe(second.id);
          const card = await cards().forOperator('41', second.id);
          expect(card.linkedLeads).toEqual([
            expect.objectContaining({
              id: first.id,
              status: LeadStatus.CONFIRMED,
              streamCode: 'mn2TGd',
            }),
          ]);
          expect(card.previousLeads).toEqual([
            expect.objectContaining({
              id: first.id,
              orderId: '9001',
              orderStatus: LeadOrderStatus.IN_TRANSIT,
            }),
          ]);
          return { first: first.id, second: second.id };
        };
        const repeat = await open();
        await result('41', repeat.second, {
          outcome: LeadOutcome.DUPLICATE,
          duplicateOfLeadId: repeat.first,
        });
        expect(await reload(repeat.second)).toMatchObject({
          status: LeadStatus.MERGED,
          mergedIntoId: repeat.first,
          closedAsRepeat: true,
        });
        expect((await reload(repeat.first)).status).toBe(LeadStatus.CONFIRMED);
        expect(await confirmedEvents()).toEqual([]);

        await truncateLead(db);
        a = await stream('mn2TGd', '42', '262000');
        b = await stream('rtBcsZ', '43', '255000');
        const order = await open();
        await expect(
          result('41', order.second, { outcome: LeadOutcome.CONFIRMED }),
        ).resolves.toMatchObject({ closedAsDuplicate: [] });
        expect(await states(order.first, order.second)).toEqual([
          LeadStatus.CONFIRMED,
          LeadStatus.CONFIRMED,
        ]);
        expect(await confirmedEvents()).toEqual([[order.second, '43']]);
      });
    });

    describe('guruh operatordan operatorga ajralmaydi', () => {
      it('B arizasi A operatorda ekan keladi → darhol shu bronga; boshqa operatorga berilmaydi', async () => {
        const first = await submit(a);
        await online('41', '42');
        await queue().takeNext('41');
        const second = await submit(b);
        const [leadA, leadB] = [
          await reload(first.id),
          await reload(second.id),
        ];
        expect(leadB).toMatchObject({
          status: LeadStatus.BOOKED,
          operatorId: '41',
          bookedUntil: leadA.bookedUntil,
        });
        await expect(queue().takeNext('42')).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });

      it('«javob bermadi» → ikkalasi bir vaqtga navbatga, urinish ikkalasida; keyin yana birga; 1-qoida zinapoyasi umumiy', async () => {
        const { first, second } = await bothBooked();
        await result('41', second, { outcome: LeadOutcome.NO_ANSWER });
        const [leadA, leadB] = [await reload(first), await reload(second)];
        for (const lead of [leadA, leadB])
          expect(lead).toMatchObject({
            status: LeadStatus.CALLBACK,
            operatorId: null,
            attempts: 1,
          });
        expect(leadA.nextAttemptAt).toEqual(leadB.nextAttemptAt);
        // bitta qo‘ng‘iroq — bitta urinish yozuvi (operator statistikasi)
        expect(await db.getRepository(LeadAttempt).count()).toBe(1);

        await db.query(`UPDATE lead.lead SET next_attempt_at = now()`);
        await online('42');
        const taken = await queue().takeNext('42');
        expect(await states(first, second)).toEqual([
          LeadStatus.BOOKED,
          LeadStatus.BOOKED,
        ]);
        // ikkinchi urinish boshqa kartada — baribir ikkinchi pog‘ona (1 soat), birinchi emas (15 daqiqa)
        const other = taken === first ? second : first;
        const accepted = await result('42', other, {
          outcome: LeadOutcome.BUSY,
        });
        const plan = new Date(accepted.nextAttemptAt!).getTime() - Date.now();
        expect(plan).toBeGreaterThan(50 * MINUTE);
        expect((await reload(taken)).nextAttemptAt!.toISOString()).toBe(
          accepted.nextAttemptAt,
        );
      });

      it('2-qoida har lidning o‘ziniki: eski lid muddati tugasa — «Aloqa bo‘lmadi», yangisi davom etadi', async () => {
        const { first, second } = await bothBooked();
        await db.query(
          `UPDATE lead.lead SET expires_at = now() - interval '1 minute' WHERE id = $1`,
          [first],
        );
        await result('41', second, { outcome: LeadOutcome.NO_ANSWER });
        expect(await states(first, second)).toEqual([
          LeadStatus.NO_CONTACT,
          LeadStatus.CALLBACK,
        ]);
      });

      it('«keyinroq» (vaqt bilan) → ikkalasi operatorda o‘sha vaqtga; eslatma bitta; vaqtida birga olinadi, chegaraga kirmaydi', async () => {
        const { first, second } = await bothBooked();
        const at = new Date(Date.now() + DAY);
        at.setUTCHours(9, 0, 0, 0); // 14:00 Toshkent — qo‘ng‘iroq oynasida
        await result('41', first, {
          outcome: LeadOutcome.CALL_LATER,
          callbackAt: at.toISOString(),
        });
        for (const id of [first, second])
          expect(await reload(id)).toMatchObject({
            status: LeadStatus.CALLBACK,
            operatorId: '41',
            nextAttemptAt: at,
          });
        // uchinchi sahifadan ariza ham o‘sha vaqtga qo‘shiladi
        const third = await submit(c);
        expect(await reload(third.id)).toMatchObject({
          status: LeadStatus.CALLBACK,
          operatorId: '41',
          nextAttemptAt: at,
        });
        const [me] = (await queue().summary()).operators;
        expect(me.scheduledCalls).toBe(1);
        await expect(
          queue().sweep(new Date(at.getTime() - 2 * MINUTE)),
        ).resolves.toMatchObject({ reminded: 1 });
        expect(
          await db.getRepository(OutboxEvent).count({
            where: { eventType: LEAD_EVENTS.CALLBACK_REMINDER },
          }),
        ).toBe(1);

        await db.query(`UPDATE lead.lead SET next_attempt_at = now()`);
        await queue().takeNext('41');
        for (const id of [first, second, third.id])
          expect(await reload(id)).toMatchObject({
            status: LeadStatus.BOOKED,
            bookedFromCallback: true,
          });
        expect((await queue().getState('41')).activeBookings).toBe(0);
      });

      it('bron muddati tugadi → ikkalasi navbatga; bittasida suhbat ketayotgan bo‘lsa — hech biri qaytmaydi', async () => {
        const { first, second } = await bothBooked();
        const later = new Date(Date.now() + 11 * MINUTE);
        await db.query(
          `INSERT INTO lead.call (ref, lead_id, operator_id, channel, platform_number, customer_phone_hash, status, requested_at)
         VALUES (gen_random_uuid(), $1, 41, 'OFFICE', '+998712000000', 'x', 'CONNECTED', now())`,
          [first],
        );
        await expect(queue().sweep(later)).resolves.toMatchObject({
          released: 0,
        });
        await db.query(
          `UPDATE lead.call SET ended_at = now(), status = 'ENDED', end_reason = 'ANSWERED'`,
        );
        await expect(queue().sweep(later)).resolves.toMatchObject({
          released: 2,
        });
        for (const id of [first, second])
          expect(await reload(id)).toMatchObject({
            status: LeadStatus.NEW,
            operatorId: null,
          });
      });

      it('o‘tkazish (transfer) va admin «bronni bo‘shatish» — birga; hisobi yopilgan operatorning guruhi birga navbatga', async () => {
        const { first, second } = await bothBooked();
        await online('42');
        await supervisor().transfer('1', first, {
          operatorId: '42',
          reason: 'Sinov',
        });
        for (const id of [first, second])
          expect(await reload(id)).toMatchObject({
            status: LeadStatus.BOOKED,
            operatorId: '42',
          });
        expect((await queue().getState('42')).activeBookings).toBe(1);

        await admin().release('1', second, 'Sinov');
        expect(await states(first, second)).toEqual([
          LeadStatus.NEW,
          LeadStatus.NEW,
        ]);

        await queue().takeNext('42');
        await expect(
          new OperatorReleaseService(db).release(
            '42',
            '1',
            OperatorReleaseReason.ACCOUNT_BLOCKED,
          ),
        ).resolves.toEqual({ released: 2 });
        expect(await states(first, second)).toEqual([
          LeadStatus.NEW,
          LeadStatus.NEW,
        ]);
      });

      it('6-qoida: guruh — bitta bron; chegara to‘lgan operatorga guruh ham berilmaydi', async () => {
        const max = 5;
        await online('41');
        for (let i = 0; i < max; i++) {
          const phone = `+99890111000${i}`;
          await submit(a, { phone });
          await submit(b, { phone });
        }
        await submit(a);
        await submit(b);
        for (let i = 0; i < max; i++) await queue().takeNext('41');
        expect((await queue().getState('41')).activeBookings).toBe(max);
        expect(await cards().listMine('41')).toHaveLength(max * 2);
        await expect(queue().takeNext('41')).rejects.toMatchObject({
          response: { errorCode: LeadErrorCode.BOOKING_LIMIT_REACHED },
        });
      });

      it('BE-82: SELECTED sahifa — tanlangan operator bilan guruh birga; OWN — sotuvchining o‘z operatoriga boshqa sotuvchi lidli guruh berilmaydi', async () => {
        const streams = db.getRepository(Stream);
        await streams.update(
          { id: a.id },
          { distributionMode: StreamDistributionMode.SELECTED },
        );
        await db.query(
          `INSERT INTO lead.stream_operator (stream_id, operator_id) VALUES ($1, 42)`,
          [a.id],
        );
        const first = await submit(a);
        const second = await submit(b);
        await online('41');
        // B (hammaga ochiq) orqali olindi — A ham birga, aks holda mijozga ikki operator qo‘ng‘iroq qilardi
        await queue().takeNext('41');
        expect(await states(first.id, second.id)).toEqual([
          LeadStatus.BOOKED,
          LeadStatus.BOOKED,
        ]);

        await db.query('DELETE FROM lead.lead_history');
        await db.query('DELETE FROM lead.postback_delivery');
        await db.query('DELETE FROM lead.lead');
        await db.query(
          `INSERT INTO lead.lead_distribution_setting (key, value) VALUES ('own_mode_enabled', 1)
         ON CONFLICT (key) DO UPDATE SET value = 1`,
        );
        try {
          await db.query(
            `INSERT INTO lead.seller_operator (operator_id, affiliate_id) VALUES (50, 42)`,
          );
          await streams.update(
            { id: a.id },
            { distributionMode: StreamDistributionMode.OWN },
          );
          await online('50');
          const own = await submit(a);
          await queue().takeNext('50');
          // A o‘z operatorida ekan B keladi — B unga qo‘shilmaydi va ko‘rinmaydi
          const foreign = await submit(b);
          expect(await reload(foreign.id)).toMatchObject({
            status: LeadStatus.NEW,
            operatorId: null,
          });
          await queue().sweep(new Date(Date.now() + 11 * MINUTE));
          expect((await reload(own.id)).status).toBe(LeadStatus.NEW);
          await expect(queue().takeNext('50')).rejects.toBeInstanceOf(
            NotFoundException,
          );
          // o‘z operatoriga o‘tkazilsa ham begona lid unga bormaydi, kartada ko‘rinmaydi, tasdiqda yopilmaydi
          await supervisor().transfer('1', own.id, { operatorId: '50' });
          expect((await reload(foreign.id)).operatorId).toBeNull();
          expect((await cards().forOperator('50', own.id)).linkedLeads).toEqual(
            [],
          );
          await admin().release('1', own.id, 'Sinov');
          expect(await queue().takeNext('41')).toBe(foreign.id);
          expect((await reload(own.id)).operatorId).toBe('41');
          // platforma operatori ikkalasini ko‘radi
          expect(
            (await cards().forOperator('41', foreign.id)).linkedLeads,
          ).toEqual([expect.objectContaining({ id: own.id })]);
          await supervisor().transfer('1', own.id, { operatorId: '50' });
          await expect(
            result('50', own.id, { outcome: LeadOutcome.CONFIRMED }),
          ).resolves.toMatchObject({ closedAsDuplicate: [] });
          expect((await reload(foreign.id)).status).toBe(LeadStatus.BOOKED);
        } finally {
          await db.query(
            `UPDATE lead.lead_distribution_setting SET value = 0 WHERE key = 'own_mode_enabled'`,
          );
        }
      });
    });

    describe('parallel (haqiqiy tranzaksiyalar)', () => {
      it('ikki sahifadan bir vaqtda 10 ta ariza → ikkita ochiq lid, bitta guruh', async () => {
        const pages = Array.from({ length: 10 }, (_, i) => (i % 2 ? a : b));
        const created = await Promise.all(pages.map((page) => submit(page)));
        expect(created.filter((x) => !x.duplicate)).toHaveLength(2);
        const open = await db
          .getRepository(Lead)
          .find({ where: { status: LeadStatus.NEW } });
        expect(open.map((l) => l.affiliateId).sort()).toEqual(['42', '43']);
        expect(new Set(open.map((l) => l.linkGroupId)).size).toBe(1);
        expect(open[0].linkGroupId).not.toBeNull();
      });

      it('bog‘langan ikki lidni ikki operator bir vaqtda ololmaydi — ikkalasi bittasida', async () => {
        await online('41', '42', '43', '44');
        for (let round = 0; round < 8; round++) {
          const phone = `+99890222000${round}`;
          const pair = [await submit(a, { phone }), await submit(b, { phone })];
          const taken = await Promise.allSettled(
            ['41', '42', '43', '44'].map((op) => queue().takeNext(op)),
          );
          expect(taken.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
          const [one, two] = await Promise.all(pair.map((p) => reload(p.id)));
          expect(one.operatorId).not.toBeNull();
          expect(two.operatorId).toBe(one.operatorId);
          await db.query(
            `UPDATE lead.lead SET status = 'NO_CONTACT', operator_id = NULL, booked_until = NULL`,
          );
        }
      });

      it('ikkalasini bir vaqtda tasdiqlash → bitta buyurtma, ikkinchisi 409', async () => {
        for (let round = 0; round < 8; round++) {
          await truncateLead(db);
          a = await stream('mn2TGd', '42', '262000');
          b = await stream('rtBcsZ', '43', '255000');
          const { first, second } = await bothBooked();
          const done = await Promise.allSettled([
            result('41', first, { outcome: LeadOutcome.CONFIRMED }),
            result('41', second, { outcome: LeadOutcome.CONFIRMED }),
          ]);
          expect(done.filter((d) => d.status === 'fulfilled')).toHaveLength(1);
          const [failed] = done.filter((d) => d.status === 'rejected');
          expect(failed.reason).toMatchObject({
            response: { errorCode: LeadErrorCode.LINKED_LEAD_CONFIRMED },
          });
          expect(await confirmedEvents()).toHaveLength(1);
          expect((await states(first, second)).sort()).toEqual([
            LeadStatus.CONFIRMED,
            LeadStatus.MERGED,
          ]);
        }
      });

      it('ariza, «Keyingi lid», natija, o‘tkazish, bo‘shatish va supurish aralash — o‘zaro kutish yo‘q, guruh doim bitta operatorda', async () => {
        const phones = ['+998903330001', '+998903330002', '+998903330003'];
        const operators = ['41', '42', '43'];
        await online(...operators);
        // sodda, takrorlanadigan psevdo-tasodif (mulberry32)
        let seed = 141;
        const random = () => {
          seed = (seed + 0x6d2b79f5) | 0;
          let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const pick = <T>(list: T[]): T =>
          list[Math.floor(random() * list.length)];
        const booked = () =>
          db.getRepository(Lead).find({ where: { status: LeadStatus.BOOKED } });
        const actions: Array<() => Promise<unknown>> = [
          () => submit(pick([a, b, c]), { phone: pick(phones) }),
          () => submit(pick([a, b, c]), { phone: pick(phones) }),
          () => queue().takeNext(pick(operators)),
          () => queue().takeNext(pick(operators)),
          ...Array.from({ length: 4 }, () => async () => {
            const lead = pick(await booked());
            return result(
              lead.operatorId!,
              lead.id,
              pick<Record<string, unknown>>([
                { outcome: LeadOutcome.CONFIRMED },
                { outcome: LeadOutcome.NO_ANSWER },
                { outcome: LeadOutcome.THINKING },
                {
                  outcome: LeadOutcome.REJECTED,
                  rejectReason: LeadRejectReason.NOT_NEEDED,
                },
              ]),
            );
          }),
          async () =>
            supervisor().transfer('1', pick(await booked()).id, {
              operatorId: pick(operators),
            }),
          async () => admin().release('1', pick(await booked()).id, 'Sinov'),
          async () => {
            const op = pick(operators);
            await new OperatorReleaseService(db).release(op, '1');
            await online(op);
          },
          async () => {
            await db.query(
              `UPDATE lead.lead SET next_attempt_at = now() WHERE status = 'CALLBACK'`,
            );
            return queue().sweep(new Date(Date.now() + 11 * MINUTE));
          },
        ];
        const failures: string[] = [];
        for (let round = 0; round < 25; round++) {
          const settled = await Promise.allSettled(
            Array.from({ length: 8 }, () => pick(actions)()),
          );
          for (const s of settled)
            if (s.status === 'rejected') {
              const e = s.reason as { status?: number; message: string };
              // kutilgan javoblar: 404 / 409 yoki bronda lid yo‘q (tanlash uchun)
              if (
                !e.status &&
                !/reading 'operatorId'|reading 'id'/.test(e.message)
              )
                failures.push(e.message);
            }
          const split = await db.query(
            `SELECT link_group_id FROM lead.lead WHERE status = 'BOOKED' AND link_group_id IS NOT NULL
            GROUP BY 1 HAVING count(DISTINCT operator_id) > 1`,
          );
          expect(split).toEqual([]);
          // bitta raqam, tovar va sotuvchiga ikkita ochiq lid yo‘q (LID-4)
          const twice = await db.query(
            `SELECT phone_e164, affiliate_id FROM lead.lead WHERE status IN ('NEW','BOOKED','CALLBACK')
            GROUP BY 1, 2 HAVING count(*) > 1`,
          );
          expect(twice).toEqual([]);
        }
        expect(failures).toEqual([]);
        // har tasdiqlangan lidga bitta buyurtma hodisasi; «Takror» lidga — hech qachon
        const [{ bad }] = await db.query(
          `SELECT count(*)::int AS bad FROM lead.lead l WHERE l.closed_as_repeat AND EXISTS (
           SELECT 1 FROM lead.outbox_event e WHERE e.event_type = $1 AND e.aggregate_id = l.id::text)`,
          [LEAD_EVENTS.CONFIRMED],
        );
        expect(bad).toBe(0);
        // hech bir lid yo‘qolmagan yoki osilib qolmagan: hammasini bo‘shatib, bitta operator navbatni oxirigacha oladi
        for (const op of operators)
          await new OperatorReleaseService(db).release(op, '1');
        await db.query(
          `UPDATE lead.lead SET next_attempt_at = now(), operator_id = NULL WHERE status = 'CALLBACK'`,
        );
        await online('41');
        for (;;) {
          const id = await queue()
            .takeNext('41')
            .catch((e: NotFoundException) => {
              expect(e).toBeInstanceOf(NotFoundException);
              return null;
            });
          if (!id) break;
          await result('41', id, { outcome: LeadOutcome.CONFIRMED });
        }
        const [left] = await db.query(
          `SELECT count(*) FILTER (WHERE status IN ('NEW','BOOKED','CALLBACK'))::int AS open,
                  count(*) FILTER (WHERE status = 'CONFIRMED')::int AS confirmed,
                  count(*) FILTER (WHERE closed_as_repeat)::int AS repeats FROM lead.lead`,
        );
        expect(left.open).toBe(0);
        expect(left.confirmed).toBeGreaterThan(0);
        expect(left.repeats).toBeGreaterThan(0);
      }, 60_000);
    });

    describe('rad etish, spam va qora ro‘yxat', () => {
      it('mijoz ikkala arizani bitta suhbatda rad etdi → ikki lid rad, lekin qora ro‘yxatda bitta rad; keyingi alohida rad — ikkinchisi', async () => {
        const { first, second } = await bothBooked();
        await reject('41', first);
        // ikkinchisi operatorda qoladi — mijoz uni olishi mumkin
        expect((await reload(second)).status).toBe(LeadStatus.BOOKED);
        await reject('41', second);
        const again = await submit(b);
        await queue().takeNext('41');
        expect(
          (await cards().forOperator('41', again.id)).blacklistRejections,
        ).toBeNull();
        await expect(new BlacklistService(db).list()).resolves.toMatchObject({
          total: 0,
        });
        await reject('41', again.id);
        const page = await new BlacklistService(db).list();
        expect(page.items).toEqual([
          expect.objectContaining({
            rejections: 2,
            rejectedLeadIds: [first, second, again.id],
          }),
        ]);
      });

      it('biri rad etilgach qolganining broni yangilanadi — uzun suhbatdan keyin mijoz boshqa operatorga o‘tib ketmaydi', async () => {
        const { first, second } = await bothBooked();
        await db.query(
          `UPDATE lead.lead SET booked_until = now() + interval '5 seconds'`,
        );
        await reject('41', first);
        await queue().sweep(new Date(Date.now() + 5 * MINUTE));
        expect(await reload(second)).toMatchObject({
          status: LeadStatus.BOOKED,
          operatorId: '41',
        });
      });

      it('qora ro‘yxat: guruh ochiq turganda bir sotuvchidan uch alohida rad — uch marta sanaladi', async () => {
        const { first, second } = await bothBooked();
        const at = new Date(Date.now() + DAY);
        at.setUTCHours(9, 0, 0, 0);
        const later = () =>
          result('41', second, {
            outcome: LeadOutcome.CALL_LATER,
            callbackAt: at.toISOString(),
          });
        await reject('41', first);
        await later();
        for (let i = 0; i < 2; i++) {
          const again = await submit(a); // B bilan bir vaqtga rejalanadi
          expect((await reload(again.id)).linkGroupId).toBe(first);
          await db.query(`UPDATE lead.lead SET next_attempt_at = now()`);
          await queue().takeNext('41');
          await reject('41', again.id);
          await later();
        }
        const page = await new BlacklistService(db).list();
        expect(page.items.map((item) => item.rejections)).toEqual([3]);
      });

      it('«Takror» yopilgan arizaga — 400: mijoz navbatdan jim yo‘qolmaydi', async () => {
        const { first, second } = await bothBooked();
        await db.query(
          `UPDATE lead.lead SET status = 'NO_CONTACT', operator_id = NULL, booked_until = NULL WHERE id = $1`,
          [first],
        );
        await expect(
          result('41', second, {
            outcome: LeadOutcome.DUPLICATE,
            duplicateOfLeadId: first,
          }),
        ).rejects.toMatchObject({ status: 400 });
        expect((await reload(second)).status).toBe(LeadStatus.BOOKED);
      });

      it('ikki avvalgi buyurtma: keyingisi bekor bo‘lgan bo‘lsa ham yo‘ldagisi bog‘lanadi', async () => {
        const order = (id: string, status: LeadOrderStatus) =>
          db.query(
            `UPDATE lead.lead SET status = 'CONFIRMED', confirmed_at = now(), order_id = 9000 + id, order_status = $2,
              operator_id = NULL, booked_until = NULL WHERE id = $1`,
            [id, status],
          );
        const first = await submit(a);
        await order(first.id, LeadOrderStatus.IN_TRANSIT);
        const second = await submit(b);
        await order(second.id, LeadOrderStatus.CANCELLED);
        await expect(
          siteOrder(['501'], SiteConfirmMode.SMS),
        ).resolves.toMatchObject({
          confirmMode: SiteConfirmMode.CALL,
        });
        const third = await submit(c);
        await online('41');
        await queue().takeNext('41');
        const card = await cards().forOperator('41', third.id);
        expect(card.linkedLeads.map((l) => l.id)).toContain(first.id);
      });

      it('spam to‘sig‘i: 24 soatda 3 marta rad etilgandan keyingi ariza qo‘shiladi, qo‘ng‘iroq yo‘q; ertasiga — yana yangi lid', async () => {
        await online('41');
        let last = '';
        for (let i = 0; i < LEAD_RULES.rejectedDailyMax; i++) {
          const lead = await submit(a);
          expect(lead.duplicate).toBe(false);
          await queue().takeNext('41');
          await reject('41', lead.id);
          last = lead.id;
        }
        const spam = await submit(a);
        expect(spam.duplicate).toBe(true);
        expect((await reload(spam.id)).mergedIntoId).toBe(last);
        await expect(queue().takeNext('41')).rejects.toBeInstanceOf(
          NotFoundException,
        );
        await db.query(
          `UPDATE lead.lead SET created_at = created_at - interval '25 hours'`,
        );
        expect((await submit(a)).duplicate).toBe(false);
      });

      it('bir IP dan 6-ariza tekshiruvga: bog‘lanadi, lekin operatorga berilmaydi, kartada ko‘rinmaydi va «Takror» asosiysi bo‘lmaydi; navbatga qo‘yilsa — birga', async () => {
        for (let i = 0; i < 5; i++)
          await submit(a, { phone: `+99890444000${i}` }, '203.0.113.7');
        await db.query(`UPDATE lead.lead SET status = 'INVALID'`);
        const held = await submit(a, {}, '203.0.113.7');
        expect((await reload(held.id)).reviewReason).toBe(
          LeadReviewReason.IP_RATE,
        );
        const clean = await submit(b);
        await online('41');
        expect(await queue().takeNext('41')).toBe(clean.id);
        expect((await reload(held.id)).status).toBe(LeadStatus.NEW);
        expect((await cards().forOperator('41', clean.id)).linkedLeads).toEqual(
          [],
        );
        await expect(
          result('41', clean.id, {
            outcome: LeadOutcome.DUPLICATE,
            duplicateOfLeadId: held.id,
          }),
        ).rejects.toMatchObject({ status: 400 });

        const reviewed = await admin().review('1', {
          leadIds: [held.id],
          decision: LeadReviewDecision.QUEUE,
          reason: 'Haqiqiy mijoz',
        });
        expect(reviewed.items[0].result).toBe(LeadReviewResult.DONE);
        expect(await reload(held.id)).toMatchObject({
          status: LeadStatus.BOOKED,
          operatorId: '41',
        });
      });

      it('tekshiruvdagi bog‘langan lid ham tasdiqda «Takror» — mijozga keyin qayta qo‘ng‘iroq qilinmaydi', async () => {
        const { first, second } = await bothBooked();
        await db.query(
          `UPDATE lead.lead SET status = 'NEW', operator_id = NULL, booked_until = NULL, review_reason = 'IP_RATE' WHERE id = $1`,
          [first],
        );
        await expect(
          result('41', second, { outcome: LeadOutcome.CONFIRMED }),
        ).resolves.toMatchObject({ closedAsDuplicate: [first] });
        const review = await admin().list({
          tab: AdminLeadTab.REVIEW,
        } as never);
        expect(review.items).toEqual([]);
      });

      it('admin rad etilgan lidni qayta ochadi: shu sotuvchining ochiq lidi — 409, boshqasiniki — bog‘lanadi', async () => {
        const first = await submit(a);
        await online('41');
        await queue().takeNext('41');
        await reject('41', first.id);
        const second = await submit(b);
        await admin().reopen('1', first.id, 'Mijoz qaytdi');
        const [one, two] = [await reload(first.id), await reload(second.id)];
        expect(one.linkGroupId).not.toBeNull();
        expect(one.linkGroupId).toBe(two.linkGroupId);

        await queue().takeNext('41');
        await reject('41', first.id);
        await submit(a); // yangi lid — A da ochiq lid bor
        await expect(
          admin().reopen('1', first.id, 'Yana'),
        ).rejects.toMatchObject({
          response: { errorCode: LeadErrorCode.ACTIVE_LEAD_EXISTS },
        });
      });
    });

    describe('sayt buyurtmasi va sotuvchi API si', () => {
      it('sayt buyurtmasi sotuvchi lidiga qo‘shilmaydi: o‘z lidi, bog‘langan, SMS o‘rniga qo‘ng‘iroq', async () => {
        const first = await submit(a);
        const order = await siteOrder(['501'], SiteConfirmMode.SMS);
        expect(order.confirmMode).toBe(SiteConfirmMode.CALL);
        expect(await reload(order.leadId)).toMatchObject({
          status: LeadStatus.NEW,
          source: LeadSource.SITE,
          affiliateId: null,
          linkGroupId: first.id,
        });
        await online('41');
        await queue().takeNext('41');
        await expect(
          result('41', order.leadId, { outcome: LeadOutcome.CONFIRMED }),
        ).resolves.toMatchObject({ closedAsDuplicate: [first.id] });
        // haq platformaga: buyurtma sotuvchisiz
        expect(await confirmedEvents()).toEqual([[order.leadId, null]]);
      });

      it('SMS havola kutayotgan sayt lidi: mijoz havolani bossa — keyin kelgan sahifa lidi «Takror»', async () => {
        const order = await siteOrder(['501'], SiteConfirmMode.SMS);
        expect(order.confirmMode).toBe(SiteConfirmMode.SMS);
        const [sms] = await db
          .getRepository(OutboxEvent)
          .find({ where: { eventType: LEAD_EVENTS.SITE_CONFIRM_SMS } });
        const token = /tasdiq\/([A-Za-z0-9_-]{43})/.exec(
          (sms.payload as { text: string }).text,
        )![1];
        const second = await submit(a);
        await site().confirm(token);
        expect(await reload(second.id)).toMatchObject({
          status: LeadStatus.MERGED,
          mergedIntoId: order.leadId,
          closedAsRepeat: true,
        });
      });

      it('ko‘p tovarli savat: bitta tovari boshqa sahifadan tasdiqlansa savat yopilmaydi (qolgan tovar yo‘qolmasin); savat tasdiqlansa — sahifa lidi «Takror»', async () => {
        const cart = await siteOrder(['501', '502']);
        const page = await submit(a);
        await online('41');
        await queue().takeNext('41');
        expect(await states(cart.leadId, page.id)).toEqual([
          LeadStatus.BOOKED,
          LeadStatus.BOOKED,
        ]);
        await expect(
          result('41', page.id, { outcome: LeadOutcome.CONFIRMED }),
        ).resolves.toMatchObject({ closedAsDuplicate: [] });
        expect((await reload(cart.leadId)).status).toBe(LeadStatus.BOOKED);

        await truncateLead(db);
        a = await stream('mn2TGd', '42', '262000');
        const cart2 = await siteOrder(['501', '502']);
        const page2 = await submit(a);
        await online('41');
        await queue().takeNext('41');
        await expect(
          result('41', cart2.leadId, { outcome: LeadOutcome.CONFIRMED }),
        ).resolves.toMatchObject({ closedAsDuplicate: [page2.id] });
        expect(await db.getRepository(LeadItem).count()).toBe(2);
      });

      it('sotuvchi API si: boshqa sotuvchi lidi bor raqam — o‘z lidi; takror Idempotency-Key «Takror» dan keyin ham avvalgi javob', async () => {
        const first = await submit(a);
        const key = await db
          .getRepository(AffiliateApiKey)
          .save({ affiliateId: '43', keyHash: 'x'.repeat(64) });
        const send = () =>
          intake().createFromApi({
            apiKey: { id: key.id, affiliateId: '43' },
            idempotencyKey: 'order-1',
            lead: { code: b.code, name: 'Nodira', phone: PHONE } as never,
            ip: null,
            userAgent: null,
          });
        const api = await send();
        expect(api.duplicate).toBe(false);
        expect((await reload(api.leadId)).linkGroupId).toBe(first.id);
        await online('41');
        await queue().takeNext('41');
        await result('41', first.id, { outcome: LeadOutcome.CONFIRMED });
        expect((await reload(api.leadId)).closedAsRepeat).toBe(true);
        await expect(send()).resolves.toEqual(api);
      });
    });

    describe('statistika va hisobotlar', () => {
      const today = () =>
        new Date(Date.now() + 5 * 60 * MINUTE).toISOString().slice(0, 10);

      it('BE-28: «Takror» sotuvchida alohida — lid bor, yaroqli emas, haq yo‘q; boshqa sotuvchi ma’lumoti chiqmaydi', async () => {
        const { first, second } = await bothBooked();
        await submit(a); // A ning dublikati — «Takror» emas
        await result('41', second, { outcome: LeadOutcome.CONFIRMED });
        const query = { from: today(), to: today() };
        const of42 = await stats().affiliateStats({ affiliateId: '42', query });
        expect(of42.totals).toMatchObject({
          leads: 2,
          validLeads: 0,
          repeatLeads: 1,
          confirmed: 0,
        });
        const of43 = await stats().affiliateStats({ affiliateId: '43', query });
        expect(of43.totals).toMatchObject({
          leads: 1,
          validLeads: 1,
          repeatLeads: 0,
          confirmed: 1,
        });
        const leads = await stats().affiliateLeads({
          affiliateId: '42',
          query,
        });
        expect(leads.items.find((i) => i.id === first)).toMatchObject({
          status: LeadStatus.MERGED,
          repeat: true,
          commission: null,
          commissionState: 'NONE',
        });
        expect(leads.items.filter((i) => i.repeat)).toHaveLength(1);
        const text = JSON.stringify(leads);
        for (const hidden of ['rtBcsZ', '"43"', '255000', `"${second}"`])
          expect(text).not.toContain(hidden);
        // operator: bitta mijoz — bitta ishlangan lid, tasdiq 100%
        await expect(
          stats().operatorStats({ operatorId: '41', query }),
        ).resolves.toMatchObject({
          attempts: 1,
          confirmed: 1,
          approveRate: 100,
        });
      });

      it('BE-39: «Takror» o‘z sahifasi variantida (dublikat ustunida), tasdiq va summa faqat tanlangan lid variantida', async () => {
        const first = await submit(a, { variant: LeadVariant.S1 });
        await submit(a, { variant: LeadVariant.S1 }); // A ga qo‘shiladi
        const second = await submit(b, { variant: LeadVariant.S3 });
        await online('41');
        await queue().takeNext('41');
        await result('41', second.id, { outcome: LeadOutcome.CONFIRMED });
        expect((await reload(first.id)).closedAsRepeat).toBe(true);
        await db.query(
          `UPDATE lead.lead SET order_id = 9001, order_status = 'DELIVERED', delivered_at = now() WHERE id = $1`,
          [second.id],
        );
        const report = await new VariantReportService(
          db,
          catalog as never,
        ).report({ from: today(), to: today() });
        const row = (variant: LeadVariant) =>
          report.rows.find(
            (r) => r.variant === variant && r.productId === null,
          );
        expect(row(LeadVariant.S1)).toMatchObject({
          applications: 2,
          duplicates: 2,
          valid: 0,
          confirmed: 0,
          amount: 0,
        });
        expect(row(LeadVariant.S3)).toMatchObject({
          applications: 1,
          duplicates: 0,
          valid: 1,
          confirmed: 1,
          accepted: 1,
          amount: 255000,
        });
      });

      it('BE-35 sifat dalilida «Takror» soni alohida; admin ro‘yxatida sababi', async () => {
        for (let i = 0; i < 4; i++) {
          const phone = `+99890555000${i}`;
          await submit(a, { phone });
          await submit(b, { phone });
        }
        await online('41');
        for (let i = 0; i < 4; i++) {
          const id = await queue().takeNext('41');
          await result('41', id, { outcome: LeadOutcome.CONFIRMED });
        }
        const fraud = new FraudService(db);
        const rules = await fraud.rules();
        await fraud.detectQuality(new Date(Date.now() + 1_000), {
          ...rules,
          qualityMinLeads: 4,
        });
        const [incident] = await db.query(
          `SELECT affiliate_id::text AS affiliate, summary, evidence FROM lead.fraud_incident`,
        );
        expect(incident).toMatchObject({
          affiliate: '42',
          evidence: { leads: 4, valid: 0, duplicate: 4, repeat: 4 },
        });
        expect(incident.summary).toContain('shundan 4 ta «Takror»');
        const closed = await admin().list({
          tab: AdminLeadTab.CLOSED,
        } as never);
        expect(closed.items[0].closedNote).toMatch(
          /^→ L-\d+ · Takror: mijoz boshqa sahifani tanladi$/,
        );
      });
    });

    describe('BE-141 dan oldingi ma’lumot', () => {
      it('eski tartibda boshqa sotuvchi lidiga qo‘shilgan ariza o‘zgarmaydi; o‘sha sotuvchining yangi arizasi — o‘z lidi', async () => {
        const root = await submit(a);
        const old = await submit(a);
        await db.query(
          `UPDATE lead.lead SET affiliate_id = 43, stream_id = $2 WHERE id = $1`,
          [old.id, b.id],
        );
        const fresh = await submit(b);
        expect(fresh.duplicate).toBe(false);
        expect(await reload(fresh.id)).toMatchObject({
          affiliateId: '43',
          linkGroupId: root.id,
        });
        expect(await reload(old.id)).toMatchObject({
          status: LeadStatus.MERGED,
          mergedIntoId: root.id,
          closedAsRepeat: false,
          linkGroupId: null,
        });
      });
    });
  },
);
