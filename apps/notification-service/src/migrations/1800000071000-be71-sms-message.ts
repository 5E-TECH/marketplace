import { MigrationInterface, QueryRunner } from 'typeorm';

/** BE-71 (EQ-03): SMS yetkazish jurnali — provayder ID si va yetkazish holati. Eski jadvallar o‘zgarmaydi. */
export class Be71SmsMessage1800000071000 implements MigrationInterface {
  name = 'Be71SmsMessage1800000071000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "notification"."sms_message" (
        "id" BIGSERIAL NOT NULL,
        "provider" VARCHAR(20) NOT NULL,
        "provider_message_id" VARCHAR(100) NOT NULL,
        "kind" VARCHAR(50) NULL,
        "delivery_id" BIGINT NULL,
        "phone_masked" VARCHAR(10) NULL,
        "status" VARCHAR(15) NOT NULL DEFAULT 'SENT',
        "provider_status" VARCHAR(30) NULL,
        "status_at" TIMESTAMPTZ NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_sms_message" PRIMARY KEY ("id"),
        CONSTRAINT "fk_sms_message_delivery" FOREIGN KEY ("delivery_id")
          REFERENCES "notification"."notification_delivery" ("id") ON DELETE CASCADE
      )`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_sms_message_provider_id"
        ON "notification"."sms_message" ("provider", "provider_message_id")`);
    await q.query(`
      CREATE INDEX "idx_sms_message_delivery"
        ON "notification"."sms_message" ("delivery_id")`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "notification"."sms_message"`);
  }
}
