// BE-129: provayder stubi — servis adapterlari kutgan shakllar, imzolangan webhook, prodda ishga tushmaslik.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  assertStubAllowed,
  createProviderStub,
} from '../staging/provider-stub.mjs';

const SECRETS = {
  ELCHI_PARTNER_API_KEY: 'elchi-key',
  ELCHI_WEBHOOK_SECRET: 'elchi-secret',
  TELEPHONY_WEBHOOK_SECRET: 'tel-secret',
  PAYOUT_WEBHOOK_SECRET: 'payout-secret',
};

async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

/** Gateway o'rnida: kelgan webhooklarni yig'adi, imzosini tekshiradi. */
async function start(t, { env = {}, gatewayStatus = () => 200 } = {}) {
  const webhooks = [];
  const gateway = await listen(
    t,
    createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString();
      const [header, secret] = {
        '/webhooks/elchi': ['x-elchi-signature', SECRETS.ELCHI_WEBHOOK_SECRET],
        '/webhooks/telephony': [
          'x-telephony-signature',
          SECRETS.TELEPHONY_WEBHOOK_SECRET,
        ],
        '/webhooks/payout': [
          'x-payout-signature',
          SECRETS.PAYOUT_WEBHOOK_SECRET,
        ],
      }[request.url];
      assert.equal(
        request.headers[header],
        createHmac('sha256', secret).update(raw).digest('hex'),
      );
      webhooks.push({ path: request.url, ...JSON.parse(raw) });
      response.writeHead(gatewayStatus());
      response.end('{"received":true}');
    }),
  );
  const base = await listen(
    t,
    createProviderStub(
      {
        APP_ENV: 'staging',
        STUB_CALLBACK_URL: gateway,
        STUB_PUBLIC_URL: 'https://stub.test',
        ...SECRETS,
        ...env,
      },
      { callStepMs: 5 },
    ),
  );
  const call = async (method, path, body, headers = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      redirect: 'manual',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      text,
      body: /json/.test(response.headers.get('content-type') ?? '')
        ? JSON.parse(text)
        : null,
    };
  };
  const elchi = (method, path, body) =>
    call(method, `/elchi${path}`, body, { 'x-api-key': 'elchi-key' });
  return { base, call, elchi, webhooks };
}

const shipment = (over = {}) => ({
  external_order_id: 'mp-order:7',
  elchi_market_id: '900000000',
  customer: { name: 'TEST <b>', phone: '+998900000010' },
  where_deliver: 'center',
  items: [],
  cod_amount: 251_000,
  ...over,
});

