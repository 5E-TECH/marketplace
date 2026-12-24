import { ChildProcess, spawn } from 'child_process';
import { createServer } from 'net';
import { join } from 'path';
import { Controller, INestMicroservice, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MessagePattern, Payload } from '@nestjs/microservices';
import * as amqp from 'amqplib';
import { Client } from 'pg';
import { deadLetterQueue, retryQueue, RmqQueue, rmqServer } from '@app/common';

const databaseUrl = process.env.TEST_DATABASE_URL;
const rabbitUrl = process.env.TEST_RABBITMQ_URL;
const describeWithInfra = databaseUrl && rabbitUrl ? describe : describe.skip;

/** Sxema qulflari — har servis integratsion testlari bilan bir xil (o‘sish tartibida olinadi). */
const LEAD_SCHEMA_TEST_LOCK = 2_304_002;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const QUEUES = [
  RmqQueue.LEAD,
  RmqQueue.CHECKOUT,
  RmqQueue.CATALOG,
  RmqQueue.INTEGRATION,
];
const ROOT = join(__dirname, '..');
const PHONE = '+998901234567';
const REQUEST_ID = 'be73-tc1-request';

interface LogLine {
  time: string;
  level: string;
  service: string;
  requestId?: string;
  context?: string;
  msg: string;
}

const withSideQueues = (queue: string) => [
  queue,
  deadLetterQueue(queue),
  retryQueue(queue),
];

/** Har tekshiruv o‘z kanalida: yo‘q navbat (404) kanalni yopadi va keyingi javoblarni yaroqsiz qiladi. */
async function queueInUse(
  connection: amqp.ChannelModel,
  queue: string,
): Promise<boolean> {
  const channel = await connection.createChannel();
  channel.on('error', () => undefined);
  try {
    const { consumerCount, messageCount } = await channel.checkQueue(queue);
    await channel.close();
    return consumerCount > 0 || messageCount > 0;
  } catch (error) {
    if ((error as { code?: number }).code === 404) return false;
    throw error;
  }
}

/** Katalog va geo — namuna javoblar (haqiqiy RMQ orqali). */
@Controller()
class StubController {
  @MessagePattern({ cmd: 'catalog.offer.get' })
  offer(@Payload() data: { productId: string }) {
    return {
      productId: data.productId,
      name: 'Simsiz quloqchin',
      images: [],
      attributes: [],
      weightGrams: 300,
      isBad: false,
      cpaAvailable: true,
      withdrawn: false,
      approvedPrice: 251_000,
      maxSalePrice: 276_000,
      affiliateFee: 65_000,
      centerDeliveryFee: 30_000,
      addressDeliveryFee: 50_000,
      stock: 10,
      creatives: [],
      createdAt: '2026-11-10T09:00:00.000Z',
    };
  }

  @MessagePattern({ cmd: 'integration.geo.resolve-address' })
  geo() {
    return {
      ok: true,
      regionSoato: '1726',
      regionName: 'Toshkent shahri',
      districtSoato: '1726266',
      districtName: 'Yunusobod tumani',
      elchiRegionId: '1',
      elchiDistrictId: '10',
    };
  }
}

@Module({ controllers: [StubController] })
class StubModule {}

/**
 * BE-73 TC1: haqiqiy uchta jarayon (gateway, lead-service, checkout-service — o‘z `main.ts` i bilan), haqiqiy RabbitMQ
 * va PostgreSQL; loglar jarayonlarning stdout/stderr idan o‘qiladi — markaziy yig‘uvchi ham aynan shuni ko‘radi.
 *
 * Yo‘l: `POST /leads` → lead-service (lid) → outbox → relay (10 s cron, so‘rovdan tashqarida) → checkout. Ochiq
 * buyurtmasi bor mijoz qayta ariza beradi (BE-96) — shunda qabulning o‘zi checkout’gacha yetadi.
 */
