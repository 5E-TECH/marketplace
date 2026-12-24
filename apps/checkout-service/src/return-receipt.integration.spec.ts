import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  OutboxService,
  piiPhoneToken,
  RETURN_PARCEL_ALERT_EVENT,
  ReturnReceiptScanResult,
  ReturnReceiptStatus,
  Role,
  tashkentDate,
} from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { CHECKOUT_DB } from './database';
import { maskOrderCopies } from './pii/order-pii-mask.sql';
import { returnReceiptPdf } from './return-receipt-pdf';
import { ReturnReceiptService } from './return-receipt.service';
import { ReturnReceiptViews } from './return-receipt.views';
import { returnedOrdersInfo } from './returned-orders-info';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const STAFF = '55';

/**
 * BE-25 (FE-18 §4, §3.2) haqiqiy PostgreSQL da: Elchi kuryeridan qaytgan posilkalarni qabul qilish akti — skan natijalari
 * (QR, Elchi raqami, `L-…`), takror va boshqa aktdagi takror, ro‘yxatda yo‘q, yakunlash (`DONE` / `SHORT`), bekor qilish,
 * kun bo‘yicha ro‘yxat va `atCourier`, ro‘yxatda yo‘q posilka xabari (outbox) va saralangan buyurtma ma’lumoti.
 */
