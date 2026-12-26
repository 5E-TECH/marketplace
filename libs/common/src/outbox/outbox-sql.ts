import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { DataSource, EntityManager } from 'typeorm';
import { OutboxEvent } from './outbox-event.entity';
import { attachRequestId, runInEventContext } from './outbox-request-id';
import {
  OutboxEventInput,
  OutboxPermanentError,
  OutboxService,
} from './outbox.service';

/** Broker uzilganda `emit` tugamaydi — relay tranzaksiyasi cheksiz ochiq qolmasin (checkout relayi bilan bir xil). */
export const OUTBOX_PUBLISH_TIMEOUT_MS = 5_000;

const SCHEMA = /^[a-z_][a-z0-9_]*$/;

function table(schema: string): string {
  if (!SCHEMA.test(schema)) throw new Error(`schema nomi noto‘g‘ri: ${schema}`);
  return `"${schema}"."outbox_event"`;
}

/**
 * Servis migratsiyasi uchun `outbox_event` jadvali (BE-03 dagi checkout va inventory jadvali bilan bir xil: holat
 * tekshiruvi, holat va vaqt indeksi). `OutboxEvent` entity shu jadvalga mos.
 */
export function outboxEventTableSql(schema: string): string[] {
  const t = table(schema);
  return [
    `CREATE TABLE ${t} (
      "id" BIGSERIAL NOT NULL,
      "aggregate_type" VARCHAR(100) NOT NULL,
      "aggregate_id" VARCHAR(100) NOT NULL,
      "event_type" VARCHAR(100) NOT NULL,
      "payload" JSONB NOT NULL,
      "status" VARCHAR(15) NOT NULL DEFAULT 'PENDING',
      "processed_at" TIMESTAMPTZ,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "is_deleted" BOOLEAN NOT NULL DEFAULT FALSE,
      CONSTRAINT "pk_${schema}_outbox_event" PRIMARY KEY ("id"),
      CONSTRAINT "chk_${schema}_outbox_event_status"
        CHECK ("status" IN ('PENDING', 'PROCESSED', 'FAILED'))
    )`,
    `CREATE INDEX "idx_${schema}_outbox_event_status_created" ON ${t} ("status", "created_at")`,
  ];
}

/** Relay va «darhol yuborish» ga beriladigan hodisa (entity yoki SQL qatori). */
export type OutboxMessage = Pick<
  OutboxEvent,
  'id' | 'aggregateType' | 'aggregateId' | 'eventType' | 'payload' | 'createdAt'
>;

/**
 * BE-68 (TZ T5 «Qoidalar»): hodisani biznes tranzaksiyasi ichida `<schema>.outbox_event` ga yozadi — xom SQL bilan,
 * shuning uchun entity metama’lumoti kerak emas (finance kabi SQL bilan ishlaydigan servislar va testdagi
 * `DataSource` lar uchun). Rollback bo‘lsa hodisa ham yo‘qoladi va yuborilmaydi.
 *
 * Har hodisada `eventId`: payloadda bo‘lmasa — yangi UUID. Qabul qiluvchi takrorni shu bo‘yicha tashlaydi
 * (`processOnce`) — outbox «kamida bir marta» yuboradi.
 */
export async function recordOutboxEvent(
  m: EntityManager,
  schema: string,
  event: Omit<OutboxEventInput, 'payload'> & { payload: object },
): Promise<{ id: string; eventId: string }> {
  const given = (event.payload as { eventId?: unknown }).eventId;
  const eventId =
    typeof given === 'string' && given.length > 0 ? given : randomUUID();
  const payload = { ...event.payload, eventId };
  const [row] = (await m.query(
    `INSERT INTO ${table(schema)} (aggregate_type, aggregate_id, event_type, payload)
     VALUES ($1, $2, $3, $4::jsonb) RETURNING id::text AS id`,
    [
      event.aggregateType,
      String(event.aggregateId).slice(0, 100),
      event.eventType,
      JSON.stringify(attachRequestId(payload)),
    ],
  )) as Array<{ id: string }>;
  return { id: row.id, eventId };
}

/**
 * Commitdan keyin bitta hodisani darhol yuborish (masalan, SMS kod kechikmasin — relay 10 s kutmasin). Qator relay
 * bilan bir xil qulf bilan olinadi (`FOR UPDATE SKIP LOCKED`): relay band qilgan bo‘lsa — o‘tkazib yuboriladi, ikki
 * marta ketmaydi. Yuborilmasa (`publish` xatosi) qator `PENDING` da qoladi, xato tashlanadi va relay keyin yuboradi;
 * `OutboxPermanentError` — qator `FAILED`. Qaytadi: `SENT` — shu chaqiruv yubordi; `SKIPPED` — qator band yoki
 * allaqachon yuborilgan; `FAILED` — qayta urinib bo‘lmaydi.
 */
