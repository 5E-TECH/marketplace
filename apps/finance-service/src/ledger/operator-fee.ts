import { Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  FinanceSettingKey,
  isLeadBigintId,
  moneyFromDb,
  OrderStatusChangedEvent,
} from '@app/common';

const logger = new Logger('OperatorFee');

/** `at` paytida amaldagi sozlama; kiritilmagan bo‘lsa — null. */
export async function settingAt(
  manager: Pick<EntityManager, 'query'>,
  key: FinanceSettingKey,
  at: string | Date,
): Promise<number | null> {
  const [row] = (await manager.query(
    `SELECT value::text AS value FROM finance.setting
      WHERE key = $1 AND effective_from <= $2::timestamptz
      ORDER BY effective_from DESC LIMIT 1`,
    [key, at],
  )) as Array<{ value: string }>;
  return row ? moneyFromDb(row.value) : null;
}

/** Buyurtma haqi: sozlama, lekin buyurtmaning o‘z «Qo‘ng‘iroq markazi» qatoridan ko‘p emas. */
export function operatorFeeAmount(
  setting: number | null,
  event: Pick<OrderStatusChangedEvent, 'items'>,
): number {
  const callCenter = event.items.reduce(
    (sum, item) => sum + (item.split?.callCenterFee ?? 0),
    0,
  );
  return Math.min(setting ?? 0, callCenter);
}

/**
 * BE-81: yetkazilgan buyurtmani operator tasdiqlagan bo‘lsa — haq qarori (`operator_fee`, PENDING) taqsimot bilan bitta
 * tranzaksiyada yoziladi: summa shu paytdagi sozlama bo‘yicha muhrlanadi. Operator YaTT ekani keyin identity dan
 * aniqlanadi (`OperatorFeeService`) — u javob bermasa ham taqsimot kechikmaydi, haq yo‘qolmaydi. Sozlama 0 — qator yo‘q.
 */
export async function recordOperatorFee(
  manager: EntityManager,
  event: OrderStatusChangedEvent,
): Promise<void> {
  if (event.confirmedBy === null) return; // mijoz SMS havola bilan tasdiqlagan — operator yo‘q
  const setting = await settingAt(
    manager,
    FinanceSettingKey.OPERATOR_ORDER_FEE,
    event.occurredAt,
  );
  if (event.confirmedBy === undefined) {
    // eski checkout hodisasi: haq yoqilgan bo‘lsa bu — yo‘qolgan haq, izsiz qolmasin
    if (setting)
      logger.error(
        `Buyurtma ${event.orderId}: hodisada tasdiqlagan operator yo‘q (eski checkout-service?) — YaTT operator haqi yozilmadi`,
      );
    return;
  }
  const operatorId = String(event.confirmedBy);
  if (!isLeadBigintId(operatorId)) {
    logger.error(
      `Buyurtma ${event.orderId}: confirmedBy noto‘g‘ri (${operatorId}) — operator haqi yozilmadi`,
    );
    return;
  }
  const amount = operatorFeeAmount(setting, event);
  if (amount <= 0) return;
  const confirmedAt = Date.parse(String(event.confirmedAt));
  await manager.query(
    `INSERT INTO finance.operator_fee (order_id, operator_id, confirmed_at, delivered_at, amount)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (order_id) DO NOTHING`,
    [
      String(event.orderId),
      operatorId,
      Number.isNaN(confirmedAt) ? event.occurredAt : new Date(confirmedAt),
      event.occurredAt,
      amount,
    ],
  );
}