describeWithPostgres(
  'BE-25 FE-18: qaytganlarni qabul qilish akti (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let db: DataSource;
    let service: ReturnReceiptService;
    const names = {
      lookup: jest.fn(async (ids: string[]) => {
        await Promise.resolve();
        return new Map(
          ids
            .filter((id) => id === STAFF)
            .map((id) => [
              id,
              { id, name: 'Otabek Nazarov', role: Role.WAREHOUSE },
            ]),
        );
      }),
    };
    let seq = 0;

    const addOrder = async (
      status: string,
      history: Array<{ to: string; at: string }> = [],
    ): Promise<{ orderId: string; shipmentId: string; qr: string }> => {
      seq += 1;
      const shipmentId = String(5512000 + seq);
      const qr = `qr-ret-${seq}`;
      const [order] = (await db.query(
        `INSERT INTO checkout.sales_order
         (customer_id, buyer_name, status, payment_method, total_amount, delivery_fee, delivery_address,
          where_deliver, source, lead_id, stream_id, affiliate_id, wholesaler_id, customer_phone, region_soato,
          district_soato, delivery_mode, delivery_shown, delivery_cost, delivery_embedded, weight_grams, cod_amount)
       VALUES (NULL, 'Aziza', $1, 'COD', 292000, 30000, '4-mavze, 12-uy', 'CENTER', 'LANDING', $2,
               '301', '77', '15', '+998901234567', '1726', '1726266', 'PARTIAL', 30000, 40000, 10000, 300, 292000)
       RETURNING id::text AS id`,
        [status, String(9100 + seq)],
      )) as Array<{ id: string }>;
      const [parcel] = (await db.query(
        `INSERT INTO checkout.parcel
         (sales_order_id, shop_id, subtotal, cod_amount, delivery_fee, elchi_shipment_id, elchi_state, qr_code_token)
       VALUES ($1, '15', 262000, 292000, 30000, $2, 'CREATED', $3) RETURNING id::text AS id`,
        [order.id, shipmentId, qr],
      )) as Array<{ id: string }>;
      await db.query(
        `INSERT INTO checkout.sales_order_item
         (parcel_id, product_id, product_name, variant_id, quantity, unit_price, line_total,
          wholesaler_id, is_upsell, sku, barcode)
       VALUES ($1, '42', 'Bolalar konstruktori', '842', 1, 262000, 262000, '15', false, 'SKU-42', '4780012345678')`,
        [parcel.id],
      );
      for (const item of history)
        await db.query(
          `INSERT INTO checkout.order_status_history (order_id, from_status, to_status, accepted, actor_type, created_at)
         VALUES ($1, NULL, $2, true, 'ELCHI', $3::timestamptz)`,
          [order.id, item.to, item.at],
        );
      return { orderId: order.id, shipmentId, qr };
    };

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
      service = new ReturnReceiptService(
        db,
        new OutboxService(db.getRepository('OutboxEvent') as never),
        new ReturnReceiptViews(db, names as never),
      );
    }, 60_000);

    afterAll(async () => {
      if (db?.isInitialized) await db.destroy();
      if (lock) {
        await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
        await lock.end();
      }
    });

    it('kuryer keldi → skan (QR, Elchi raqami, L-raqam) → takror → ro‘yxatda yo‘q → yakun', async () => {
      const refused = await addOrder('REFUSED', [
        { to: 'REFUSED', at: '2026-12-18T09:20:00Z' },
      ]);
      const returning = await addOrder('RETURNING');
      const byNumber = await addOrder('RETURNING');
      const delivered = await addOrder('DELIVERED');

      const receipt = await service.create({
        elchiListNo: ' ELQ-58213 ',
        expectedCount: 3,
        actorId: STAFF,
      });
      expect(receipt).toMatchObject({
        status: ReturnReceiptStatus.OPEN,
        elchiListNo: 'ELQ-58213',
        expectedCount: 3,
        createdBy: 'Otabek N.',
        lines: [],
      });
      expect(receipt.id).toMatch(/^QQ-\d{4,}$/);

      const first = await service.scan({
        receiptId: receipt.id,
        code: ` ${refused.qr} `,
        actorId: STAFF,
      });
      expect(first.result).toBe(ReturnReceiptScanResult.ACCEPTED);
      expect(first.orderId).toBe(refused.orderId);
      expect(first.receipt.lines).toEqual([
        expect.objectContaining({
          orderId: refused.orderId,
          productName: 'Bolalar konstruktori',
          barcode: '4780012345678',
          shipmentId: refused.shipmentId,
          qrCodeToken: refused.qr,
          scannedBy: 'Otabek N.',
        }),
      ]);

      const second = await service.scan({
        receiptId: receipt.id.replace('QQ-', ''),
        code: returning.shipmentId,
        actorId: STAFF,
      });
      expect(second.result).toBe(ReturnReceiptScanResult.ACCEPTED);
      expect(second.orderId).toBe(returning.orderId);

      // takror skan — o‘sha akt o‘zgarmaydi
      const again = await service.scan({
        receiptId: receipt.id,
        code: refused.qr,
        actorId: STAFF,
      });
      expect(again.result).toBe(ReturnReceiptScanResult.DUPLICATE);
      expect(again.receipt.lines).toHaveLength(2);

      // yetkazilgan buyurtma va noma’lum kod — qabul qilinmaydi
      for (const code of [delivered.qr, 'nomalum-kod'])
        expect(
          (await service.scan({ receiptId: receipt.id, code, actorId: STAFF }))
            .result,
        ).toBe(ReturnReceiptScanResult.NOT_LISTED);

      // boshqa aktda — takror
      const other = await service.create({ actorId: STAFF });
      expect(
        (
          await service.scan({
            receiptId: other.id,
            code: returning.qr,
            actorId: STAFF,
          })
        ).result,
      ).toBe(ReturnReceiptScanResult.DUPLICATE);
      expect(
        (
          await service.scan({
            receiptId: other.id,
            code: `L-${byNumber.orderId}`,
            actorId: STAFF,
          })
        ).result,
      ).toBe(ReturnReceiptScanResult.ACCEPTED);

      // kuryer ro‘yxatida 3, qabul 2 — izohsiz yakunlanmaydi
      await expect(
        service.finish({ receiptId: receipt.id, actorId: STAFF }),
      ).rejects.toBeInstanceOf(BadRequestException);
      const short = await service.finish({
        receiptId: receipt.id,
        note: 'Bitta posilka ertaga keladi',
        actorId: STAFF,
      });
      expect(short).toMatchObject({
        status: ReturnReceiptStatus.SHORT,
        courierNote: 'Bitta posilka ertaga keladi',
      });
      expect(short.finishedAt).not.toBeNull();
      // takror yakun — o‘sha akt
      expect(
        (await service.finish({ receiptId: receipt.id, actorId: STAFF }))
          .status,
      ).toBe(ReturnReceiptStatus.SHORT);
      // yopiq aktga skan va bekor qilish — 409
      await expect(
        service.scan({ receiptId: receipt.id, code: 'x', actorId: STAFF }),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        service.cancel({ receiptId: receipt.id, actorId: STAFF }),
      ).rejects.toBeInstanceOf(ConflictException);

      // skanli aktni bekor qilib bo‘lmaydi; kutilgan son berilmagan — DONE
      await expect(
        service.cancel({ receiptId: other.id, actorId: STAFF }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(
        (await service.finish({ receiptId: other.id, actorId: STAFF })).status,
      ).toBe(ReturnReceiptStatus.DONE);

      // PDF: 2 nusxa
      const pdf = await returnReceiptPdf(await service.get(receipt.id));
      expect(pdf.fileName).toBe(`qaytgan-qabul-akti_${receipt.id}.pdf`);
      const { pages, text } = inspectPdf(Buffer.from(pdf.base64, 'base64'));
      expect(pages).toHaveLength(2);
      expect(text).toContain(`L-${refused.orderId}`);
      expect(text).toContain('Bitta posilka ertaga keladi');

      // saralash uchun buyurtma ma’lumoti
      const info = await returnedOrdersInfo(db, {
        orderIds: [refused.orderId, delivered.orderId, 'x'],
      });
      const refusedInfo = info.find((row) => row.orderId === refused.orderId);
      expect(refusedInfo).toMatchObject({
        reason: 'REFUSED',
        reasonAt: '2026-12-18T09:20:00.000Z',
        receiptId: receipt.id,
        qrCodeToken: refused.qr,
        products: { '842': 'Bolalar konstruktori' },
      });
      expect(refusedInfo?.arrivedAt).not.toBeNull();
      expect(
        info.find((row) => row.orderId === delivered.orderId),
      ).toMatchObject({ receiptId: null, arrivedAt: null });
    });

    it('BE-95: ikki posilkaga bo‘lingan buyurtma — aktda bitta qator, tovarlar butun buyurtma, bo‘lingan qator bir marta', async () => {
      const order = await addOrder('RETURNING');
      const [head] = (await db.query(
        `UPDATE checkout.parcel SET parcel_count = 2 WHERE sales_order_id = $1
         RETURNING id::text AS id`,
        [order.orderId],
      )) as unknown as [Array<{ id: string }>];
      const second = { shipmentId: '5519001', qr: 'qr-ret-split-2' };
      const [parcel2] = (await db.query(
        `INSERT INTO checkout.parcel
           (sales_order_id, shop_id, subtotal, cod_amount, delivery_fee, elchi_shipment_id, elchi_state, qr_code_token,
            parcel_seq, parcel_count)
         VALUES ($1, '15', 262000, 262000, 0, $2, 'CREATED', $3, 2, 2) RETURNING id::text AS id`,
        [order.orderId, second.shipmentId, second.qr],
      )) as Array<{ id: string }>;
      // 1-posilkadagi konstruktorning ikkinchi bo‘lagi va faqat 2-posilkada bor tovar
      await db.query(
        `INSERT INTO checkout.sales_order_item
           (parcel_id, product_id, product_name, variant_id, quantity, unit_price, line_total, wholesaler_id,
            is_upsell, sku, barcode, split_of)
         SELECT $1, product_id, product_name, variant_id, 1, unit_price, line_total, wholesaler_id, false, sku,
                barcode, id
           FROM checkout.sales_order_item WHERE parcel_id = $2`,
        [parcel2.id, head[0].id],
      );
      await db.query(
        `INSERT INTO checkout.sales_order_item
           (parcel_id, product_id, product_name, variant_id, quantity, unit_price, line_total, wholesaler_id,
            is_upsell, sku, barcode)
         VALUES ($1, '43', 'Termos', '843', 1, 262000, 262000, '15', false, 'SKU-43', '4780012345679')`,
        [parcel2.id],
      );
      const today = tashkentDate(new Date());
      const before = (await service.list({ date: today })).atCourier;

      const receipt = await service.create({ actorId: STAFF });
      const scan = (code: string) =>
        service.scan({ receiptId: receipt.id, code, actorId: STAFF });
      const accepted = await scan(second.qr);
      expect(accepted).toMatchObject({
        result: ReturnReceiptScanResult.ACCEPTED,
        orderId: order.orderId,
      });
      expect(accepted.receipt.lines).toEqual([
        expect.objectContaining({
          orderId: order.orderId,
          productName: 'Bolalar konstruktori + Termos',
          // skanerlangan posilka
          shipmentId: second.shipmentId,
          qrCodeToken: second.qr,
        }),
      ]);
      // qabul — buyurtma bo‘yicha (BE-17 saralashi kabi): ikkinchi posilka takror hisoblanadi
      const again = await scan(order.qr);
      expect(again.result).toBe(ReturnReceiptScanResult.DUPLICATE);
      expect(again.receipt.lines).toHaveLength(1);
      expect((await service.list({ date: today })).atCourier).toBe(before - 1);

      await expect(
        returnedOrdersInfo(db, { orderIds: [order.orderId] }),
      ).resolves.toEqual([
        expect.objectContaining({
          orderId: order.orderId,
          shipmentId: order.shipmentId,
          products: { '842': 'Bolalar konstruktori', '843': 'Termos' },
        }),
      ]);
    });

    it('BE-127: kuryer izohidagi telefon aktning hamma buyurtmasi niqoblangandan keyin yashiriladi', async () => {
      const orders = [await addOrder('RETURNING'), await addOrder('RETURNING')];
      const receipt = await service.create({
        expectedCount: 3,
        actorId: STAFF,
      });
      for (const order of orders)
        await service.scan({
          receiptId: receipt.id,
          code: order.qr,
          actorId: STAFF,
        });
      await service.finish({
        receiptId: receipt.id,
        note: 'Bittasi mijozda, +998901234567 ga qo‘ng‘iroq qiling',
        actorId: STAFF,
      });
      const mask = async (orderId: string) => {
        await db.query(
          `UPDATE checkout.sales_order
              SET buyer_name = '***', delivery_address = NULL, customer_phone = $2, pii_masked_at = now()
            WHERE id = $1`,
          [orderId, piiPhoneToken('+998901234567', 'test-secret')],
        );
        await maskOrderCopies(db.manager, [orderId]);
        return (await service.get(receipt.id)).courierNote;
      };
      // ikkinchi buyurtma muddati hali tugamagan — izoh o‘zgarmaydi
      expect(await mask(orders[0].orderId)).toContain('+998901234567');
      expect(await mask(orders[1].orderId)).toBe(
        'Bittasi mijozda, *** ga qo‘ng‘iroq qiling',
      );
    });

    it('bo‘sh aktni yakunlab bo‘lmaydi, bekor qilinadi; noto‘g‘ri ID — 404', async () => {
      const empty = await service.create({ actorId: STAFF });
      await expect(
        service.finish({ receiptId: empty.id, actorId: STAFF }),
      ).rejects.toBeInstanceOf(ConflictException);
      const cancelled = await service.cancel({
        receiptId: empty.id,
        actorId: STAFF,
      });
      expect(cancelled.status).toBe(ReturnReceiptStatus.CANCELLED);
      expect(
        (await service.cancel({ receiptId: empty.id, actorId: STAFF })).status,
      ).toBe(ReturnReceiptStatus.CANCELLED);
      for (const receiptId of ['QQ-99999', 'abc', '0'])
        await expect(service.get(receiptId)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      await expect(
        service.create({ expectedCount: 0, actorId: STAFF }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('kun ro‘yxati: bugungi va oldingi ochiq aktlar; atCourier — hali qabul qilinmagan qaytishlar', async () => {
      const waiting = await addOrder('REFUSED');
      const old = await service.create({ actorId: STAFF });
      await db.query(
        `UPDATE checkout.return_receipt SET created_at = now() - interval '3 days' WHERE id = $1`,
        [old.id.replace('QQ-', '')],
      );
      const today = tashkentDate(new Date());
      const page = await service.list({ date: today });
      expect(page.items.map((item) => item.id)).toContain(old.id);
      const [{ count }] = (await db.query(
        `SELECT COUNT(*)::int AS count FROM checkout.sales_order o
        WHERE o.status IN ('REFUSED', 'RETURNING')
          AND NOT EXISTS (SELECT 1 FROM checkout.return_receipt_line l WHERE l.order_id = o.id)`,
      )) as Array<{ count: number }>;
      expect(page.atCourier).toBe(count);
      expect(count).toBeGreaterThanOrEqual(1);
      expect(waiting.orderId).toBeDefined();
      const past = await service.list({ date: '2020-01-01' });
      expect(past.items.map((item) => item.id)).not.toContain(old.id);
      await expect(service.list({ date: '2026-02-31' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('ro‘yxatda yo‘q posilka — qayd va outbox hodisasi', async () => {
      const order = await addOrder('DELIVERED');
      const alert = await service.alert({
        code: order.qr,
        actorId: STAFF,
      });
      expect(alert).toMatchObject({ code: order.qr, orderId: order.orderId });
      const [event] = (await db.query(
        `SELECT event_type AS "eventType", payload FROM checkout.outbox_event
        WHERE aggregate_type = 'return_parcel_alert' AND aggregate_id = $1`,
        [alert.id],
      )) as Array<{ eventType: string; payload: Record<string, unknown> }>;
      expect(event.eventType).toBe(RETURN_PARCEL_ALERT_EVENT);
      expect(event.payload).toMatchObject({
        alertId: alert.id,
        orderId: order.orderId,
        reportedBy: STAFF,
      });
      await expect(
        service.alert({ code: 'x', receiptId: 'QQ-88888', actorId: STAFF }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.alert({ code: '   ', actorId: STAFF }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  },
);
