import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-142 (FE-37 §2.2, FE-42 §5): takroriy Elchi webhooklari jurnali. Asosiy jadvalda `event_id` birlamchi kalit —
 * takror unga sig‘maydi va himoya o‘zgarmasligi kerak. Shuning uchun takrorlar alohida jadvalga: holatga ham, pulga
 * ham tegmaydi, faqat ko‘rsatish uchun. Bitta hodisaga ko‘pi bilan 20 qator yoziladi (servisda).
 */
export class Be142WebhookDuplicate1800000142100 implements MigrationInterface {
  name = 'Be142WebhookDuplicate1800000142100';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS checkout.elchi_webhook_duplicate (
        id BIGSERIAL PRIMARY KEY,
        event_id VARCHAR(128) NOT NULL REFERENCES checkout.elchi_webhook_event(event_id),
        order_id BIGINT REFERENCES checkout.sales_order(id),
        shipment_id BIGINT,
        status VARCHAR(20) NOT NULL,
        occurred_at TIMESTAMPTZ,
        payload JSONB NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_elchi_webhook_duplicate_event
      ON checkout.elchi_webhook_duplicate (event_id)`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_elchi_webhook_duplicate_order
      ON checkout.elchi_webhook_duplicate (order_id, received_at) WHERE order_id IS NOT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_elchi_webhook_duplicate_received
      ON checkout.elchi_webhook_duplicate (received_at DESC, id DESC)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS checkout.elchi_webhook_duplicate');
  }
}
