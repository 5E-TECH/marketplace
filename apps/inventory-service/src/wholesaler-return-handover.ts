import { ConflictException, NotFoundException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  LotReturnRequestStatus,
  returningRows,
  WHOLESALER_RETURN_ACT_HANDED_EVENT,
  WholesalerReturnActHandedEvent,
  WholesalerReturnActStatus,
  WholesalerReturnHandoverResult,
  WholesalerReturnLineSource,
} from '@app/common';
import { recordOfferOutOfStock, recordOutboxEvent } from './inventory.helpers';
import { blockedByVariant } from './stock-lots';
import { ACT_NOT_FOUND, HandoverActInput } from './wholesaler-return.input';
import {
  applyHandoverLines,
  HandoverLine,
  lineIdOf,
  SourceState,
} from './wholesaler-return-handover-stock';
import { lockSourceRows, returnedQtyJoin } from './wholesaler-return.queries';
import { assertScansMatch } from './wholesaler-return-scans';
import { compareIds, loadActView } from './wholesaler-return.view';
import { WholesalerStockService } from './wholesaler-stock.service';

/*
 * BE-57 (§4.3, R4, R5, R7, R14, R19): vakilga topshirish — bitta tranzaksiya (servis ochadi). Tartib:
 * 1) akt `FOR UPDATE`: yo‘q — 404, bekor qilingan — 409, topshirilgan — o‘z holicha (`transitioned: false`; skan
 *    tekshiruvi, harakat va hodisasiz — TC3);
 * 2) skanlar akt bilan aynan mos (hech narsa o‘zgarishidan oldin) — aks holda 409;
 * 3) manba qatorlari qulfi (R5 — akt tuzish bilan bir tartib), keyin alohida o‘qish: topshirilgan + shu akt ≤ brak
 *    (so‘rovda — so‘rov soni), so‘rov hali `SCHEDULED`;
 * 4) qoldiq va harakatlar — `wholesaler-return-handover-stock` (brak: qoldiq o‘zgarmaydi, harakat −q; qaytarib olish:
 *    R4 qoidasi, omborda −q, partiyadan hisobdan chiqarish, harakat −q), so‘rovlar `DONE`;
 * 5) akt `HANDED` (tozalangan vakil, ishonchnoma, e’tiroz), «Offer qoldig‘i tugadi» — faqat sotuvga yaroqli qoldiq
 *    shu topshirishda > 0 dan ≤ 0 ga tushgan variantlar uchun, outbox `act-handed`.
 * Har qanday 409 — hammasi joyida qoladi (qoldiq, partiyalar, brak, so‘rovlar, akt). Hech qachon 422 emas.
 */

const LINE = 'inventory.wholesaler_return_act_line';

async function handoverLines(
  manager: EntityManager,
  actId: string,
): Promise<HandoverLine[]> {
  const rows = (await manager.query(
    `SELECT l.id::text, l.source, l.source_id::text AS "sourceId", l.variant_id::text AS "variantId",
            l.scan_code AS "scanCode", l.quantity, l.shipment_item_id::text AS "shipmentItemId",
            l.stock_lot_id::text AS "stockLotId"
       FROM ${LINE} l WHERE l.act_id = $1 ORDER BY l.id`,
    [actId],
  )) as HandoverLine[];
  return rows.map((row) => ({ ...row, quantity: Number(row.quantity) }));
}

/**
 * R5: manba qatorlari qulfi (jadvalma-jadval, `FOR NO KEY UPDATE`), keyin alohida o‘qish — topshirilgan dona hisobi
 * `wholesaler-return.queries` bo‘lagidan (R8). Invariant: topshirilgan + shu akt ≤ brak / so‘rov soni; so‘rov hali
 * `SCHEDULED`. Aks holda — 409.
 */
