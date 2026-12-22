#!/usr/bin/env node
/**
 * BE-129 TC2: QA-01 zanjiri test muhitida, faqat API va provayder stubi orqali:
 * sotuvchi ro'yxati (SMS kod) → sahifa → lid → qo'ng'iroq → tasdiq → buyurtma → posilka (stub) → ombor → yetkazildi →
 * taqsimot (moliya hisoblari) → Elchi o'tkazmasi.
 *
 *   sh scripts/staging/compose.sh run --rm --no-deps tools node scripts/staging/qa01-chain.mjs
 *
 * Avval seed yurgan bo'lishi kerak. Har yurgizish yangi test sotuvchi, operator va buyurtma yaratadi (1–2 daqiqa: hodisalar navbat orqali yuradi).
 */
import { randomBytes, randomInt } from 'node:crypto';
import {
  apiClient,
  assertStaging,
  connectDatabase,
  openSession,
  runMain,
  SEED_CONTRACT,
  SEED_PRODUCT,
  SEED_TIN,
  StagingError,
  stubClient,
  waitFor,
} from './client.mjs';

const step = (text) => console.log(`✓ ${text}`);

function expect(condition, message) {
  if (!condition) throw new StagingError(message);
}

/** O'ylab topilgan raqam: SMS baribir faqat stubga boradi. Oxiri 10–99 — telefoniya stubida suhbat bo'ladi. */
const testPhone = () =>
  `+99890${String(randomInt(100_000)).padStart(5, '0')}${randomInt(10, 100)}`;

async function registerAffiliate(env, api, stub) {
  const phone = testPhone();
  const [offer, consent] = await Promise.all(
    ['affiliate-offer', 'personal-data-consent'].map((type) =>
      api('GET', `/legal/documents/${type}`),
    ),
  );
  await api('POST', '/auth/otp/send', { phone, purpose: 'REGISTER' });
  const code = await waitFor('Ro‘yxat SMS kodi', async () => {
    const [sms] = await stub(
      'GET',
      `/control/sms?phone=${encodeURIComponent(phone)}`,
    );
    return /^(\d{6}) /.exec(sms?.body ?? '')?.[1];
  });
  const { registrationToken } = await api('POST', '/auth/otp/verify', {
    phone,
    purpose: 'REGISTER',
    code,
  });
  return openSession(env, '/auth/register/affiliate', {
    registrationToken,
    offerVersion: offer.version,
    consentVersion: consent.version,
  });
}

async function createOperator(env, admin) {
  const phone = testPhone();
  const password = randomBytes(12).toString('hex');
  const member = await admin('POST', '/admin/team', {
    name: 'TEST operator (staging)',
    phone,
    role: 'OPERATOR_LEAD',
    password,
  });
  await admin('PUT', `/admin/operators/${member.id}/phone`, {
    kind: 'EXTENSION',
    // bitta telefon — bitta operator
    value: String(randomInt(100_000, 1_000_000)),
  });
  return openSession(env, '/auth/login', { phone, password });
}

