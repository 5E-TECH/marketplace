import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  AdminLotReturnRequestDto,
  isCalendarDay,
  isLeadBigintId,
  LOT_RETURN_PICKUP_MAX_DAYS,
  LOT_RETURN_REJECT_REASON_MAX,
  LOT_RETURN_REJECT_REASON_MIN,
  LOT_RETURN_REJECTED_EVENT,
  LOT_RETURN_REQUEST_OPEN_STATUSES,
  LOT_RETURN_SCHEDULED_EVENT,
  LotReturnRejectedEvent,
  LotReturnRequestStatus,
  LotReturnScheduledEvent,
  plainText,
  returningRows,
  tashkentDate,
} from '@app/common';
import { recordOutboxEvent } from './inventory.helpers';
import {
  ADMIN_REQUEST_SELECT,
  adminRequestView,
  RequestRow,
} from './lot-return-request.service';
import { dmy } from './pdf-text';
import { actorIdOf, fieldError } from './wholesaler-return.input';

const REQUEST_NOT_FOUND = 'So‘rov topilmadi';
const AGGREGATE = 'lot_return_request';

/** So‘rov ID si: `7` yoki `RR-000007` [taklif]; noto‘g‘ri ko‘rinish ham «topilmadi» (404). */
export function requestIdOf(raw: unknown): string {
  const match = /^(?:RR-)?0*([1-9]\d{0,18})$/i.exec(String(raw ?? '').trim());
  const id = match?.[1];
  if (!id || !isLeadBigintId(id))
    throw new NotFoundException(REQUEST_NOT_FOUND);
  return id;
}

/** `YYYY-MM-DD` + n kalendar kuni. */
function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Olib ketish kuni: haqiqiy kalendar kuni, bugundan (Toshkent) 60 kungacha; aks holda 400 `details[pickupDate]`. */
export function pickupDateOf(
  raw: unknown,
  today: string = tashkentDate(new Date()),
): string {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw))
    throw fieldError('pickupDate', 'pickupDate — YYYY-MM-DD');
  if (!isCalendarDay(raw))
    throw fieldError('pickupDate', 'pickupDate — bunday kun yo‘q');
  const last = addDays(today, LOT_RETURN_PICKUP_MAX_DAYS);
  if (raw < today || raw > last)
    throw fieldError(
      'pickupDate',
      `pickupDate — ${dmy(today)} dan ${dmy(last)} gacha (bugundan ${LOT_RETURN_PICKUP_MAX_DAYS} kun)`,
    );
  return raw;
}

/** Rad etish sababi (TC4): boshqaruv belgilari olib tashlanadi, keyin 3…500 belgi; aks holda 400 `details[reason]`. */
export function rejectReasonOf(raw: unknown): string {
  const reason = typeof raw === 'string' ? plainText(raw) : '';
  if (reason.length < LOT_RETURN_REJECT_REASON_MIN)
    throw fieldError(
      'reason',
      `reason — rad etish sababini yozing (kamida ${LOT_RETURN_REJECT_REASON_MIN} belgi)`,
    );
  if (reason.length > LOT_RETURN_REJECT_REASON_MAX)
    throw fieldError(
      'reason',
      `reason — ${LOT_RETURN_REJECT_REASON_MAX} belgigacha`,
    );
  return reason;
}

interface LockedRequest {
  status: LotReturnRequestStatus;
  pickupDate: string | null;
}

/**
 * BE-57 (§4.6, R2, R5): admin qarori — olib ketish kunini belgilash (o‘zgartirish) va sabab bilan rad etish. Faqat ochiq
 * (`REQUESTED`/`SCHEDULED`) so‘rov; qulf — faqat so‘rov qatori (`FOR UPDATE`), akt qatorlari oddiy o‘qiladi, akt jadvali
 * hech qachon qulflanmaydi (akt tuzish ham avval so‘rovni qulflaydi — ikkalasi navbat bilan o‘tadi). Hodisa — o‘sha
 * tranzaksiyada outbox’ga (optovik kabineti); javob — admin ro‘yxatidagi qator.
 */