async function verifySources(
  manager: EntityManager,
  actId: string,
  lines: HandoverLine[],
): Promise<Map<string, SourceState>> {
  const ids = {
    [WholesalerReturnLineSource.INBOUND]: [] as string[],
    [WholesalerReturnLineSource.RETURN]: [] as string[],
    [WholesalerReturnLineSource.LOT_RETURN]: [] as string[],
  };
  for (const line of lines) ids[line.source].push(line.sourceId);
  for (const list of Object.values(ids)) list.sort(compareIds);
  await lockSourceRows(manager, ids);

  const { INBOUND, RETURN, LOT_RETURN } = WholesalerReturnLineSource;
  const rows = (await manager.query(
    `SELECT l.id::text AS "lineId", COALESCE(i.defective_qty, 0)::int AS total, rt.qty AS returned,
            NULL::text AS status, NULL::text AS "wholesalerId", NULL::text AS "productId"
       FROM ${LINE} l
       JOIN inventory.inbound_shipment_item i ON i.id = l.source_id
       ${returnedQtyJoin(INBOUND, 'rt', 'l.source_id')}
      WHERE l.act_id = $1 AND l.source = '${INBOUND}'
     UNION ALL
     SELECT l.id::text, r.defective_qty::int, rt.qty, NULL::text, NULL::text, NULL::text
       FROM ${LINE} l
       JOIN inventory.return_inspection r ON r.id = l.source_id
       ${returnedQtyJoin(RETURN, 'rt', 'l.source_id')}
      WHERE l.act_id = $1 AND l.source = '${RETURN}'
     UNION ALL
     SELECT l.id::text, q.quantity::int, rt.qty, q.status, q.wholesaler_id::text, i.product_id::text
       FROM ${LINE} l
       JOIN inventory.lot_return_request q ON q.id = l.source_id
       JOIN inventory.inbound_shipment_item i ON i.id = q.shipment_item_id
       ${returnedQtyJoin(LOT_RETURN, 'rt', 'l.source_id')}
      WHERE l.act_id = $1 AND l.source = '${LOT_RETURN}'`,
    [actId],
  )) as SourceState[];
  const states = new Map(
    rows.map((row) => [
      row.lineId,
      { ...row, total: Number(row.total), returned: Number(row.returned) },
    ]),
  );
  for (const line of lines) {
    const lineId = lineIdOf(line);
    const state = states.get(line.id);
    if (!state)
      throw new ConflictException(`Qator manbasi topilmadi: ${lineId}`);
    if (
      line.source === LOT_RETURN &&
      state.status !== LotReturnRequestStatus.SCHEDULED
    )
      throw new ConflictException(
        `So‘rov holati ${state.status} — topshirib bo‘lmaydi: ${lineId}`,
      );
    if (state.returned >= state.total)
      throw new ConflictException(
        `Qator allaqachon optovikka topshirilgan: ${lineId}`,
      );
    if (state.returned + line.quantity > state.total)
      throw new ConflictException(
        `Aktdagi son qolganidan ko‘p: ${lineId} — ${state.total - state.returned} dona qolgan, aktda ${line.quantity}`,
      );
  }
  return states;
}

/** Topshirish (servis tranzaksiyasi ichida). */
export async function handOverAct(
  manager: EntityManager,
  stockService: WholesalerStockService,
  input: HandoverActInput,
): Promise<WholesalerReturnHandoverResult> {
  const [act] = (await manager.query(
    `SELECT id::text, status, wholesaler_id::text AS "wholesalerId"
       FROM inventory.wholesaler_return_act WHERE id = $1 FOR UPDATE`,
    [input.id],
  )) as Array<{
    id: string;
    status: WholesalerReturnActStatus;
    wholesalerId: string;
  }>;
  if (!act) throw new NotFoundException(ACT_NOT_FOUND);
  if (act.status === WholesalerReturnActStatus.CANCELLED)
    throw new ConflictException('Akt bekor qilingan');
  if (act.status === WholesalerReturnActStatus.HANDED)
    return {
      act: (await loadActView(manager, act.id))!,
      transitioned: false,
    };

  const lines = await handoverLines(manager, act.id);
  assertScansMatch(lines, input.scans);
  const sources = await verifySources(manager, act.id, lines);
  const { requestIds, depleted, warehouseId } = await applyHandoverLines(
    manager,
    stockService,
    { actId: act.id, actorId: input.actorId, lines, sources },
  );

  if (requestIds.length) {
    const done = returningRows<{ id: string }>(
      await manager.query(
        `UPDATE inventory.lot_return_request
            SET status = $2, done_at = now(), updated_at = now()
          WHERE id = ANY($1::bigint[]) AND status = $3
          RETURNING id::text`,
        [
          requestIds,
          LotReturnRequestStatus.DONE,
          LotReturnRequestStatus.SCHEDULED,
        ],
      ),
    );
    // qulf ostida tekshirilgan — farq bo‘lsa tranzaksiya bekor bo‘lsin
    if (done.length !== requestIds.length)
      throw new ConflictException(
        'So‘rov holati o‘zgardi — qayta urinib ko‘ring',
      );
  }
  const [handed] = returningRows<{ handedAt: Date }>(
    await manager.query(
      `UPDATE inventory.wholesaler_return_act
          SET status = $2, handed_by = $3, handed_at = now(), representative = $4, proxy_no = $5,
              objection = $6, updated_at = now()
        WHERE id = $1 AND status = $7
        RETURNING handed_at AS "handedAt"`,
      [
        act.id,
        WholesalerReturnActStatus.HANDED,
        input.actorId,
        input.representative,
        input.proxyNo,
        input.objection,
        WholesalerReturnActStatus.AWAITING_SIGNATURE,
      ],
    ),
  );
  // BE-47: qaytarib olishdan keyin sotuvga yaroqli qoldiq tugagan bo‘lsa — «Offer qoldig‘i tugadi» (outbox)
  if (depleted.length)
    await recordOfferOutOfStock(
      manager,
      depleted,
      warehouseId,
      blockedByVariant,
    );

  const view = (await loadActView(manager, act.id))!;
  const event: WholesalerReturnActHandedEvent = {
    actId: act.id,
    number: view.number,
    wholesalerId: act.wholesalerId,
    totalQuantity: view.totalQuantity,
    defectQuantity: view.defectQuantity,
    lotReturnQuantity: view.lotReturnQuantity,
    requestIds,
    handedAt: new Date(handed.handedAt).toISOString(),
  };
  await recordOutboxEvent(manager, {
    aggregateType: 'wholesaler_return_act',
    aggregateId: act.id,
    eventType: WHOLESALER_RETURN_ACT_HANDED_EVENT,
    payload: event,
  });
  return { act: view, transitioned: true };
}
