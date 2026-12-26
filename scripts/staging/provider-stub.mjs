#!/usr/bin/env node
/**
 * BE-129: provayder stublari — Elchi partner API, SMS, telefoniya, kartaga to'lov. Faqat test (staging) muhiti.
 *
 * Shakllar servis adapterlari kutgan bilan bir xil: `elchi-api.client.ts`, `webhook.adapter.ts`,
 * `telephony.provider.ts` (docs/BE-15), `payout.provider.ts` (docs/BE-32). Hodisalar gateway'ga imzolangan webhook
 * bilan qaytadi, ya'ni haqiqiy webhook yo'li sinaladi.
 *
 * Panel (`/`, Caddy paroli ostida): SMS matnlari (kirish kodlari ham), posilka holatini o'zgartirish. JSON:
 *   GET  /control/sms?phone=+998…            oxirgi SMS lar (yangisi birinchi)
 *   GET  /control/shipments                  posilkalar
 *   POST /control/shipments/<id>/status      {"status":"received|on the road|sold|paid|cancelled|returned"}
 *
 * Telefoniya: mijoz raqamining oxiri 01 — javob bermadi, 02 — band, 03 — o'chiq; boshqasi — 5 soniyalik suhbat.
 * Haqiqiy prodda ishga tushmaydi (pastda), kodi prod image'da yo'q.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

/** Elchi tarifi, so'm: markazgacha va eshikkacha. */
const TARIFF = { center: 25_000, address: 35_000 };
/** Hududlar — SOATO kodlari ochiq klassifikatordan; ID lar o'ylab topilgan. */
const REGIONS = [
  { id: '1', name: 'Toshkent shahri', sato_code: '1726' },
  { id: '2', name: 'Samarqand viloyati', sato_code: '1718' },
];
const DISTRICTS = [
  { id: '11', name: 'Yunusobod tumani', region_id: '1', sato_code: '1726266' },
  { id: '12', name: 'Chilonzor tumani', region_id: '1', sato_code: '1726294' },
  { id: '21', name: 'Samarqand shahri', region_id: '2', sato_code: '1718401' },
];
/** Elchi buyurtma holati (snake/probel bilan — Elchi yuborgani kabi). Oldingi holat bo'yicha ruxsat. */
const NEXT_STATUSES = {
  created: ['received', 'cancelled'],
  received: ['on the road', 'cancelled'],
  'on the road': ['sold', 'cancelled'],
  sold: ['paid'],
  cancelled: ['returned'],
};
const CALL_ENDINGS = { '01': 'NO_ANSWER', '02': 'BUSY', '03': 'UNREACHABLE' };
/** Elchi ID lari — raqam (checkout va catalog BIGINT saqlaydi); haqiqiysi bilan adashmasin deb katta. */
const FIRST_ID = 900_000_000;
const MAX_SMS = 500;
const MAX_BODY = 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Prodda (yoki muhiti noma'lum joyda) stub ko'tarilmaydi. */
export function assertStubAllowed(env) {
  const local = ['development', 'test'].includes(env.NODE_ENV);
  if (env.APP_ENV !== 'staging' && !local)
    throw new Error(
      'Provayder stubi faqat test muhitida ishlaydi: APP_ENV=staging kerak',
    );
}

const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ],
  );

/** 1 soniyalik jimjit WAV (8 kHz, 8 bit) — qo'ng'iroq yozuvi o'rnida. */
export function silentWav(seconds = 1) {
  const samples = 8_000 * seconds;
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + samples, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8_000, 24);
  head.writeUInt32LE(8_000, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write('data', 36);
  head.writeUInt32LE(samples, 40);
  return Buffer.concat([head, Buffer.alloc(samples, 0x80)]);
}