async function main(env) {
  assertStaging(env);
  const stub = stubClient(env);
  const admin = await openSession(env, '/auth/login', {
    phone: env.SEED_ADMIN_PHONE,
    password: env.SEED_ADMIN_PASSWORD,
  });
  const guest = apiClient(env);

  const db = await connectDatabase(env);
  let offer;
  try {
    const { rows } = await db.query(
      `SELECT p.id, p.shop_id AS "wholesalerId",
              (SELECT coalesce(v.barcode, v.sku) FROM catalog.product_variant v
                WHERE v.product_id = p.id AND v.is_active AND NOT v.is_deleted ORDER BY v.id LIMIT 1) AS "scanCode"
         FROM catalog.product p JOIN catalog.shop w ON w.id = p.shop_id
        WHERE (w.contract_number = $1 OR w.tin = $2) AND p.name = $3 AND NOT p.is_deleted`,
      [SEED_CONTRACT, SEED_TIN, SEED_PRODUCT],
    );
    offer = rows[0];
  } finally {
    await db.end();
  }
  expect(offer, 'Test offer yo‘q — avval seed.mjs ni yurgizing');

  const affiliate = await registerAffiliate(env, guest, stub);
  step('sotuvchi SMS kod bilan ro‘yxatdan o‘tdi');

  const stream = await affiliate('POST', '/affiliate/streams', {
    productId: String(offer.id),
  });
  const landing = await guest('GET', `/landing/${stream.code}`);
  expect(landing.state === 'OPEN', `Sahifa ochiq emas: ${landing.state}`);
  step(`sahifa ochildi: ${stream.code}`);

  const regions = await guest('GET', '/regions/tree');
  const region = regions.find((item) => item.districts?.length);
  const customer = testPhone();
  const address = {
    regionSoato: region.satoCode,
    districtSoato: region.districts[0].satoCode,
    addressLine: 'TEST ko‘chasi, 1-uy',
    whereDeliver: 'CENTER',
  };
  const { leadId } = await guest('POST', '/leads', {
    code: stream.code,
    name: 'TEST mijoz',
    phone: customer,
    consentVersion: 'staging',
    ...address,
  });
  step(`lid tushdi: ${leadId}`);

  const operator = await createOperator(env, admin);
  await operator('PUT', '/operator/state', { state: 'ONLINE' });
  const lead = await operator('POST', '/operator/leads/next');
  expect(
    String(lead.id) === String(leadId),
    `Navbatdan boshqa lid keldi (${lead.id}): navbatda eski test lidlari bor — ularni yoping va qayta urinib ko‘ring`,
  );
  const call = await operator('POST', `/operator/leads/${leadId}/call`);
  await waitFor('Qo‘ng‘iroq (telefoniya stubi)', async () => {
    const current = await operator('GET', `/operator/calls/${call.id}`);
    return current.endReason === 'ANSWERED';
  });
  step('operator mijoz bilan gaplashdi (telefoniya stubi)');

  await operator('PATCH', `/operator/leads/${leadId}/address`, address);
  await operator('POST', `/operator/leads/${leadId}/result`, {
    outcome: 'CONFIRMED',
  });
  await operator('PUT', '/operator/state', { state: 'OFFLINE' });
  step('operator tasdiqladi');

  const task = await waitFor('Buyurtma va Elchi posilkasi', async () => {
    const tomorrow = new Date(Date.now() + 29 * 3_600_000)
      .toISOString()
      .slice(0, 10);
    const list = await admin('GET', `/warehouse/pick-list?date=${tomorrow}`);
    const shipments = await stub('GET', '/control/shipments');
    const parcel = shipments.find((item) => item.customer?.phone === customer);
    return (
      parcel &&
      list.items.find((item) => item.parcel.shipmentId === parcel.shipment_id)
    );
  });
  const { orderId } = task;
  const { shipmentId, qrCodeToken } = task.parcel;
  step(`buyurtma ${task.orderNumber}, posilka ${shipmentId} (Elchi stubi)`);

  await admin('POST', `/warehouse/tasks/${task.taskId}/scan`, {
    code: offer.scanCode,
  });
  await admin('POST', `/warehouse/tasks/${task.taskId}/pack`);
  await admin('POST', '/warehouse/handover-acts', { qrTokens: [qrCodeToken] });
  step('ombor: yig‘ildi, qadoqlandi, Elchi’ga topshirildi');

  const parcelStatus = (status) =>
    stub('POST', `/control/shipments/${shipmentId}/status`, { status });
  const orderStatus = (status) =>
    waitFor(`Buyurtma holati ${status}`, async () => {
      const order = await admin('GET', `/admin/orders/${orderId}`);
      return order.status === status && order;
    });
  await parcelStatus('received');
  await parcelStatus('on the road');
  await orderStatus('IN_TRANSIT');
  await parcelStatus('sold');
  await orderStatus('DELIVERED');
  step('posilka yetkazildi (Elchi webhooki)');

  const { id: affiliateId } = await affiliate('GET', '/auth/me');
  const accounts = [
    ['AFFILIATE', affiliateId, 'sotuvchi'],
    ['WHOLESALER', offer.wholesalerId, 'optovik'],
    ['CALL_CENTER', '-', 'call-markaz'],
    ['PLATFORM_SERVICE', '-', 'platforma'],
  ];
  const shares = {};
  for (const [type, owner, label] of accounts)
    shares[label] = await waitFor(`Taqsimot: ${label}`, async () => {
      const { items } = await admin(
        'GET',
        `/admin/finance/accounts/${type}/${owner}/entries?journalKind=ORDER_DELIVERED&search=${orderId}`,
      );
      return items.reduce((sum, entry) => sum + entry.amount, 0);
    });
  const overview = await admin('GET', '/admin/finance/accounts');
  expect(overview.totals.zeroSum, 'Moliya hisoblari jami 0 emas');
  step(
    `taqsimot: ${Object.entries(shares)
      .map(([label, amount]) => `${label} ${amount}`)
      .join(', ')} so‘m (jami hisoblar 0)`,
  );

  await parcelStatus('paid');
  await orderStatus('REMITTED');
  step('Elchi pulni o‘tkazdi');

  const sms = await stub(
    'GET',
    `/control/sms?phone=${encodeURIComponent(customer)}`,
  );
  expect(sms.length >= 3, `Mijozga ${sms.length} ta SMS keldi (3 kutilgan)`);
  step(`mijozga ${sms.length} ta SMS (stub)`);
  console.log(
    `QA-01 zanjiri o‘tdi: lid ${leadId}, buyurtma ${task.orderNumber}`,
  );
}

await runMain(main);
