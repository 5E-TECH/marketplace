import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { moneyFromDb, OrderTrailLedger } from '@app/common';
import { ReadQuery, readWithTimeout } from './remittance.service';

const iso = (d: Date | string | null | undefined) =>
  d ? new Date(d).toISOString() : null;

/**
 * BE-142 (FE-42 §5): bitta buyurtmaning ledger izi — faqat o‘qish, bitta REPEATABLE READ snapshot (8 s).
 * `finance.order.split` yozuv ID si va vaqtlarini bermaydi, shuning uchun alohida o‘qish:
 * - `entries` — vaqt tartibida, COD_CLEARING bilan (gateway ekranga chiqarmaydi, lekin yig‘indini tekshiradi);
 * - `balances` — yozuvi bor egali hisoblar qoldig‘i (kesh, o‘sha snapshotda);
 * - `remittance` — Elchi o‘tkazmasidagi shu buyurtmaning oxirgi qatori.
 */
@Injectable()
export class OrderTrailService {
  constructor(private readonly dataSource: DataSource) {}

  async trail(orderId: string): Promise<OrderTrailLedger> {
    const id = String(orderId ?? '');
    if (!/^\d{1,18}$/.test(id))
      throw new BadRequestException('orderId noto‘g‘ri');
    return readWithTimeout(this.dataSource, (q) => this.read(q, id));
  }

  private async read(q: ReadQuery, orderId: string): Promise<OrderTrailLedger> {
    const entries = await q<
      Array<{
        id: string;
        journalKind: string;
        account: string;
        ownerId: string | null;
        streamId: string | null;
        lineKind: string;
        amount: string;
        state: string;
        reversesEntryId: string | null;
        createdAt: Date;
        availableAt: Date | null;
        reversedAt: Date | null;
      }>
    >(
      `SELECT e.id::text AS id, j.kind AS "journalKind", a.type AS account, NULLIF(a.owner_id, '') AS "ownerId",
              j.stream_id AS "streamId", e.line_kind AS "lineKind", e.amount::text AS amount, e.state,
              e.reverses_entry_id::text AS "reversesEntryId", e.created_at AS "createdAt",
              e.available_at AS "availableAt", e.reversed_at AS "reversedAt"
         FROM finance.journal j
         JOIN finance.ledger_entry e ON e.journal_id = j.id
         JOIN finance.account a ON a.id = e.account_id
        WHERE j.order_id = $1
        ORDER BY e.created_at, e.id`,
      [orderId],
    );
    const balances = await q<
      Array<{ account: string; ownerId: string; available: string }>
    >(
      `SELECT a.type AS account, a.owner_id AS "ownerId", a.available_balance::text AS available
         FROM finance.account a
        WHERE a.owner_id <> ''
          AND a.id IN (SELECT e.account_id FROM finance.journal j
                         JOIN finance.ledger_entry e ON e.journal_id = j.id
                        WHERE j.order_id = $1)
        ORDER BY a.type, a.owner_id`,
      [orderId],
    );
    const [remittance] = await q<
      Array<{
        collected: string | null;
        elchiFee: string | null;
        refusalFee: string | null;
        paid: string | null;
        receivedAt: Date;
      }>
    >(
      `SELECT i.collected_from_customer::text AS collected, i.elchi_fee::text AS "elchiFee",
              i.refusal_fee::text AS "refusalFee", i.market_paid_amount::text AS paid, r.received_at AS "receivedAt"
         FROM finance.remittance_item i
         JOIN finance.elchi_remittance r ON r.id = i.remittance_id
        WHERE i.order_id = $1
        ORDER BY r.received_at DESC, i.id DESC
        LIMIT 1`,
      [orderId],
    );
    const money = (v: string | null) => (v == null ? null : moneyFromDb(v));
    return {
      entries: entries.map((e) => ({
        id: e.id,
        journalKind: e.journalKind,
        account: e.account,
        ownerId: e.ownerId,
        streamId: e.streamId,
        lineKind: e.lineKind,
        amount: moneyFromDb(e.amount),
        state: e.state,
        reversesEntryId: e.reversesEntryId,
        createdAt: iso(e.createdAt)!,
        availableAt: iso(e.availableAt),
        reversedAt: iso(e.reversedAt),
      })),
      balances: balances.map((b) => ({
        account: b.account,
        ownerId: b.ownerId,
        available: moneyFromDb(b.available),
      })),
      remittance: remittance
        ? {
            collected: money(remittance.collected),
            elchiFee: money(remittance.elchiFee),
            refusalFee: money(remittance.refusalFee),
            paid: money(remittance.paid),
            receivedAt: iso(remittance.receivedAt)!,
          }
        : null,
    };
  }
}