export function createProviderStub(env, { callStepMs = 1_000 } = {}) {
  assertStubAllowed(env);
  const callbackUrl = String(env.STUB_CALLBACK_URL ?? '').replace(/\/+$/, '');
  const publicUrl = String(env.STUB_PUBLIC_URL ?? '').replace(/\/+$/, '');
  const stateFile = env.STUB_STATE_FILE;
  const state = loadState(stateFile);

  function save() {
    if (!stateFile) return;
    // yarim yozilgan fayl qolmasin
    writeFileSync(`${stateFile}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${stateFile}.tmp`, stateFile);
  }

  async function sendWebhook(path, header, secret, payload) {
    if (!callbackUrl) throw new HttpError(500, 'STUB_CALLBACK_URL berilmagan');
    if (!secret) throw new HttpError(500, `${path}: webhook kaliti berilmagan`);
    const body = JSON.stringify(payload);
    let response;
    try {
      response = await fetch(`${callbackUrl}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [header]: createHmac('sha256', secret).update(body).digest('hex'),
        },
        body,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new HttpError(502, `gateway javob bermadi: ${error.message}`);
    }
    const text = await response.text();
    if (!response.ok)
      throw new HttpError(
        502,
        `gateway HTTP ${response.status}: ${text.slice(0, 300)}`,
      );
    return text ? JSON.parse(text) : null;
  }

  // ── Elchi ──────────────────────────────────────────────────────────────────
  function requireElchiKey(request) {
    const expected = Buffer.from(String(env.ELCHI_PARTNER_API_KEY ?? ''));
    const actual = Buffer.from(String(request.headers['x-api-key'] ?? ''));
    if (
      !expected.length ||
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    )
      throw new HttpError(401, 'X-Api-Key noto‘g‘ri');
  }

  function shipmentById(id) {
    const shipment = state.shipments.find((item) => item.shipment_id === id);
    if (!shipment) throw new HttpError(404, 'Posilka topilmadi');
    return shipment;
  }

  function createShipment(body) {
    for (const key of ['external_order_id', 'elchi_market_id', 'customer'])
      if (!body?.[key]) throw new HttpError(400, `${key} kerak`);
    if (!['center', 'address'].includes(body.where_deliver))
      throw new HttpError(400, 'where_deliver: center yoki address');
    const existing = state.shipments.find(
      (item) => item.external_order_id === body.external_order_id,
    );
    if (existing) return { ...existing, idempotent: true };
    const id = String(FIRST_ID + ++state.sequence);
    const shipment = {
      shipment_id: id,
      external_order_id: String(body.external_order_id),
      status: 'created',
      customer: body.customer,
      address: body.address ?? null,
      where_deliver: body.where_deliver,
      items: body.items ?? [],
      cod_amount: Number(body.cod_amount ?? 0),
      to_be_paid: Number(body.cod_amount ?? 0),
      elchi_fee: TARIFF[body.where_deliver],
      collected_from_customer: null,
      cod_collected: 0,
      extra_cost: 0,
      qr_code_token: `STUB-QR-${randomUUID()}`,
      tracking_url: publicUrl ? `${publicUrl}/#${id}` : null,
      created_at: new Date().toISOString(),
    };
    state.shipments.push(shipment);
    save();
    return shipment;
  }

  async function moveShipment(id, status) {
    const shipment = shipmentById(id);
    if (!(NEXT_STATUSES[shipment.status] ?? []).includes(status))
      throw new HttpError(
        409,
        `«${shipment.status}» dan «${status}» ga o‘tib bo‘lmaydi`,
      );
    const next = { ...shipment, status };
    if (status === 'sold') next.collected_from_customer = shipment.cod_amount;
    if (status === 'paid')
      next.cod_collected = Math.max(
        0,
        shipment.cod_amount - shipment.elchi_fee,
      );
    const result = await sendWebhook(
      '/webhooks/elchi',
      'x-elchi-signature',
      env.ELCHI_WEBHOOK_SECRET,
      {
        event: 'shipment.status_changed',
        event_id: `stub-${randomUUID()}`,
        external_order_id: shipment.external_order_id,
        shipment_id: id,
        status,
        cod_collected: next.cod_collected,
        market_paid_amount: next.cod_collected,
        collected_from_customer: next.collected_from_customer ?? 0,
        elchi_fee: ['sold', 'paid'].includes(status) ? shipment.elchi_fee : 0,
        cod_amount: shipment.cod_amount,
        occurred_at: new Date().toISOString(),
      },
    );
    // gateway qabul qilmasa stubda ham holat o'zgarmaydi — tugma qayta bosiladi
    Object.assign(shipment, next);
    save();
    return { shipment, webhook: result };
  }

  async function elchi(method, path, request, body, query) {
    requireElchiKey(request);
    if (method === 'GET' && path === '/partner/regions') return REGIONS;
    if (method === 'GET' && path === '/partner/districts') {
      const regionId = query.get('region_id');
      return DISTRICTS.filter(
        (item) => !regionId || item.region_id === regionId,
      );
    }
    if (method === 'GET' && path === '/partner/tariff')
      return {
        amount:
          TARIFF[
            query.get('where_deliver') === 'center' ? 'center' : 'address'
          ],
      };
    if (method === 'POST' && path === '/partner/markets')
      return { elchi_market_id: String(FIRST_ID + ++state.sequence) };
    if (method === 'POST' && path === '/partner/shipments')
      return createShipment(body);
    if (method === 'POST' && path === '/partner/shipments/status') {
      const ids = (body?.shipment_ids ?? []).map(String);
      const found = state.shipments.filter((s) => ids.includes(s.shipment_id));
      return {
        items: found,
        not_found: ids.filter((id) => !found.some((s) => s.shipment_id === id)),
        failed: [],
      };
    }
    const match = /^\/partner\/shipments\/([^/]+)(\/cancel)?$/.exec(path);
    if (match && method === 'GET' && !match[2])
      return shipmentById(decodeURIComponent(match[1]));
    if (match && method === 'POST' && match[2]) {
      const shipment = shipmentById(decodeURIComponent(match[1]));
      if (['sold', 'paid'].includes(shipment.status))
        throw new HttpError(409, 'Yetkazilgan posilka bekor qilinmaydi');
      shipment.status = 'cancelled';
      save();
      return shipment;
    }
    throw new HttpError(404, 'Elchi stub: bunday yo‘l yo‘q');
  }

  // ── Telefoniya ─────────────────────────────────────────────────────────────
  const calls = new Map();

  function startCall(body) {
    const callRef = String(body?.callRef ?? '');
    const customer = String(body?.customer ?? '');
    if (!callRef || !customer)
      throw new HttpError(400, 'callRef va customer kerak');
    const call = { timers: [], done: false };
    calls.set(callRef, call);
    const emit = (event) =>
      sendWebhook(
        '/webhooks/telephony',
        'x-telephony-signature',
        env.TELEPHONY_WEBHOOK_SECRET,
        {
          eventId: `stub-${randomUUID()}`,
          callRef,
          at: new Date().toISOString(),
          ...event,
        },
      ).catch((error) =>
        console.error(`[telefoniya] ${event.type}: ${error.message}`),
      );
    call.finish = async (endReason, answered) => {
      if (call.done) return;
      call.done = true;
      call.timers.forEach(clearTimeout);
      calls.delete(callRef);
      await emit({
        type: 'completed',
        endReason,
        ...(answered
          ? {
              answeredAt: answered.toISOString(),
              durationSeconds: Math.max(
                1,
                Math.round((Date.now() - answered.getTime()) / 1000),
              ),
            }
          : {}),
      });
      if (answered)
        await emit({ type: 'recording', recordingRef: `stub-${callRef}` });
    };
    const after = (steps, run) => {
      const timer = setTimeout(() => void run(), steps * callStepMs);
      timer.unref();
      call.timers.push(timer);
    };
    const failure = CALL_ENDINGS[customer.slice(-2)];
    after(1, () => emit({ type: 'status', status: 'RINGING_OPERATOR' }));
    after(2, () => emit({ type: 'status', status: 'RINGING_CUSTOMER' }));
    if (failure) after(4, () => call.finish(failure));
    else {
      after(3, () => {
        call.answeredAt = new Date();
        return emit({ type: 'status', status: 'CONNECTED' });
      });
      after(8, () => call.finish('ANSWERED', call.answeredAt));
    }
    return { providerCallId: `stub-${callRef}` };
  }

  async function telephony(method, path, body, response) {
    if (method === 'POST' && path === '/calls') return startCall(body);
    const hangup = /^\/calls\/([^/]+)\/hangup$/.exec(path);
    if (method === 'POST' && hangup) {
      const call = calls.get(decodeURIComponent(hangup[1]));
      if (call)
        await call.finish(
          call.answeredAt ? 'ANSWERED' : 'CANCELLED',
          call.answeredAt,
        );
      return {};
    }
    if (method === 'GET' && /^\/recordings\/[^/]+$/.test(path)) {
      const wav = silentWav();
      response.writeHead(200, {
        'content-type': 'audio/wav',
        'content-length': wav.length,
      });
      response.end(wav);
      return undefined;
    }
    throw new HttpError(404, 'Telefoniya stub: bunday yo‘l yo‘q');
  }

  // ── Kartaga to'lov ─────────────────────────────────────────────────────────
  function payout(method, path, body) {
    if (method === 'POST' && path === '/card-sessions') {
      if (!body?.sessionRef) throw new HttpError(400, 'sessionRef kerak');
      if (!publicUrl.startsWith('https://'))
        throw new HttpError(400, 'STUB_PUBLIC_URL https:// bo‘lishi kerak');
      state.cardSessions[body.sessionRef] = {
        returnUrl: body.returnUrl ?? null,
      };
      save();
      return {
        url: `${publicUrl}/card/${encodeURIComponent(body.sessionRef)}`,
      };
    }
    if (method === 'POST' && path === '/payouts') {
      if (!body?.payoutRef) throw new HttpError(400, 'payoutRef kerak');
      state.payouts[body.payoutRef] ??= {
        ...(String(body.cardToken).startsWith('stub-reject-')
          ? { status: 'FAILED', reason: 'Karta bloklangan (stub)' }
          : { status: 'SUCCESS' }),
        amount: body.amount,
        at: new Date().toISOString(),
      };
      save();
      return state.payouts[body.payoutRef];
    }
    const match = /^\/payouts\/([^/]+)$/.exec(path);
    if (method === 'GET' && match) {
      const found = state.payouts[decodeURIComponent(match[1])];
      if (!found) throw new HttpError(404, 'To‘lov topilmadi');
      return found;
    }
    throw new HttpError(404, 'To‘lov stubi: bunday yo‘l yo‘q');
  }

  async function bindCard(sessionRef, rejected) {
    const session = state.cardSessions[sessionRef];
    if (!session) throw new HttpError(404, 'Karta sessiyasi topilmadi');
    await sendWebhook(
      '/webhooks/payout',
      'x-payout-signature',
      env.PAYOUT_WEBHOOK_SECRET,
      {
        type: 'card.bound',
        eventId: `stub-${randomUUID()}`,
        sessionRef,
        cardToken: `stub-${rejected ? 'reject' : 'ok'}-${randomUUID()}`,
        mask: rejected ? '8600 **** **** 0002' : '8600 **** **** 0001',
        system: 'UZCARD',
        holderName: 'TEST KARTA',
      },
    );
    delete state.cardSessions[sessionRef];
    save();
    return session.returnUrl;
  }

  // ── Panel ──────────────────────────────────────────────────────────────────
  function panel() {
    const shipments = state.shipments
      .slice(-50)
      .reverse()
      .map(
        (
          s,
        ) => `<tr id="${escapeHtml(s.shipment_id)}"><td>${escapeHtml(s.shipment_id)}</td>
<td>${escapeHtml(s.external_order_id)}</td><td>${escapeHtml(s.customer?.phone)}</td>
<td>${escapeHtml(s.cod_amount)}</td><td><b>${escapeHtml(s.status)}</b></td><td>${(
          NEXT_STATUSES[s.status] ?? []
        )
          .map(
            (next) =>
              `<form method="post" action="/shipments/${encodeURIComponent(s.shipment_id)}"><button name="status" value="${escapeHtml(next)}">${escapeHtml(next)}</button></form>`,
          )
          .join(' ')}</td></tr>`,
      )
      .join('');
    const sms = state.sms
      .slice(0, 50)
      .map(
        (m) =>
          `<tr><td>${escapeHtml(m.at)}</td><td>${escapeHtml(m.recipient)}</td><td>${escapeHtml(m.body)}</td></tr>`,
      )
      .join('');
    return page(`<h1>Provayder stubi — test muhiti</h1>
<h2>Elchi posilkalari</h2><table><tr><th>ID</th><th>Buyurtma</th><th>Mijoz</th><th>COD</th><th>Holat</th><th>Keyingi holat</th></tr>${shipments}</table>
<h2>SMS (yangisi birinchi)</h2><table><tr><th>Vaqt</th><th>Raqam</th><th>Matn</th></tr>${sms}</table>`);
  }

  const page = (content) =>
    `<!doctype html><html lang="uz"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Provayder stubi</title>
<style>body{font:15px system-ui;margin:24px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px;text-align:left}form{display:inline}</style>${content}</html>`;

  async function route(request, response) {
    const url = new URL(request.url, 'http://stub');
    const { method } = request;
    const path = url.pathname;
    const json = (value) => {
      if (value === undefined) return; // javob allaqachon yozilgan (audio)
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const html = (value) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(value);
    };
    const redirect = (location) => {
      response.writeHead(303, { location });
      response.end();
    };
    const form =
      request.headers['content-type']?.split(';')[0] ===
      'application/x-www-form-urlencoded';
    const raw = method === 'POST' ? await readBody(request) : '';
    let body = null;
    if (form) body = Object.fromEntries(new URLSearchParams(raw));
    else if (raw)
      try {
        body = JSON.parse(raw);
      } catch {
        throw new HttpError(400, 'JSON noto‘g‘ri');
      }

    if (method === 'GET' && path === '/healthz') return json({ ok: true });
    if (path.startsWith('/elchi/'))
      return json(
        await elchi(method, path.slice(6), request, body, url.searchParams),
      );
    if (path.startsWith('/telephony/'))
      return json(await telephony(method, path.slice(10), body, response));
    if (path.startsWith('/payout/'))
      return json(payout(method, path.slice(7), body));
    if (method === 'POST' && path === '/sms') {
      state.sms.unshift({
        at: new Date().toISOString(),
        recipient: String(body?.recipient ?? ''),
        title: String(body?.title ?? ''),
        body: String(body?.body ?? ''),
      });
      state.sms.length = Math.min(state.sms.length, MAX_SMS);
      save();
      return json({ accepted: true });
    }

    if (method === 'GET' && path === '/control/sms') {
      const phone = url.searchParams.get('phone');
      return json(state.sms.filter((m) => !phone || m.recipient === phone));
    }
    if (method === 'GET' && path === '/control/shipments')
      return json(state.shipments);
    const control = /^\/control\/shipments\/([^/]+)\/status$/.exec(path);
    if (method === 'POST' && control)
      return json(
        await moveShipment(decodeURIComponent(control[1]), body?.status),
      );

    if (method === 'GET' && path === '/') return html(panel());
    const button = /^\/shipments\/([^/]+)$/.exec(path);
    if (method === 'POST' && button) {
      const id = decodeURIComponent(button[1]);
      await moveShipment(id, body?.status);
      return redirect(`/#${encodeURIComponent(id)}`);
    }
    const card = /^\/card\/([^/]+)$/.exec(path);
    if (card && method === 'GET')
      return html(
        page(`<h1>Karta ulash (test)</h1><p>Haqiqiy karta raqami kiritilmaydi.</p>
<form method="post"><button name="card" value="ok">Oddiy karta</button> <button name="card" value="reject">To‘lovni rad etadigan karta</button></form>`),
      );
    if (card && method === 'POST') {
      const back = await bindCard(
        decodeURIComponent(card[1]),
        body?.card === 'reject',
      );
      return /^https?:\/\//.test(back ?? '')
        ? redirect(back)
        : html(page('<h1>Karta ulandi</h1>'));
    }
    throw new HttpError(404, 'Bunday yo‘l yo‘q');
  }

  return createServer((request, response) => {
    route(request, response).catch((error) => {
      const status = error instanceof HttpError ? error.status : 500;
      if (status >= 500)
        console.error(`${request.method} ${request.url}`, error);
      if (response.headersSent) return response.destroy();
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: error.message }));
    });
  });
}

function loadState(file) {
  const empty = {
    sequence: 0,
    shipments: [],
    sms: [],
    payouts: {},
    cardSessions: {},
  };
  if (!file) return empty;
  try {
    return { ...empty, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch (error) {
    if (error.code === 'ENOENT') return empty;
    throw error;
  }
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Tana juda katta');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const port = Number(process.env.STUB_PORT ?? 4010);
  createProviderStub(process.env).listen(port, () =>
    console.log(`Provayder stubi: ${port}-port (faqat test muhiti)`),
  );
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => process.exit(0));
}