const until = async (probe) => {
  for (let i = 0; i < 200; i += 1) {
    if (probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('kutilgan holat bo‘lmadi');
};

test('prodda stub ishga tushmaydi — modul ham, skript ham', () => {
  for (const env of [
    {},
    { NODE_ENV: 'production' },
    { NODE_ENV: 'production', APP_ENV: 'production' },
    { APP_ENV: '' },
  ])
    assert.throws(() => assertStubAllowed(env), /APP_ENV=staging/);
  for (const env of [
    { APP_ENV: 'staging', NODE_ENV: 'production' },
    { NODE_ENV: 'development' },
  ])
    assert.doesNotThrow(() => assertStubAllowed(env));

  const result = spawnSync(
    process.execPath,
    ['scripts/staging/provider-stub.mjs'],
    {
      env: { PATH: process.env.PATH, NODE_ENV: 'production' },
      encoding: 'utf8',
      timeout: 10_000,
    },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /faqat test muhitida/);
});

test('Elchi: kalit, hududlar, tarif va takroriy posilka', async (t) => {
  const { call, elchi } = await start(t);
  assert.equal((await call('GET', '/elchi/partner/regions')).status, 401);
  const [region] = (await elchi('GET', '/partner/regions')).body;
  const districts = (
    await elchi('GET', `/partner/districts?region_id=${region.id}`)
  ).body;
  assert.ok(districts.length);
  assert.ok(districts.every((d) => d.region_id === region.id && d.sato_code));
  const tariff = await elchi('GET', '/partner/tariff?where_deliver=center');
  assert.ok(tariff.body.amount > 0);

  const first = (await elchi('POST', '/partner/shipments', shipment())).body;
  // checkout posilka raqamini BIGINT saqlaydi
  assert.match(first.shipment_id, /^\d+$/);
  assert.ok(first.qr_code_token);
  const again = (await elchi('POST', '/partner/shipments', shipment())).body;
  assert.equal(again.shipment_id, first.shipment_id);
  assert.equal(
    (
      await elchi(
        'POST',
        '/partner/shipments',
        shipment({ where_deliver: 'ADDRESS' }),
      )
    ).status,
    400,
  );
  const status = (
    await elchi('POST', '/partner/shipments/status', {
      shipment_ids: [first.shipment_id, '5'],
    })
  ).body;
  assert.equal(status.items.length, 1);
  assert.deepEqual(status.not_found, ['5']);
});

test('Elchi: holat faqat tartib bilan, webhook pul maydonlari bilan; gateway rad etsa holat o‘zgarmaydi', async (t) => {
  let gatewayStatus = 200;
  const { call, elchi, webhooks } = await start(t, {
    gatewayStatus: () => gatewayStatus,
  });
  const { shipment_id: id } = (
    await elchi('POST', '/partner/shipments', shipment())
  ).body;
  const move = (status) =>
    call('POST', `/control/shipments/${id}/status`, { status });

  assert.equal((await move('sold')).status, 409);
  gatewayStatus = 503;
  assert.equal((await move('received')).status, 502);
  gatewayStatus = 200;
  for (const status of ['received', 'on the road', 'sold', 'paid'])
    assert.equal((await move(status)).status, 200, status);

  const sent = webhooks.slice(1);
  assert.deepEqual(
    sent.map((event) => event.status),
    ['received', 'on the road', 'sold', 'paid'],
  );
  assert.equal(new Set(webhooks.map((event) => event.event_id)).size, 5);
  const [, , sold, paid] = sent;
  assert.equal(sold.external_order_id, 'mp-order:7');
  assert.equal(sold.collected_from_customer, 251_000);
  assert.equal(sold.market_paid_amount, 0);
  assert.equal(paid.market_paid_amount, 251_000 - paid.elchi_fee);
  assert.equal(
    (await elchi('POST', `/partner/shipments/${id}/cancel`)).status,
    409,
  );
});

test('SMS: matn panelda va raqam bo‘yicha; HTML ekranlanadi', async (t) => {
  const { call } = await start(t);
  for (const [recipient, body] of [
    ['+998900000011', '123456 — kirish kodi'],
    ['+998900000012', '<script>alert(1)</script>'],
  ])
    assert.equal(
      (await call('POST', '/sms', { recipient, title: 'Elchi', body })).status,
      200,
    );
  const { body } = await call(
    'GET',
    `/control/sms?phone=${encodeURIComponent('+998900000011')}`,
  );
  assert.equal(body.length, 1);
  assert.match(body[0].body, /^123456 /);
  const { text } = await call('GET', '/');
  assert.match(text, /&lt;script&gt;/);
  assert.doesNotMatch(text, /<script>/);
});

test('telefoniya: suhbat, yozuv va javobsiz raqam', async (t) => {
  const { base, call, webhooks } = await start(t);
  const of = (callRef) => webhooks.filter((event) => event.callRef === callRef);
  await call('POST', '/telephony/calls', {
    callRef: 'a',
    customer: '+998900000010',
  });
  await call('POST', '/telephony/calls', {
    callRef: 'b',
    customer: '+998900000001',
  });
  await until(() => of('a').some((event) => event.type === 'recording'));
  await until(() => of('b').some((event) => event.type === 'completed'));

  const completed = of('a').find((event) => event.type === 'completed');
  assert.equal(completed.endReason, 'ANSWERED');
  assert.ok(completed.answeredAt && completed.durationSeconds >= 1);
  assert.equal(
    of('b').find((event) => event.type === 'completed').endReason,
    'NO_ANSWER',
  );
  assert.ok(!of('b').some((event) => event.type === 'recording'));

  const { recordingRef } = of('a').find((event) => event.type === 'recording');
  const audio = await fetch(`${base}/telephony/recordings/${recordingRef}`);
  assert.equal(audio.headers.get('content-type'), 'audio/wav');
  assert.equal(
    Buffer.from(await audio.arrayBuffer()).toString('ascii', 0, 4),
    'RIFF',
  );
});

test('kartaga to‘lov: karta ulash sahifasi, muvaffaqiyat, rad va takror so‘rov', async (t) => {
  const { base, call, webhooks } = await start(t);
  const bind = async (sessionRef, card) => {
    const { body } = await call('POST', '/payout/card-sessions', {
      sessionRef,
      returnUrl: 'https://kabinet.test/karta',
    });
    assert.equal(body.url, `https://stub.test/card/${sessionRef}`);
    const response = await fetch(`${base}/card/${sessionRef}`, {
      method: 'POST',
      redirect: 'manual',
      body: new URLSearchParams({ card }),
    });
    assert.equal(
      response.headers.get('location'),
      'https://kabinet.test/karta',
    );
    return webhooks.at(-1);
  };
  const pay = async (payoutRef, cardToken) =>
    (await call('POST', '/payout/payouts', { payoutRef, cardToken, amount: 1 }))
      .body.status;

  const ok = await bind('s1', 'ok');
  assert.equal(ok.type, 'card.bound');
  assert.match(ok.mask, /^8600 \*{4} \*{4} \d{4}$/);
  assert.equal(await pay('wd-1', ok.cardToken), 'SUCCESS');
  const rejected = await bind('s2', 'reject');
  assert.equal(await pay('wd-2', rejected.cardToken), 'FAILED');
  // bitta payoutRef — bitta natija
  assert.equal(await pay('wd-2', ok.cardToken), 'FAILED');
  assert.equal(
    (await call('GET', '/payout/payouts/wd-1')).body.status,
    'SUCCESS',
  );
  assert.equal((await call('GET', '/payout/payouts/wd-9')).status, 404);
});

test('holat faylda saqlanadi — deploydan keyin posilkalar yo‘qolmaydi', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'be129-stub-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { STUB_STATE_FILE: join(dir, 'state.json') };
  const before = await start(t, { env });
  const { shipment_id: id } = (
    await before.elchi('POST', '/partner/shipments', shipment())
  ).body;
  const after = await start(t, { env });
  assert.equal(
    (await after.elchi('GET', `/partner/shipments/${id}`)).body.shipment_id,
    id,
  );
});