@Injectable()
export class LotReturnDecisionService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Kun belgilash: `REQUESTED` → `SCHEDULED` yoki `SCHEDULED` ning kunini o‘zgartirish (imzo kutayotgan aktda bo‘lsa
   * ham [taklif]). O‘sha kun qayta yuborilsa — o‘zgarishsiz, hodisasiz.
   */
  async schedule(input: {
    id?: unknown;
    pickupDate?: unknown;
    actorId?: unknown;
  }): Promise<AdminLotReturnRequestDto> {
    const id = requestIdOf(input?.id);
    const actorId = actorIdOf(input?.actorId);
    const pickupDate = pickupDateOf(input?.pickupDate);

    return this.dataSource.transaction(async (manager) => {
      const before = await lockOpenRequest(manager, id);
      if (
        before.status === LotReturnRequestStatus.SCHEDULED &&
        before.pickupDate === pickupDate
      )
        return adminRequestView(await adminRow(manager, id));

      const [updated] = returningRows<{ scheduledAt: Date }>(
        await manager.query(
          `UPDATE inventory.lot_return_request
              SET status = $2, pickup_date = $3::date, scheduled_by = $4, scheduled_at = now(), updated_at = now()
            WHERE id = $1
            RETURNING scheduled_at AS "scheduledAt"`,
          [id, LotReturnRequestStatus.SCHEDULED, pickupDate, actorId],
        ),
      );
      const row = await adminRow(manager, id);
      const event: LotReturnScheduledEvent = {
        ...eventBase(row),
        pickupDate,
        rescheduled: before.status === LotReturnRequestStatus.SCHEDULED,
        scheduledAt: new Date(updated.scheduledAt).toISOString(),
      };
      await recordOutboxEvent(manager, {
        aggregateType: AGGREGATE,
        aggregateId: id,
        eventType: LOT_RETURN_SCHEDULED_EVENT,
        payload: event,
      });
      return adminRequestView(row);
    });
  }

  /** Rad etish: sabab majburiy (TC4); imzo kutayotgan aktdagi so‘rov — 409 (avval akt bekor qilinadi). */
  async reject(input: {
    id?: unknown;
    reason?: unknown;
    actorId?: unknown;
  }): Promise<AdminLotReturnRequestDto> {
    const id = requestIdOf(input?.id);
    const actorId = actorIdOf(input?.actorId);
    const reason = rejectReasonOf(input?.reason);

    return this.dataSource.transaction(async (manager) => {
      await lockOpenRequest(manager, id);
      // akt qatorlari — oddiy o‘qish (R5): akt tuzish shu so‘rovni qulflab turadi, u tugagach bu yerda ko‘rinadi
      const current = await adminRow(manager, id);
      if (current.actId)
        throw new ConflictException(
          `So‘rov ${adminRequestView(current).actId} aktida — avval aktni bekor qiling`,
        );

      const [updated] = returningRows<{ rejectedAt: Date }>(
        await manager.query(
          `UPDATE inventory.lot_return_request
              SET status = $2, reject_reason = $3, rejected_by = $4, rejected_at = now(), updated_at = now()
            WHERE id = $1
            RETURNING rejected_at AS "rejectedAt"`,
          [id, LotReturnRequestStatus.REJECTED, reason, actorId],
        ),
      );
      const row = await adminRow(manager, id);
      const event: LotReturnRejectedEvent = {
        ...eventBase(row),
        reason,
        rejectedAt: new Date(updated.rejectedAt).toISOString(),
      };
      await recordOutboxEvent(manager, {
        aggregateType: AGGREGATE,
        aggregateId: id,
        eventType: LOT_RETURN_REJECTED_EVENT,
        payload: event,
      });
      return adminRequestView(row);
    });
  }
}

/** So‘rov qatori qulfi (faqat shu jadval, birlashmasiz): yo‘q — 404, ochiq emas — 409 «So‘rov holati: …». */
async function lockOpenRequest(
  manager: EntityManager,
  id: string,
): Promise<LockedRequest> {
  const [row] = (await manager.query(
    `SELECT x.status, to_char(x.pickup_date, 'YYYY-MM-DD') AS "pickupDate"
       FROM inventory.lot_return_request x
      WHERE x.id = $1
        FOR UPDATE OF x`,
    [id],
  )) as LockedRequest[];
  if (!row) throw new NotFoundException(REQUEST_NOT_FOUND);
  if (!LOT_RETURN_REQUEST_OPEN_STATUSES.includes(row.status))
    throw new ConflictException(`So‘rov holati: ${row.status}`);
  return row;
}

async function adminRow(
  manager: EntityManager,
  id: string,
): Promise<RequestRow> {
  const [row] = (await manager.query(
    `${ADMIN_REQUEST_SELECT} WHERE r.id = $1`,
    [id],
  )) as RequestRow[];
  if (!row) throw new NotFoundException(REQUEST_NOT_FOUND);
  return row;
}

function eventBase(row: RequestRow) {
  const view = adminRequestView(row);
  return {
    requestId: view.id,
    number: view.number,
    lotId: view.lotId,
    lotNumber: view.lotNumber,
    wholesalerId: view.wholesalerId,
    productName: view.productName,
    sku: view.sku,
    quantity: view.quantity,
  };
}