export async function publishOutboxEventNow(
  dataSource: DataSource,
  schema: string,
  id: string,
  publish: (event: OutboxMessage) => Promise<void>,
): Promise<'SENT' | 'SKIPPED' | 'FAILED'> {
  return dataSource.transaction(async (m) => {
    const [event] = (await m.query(
      `SELECT id::text AS id, aggregate_type AS "aggregateType", aggregate_id AS "aggregateId",
              event_type AS "eventType", payload, created_at AS "createdAt"
         FROM ${table(schema)}
        WHERE id = $1 AND status = 'PENDING'
        FOR UPDATE SKIP LOCKED`,
      [id],
    )) as OutboxMessage[];
    if (!event) return 'SKIPPED';
    let status: 'PROCESSED' | 'FAILED' = 'PROCESSED';
    try {
      await runInEventContext(event, () => publish(event));
    } catch (error) {
      // vaqtinchalik xato — rollback, qator PENDING da (relay oladi)
      if (!(error instanceof OutboxPermanentError)) throw error;
      status = 'FAILED';
    }
    await m.query(
      `UPDATE ${table(schema)}
          SET status = $2, processed_at = CASE WHEN $3 THEN now() END, updated_at = now()
        WHERE id = $1`,
      [id, status, status === 'PROCESSED'],
    );
    return status === 'PROCESSED' ? 'SENT' : 'FAILED';
  });
}

const publishNowLogger = new Logger('OutboxPublishNow');

/**
 * `publishOutboxEventNow` — lekin xato chaqiruvchiga qaytmaydi: navbat ishlamasa ogohlantirish logi, qator `PENDING` da
 * qoladi va relay keyin yuboradi (foydalanuvchi so‘rovi broker sababli yiqilmasin). `id` yo‘q — hech narsa.
 */
export async function publishOutboxEventSoon(
  dataSource: DataSource,
  schema: string,
  id: string | null | undefined,
  publish: (event: OutboxMessage) => Promise<void>,
): Promise<void> {
  if (!id) return;
  try {
    await publishOutboxEventNow(dataSource, schema, id, publish);
  } catch (error) {
    publishNowLogger.warn(
      `${schema}.outbox_event #${id} darhol yuborilmadi — relay qayta urinadi: ${(error as Error)?.message}`,
    );
  }
}

/** `emit` broker yozganini kutadi (5 s); tugamasa yoki xato bo‘lsa — istisno (hodisa `PENDING` da qoladi). */
export function emitWithin(
  client: ClientProxy,
  pattern: string,
  payload: unknown,
  ms = OUTBOX_PUBLISH_TIMEOUT_MS,
): Promise<void> {
  return firstValueFrom(client.emit(pattern, payload).pipe(timeout(ms)), {
    defaultValue: undefined,
  });
}

/**
 * BE-68: faqat notification-service ga yuboradigan servis relayi (catalog, identity, finance). Ruxsat etilgan
 * hodisa — `notification_queue_v2` ga; noma’lum nom — `FAILED` (navbatni to‘sib qo‘ymaydi, logda). Bir nechta
 * nusxada ham xavfsiz: `relayPending` qatorlarni `FOR UPDATE SKIP LOCKED` bilan oladi (BE-03). Kichik sinf `@Cron`
 * bilan `relay()` ni chaqiradi va kerak bo‘lsa `message` ni almashtiradi (masalan, shifrlangan maydonni ochish).
 */
export abstract class NotificationOutboxRelay {
  protected constructor(
    protected readonly outbox: OutboxService,
    protected readonly notifications: ClientProxy,
    private readonly events: ReadonlySet<string>,
  ) {}

  relay(): Promise<number> {
    return this.outbox.relayPending((event) => this.publish(event));
  }

  async publish(event: OutboxMessage): Promise<void> {
    if (!this.events.has(event.eventType))
      throw new OutboxPermanentError(
        `Outbox: ${event.eventType} uchun qabul qiluvchi yo‘q`,
      );
    await emitWithin(this.notifications, event.eventType, this.message(event));
  }

  protected message(event: OutboxMessage): unknown {
    return event.payload;
  }
}