describeWithInfra(
  'BE-73 TC1: lid qabul — uch servis logi bitta so‘rov ID bilan',
  () => {
    const children: ChildProcess[] = [];
    const logs: LogLine[] = [];
    const raw: string[] = [];
    const stubs: INestMicroservice[] = [];
    let db: Client;
    let connection: amqp.ChannelModel | undefined;
    let ownsQueues = false;
    let port: number;

    const waitFor = async (
      what: string,
      check: () => boolean | Promise<boolean>,
      ms: number,
    ) => {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(
        `${what}: ${ms} ms ichida bo‘lmadi\n${raw.slice(-40).join('\n')}`,
      );
    };

    /** Servis o‘z `main.ts` idan, prod sozlamasida (`NODE_ENV=production` → JSON). */
    const start = (service: string, extra: Record<string, string> = {}) => {
      const url = new URL(databaseUrl!);
      const child = spawn(
        process.execPath,
        [
          '-r',
          'ts-node/register/transpile-only',
          '-r',
          'tsconfig-paths/register',
          join(ROOT, 'apps', service, 'src/main.ts'),
        ],
        {
          cwd: ROOT,
          env: {
            ...process.env,
            TS_NODE_PROJECT: join(ROOT, 'tsconfig.json'),
            NODE_ENV: 'production',
            LOG_FORMAT: '',
            LOG_LEVEL: '',
            DB_HOST: url.hostname,
            DB_PORT: url.port || '5432',
            DB_USERNAME: decodeURIComponent(url.username),
            DB_PASSWORD: decodeURIComponent(url.password),
            DB_NAME: url.pathname.slice(1),
            RABBITMQ_URL: rabbitUrl!,
            JWT_SECRET: 'be73_test_access_secret_at_least_32_chars',
            JWT_REFRESH_SECRET: 'be73_test_refresh_secret_at_least_32_chars',
            INTEGRATION_CREDENTIAL_SECRET:
              'be73_test_integration_secret_32_chars_min',
            ...extra,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      children.push(child);
      for (const stream of [child.stdout, child.stderr]) {
        let rest = '';
        stream.setEncoding('utf8').on('data', (chunk: string) => {
          const lines = (rest + chunk).split('\n');
          rest = lines.pop()!;
          for (const line of lines.filter(Boolean)) {
            raw.push(`${service}: ${line}`);
            try {
              logs.push(JSON.parse(line) as LogLine);
            } catch {
              // Node ogohlantirishi (deprecation) — JSON emas; pastda alohida tekshiriladi
            }
          }
        });
      }
    };

    beforeAll(async () => {
      if (!new URL(databaseUrl!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      connection = await amqp.connect(rabbitUrl!);
      // Navbat nomlari haqiqiy: shu brokerda dev servislar ishlasa yoki xabar qolgan bo‘lsa — tegmaymiz (test oxirida
      // navbatlar o‘chiriladi)
      for (const queue of QUEUES.flatMap(withSideQueues))
        if (await queueInUse(connection, queue))
          throw new Error(
            `${queue} band yoki ichida xabar bor — TEST_RABBITMQ_URL da alohida broker ishlating`,
          );
      ownsQueues = true;

      db = new Client({ connectionString: databaseUrl });
      await db.connect();
      for (const [schema, lock] of [
        ['lead', LEAD_SCHEMA_TEST_LOCK],
        ['checkout', CHECKOUT_SCHEMA_TEST_LOCK],
      ] as const) {
        await db.query('SELECT pg_advisory_lock($1)', [lock]);
        await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      }

      for (const queue of [RmqQueue.CATALOG, RmqQueue.INTEGRATION]) {
        const stub = await NestFactory.createMicroservice(StubModule, {
          ...rmqServer([rabbitUrl!], queue),
          logger: false,
        });
        await stub.listen();
        stubs.push(stub);
      }

      port = await new Promise<number>((resolve) => {
        const server = createServer().listen(0, () => {
          const { port: free } = server.address() as { port: number };
          server.close(() => resolve(free));
        });
      });
      start('lead-service', { LEAD_OUTBOX_RELAY: 'on' });
      start('checkout-service');
      start('api-gateway', { API_GATEWAY_PORT: String(port) });
      for (const service of ['lead-service', 'checkout-service'])
        await waitFor(
          `${service} ishga tushishi`,
          () =>
            logs.some(
              (line) =>
                line.service === service &&
                line.msg.includes('RMQ tinglayapti'),
            ),
          120_000,
        );
      // Log emas, haqiqiy javob: gateway port ochilishidan oldin ham «Bootstrap» qatorini yozadi (CORS ogohlantirishi)
      await waitFor(
        'api-gateway ishga tushishi',
        () =>
          fetch(`http://127.0.0.1:${port}/api/v1/health`).then(
            (response) => response.ok,
            () => false,
          ),
        120_000,
      );

      await db.query(
        `INSERT INTO lead.stream (id, code, affiliate_id, product_id, sale_price)
       VALUES (1, 'be73aa', 77, 501, 262000)`,
      );
      // mijozning avvalgi lidi va yetkazilmagan buyurtmasi
      await db.query(
        `INSERT INTO lead.lead (id, source, stream_id, affiliate_id, product_id, name, phone_e164, region_soato,
                              district_soato, address_line, where_deliver, sale_price, status, order_id, order_status)
       VALUES (900, 'LANDING', 1, 77, 777, 'Aziza', $1, '1726', '1726266', 'Turkiston ko‘chasi, 27-uy', 'ADDRESS',
               262000, 'CONFIRMED', 501, NULL)`,
        [PHONE],
      );
    }, 180_000);

    afterAll(async () => {
      await Promise.all(
        children.map(
          (child) =>
            new Promise<void>((resolve) => {
              if (child.exitCode !== null) return resolve();
              child.once('exit', () => resolve());
              child.kill('SIGKILL');
            }),
        ),
      );
      for (const stub of stubs) await stub.close();
      if (connection && ownsQueues) {
        const channel = await connection.createChannel();
        for (const queue of QUEUES)
          for (const name of [queue, deadLetterQueue(queue), retryQueue(queue)])
            await channel.deleteQueue(name);
      }
      await connection?.close();
      await db?.query('DROP SCHEMA IF EXISTS lead CASCADE');
      await db?.query('DROP SCHEMA IF EXISTS checkout CASCADE');
      await db?.end();
    }, 60_000);

    const of = (service: string, requestId = REQUEST_ID) =>
      logs
        .filter((l) => l.service === service && l.requestId === requestId)
        .map((l) => l.msg);

    it('gateway, lead-service va checkout loglari bir ID bilan; telefon va ism logda yo‘q', async () => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/leads`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-request-id': REQUEST_ID,
        },
        body: JSON.stringify({
          code: 'be73aa',
          name: 'Aziza',
          phone: PHONE,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: 'ADDRESS',
          consentVersion: '2026-11-16',
        }),
      });
      const body = await response.text();
      expect([response.status, body]).toEqual([201, expect.any(String)]);
      expect(response.headers.get('x-request-id')).toBe(REQUEST_ID);

      // outbox relayi 10 s da bir ishlaydi. Aynan natija qatori kutiladi: shu ID bilan undan oldin boshqa qator ham
      // chiqishi mumkin
      const reasked = /^Hodisa lead\.order\.reasked → ok/;
      await waitFor(
        'checkout logida lead.order.reasked',
        () => of('checkout-service').some((msg) => reasked.test(msg)),
        30_000,
      );
      expect(of('api-gateway')).toEqual([
        expect.stringMatching(/^POST \/api\/v1\/leads → 201 \(\d+ms\)$/),
      ]);
      expect(of('lead-service')).toContainEqual(
        expect.stringMatching(/^RPC lead\.create → ok/),
      );
      // hodisa bazada ID bilan saqlangan, checkout’ga esa odatdagi shaklida yetgan
      const { rows } = await db.query(
        `SELECT payload FROM lead.outbox_event WHERE event_type = 'lead.order.reasked'`,
      );
      expect(rows[0].payload._requestId).toBe(REQUEST_ID);
      expect(raw.join('\n')).not.toMatch(/998901234567|Aziza|Turkiston/);
    }, 60_000);

    it('ID siz so‘rov — gateway beradi va xatoda ham zanjir uzilmaydi', async () => {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/v1/landing/yoq-kod?phone=%2B998901234567&token=maxfiy-qiymat`,
      );
      expect(response.status).toBe(404);
      const requestId = response.headers.get('x-request-id')!;
      expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
      await waitFor(
        'gateway va lead-service logi',
        () =>
          ['api-gateway', 'lead-service'].every(
            (service) => of(service, requestId).length > 0,
          ),
        5_000,
      );
      expect(of('lead-service', requestId)).toEqual([
        expect.stringMatching(/^RPC lead\.landing\.get → 404/),
      ]);
      expect(of('api-gateway', requestId)).toEqual([
        expect.stringMatching(
          /^GET \/api\/v1\/landing\/yoq-kod\?phone=\[yashirildi\]&token=\[yashirildi\] → 404/,
        ),
      ]);
    });

    it('uch servisning har qatori — JSON: vaqt, daraja, servis va matn', () => {
      const broken = raw.filter((line) => {
        try {
          const parsed = JSON.parse(
            line.slice(line.indexOf(': ') + 2),
          ) as LogLine;
          return !(parsed.time && parsed.level && parsed.service && parsed.msg);
        } catch {
          return true;
        }
      });
      expect(broken).toEqual([]);
      expect(new Set(logs.map((line) => line.service)).size).toBe(3);
    });
  },
);
