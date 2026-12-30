import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  LeadSource,
  LeadStatus,
} from '@app/common';
import { openLeadTestDb, LeadTestDb } from '../test/lead-test-db';
import { AdminDeliveriesService } from './admin-deliveries.service';
import { Lead, Stream } from './entities';

const url = process.env.TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;

/** BE-142 (FE-37 §4.2, TC3): admin yuborishlar jurnali — postback, CAPI, TikTok haqiqiy Postgres da. */
describePostgres(
  'BE-142 yuborishlar jurnali: lead-service (PostgreSQL)',
  () => {
    let t: LeadTestDb;
    let db: DataSource;
    let service: AdminDeliveriesService;
    let leadId: string;

    beforeAll(async () => {
      t = await openLeadTestDb(url!);
      db = t.db;
      service = new AdminDeliveriesService(db);
      const stream = await db.getRepository(Stream).save({
        code: 'k7m2qa',
        affiliateId: '77',
        productId: '501',
        salePrice: '262000',
      });
      const lead = await db.getRepository(Lead).save(
        db.getRepository(Lead).create({
          source: LeadSource.LANDING,
          streamId: stream.id,
          affiliateId: '77',
          productId: '501',
          name: 'Aziza',
          phoneE164: '+998901112233',
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
          salePrice: '262000',
          status: LeadStatus.CONFIRMED,
          expiresAt: new Date('2027-01-05T00:00:00Z'),
        }),
      );
      leadId = lead.id;
      await db.query('UPDATE lead.lead SET order_id = 1071 WHERE id = $1', [
        leadId,
      ]);
      const row = (table: string, cols: string, values: string) =>
        db.query(
          `INSERT INTO lead.${table} (lead_id, stream_id, ${cols}) VALUES ($1, $2, ${values})`,
          [leadId, stream.id],
        );
      await row(
        'postback_delivery',
        'event, attempts, delivered_at, response_code, request, created_at',
        `'confirmed', 1, '2026-12-28T10:00:01Z', 200,
       '{"method":"GET","url":"https://tracker.example.com/pb?click=abc&token=SECRET","headers":{},"body":null}',
       '2026-12-28T10:00:00Z'`,
      );
      await row(
        'postback_delivery',
        'event, attempts, next_attempt_at, response_code, last_error, created_at',
        `'delivered', 2, '2026-12-28T12:00:00Z', 500, 'HTTP 500', '2026-12-28T11:00:00Z'`,
      );
      await row(
        'capi_delivery',
        'event, attempts, response_code, last_error, created_at',
        `'Purchase', 5, 400, 'Meta: invalid token', '2026-12-28T09:00:00Z'`,
      );
      await row(
        'tiktok_delivery',
        `event, attempts, created_at`,
        `'Lead', 0, '2026-12-28T08:00:00Z'`,
      );
    }, 120_000);

    afterAll(async () => {
      await t?.close();
    });

    it('uch kanal bitta ro‘yxatda: muammolilar tepada, keyin yangisi; holat va qabul qiluvchi sirsiz', async () => {
      const r = await service.list({ take: 20 });
      expect(r.items.map((i) => [i.channel, i.event, i.status])).toEqual([
        ['POSTBACK', 'delivered', 'PENDING'],
        ['CAPI', 'Purchase', 'FAILED'],
        ['POSTBACK', 'confirmed', 'SENT'],
        ['TIKTOK', 'Lead', 'SKIPPED'],
      ]);
      expect(r.counts).toEqual({ PENDING: 1, FAILED: 1, SKIPPED: 1, SENT: 1 });
      const sent = r.items[2];
      expect(sent).toMatchObject({
        orderId: '1071',
        leadId,
        streamCode: 'k7m2qa',
        affiliateId: '77',
        recipient: 'tracker.example.com',
        responseCode: 200,
        maxAttempts: 5,
      });
      expect(JSON.stringify(r)).not.toContain('SECRET');
      expect(JSON.stringify(r)).not.toContain('998901112233');
      expect(r.items[0]).toMatchObject({
        error: 'HTTP 500',
        nextAttemptAt: '2026-12-28T12:00:00.000Z',
      });
      expect(r.items[1].recipient).toBe('Meta');
    });

    it('filtrlar: kanal, holat (sonlar holatsiz), buyurtma raqami, kun; take', async () => {
      const failed = await service.list({ status: 'FAILED', take: 20 });
      expect(failed.items.map((i) => i.channel)).toEqual(['CAPI']);
      expect(failed.counts.SENT).toBe(1);
      expect(
        (await service.list({ channel: 'TIKTOK', take: 20 })).items,
      ).toHaveLength(1);
      expect((await service.list({ channel: 'SMS', take: 20 })).items).toEqual(
        [],
      );
      expect(
        (await service.list({ ref: '1071', take: 20 })).items,
      ).toHaveLength(4);
      expect((await service.list({ ref: '999', take: 20 })).items).toHaveLength(
        0,
      );
      expect(
        (await service.list({ from: '2026-12-29', take: 20 })).items,
      ).toHaveLength(0);
      expect(
        (await service.list({ from: '2026-12-28', to: '2026-12-28', take: 20 }))
          .items,
      ).toHaveLength(4);
      expect((await service.list({ take: 2 })).items).toHaveLength(2);
      await expect(service.list({ take: 0 })).rejects.toThrow('take');
      await expect(service.list({ ref: '1; DROP', take: 5 })).rejects.toThrow(
        'ref',
      );
    });
  },
);
