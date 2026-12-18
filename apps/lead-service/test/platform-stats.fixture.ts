import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  LeadSource,
  LeadStatus,
} from '@app/common';
import { Lead, Stream } from '../src/entities';

/**
 * BE-46 platforma ko‘rsatkichlari ma’lumoti (platform-stats.integration.spec.ts dagi bilan bir xil; Toshkent,
 * 2026-12-01/02):
 * - sotuvchi 42: 20 klik, 10 lid — 1 yaroqsiz, 2 dublikat, 1 «Aloqa bo‘lmadi», 3 tasdiqlangan (L1, L2 — operator 41;
 *   L3 — 51), L1 va L3 yetkazildi, L2 rad (02.12);
 * - sotuvchi 43 (boshqa offer): 5 klik, 2 lid, M1 tasdiqlangan (51) va yetkazildi;
 * - urinishlar: L1 — 41 (10 daq), 51 (30 daq); L2 — 41 (20 daq); L3 — 51 (40 daq); yaroqsiz — 41 (5 daq).
 */
export async function seedPlatformStats(db: DataSource): Promise<void> {
  let phone = 0;
  const CREATED = '2026-12-01T05:00:00.000Z'; // 10:00 Toshkent
  const min = (m: number) =>
    new Date(Date.parse(CREATED) + m * 60_000).toISOString();
  const mkStream = (code: string, affiliateId: string, productId: string) =>
    db
      .getRepository(Stream)
      .save({ code, affiliateId, productId, salePrice: '189000' });
  const mkLead = async (
    stream: Stream,
    createdAt: string,
    status: LeadStatus = LeadStatus.NEW,
  ) => {
    const lead = await db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        source: LeadSource.LANDING,
        streamId: stream.id,
        affiliateId: stream.affiliateId,
        productId: stream.productId,
        name: 'Aziza Karimova',
        phoneE164: `+99890${String(2234567 + phone++).padStart(7, '0')}`,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
        salePrice: '189000',
        status,
      }),
    );
    await db.query(`UPDATE lead.lead SET created_at = $2 WHERE id = $1`, [
      lead.id,
      createdAt,
    ]);
    return lead;
  };
  const attempt = (lead: Lead, operatorId: string, at: string) =>
    db.query(
      `INSERT INTO lead.lead_attempt (lead_id, operator_id, outcome, created_at) VALUES ($1, $2, 'NO_ANSWER', $3)`,
      [lead.id, operatorId, at],
    );
  const confirm = (lead: Lead, operatorId: string) =>
    db.query(
      `UPDATE lead.lead SET status = 'CONFIRMED', confirmed_at = '2026-12-01T07:00:00Z', confirmed_by = $2
        WHERE id = $1`,
      [lead.id, operatorId],
    );
  const deliver = (lead: Lead) =>
    db.query(
      `UPDATE lead.lead SET delivered_at = '2026-12-02T09:00:00Z', expected_commission = 65000 WHERE id = $1`,
      [lead.id],
    );
  const clicks = (stream: Stream, n: number) =>
    db.query(
      `INSERT INTO lead.click (stream_id, created_at) SELECT $1, $2 FROM generate_series(1, $3)`,
      [stream.id, '2026-12-01T04:00:00Z', n],
    );

  const s42 = await mkStream('p42', '42', '501');
  const s43 = await mkStream('p43', '43', '502');
  await db.query(`UPDATE lead.stream SET created_at = '2026-11-01T00:00:00Z'`);
  await clicks(s42, 20);
  await clicks(s43, 5);
  const l1 = await mkLead(s42, CREATED);
  const l2 = await mkLead(s42, CREATED);
  const l3 = await mkLead(s42, CREATED);
  const invalid = await mkLead(s42, CREATED, LeadStatus.INVALID);
  await mkLead(s42, CREATED, LeadStatus.MERGED);
  await mkLead(s42, CREATED, LeadStatus.MERGED);
  await mkLead(s42, CREATED, LeadStatus.NO_CONTACT);
  for (let i = 0; i < 3; i++) await mkLead(s42, CREATED);
  const m1 = await mkLead(s43, '2026-12-01T06:00:00.000Z');
  await mkLead(s43, '2026-12-01T06:00:00.000Z');

  await attempt(l1, '41', min(10));
  await attempt(l1, '51', min(30));
  await attempt(l2, '41', min(20));
  await attempt(l3, '51', min(40));
  await attempt(invalid, '41', min(5));
  await confirm(l1, '41');
  await confirm(l2, '41');
  await confirm(l3, '51');
  await confirm(m1, '51');
  await deliver(l1);
  await deliver(l3);
  await deliver(m1);
  await db.query(
    `UPDATE lead.lead SET refused_at = '2026-12-02T09:00:00Z' WHERE id = $1`,
    [l2.id],
  );
}
