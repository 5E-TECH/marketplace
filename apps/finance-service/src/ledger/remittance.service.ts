import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AwaitingDayDto,
  AwaitingItemsQueryDto,
  ErrorCode,
  LateSummaryDto,
  moneyFromDb,
  moneyOrNull,
  RemittanceDayDto,
  RemittanceItemDto,
  RemittanceItemFilter,
  RemittanceItemPageDto,
  RemittanceItemsQueryDto,
  RemittanceViewState,
  tashkentDate,
} from '@app/common';

const ID = /^\d{1,19}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;
const MAX_DAYS = 366;
/** `timestamptz` ustun → Toshkent kalendar kuni (SQL ifodasi); BE-62 Elchi hisobi ham shu qoida bilan. */
export const TASHKENT_DATE = (col: string) =>
  `(${col} AT TIME ZONE 'Asia/Tashkent')::date`;

/** FE-19 §4: «yetkazilganiga 2 kundan oshgan» — yakunlangan kundan beri ≥ 3 Toshkent kalendar kuni [taklif]. */
export const LATE_AFTER_DAYS = 2;
/**
 * R8, F3: bitta sverka o‘qish so‘rovining UMUMIY muddati (ms) — gateway 10 s da 504 beradi, so‘rov bazada undan
 * keyin ishlab qolmasin. Har statementga emas, butun so‘rovga (hamma statementlar bitta muddatni bo‘lishadi).
 */
export const READ_BUDGET_MS = 8_000;
/** F3: muddatgacha shundan kam (ms) qolgan bo‘lsa keyingi statement boshlanmaydi — darhol 503. */
export const READ_MIN_STATEMENT_MS = 50;

/**
 * G6 (FE-19 review 2): sverka kunlarining quyi chegarasi. Undan oldingi kun — 400: PostgreSQL da 0-yil yo‘q
 * (`'0000-01-01'::date` — 22008, foydalanuvchiga 500 «Ichki xato» borardi), tizimda 2000-yildan oldingi ma’lumot
 * ham yo‘q.
 */
export const MIN_DAY = '2000-01-01';

export function validDay(value: unknown, field: string): string {
  const s = String(value ?? '');
  const d = new Date(`${s}T00:00:00Z`);
  if (
    !DAY.test(s) ||
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== s
  )
    throw new BadRequestException(`${field}: YYYY-MM-DD sana kerak`);
  if (s < MIN_DAY)
    throw new BadRequestException(
      `${field}: ${MIN_DAY} dan oldingi sana qabul qilinmaydi`,
    );
  return s;
}

export function validRange(from: unknown, to: unknown): [string, string] {
  const f = validDay(from, 'from');
  const t = validDay(to, 'to');
  if (f > t) throw new BadRequestException('from > to');
  if (
    (Date.parse(`${t}T00:00:00Z`) - Date.parse(`${f}T00:00:00Z`)) / 86_400_000 +
      1 >
    MAX_DAYS
  )
    throw new BadRequestException(`Davr ${MAX_DAYS} kundan oshmasin`);
  return [f, t];
}

/**
 * Sverka o‘qishidagi bitta statement (F3): `readWithTimeout` ichida, so‘rovning umumiy muddatigacha qolgan vaqt
 * bilan (`statement_timeout`) va o‘sha snapshotdan.
 */
export type ReadQuery = <R = unknown>(
  sql: string,
  params?: unknown[],
) => Promise<R>;

export interface ReadOptions {
  /** Umumiy muddat, ms (default `READ_BUDGET_MS`). */
  budgetMs?: number;
  /** Muddat soati (ms, monoton) — default `performance.now()`; testlarda almashtiriladi. */
  clock?: () => number;
}

/**
 * Sverka o‘qishi muddatdan oshdi — 503 (bitta joyda: statement vaqti tugashi 57014, muddat tugab qolishi va eksportda
 * fayl yozishdan oldingi muddat). F4: `errorCode` RECONCILIATION_TIMEOUT — `RpcHttpExceptionFilter` uni RMQ orqali
 * gateway’ga o‘tkazadi (`sendRpc` 5xx matnini umumiy xabarga almashtiradi, kod esa qoladi); gateway shu kod bo‘yicha
 * foydalanuvchiga «davrni qisqartiring» xabarini beradi.
 */
export function readTimeoutError(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    message:
      'Sverka so‘rovi juda uzoq davom etdi — davrni qisqartirib, qayta urinib ko‘ring',
    errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
  });
}

/**
 * R8, F3: bitta sverka o‘qish so‘rovi = bitta REPEATABLE READ tranzaksiya (bitta snapshot) va bitta muddat
 * (`budgetMs`, hisob chaqirilgan paytdan — pooldan ulanish kutish ham kiradi). `work` statementlarni faqat `q`
 * orqali yuboradi: har biridan oldin `SET LOCAL statement_timeout` = muddatgacha qolgan ms; `READ_MIN_STATEMENT_MS`
 * dan kam qolsa — statement yuborilmaydi, 503. Statement vaqti tugasa (57014) ham shu 503: davrni qisqartirib yoki
 * birozdan so‘ng qayta urinish mumkin.
 * G1: tranzaksiyada JIT o‘chiq (`SET LOCAL jit = off`) — bu o‘qishlar ~100k qatorgacha; JIT kompilyatsiyasi (katta
 * davrda 0,3–0,9 s) bajarilishdan ko‘p vaqt oladi, natijaga ta’siri yo‘q.
 */
export async function readWithTimeout<T>(
  dataSource: DataSource,
  work: (q: ReadQuery) => Promise<T>,
  options: ReadOptions = {},
): Promise<T> {
  const clock = options.clock ?? (() => performance.now());
  const deadline = clock() + (options.budgetMs ?? READ_BUDGET_MS);
  try {
    return await dataSource.transaction('REPEATABLE READ', async (m) => {
      await m.query('SET LOCAL jit = off');
      return work(async (sql: string, params?: unknown[]) => {
        const left = Math.floor(deadline - clock());
        if (!(left >= READ_MIN_STATEMENT_MS)) throw readTimeoutError();
        await m.query(`SET LOCAL statement_timeout = ${left}`);
        return m.query(sql, params) as Promise<never>;
      });
    });
  } catch (e) {
    const code =
      (e as { code?: string })?.code ??
      (e as { driverError?: { code?: string } })?.driverError?.code;
    if (code === '57014') throw readTimeoutError();
    throw e;
  }
}

const PROBLEM = (matchState: string) =>
  `${matchState} IN ('PARTIAL','MISMATCH')`;
const RANGE_FROM = (col: string) =>
  `($1::date IS NULL OR ${col} >= ($1::date)::timestamp AT TIME ZONE 'Asia/Tashkent')`;
const RANGE_TO = (col: string) =>
  `($2::date IS NULL OR ${col} < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent')`;

/**
 * Sverka qatorlari qaysi buyurtmalardan (`ri` — `finance.remittance_item`): oraliqda biror o‘tkazma qatori bor
 * buyurtmalar yoki `orders` (nomzodlar subquery si), `orderParam` — bitta buyurtma. `remittanceOrdersSql` va
 * `boardDaysSql` bir xil to‘plamdan o‘qiydi.
 */
function scopeWhere(orderParam?: string, orders?: string): string {
  const scope =
    orders ??
    `SELECT order_id FROM finance.remittance_item
          WHERE ${RANGE_FROM('created_at')} AND ${RANGE_TO('created_at')}`;
  return `ri.order_id IN (
         ${scope})${
           orderParam
             ? `
         AND ri.order_id = ${orderParam}`
             : ''
         }`;
}

/**
 * Sverka — buyurtma bo‘yicha bitta qator. Buyurtma o‘zining **oxirgi** o‘tkazma kunida chiqadi (bir buyurtma bir
 * nechta kunda takror sanalmaydi; Elchi summalari — jami snapshot, oxirgi qatordan).
 * - Farq va holat «e’tibordagi» qatordan: avval hal qilinmagan PARTIAL/MISMATCH (eng yangisi), keyin hal
 *   qilingani, bo‘lmasa oxirgi qator. BE-22 odatda farqni buyurtmaning hamma qatorlariga bir xil yozadi; buyurtma
 *   MATCHED bo‘lgandan keyin kelgan qatorlarga esa alohida (ortiqcha to‘lov, takror rad to‘lovi) — shuning uchun
 *   oxirgi qatorga emas, hamma qatorlarga qaraladi.
 * - kind: yetkazilgan jurnali bo‘lsa DELIVERED, faqat rad jurnali bo‘lsa REFUSED (BE-22 `applyRemittance` tartibi);
 * - view_diff: Elchi − tizim o‘tkazma ma’nosida (DZ-07): o‘tkazmada kelgan − kutilgan; rad to‘lovida kutilgan −
 *   ushlangan (BE-22 rad buyurtmasida va hisob-kitobdan keyingi rad to‘lovi qatorida — `expected_amount` siz —
 *   ushlangan − kutilgan yozadi; ishora almashtiriladi);
 * - finished_at (FE-19): yetkazildi (bo‘lmasa rad) jurnali vaqti; delivered_journal_id — puli ochilganini ko‘rish uchun.
 * - reversed (F2): buyurtma qaytarilgan (ORDER_REVERSAL jurnali bor) — ledger endi uning COD sini kutmaydi; qator
 *   taxtada qoladi (Elchi ma’lumoti), lekin qoldig‘i yo‘q — kechikkan emas, `partialRemaining` ga kirmaydi.
 * `orderParam` — bitta buyurtma uchun (masalan `$3`): butun jadval o‘qilmaydi.
 * `orders` — nomzod buyurtmalar subquery si (FE-19 kechikkanlar): oraliq subquery si o‘rniga (jadval to‘liq
 * o‘qilmaydi), `$1`/`$2` esa `null`.
 * - state: hal qilinmagan farq — DIFF, hal qilingan — RESOLVED, oxirgi qator MATCHED — MATCHED, qolgani PENDING.
 * `$1`, `$2` — Toshkent kunlari (kiradi) yoki `null`: buyurtmaning oxirgi o‘tkazmasi shu oraliqda bo‘lsa kiradi.
 * G1 (FE-19 review 2): oxirgi qator, e’tibordagi qator (`f_*`) va MAX(kutilgan) jadvalning bitta o‘qishida — window
 * funksiyalari bilan, CTE va o‘zaro join siz. Avval ular CTE ustida DISTINCT ON / GROUP BY edi: rejalovchi ularni
 * 200 → 1 qator deb baholab nested loop tanlardi (katta hajmda kvadratik). Natija o‘sha (md5 bilan tekshirilgan).
 */
export function remittanceOrdersSql(
  orderParam?: string,
  orders?: string,
): string {
  return `
    WITH latest AS (
      SELECT DISTINCT ON (w.order_id) w.*
        FROM (
          SELECT ri.id, ri.order_id, ri.shipment_id, ri.elchi_status, ri.collected_from_customer, ri.elchi_fee,
                 ri.market_paid_amount, ri.refusal_fee, ri.match_state, ri.created_at,
                 MAX(ri.expected_amount) OVER (PARTITION BY ri.order_id) AS max_expected,
                 first_value(ri.id) OVER f AS f_id,
                 first_value(ri.expected_amount) OVER f AS f_expected,
                 first_value(ri.diff) OVER f AS f_diff,
                 first_value(ri.refusal_fee) OVER f AS f_refusal_fee,
                 first_value(ri.match_state) OVER f AS f_match_state,
                 first_value(ri.resolution_comment) OVER f AS f_resolution_comment,
                 first_value(ri.resolved_by) OVER f AS f_resolved_by,
                 first_value(ri.resolved_at) OVER f AS f_resolved_at
            FROM finance.remittance_item ri
           WHERE ${scopeWhere(orderParam, orders)}
          WINDOW f AS (PARTITION BY ri.order_id
                       ORDER BY (${PROBLEM('ri.match_state')} AND ri.resolved_at IS NULL) DESC,
                                ${PROBLEM('ri.match_state')} DESC, ri.id DESC)
        ) w
       ORDER BY w.order_id, w.id DESC
    )
    SELECT l.f_id AS id, l.order_id, j.order_number, l.shipment_id, l.elchi_status,
           CASE WHEN j.delivered THEN 'DELIVERED' WHEN j.refused THEN 'REFUSED' END AS kind,
           l.collected_from_customer, l.elchi_fee, l.market_paid_amount, l.refusal_fee,
           COALESCE(l.f_expected, l.max_expected) AS expected_amount,
           CASE WHEN l.f_diff IS NULL THEN NULL
                WHEN (NOT j.delivered AND j.refused)
                  OR (j.delivered AND l.f_expected IS NULL AND l.f_refusal_fee IS NOT NULL) THEN -l.f_diff
                ELSE l.f_diff END AS view_diff,
           l.f_match_state AS match_state,
           CASE WHEN ${PROBLEM('l.f_match_state')} AND l.f_resolved_at IS NULL THEN 'DIFF'
                WHEN ${PROBLEM('l.f_match_state')} THEN 'RESOLVED'
                WHEN l.match_state = 'MATCHED' THEN 'MATCHED' ELSE 'PENDING' END AS view_state,
           l.created_at, ${TASHKENT_DATE('l.created_at')} AS day,
           l.f_resolution_comment AS resolution_comment, l.f_resolved_by AS resolved_by,
           l.f_resolved_at AS resolved_at,
           COALESCE(j.delivered_at, j.refused_at) AS finished_at, j.delivered_journal_id, j.reversed
      FROM latest l
      LEFT JOIN LATERAL (
        SELECT MAX(order_number) AS order_number,
               COALESCE(bool_or(kind = 'ORDER_DELIVERED'), false) AS delivered,
               COALESCE(bool_or(kind = 'ORDER_REFUSED'), false) AS refused,
               COALESCE(bool_or(kind = 'ORDER_REVERSAL'), false) AS reversed,
               MIN(occurred_at) FILTER (WHERE kind = 'ORDER_DELIVERED') AS delivered_at,
               MIN(occurred_at) FILTER (WHERE kind = 'ORDER_REFUSED') AS refused_at,
               MIN(id) FILTER (WHERE kind = 'ORDER_DELIVERED') AS delivered_journal_id
          FROM finance.journal WHERE order_id = l.order_id
      ) j ON true
     WHERE ${RANGE_FROM('l.created_at')} AND ${RANGE_TO('l.created_at')}`;
}

/**
 * O‘tkazma kunlari to‘plami (kunlar ro‘yxatidagi kunlar): `remittanceOrdersSql` qatorlarining `day` lari — o‘sha
 * buyurtmalar, o‘sha «oxirgi qator» va o‘sha oraliq — lekin faqat (buyurtma, oxirgi qator vaqti) dan, `r` siz
 * (G1, FE-19 review 2). Kutilayotgan/qo‘shilgan posilkalar (U) shu kichik to‘plam bilan solishtiriladi: `r` ni
 * har U qatori uchun qayta o‘qish (kvadratik) yoki faqat kun uchun butun `r` ni hisoblash yo‘q.
 */
export function boardDaysSql(orderParam?: string, orders?: string): string {
  return `SELECT DISTINCT ${TASHKENT_DATE('l.created_at')} AS day
      FROM (SELECT DISTINCT ON (ri.order_id) ri.order_id, ri.created_at
              FROM finance.remittance_item ri
             WHERE ${scopeWhere(orderParam, orders)}
             ORDER BY ri.order_id, ri.id DESC) l
     WHERE ${RANGE_FROM('l.created_at')} AND ${RANGE_TO('l.created_at')}`;
}

/**
 * FE-19: yakunlangan (yetkazilgan yoki rad etilgan), lekin Elchidan hali bitta ham o‘tkazma qatori kelmagan
 * buyurtmalar. `day` — kutilgan o‘tkazma kuni = yakunlangan Toshkent kuni + 1 [taklif]; `$1`, `$2` — shu kun
 * oralig‘i (kiradi) yoki `null`. Kutilgan summa BE-22 qoidasi bilan: yetkazilgan — jurnal gross − Σ HIDDEN_DELIVERY,
 * rad — rad to‘lovi. Ikkala jurnal bo‘lsa yetkazilgani hisoblanadi (`remittanceOrdersSql` kabi).
 * Qaytarilgan (ORDER_REVERSAL) buyurtma kirmaydi — ledger endi uning COD sini kutmaydi [taklif].
 * `orders` — nomzod buyurtmalar subquery si (kechikkanlar).
 */
export function unpaidOrdersSql(orders?: string): string {
  return `
    SELECT 'awaiting-' || u.order_id AS id, u.journal_id AS sort_id, u.order_id, u.order_number, u.kind,
           u.finished_at, ${TASHKENT_DATE('u.finished_at')} + 1 AS day,
           (CASE WHEN u.kind = 'DELIVERED' THEN u.gross - COALESCE(h.hidden, 0) ELSE u.gross END)::bigint
             AS expected_amount
      FROM (
        SELECT j.order_id, MAX(j.order_number) AS order_number,
               CASE WHEN bool_or(j.kind = 'ORDER_DELIVERED') THEN 'DELIVERED' ELSE 'REFUSED' END AS kind,
               COALESCE(MIN(j.occurred_at) FILTER (WHERE j.kind = 'ORDER_DELIVERED'), MIN(j.occurred_at))
                 AS finished_at,
               COALESCE(MIN(j.id) FILTER (WHERE j.kind = 'ORDER_DELIVERED'), MIN(j.id)) AS journal_id,
               COALESCE(MIN(j.gross_amount) FILTER (WHERE j.kind = 'ORDER_DELIVERED'), MIN(j.gross_amount))
                 AS gross
          FROM finance.journal j
         WHERE j.kind IN ('ORDER_DELIVERED','ORDER_REFUSED')
           AND ($1::date IS NULL OR j.occurred_at >= ($1::date - 1)::timestamp AT TIME ZONE 'Asia/Tashkent')
           AND ($2::date IS NULL OR j.occurred_at < ($2::date)::timestamp AT TIME ZONE 'Asia/Tashkent')
           AND NOT EXISTS (SELECT 1 FROM finance.remittance_item ri WHERE ri.order_id = j.order_id)
           AND NOT EXISTS (SELECT 1 FROM finance.journal rv
                            WHERE rv.order_id = j.order_id AND rv.kind = 'ORDER_REVERSAL')${
                              orders
                                ? `
           AND j.order_id IN (${orders})`
                                : ''
                            }
         GROUP BY j.order_id
      ) u
      LEFT JOIN LATERAL (
        SELECT SUM(e.amount) AS hidden FROM finance.ledger_entry e
         WHERE e.journal_id = u.journal_id AND e.line_kind = 'HIDDEN_DELIVERY'
      ) h ON u.kind = 'DELIVERED'
     WHERE ($1::date IS NULL OR ${TASHKENT_DATE('u.finished_at')} + 1 >= $1::date)
       AND ($2::date IS NULL OR ${TASHKENT_DATE('u.finished_at')} + 1 <= $2::date)`;
}

/**
 * O‘tkazma qatori kelmagan posilkalar (U) qaysi qatorlarga qo‘shiladi:
 * - `none` — qo‘shilmaydi;
 * - `board` — faqat YETKAZILGANLAR, kutilgan kuni kunlar ro‘yxatidagi kun bo‘lsa, o‘sha kun ichida (R1). Rad
 *   etilgani kunlar ro‘yxatiga qo‘shilmaydi: Elchi rad to‘lovini ushlamagan bo‘lsa, u faqat kutilayotgan kunda
 *   ko‘rinadi [taklif];
 * - `awaiting` — kutilgan kuni ≤ bugun va kunlar ro‘yxatida yo‘q (yetkazilgan va rad etilgan) — §3;
 * - `all` — hammasi (kechikkanlar).
 */
export type BoardUnpaid = 'none' | 'board' | 'awaiting' | 'all';

export interface BoardSqlOptions {
  /** Toshkent bugungi kuni parametri, masalan `$3` ('YYYY-MM-DD'). */
  today: string;
  /** O‘tkazma qatorlari (R) — default true. */
  remitted?: boolean;
  unpaid: BoardUnpaid;
  /** Faqat o‘tkazma qatorlari, bitta buyurtma (resolve); `unpaid: 'none'` bilan. */
  orderParam?: string;
  /**
   * Nomzod buyurtmalar subquery si (`order_id` ustuni; kechikkanlar): oraliq subquery si o‘rniga. Statementda bir
   * marta hisoblanadi (`cand` MATERIALIZED CTE, F5) — R va U qismlari shu natijani o‘qiydi.
   */
  orders?: string;
}

/**
 * FE-19 sverka taxtasi: bitta qator shakli (kunlar, posilkalar, kutilayotganlar, kechikkanlar, eksport, resolve).
 * `src` — R (o‘tkazma qatori bor) yoki U (o‘tkazmaga kirmagan, `id` = `awaiting-<orderId>`). Tizim ustunlari
 * buyurtma faktidan (`finance.order_fact`): yetkazilganda COD va Elchi tarifi, radda yig‘ilgan 0 va rad to‘lovi;
 * jurnal yo‘q qatorda (kind null) — null.
 * - remaining — ochiq qisman yoki kutilayotgan YETKAZILGAN qatorda kutilgan − o‘tkazilgan (≥ 0), qolganida null;
 *   qaytarilgan (ORDER_REVERSAL) buyurtmada ham null (F2): ledger COD ni kutmaydi — qator ko‘rinadi, qarz emas
 *   (U qatorlarda qaytarilgan buyurtma umuman yo‘q — `unpaidOrdersSql`);
 * - late_days — remaining > 0 va yakunlanganidan beri `LATE_AFTER_DAYS` dan ko‘p Toshkent kalendar kuni o‘tgan
 *   bo‘lsa — shu kunlar soni, aks holda null (MISMATCH, hal qilingan, mos, rad, qaytarilgan — hech qachon kechikkan
 *   emas) [taklif].
 */
export function boardSql(o: BoardSqlOptions): string {
  const remitted = o.remitted ?? true;
  if (!remitted && o.unpaid === 'none')
    throw new Error('boardSql: qatorlar tanlanmagan');
  const byDay = o.unpaid === 'board' || o.unpaid === 'awaiting';
  // F5: nomzodlar matni R va U ga ikki marta qo‘yilmaydi — bir marta hisoblanib, ikkalasi `cand` dan o‘qiydi.
  const orders =
    o.orders === undefined ? undefined : 'SELECT order_id FROM cand';
  const ctes = [
    ...(o.orders === undefined ? [] : [`cand AS MATERIALIZED (${o.orders})`]),
    ...(remitted
      ? [`r AS (${remittanceOrdersSql(o.orderParam, orders)})`]
      : []),
    ...(byDay ? [`board_days AS (${boardDaysSql(o.orderParam, orders)})`] : []),
    ...(o.unpaid !== 'none' ? [`u AS (${unpaidOrdersSql(orders)})`] : []),
  ];
  // G1: U qatorlari o‘tkazma kunlari bilan `= ANY` / `<> ALL (ARRAY(...))` orqali — to‘plam bir marta (InitPlan)
  // hisoblanadi, rejalovchi uni qatorlar bilan join ga aylantira olmaydi (semantika `IN` / `NOT IN` bilan bir xil).
  const unpaidWhere =
    o.unpaid === 'board'
      ? `u.kind = 'DELIVERED' AND u.day = ANY (ARRAY(SELECT day FROM board_days))`
      : o.unpaid === 'awaiting'
        ? `u.day <= ${o.today}::date AND u.day <> ALL (ARRAY(SELECT day FROM board_days))`
        : 'true';
  const branches = [
    ...(remitted
      ? [
          `SELECT 'R'::text AS src, r.id::text AS id, r.id AS sort_id, r.order_id, r.order_number,
                  r.shipment_id, r.elchi_status, r.kind, r.collected_from_customer, r.elchi_fee,
                  r.market_paid_amount, r.refusal_fee, r.expected_amount, r.view_diff, r.match_state,
                  r.view_state, r.created_at, r.day, r.finished_at, r.delivered_journal_id,
                  r.resolution_comment, r.resolved_by, r.resolved_at, r.reversed
             FROM r`,
        ]
      : []),
    ...(o.unpaid !== 'none'
      ? [
          `SELECT 'U'::text AS src, u.id, u.sort_id, u.order_id, u.order_number,
                  NULL::varchar AS shipment_id, NULL::varchar AS elchi_status, u.kind,
                  NULL::bigint AS collected_from_customer, NULL::bigint AS elchi_fee,
                  NULL::bigint AS market_paid_amount, NULL::bigint AS refusal_fee, u.expected_amount,
                  NULL::bigint AS view_diff, 'PENDING'::varchar AS match_state, 'PENDING'::text AS view_state,
                  NULL::timestamptz AS created_at, u.day, u.finished_at, NULL::bigint AS delivered_journal_id,
                  NULL::varchar AS resolution_comment, NULL::varchar AS resolved_by,
                  NULL::timestamptz AS resolved_at, false AS reversed
             FROM u WHERE ${unpaidWhere}`,
        ]
      : []),
  ];
  const finishedOn = TASHKENT_DATE('x.finished_at');
  return `
    WITH ${ctes.join(',\n    ')}
    SELECT x.src, x.id, x.sort_id, x.order_id, x.order_number,
           COALESCE(x.shipment_id, fact.shipment_id) AS shipment_id,
           x.elchi_status, x.kind, x.collected_from_customer, x.elchi_fee, x.market_paid_amount, x.refusal_fee,
           x.expected_amount, x.view_diff, x.match_state, x.view_state, x.created_at, x.day, x.finished_at,
           x.delivered_journal_id, x.resolution_comment, x.resolved_by, x.resolved_at,
           fact.product_name, fact.delivery_point, fact.weight_grams,
           CASE x.kind WHEN 'DELIVERED' THEN fact.cod_amount WHEN 'REFUSED' THEN 0 END AS system_collected,
           CASE WHEN x.kind = 'DELIVERED' THEN fact.elchi_tariff END AS system_elchi_fee,
           CASE WHEN x.kind = 'REFUSED' THEN x.expected_amount END AS system_refusal_fee,
           w.remaining, w.late_days,
           CASE WHEN w.late_days IS NOT NULL THEN w.remaining END AS late_amount
      FROM (
        ${branches.join('\n        UNION ALL\n        ')}
      ) x
      LEFT JOIN finance.order_fact fact ON fact.order_id = x.order_id
      CROSS JOIN LATERAL (
        SELECT q.remaining,
               CASE WHEN q.remaining > 0 AND x.finished_at IS NOT NULL
                     AND ${o.today}::date - ${finishedOn} > ${LATE_AFTER_DAYS}
                    THEN ${o.today}::date - ${finishedOn} END AS late_days
          FROM (SELECT CASE WHEN x.kind = 'DELIVERED' AND NOT x.reversed
                             AND ((x.view_state = 'DIFF' AND x.match_state = 'PARTIAL')
                                  OR x.view_state = 'PENDING')
                            THEN GREATEST(COALESCE(x.expected_amount, 0) - COALESCE(x.market_paid_amount, 0), 0)
                       END AS remaining) q
      ) w`;
}

/** `boardSql` qatori (eksport ham o‘qiydi). */
export type ItemRow = {
  src: 'R' | 'U';
  id: string;
  order_id: string;
  order_number: string | null;
  shipment_id: string | null;
  elchi_status: string | null;
  kind: 'DELIVERED' | 'REFUSED' | null;
  collected_from_customer: string | null;
  elchi_fee: string | null;
  market_paid_amount: string | null;
  refusal_fee: string | null;
  expected_amount: string | null;
  view_diff: string | null;
  match_state: string;
  view_state: RemittanceViewState;
  created_at: Date | null;
  finished_at: Date | null;
  resolution_comment: string | null;
  resolved_by: string | null;
  resolved_at: Date | null;
  product_name: string | null;
  delivery_point: string | null;
  weight_grams: number | null;
  system_collected: string | null;
  system_elchi_fee: string | null;
  system_refusal_fee: string | null;
  late_days: number | null;
};

const DELIVERY_MODES = ['CENTER', 'DOOR'] as const;

export function toItem(r: ItemRow): RemittanceItemDto {
  const mode = DELIVERY_MODES.find((m) => m === r.delivery_point) ?? null;
  return {
    id: String(r.id),
    orderId: r.order_id,
    orderNumber: r.order_number,
    shipmentId: r.shipment_id,
    elchiStatus: r.elchi_status,
    kind: r.kind,
    collectedFromCustomer: moneyOrNull(r.collected_from_customer),
    elchiFee: moneyOrNull(r.elchi_fee),
    marketPaidAmount: moneyOrNull(r.market_paid_amount),
    refusalFee: moneyOrNull(r.refusal_fee),
    expectedAmount: moneyOrNull(r.expected_amount),
    diff: moneyOrNull(r.view_diff),
    matchState: r.match_state,
    state: r.view_state,
    receivedAt: r.created_at,
    resolution: r.resolved_at
      ? {
          comment: r.resolution_comment ?? '',
          by: r.resolved_by ?? '',
          at: r.resolved_at,
        }
      : null,
    productName: r.product_name,
    deliveryMode: mode,
    finishedAt: r.finished_at,
    systemCollected: moneyOrNull(r.system_collected),
    systemElchiFee: moneyOrNull(r.system_elchi_fee),
    systemRefusalFee: moneyOrNull(r.system_refusal_fee),
    weightGrams: r.weight_grams === null ? null : Number(r.weight_grams),
    lateDays: r.late_days === null ? null : Number(r.late_days),
  };
}

/** Kutilayotgan posilka (§3): summalar — tizim kutgani; Elchi hali hech narsa yubormagan. */
function toAwaitingItem(r: ItemRow): RemittanceItemDto {
  const item = toItem(r);
  return {
    ...item,
    collectedFromCustomer: item.systemCollected,
    elchiFee: item.systemElchiFee,
    refusalFee: item.systemRefusalFee,
    marketPaidAmount: null,
    diff: null,
    receivedAt: null,
    elchiStatus: null,
    matchState: RemittanceViewState.PENDING,
    state: RemittanceViewState.PENDING,
    resolution: null,
  };
}

/** Sahifa va qidiruv (posilkalar, kutilayotganlar): qidiruv 64 belgigacha, limit 1–100 (default 10). */
function paging(q: { search?: unknown; page?: unknown; limit?: unknown }) {
  const search =
    q.search === undefined || q.search === null
      ? null
      : String(q.search as string)
          .trim()
          .slice(0, 64) || null;
  const page = Math.max(1, Math.trunc(Number(q.page)) || 1);
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Math.trunc(Number(q.limit)) || DEFAULT_LIMIT),
  );
  const offset = (page - 1) * limit;
  if (!Number.isSafeInteger(offset))
    throw new BadRequestException('page juda katta');
  return { search, page, limit, offset };
}

const ITEM_FILTERS = Object.values(RemittanceItemFilter) as string[];

/** `items` so‘rovi tekshiruvi: kun, tab, qidiruv va sahifa (tranzaksiya ochilishidan oldin ham chaqiriladi). */
function itemsQuery(q: RemittanceItemsQueryDto) {
  const day = q.day === undefined ? null : validDay(q.day, 'day');
  if (q.state !== undefined && !ITEM_FILTERS.includes(q.state))
    throw new BadRequestException('state noto‘g‘ri');
  return { day, state: q.state ?? null, ...paging(q) };
}

/** `awaiting/items` so‘rovi tekshiruvi: kun majburiy, qidiruv va sahifa. */
function awaitingItemsQuery(q: Partial<AwaitingItemsQueryDto>) {
  return { day: validDay(q.day, 'day'), ...paging(q) };
}

/**
 * Sahifa va jami bitta statementda (`COUNT(*) OVER ()`, F3): taxta SQL i bir marta hisoblanadi. Sahifa oxiridan
 * keyin bo‘lsa (qator qaytmaydi) — jami alohida COUNT bilan, o‘sha snapshot va muddatda (natija ilgarigidek).
 * `from` — `(<taxta>) v WHERE …` qismi.
 */
async function pageOf(
  q: ReadQuery,
  from: string,
  order: string,
  params: unknown[],
  p: { page: number; limit: number; offset: number },
  map: (r: ItemRow) => RemittanceItemDto,
): Promise<RemittanceItemPageDto> {
  const rows = await q<Array<ItemRow & { total: number }>>(
    `SELECT v.*, COUNT(*) OVER ()::int AS total FROM ${from}
      ORDER BY ${order} LIMIT ${p.limit} OFFSET ${p.offset}`,
    params,
  );
  const total = rows.length
    ? Number(rows[0].total)
    : p.offset === 0
      ? 0
      : Number(
          (
            await q<Array<{ total: number }>>(
              `SELECT COUNT(*)::int AS total FROM ${from}`,
              params,
            )
          )[0].total,
        );
  return {
    items: rows.map((r) => map(r)),
    total,
    page: p.page,
    limit: p.limit,
    totalPages: Math.ceil(total / p.limit),
  };
}

/**
 * Kechikkanlar nomzodlari (R4): yakunlanganiga `LATE_AFTER_DAYS` kundan oshgan va puli hali ochilmagan (ledger
 * qatorida `available_at` yo‘q) yetkazilgan buyurtmalar; orqaga qarash chegarasi yo‘q — eski qarz ogohlantirishdan
 * tushib qolmaydi. Qaytarilgan (ORDER_REVERSAL) buyurtma nomzod emas (F2): yozuvlari REVERSED bo‘lib, `available_at`
 * siz qoladi — aks holda abadiy «ochilmagan» bo‘lardi. `today` — Toshkent bugungi kuni parametri (masalan `$3`).
 * BE-62: `anyAge` — yosh sharti (`occurred_at`) yozilmaydi: hamma yoshdagi nomzodlar (Elchi hisobi, «Elchi’dan
 * kutilayotgan»); default matn `/late` niki bilan bayt-bayt bir xil qoladi.
 */
export function lateCandidatesSql(today: string, anyAge = false): string {
  const age = anyAge
    ? ''
    : `
          AND cj.occurred_at < (${today}::date - ${LATE_AFTER_DAYS})::timestamp AT TIME ZONE 'Asia/Tashkent'`;
  return `SELECT cj.order_id FROM finance.journal cj
        WHERE cj.kind = 'ORDER_DELIVERED'${age}
          AND NOT EXISTS (SELECT 1 FROM finance.ledger_entry ce
                           WHERE ce.journal_id = cj.id AND ce.available_at IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM finance.journal cr
                           WHERE cr.order_id = cj.order_id AND cr.kind = 'ORDER_REVERSAL')`;
}

/**
 * `/late` statementi (FE-19 §4): `$1`, `$2` — null, `$3` — Toshkent bugungi kuni. Nomzodlar statementda bir marta
 * hisoblanadi (`cand`, F5) va R (o‘tkazma qatori bor) hamda U (o‘tkazmaga kirmagan) qismlari shundan o‘qiydi.
 */
export function lateSql(): string {
  return `SELECT COUNT(*)::int AS count, COALESCE(SUM(late_amount), 0)::text AS amount
             FROM (${boardSql({ today: '$3', unpaid: 'all', orders: lateCandidatesSql('$3') })}) v
            WHERE late_days IS NOT NULL`;
}

/**
 * BE-46 (FE-19): Elchi sverkasi — kunlar, posilkalar, farqni izoh bilan yopish; FE-19 (BE-25 14-tur): kutilayotgan
 * kunlar, kechikkanlar. Hamma ommaviy metodlar ichki `today` (Toshkent 'YYYY-MM-DD') qabul qiladi: eksport bitta
 * so‘rovda bitta «bugun» ishlatadi (R5); RPC payloadi uni bera olmaydi.
 */
@Injectable()
export class RemittanceService {
  constructor(private readonly dataSource: DataSource) {}

  /** Soat (testlarda almashtiriladi — `SettlementService.nowMs` kabi). */
  protected nowMs(): number {
    return Date.now();
  }

  /** Hozirgi vaqt shu soatdan: eksport «Tayyorlandi» va «bugun» ni bitta o‘qishdan oladi (R5). */
  now(): Date {
    return new Date(this.nowMs());
  }

  /** Toshkent bo‘yicha bugungi kun (YYYY-MM-DD). */
  today(): string {
    return tashkentDate(this.now());
  }

  /** Muddat soati (monoton ms; testlarda almashtiriladi): o‘qish so‘rovining umumiy muddati shundan (F3). */
  protected clockMs(): number {
    return performance.now();
  }

  /**
   * Bitta o‘qish so‘rovi — bitta snapshot va bitta muddat (`readWithTimeout`, F3): `work` dagi hamma statementlar
   * (`*In` variantlari) shu tranzaksiyada va umumiy muddatning qolganida. Eksport kun turi, kun jami va qatorlarni
   * shu bitta chaqiruvda o‘qiydi.
   * G5: `budgetMs` — umumiy muddat (default `READ_BUDGET_MS`); eksport kichikroq beradi — gateway 10 s ichida fayl
   * yozishga ham vaqt qolsin.
   */
  read<T>(
    work: (q: ReadQuery) => Promise<T>,
    options: Pick<ReadOptions, 'budgetMs'> = {},
  ): Promise<T> {
    return readWithTimeout(this.dataSource, work, {
      budgetMs: options.budgetMs,
      clock: () => this.clockMs(),
    });
  }

  /**
   * Kunlar ro‘yxati (DZ-07 chap ustun): holat va kun jami; faqat o‘tkazma qatori bor kunlar, yangisi birinchi.
   * Kun qatorlari: o‘tkazma qatorlari + shu kunga kutilgan, lekin o‘tkazmaga kirmagan yetkazilgan posilkalar (R1).
   * - diffCount/openDiff — faqat ochiq MISMATCH; ochiq qisman — partialCount (R3); kun holati esa hamma ochiq
   *   farqdan (DIFF > PENDING > RESOLVED > MATCHED);
   * - systemCollected/systemElchiFee/systemRefusalFee — faqat Elchi o‘tkazmasidagi (R) qatorlar bo‘yicha (F1): Elchi
   *   ustunlari bilan bir xil qatorlar, Farq «olma bilan olma»; biror yetkazilgan R qatorda fakt bo‘lmasa yoki
   *   jurnali kelmagan R qator bo‘lsa Yig‘ilgan va Elchi haqi null;
   * - notIncluded* — shu kunga qo‘shilgan, o‘tkazmaga kirmagan yetkazilgan (U) posilkalar: soni, Σ COD, Σ Elchi
   *   tarifi (biror U qatorda fakt bo‘lmasa null), Σ kutilgan;
   * - systemTotal — kunning hamma qatorlari (R + U): systemTotal = R qatorlar tizim hisobi + notIncludedExpected;
   * - transferAt — paid/partly_paid qatorlarning eng kechi (rad to‘lovi o‘tkazma emas);
   * - releasedCount — puli ochilgan (MATCHED) yetkazilgan buyurtmalar.
   */
  async days(
    input: { from?: string; to?: string },
    today = this.today(),
  ): Promise<RemittanceDayDto[]> {
    const [from, to] = validRange(input?.from, input?.to);
    const now = validDay(today, 'today');
    return this.read((q) => this.daysIn(q, { from, to }, now));
  }

  /** `days` berilgan o‘qishda (`read` ichida; eksport bitta snapshotda chaqiradi). */
  async daysIn(
    q: ReadQuery,
    input: { from?: string; to?: string },
    today: string,
  ): Promise<RemittanceDayDto[]> {
    const [from, to] = validRange(input?.from, input?.to);
    const now = validDay(today, 'today');
    const rows = await q<Array<Record<string, string | number | Date | null>>>(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, COUNT(*)::int AS orders,
              COUNT(*) FILTER (WHERE view_state = 'DIFF')::int AS "problemCount",
              COUNT(*) FILTER (WHERE view_state = 'DIFF' AND match_state = 'MISMATCH')::int AS "diffCount",
              COUNT(*) FILTER (WHERE view_state = 'DIFF' AND match_state = 'PARTIAL')::int AS "partialCount",
              COUNT(*) FILTER (WHERE view_state = 'RESOLVED')::int AS "resolvedCount",
              COUNT(*) FILTER (WHERE view_state = 'MATCHED')::int AS "matchedCount",
              COUNT(*) FILTER (WHERE view_state = 'PENDING')::int AS "pendingCount",
              COALESCE(SUM(collected_from_customer), 0)::text AS collected,
              COALESCE(SUM(elchi_fee), 0)::text AS "elchiFee",
              COALESCE(SUM(refusal_fee), 0)::text AS "refusalFee",
              COALESCE(SUM(CASE WHEN kind = 'REFUSED' THEN -COALESCE(refusal_fee, 0)
                                ELSE COALESCE(market_paid_amount, 0) END), 0)::text AS "elchiTotal",
              COALESCE(SUM(CASE WHEN kind = 'REFUSED' THEN -COALESCE(expected_amount, 0)
                                ELSE COALESCE(expected_amount, 0) END), 0)::text AS "systemTotal",
              COALESCE(SUM(view_diff) FILTER (WHERE view_state = 'DIFF' AND match_state = 'MISMATCH'), 0)::text
                AS "openDiff",
              MAX(created_at) FILTER (WHERE src = 'R' AND elchi_status IN ('paid','partly_paid'))
                AS "transferAt",
              (CASE WHEN COUNT(*) FILTER (WHERE src = 'R' AND (kind IS NULL
                                             OR (kind = 'DELIVERED' AND system_collected IS NULL))) = 0
                    THEN COALESCE(SUM(system_collected) FILTER (WHERE src = 'R'), 0) END)::text
                AS "systemCollected",
              (CASE WHEN COUNT(*) FILTER (WHERE src = 'R' AND (kind IS NULL
                                             OR (kind = 'DELIVERED' AND system_elchi_fee IS NULL))) = 0
                    THEN COALESCE(SUM(system_elchi_fee) FILTER (WHERE src = 'R'), 0) END)::text
                AS "systemElchiFee",
              COALESCE(SUM(system_refusal_fee) FILTER (WHERE src = 'R'), 0)::text AS "systemRefusalFee",
              COUNT(*) FILTER (WHERE src = 'U')::int AS "notIncludedCount",
              (CASE WHEN COUNT(*) FILTER (WHERE src = 'U' AND system_collected IS NULL) = 0
                    THEN COALESCE(SUM(system_collected) FILTER (WHERE src = 'U'), 0) END)::text
                AS "notIncludedCollected",
              (CASE WHEN COUNT(*) FILTER (WHERE src = 'U' AND system_elchi_fee IS NULL) = 0
                    THEN COALESCE(SUM(system_elchi_fee) FILTER (WHERE src = 'U'), 0) END)::text
                AS "notIncludedElchiFee",
              COALESCE(SUM(CASE WHEN kind = 'REFUSED' THEN -COALESCE(expected_amount, 0)
                                ELSE COALESCE(expected_amount, 0) END) FILTER (WHERE src = 'U'), 0)::text
                AS "notIncludedExpected",
              COALESCE(SUM(remaining), 0)::text AS "partialRemaining",
              COUNT(*) FILTER (WHERE late_days IS NOT NULL)::int AS "lateCount",
              COALESCE(SUM(late_amount), 0)::text AS "lateAmount",
              COUNT(*) FILTER (WHERE released)::int AS "releasedCount"
         FROM (
           SELECT b.*, (b.src = 'R' AND b.kind = 'DELIVERED' AND EXISTS (
                    SELECT 1 FROM finance.ledger_entry e
                     WHERE e.journal_id = b.delivered_journal_id AND e.available_at IS NOT NULL)) AS released
             FROM (${boardSql({ today: '$3', unpaid: 'board' })}) b
         ) v
        GROUP BY day ORDER BY day DESC`,
      [from, to, now],
    );
    return rows.map((r) => {
      const n = (k: string) => Number(r[k]);
      const money = (k: string) => moneyFromDb(r[k] as string);
      const state = n('problemCount')
        ? RemittanceViewState.DIFF
        : n('pendingCount')
          ? RemittanceViewState.PENDING
          : n('resolvedCount')
            ? RemittanceViewState.RESOLVED
            : RemittanceViewState.MATCHED;
      return {
        day: String(r.day),
        state,
        orders: n('orders'),
        diffCount: n('diffCount'),
        resolvedCount: n('resolvedCount'),
        matchedCount: n('matchedCount'),
        pendingCount: n('pendingCount'),
        collected: money('collected'),
        elchiFee: money('elchiFee'),
        refusalFee: money('refusalFee'),
        elchiTotal: money('elchiTotal'),
        systemTotal: money('systemTotal'),
        openDiff: money('openDiff'),
        transferAt: (r.transferAt as Date | null) ?? null,
        systemCollected: moneyOrNull(r.systemCollected as string | null),
        systemElchiFee: moneyOrNull(r.systemElchiFee as string | null),
        systemRefusalFee: money('systemRefusalFee'),
        notIncludedCount: n('notIncludedCount'),
        notIncludedCollected: moneyOrNull(
          r.notIncludedCollected as string | null,
        ),
        notIncludedElchiFee: moneyOrNull(
          r.notIncludedElchiFee as string | null,
        ),
        notIncludedExpected: money('notIncludedExpected'),
        partialCount: n('partialCount'),
        partialRemaining: money('partialRemaining'),
        lateCount: n('lateCount'),
        lateAmount: money('lateAmount'),
        releasedCount: n('releasedCount'),
      };
    });
  }

  /**
   * Posilkalar (DZ-07 jadvali): kun, tab, buyurtma ID si, raqami yoki trek bo‘yicha. Kun berilsa — shu kunga
   * kutilgan, lekin o‘tkazmaga kirmagan yetkazilganlar ham (`awaiting-<orderId>`); kunsiz — faqat o‘tkazma qatorlari.
   * Tartib: ochiq farq (MISMATCH va qisman), keyin o‘tkazmaga kirmaganlar, keyin yangisi.
   */
  async items(
    input: { query?: RemittanceItemsQueryDto },
    today = this.today(),
  ): Promise<RemittanceItemPageDto> {
    const query = input?.query ?? {};
    itemsQuery(query);
    const now = validDay(today, 'today');
    return this.read((q) => this.itemsIn(q, query, now));
  }

  /** `items` berilgan o‘qishda (`read` ichida): sahifa va jami bitta statementda (`pageOf`). */
  async itemsIn(
    q: ReadQuery,
    query: RemittanceItemsQueryDto,
    today: string,
  ): Promise<RemittanceItemPageDto> {
    const p = itemsQuery(query ?? {});
    const now = validDay(today, 'today');
    const board = boardSql({
      today: '$5',
      unpaid: p.day === null ? 'none' : 'board',
    });
    const where = `($3::text IS NULL
         OR ($3 = 'DIFF' AND view_state = 'DIFF' AND match_state = 'MISMATCH')
         OR ($3 = 'PARTIAL' AND view_state = 'DIFF' AND match_state = 'PARTIAL')
         OR ($3 = 'LATE' AND late_days IS NOT NULL)
         OR ($3 IN ('RESOLVED','MATCHED','PENDING') AND view_state = $3))
       AND ($4::text IS NULL OR order_id = $4 OR order_number = $4 OR shipment_id = $4)`;
    // Farq bor qatorlar birinchi (DZ-07: qizil qator yuqorida), keyin o‘tkazmaga kirmaganlar, keyin yangisi.
    return pageOf(
      q,
      `(${board}) v WHERE ${where}`,
      `(view_state = 'DIFF') DESC, (src = 'U') DESC, sort_id DESC`,
      [p.day, p.day, p.state, p.search, now],
      p,
      toItem,
    );
  }

  /**
   * Kutilayotgan kunlar (FE-19 §3): yakunlangan, lekin o‘tkazma qatori kelmagan posilkalar kutilgan o‘tkazma kuni
   * (yakunlangan kun + 1) bo‘yicha — faqat bugungacha va kunlar ro‘yxatida yo‘q kunlar (R1). Summalar — tizim
   * hisobi; Yig‘ilgan va Elchi haqi biror yetkazilganda fakt bo‘lmasa null. 404 yo‘q — bo‘sh ro‘yxat.
   * Eslatma: Elchi rad to‘lovini ushlamagan (extra_cost 0) rad etilgan posilka shu yerda qoladi; qaytarilgan
   * (ORDER_REVERSAL) buyurtma kirmaydi.
   */
  async awaiting(
    input: { from?: string; to?: string },
    today = this.today(),
  ): Promise<AwaitingDayDto[]> {
    const [from, to] = validRange(input?.from, input?.to);
    const now = validDay(today, 'today');
    return this.read((q) => this.awaitingIn(q, { from, to }, now));
  }

  /** `awaiting` berilgan o‘qishda (`read` ichida; eksport bitta snapshotda chaqiradi). */
  async awaitingIn(
    q: ReadQuery,
    input: { from?: string; to?: string },
    today: string,
  ): Promise<AwaitingDayDto[]> {
    const [from, to] = validRange(input?.from, input?.to);
    const now = validDay(today, 'today');
    const rows = await q<
      Array<Record<string, string | number | boolean | null>>
    >(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, to_char(day - 1, 'YYYY-MM-DD') AS "finishedOn",
              (day < $3::date) AS missed, COUNT(*)::int AS orders,
              COUNT(*) FILTER (WHERE kind = 'DELIVERED')::int AS delivered,
              COUNT(*) FILTER (WHERE kind = 'REFUSED')::int AS refused,
              (CASE WHEN COUNT(*) FILTER (WHERE kind = 'DELIVERED' AND system_collected IS NULL) = 0
                    THEN COALESCE(SUM(system_collected) FILTER (WHERE kind = 'DELIVERED'), 0) END)::text
                AS collected,
              (CASE WHEN COUNT(*) FILTER (WHERE kind = 'DELIVERED' AND system_elchi_fee IS NULL) = 0
                    THEN COALESCE(SUM(system_elchi_fee) FILTER (WHERE kind = 'DELIVERED'), 0) END)::text
                AS "elchiFee",
              COALESCE(SUM(system_refusal_fee), 0)::text AS "refusalFee",
              COALESCE(SUM(CASE WHEN kind = 'REFUSED' THEN -expected_amount ELSE expected_amount END), 0)::text
                AS "expectedTotal",
              COUNT(*) FILTER (WHERE late_days IS NOT NULL)::int AS "lateCount",
              COALESCE(SUM(late_amount), 0)::text AS "lateAmount"
         FROM (${boardSql({ today: '$3', remitted: false, unpaid: 'awaiting' })}) v
        GROUP BY day ORDER BY day DESC`,
      [from, to, now],
    );
    return rows.map((r) => ({
      day: String(r.day),
      finishedOn: String(r.finishedOn),
      missed: r.missed === true,
      orders: Number(r.orders),
      delivered: Number(r.delivered),
      refused: Number(r.refused),
      collected: moneyOrNull(r.collected as string | null),
      elchiFee: moneyOrNull(r.elchiFee as string | null),
      refusalFee: moneyFromDb(r.refusalFee as string),
      expectedTotal: moneyFromDb(r.expectedTotal as string),
      lateCount: Number(r.lateCount),
      lateAmount: moneyFromDb(r.lateAmount as string),
    }));
  }

  /**
   * Kutilayotgan kun posilkalari (FE-19 §3): `awaiting` dagi qoida bilan (kun bugungacha va kunlar ro‘yxatida yo‘q,
   * aks holda bo‘sh sahifa). Elchi ustunlari o‘rnida tizim kutgani; yakunlangan vaqti bo‘yicha (eskisi birinchi).
   */
  async awaitingItems(
    input: { query?: AwaitingItemsQueryDto },
    today = this.today(),
  ): Promise<RemittanceItemPageDto> {
    const query: Partial<AwaitingItemsQueryDto> = input?.query ?? {};
    awaitingItemsQuery(query);
    const now = validDay(today, 'today');
    return this.read((q) => this.awaitingItemsIn(q, query, now));
  }

  /** `awaitingItems` berilgan o‘qishda (`read` ichida): sahifa va jami bitta statementda (`pageOf`). */
  async awaitingItemsIn(
    q: ReadQuery,
    query: Partial<AwaitingItemsQueryDto>,
    today: string,
  ): Promise<RemittanceItemPageDto> {
    const p = awaitingItemsQuery(query ?? {});
    const now = validDay(today, 'today');
    const board = boardSql({
      today: '$4',
      remitted: false,
      unpaid: 'awaiting',
    });
    return pageOf(
      q,
      `(${board}) v
        WHERE ($3::text IS NULL OR order_id = $3 OR order_number = $3 OR shipment_id = $3)`,
      `finished_at ASC, sort_id ASC`,
      [p.day, p.day, p.search, now],
      p,
      toAwaitingItem,
    );
  }

  /**
   * Kechikkanlar jami (FE-19 §4): hamma kunlar (kunlar ro‘yxati va kutilayotgan kunlar) bo‘yicha `late_days` qoidasi.
   * Nomzodlar — `lateCandidatesSql` (R4), statementda bir marta hisoblanadi (F5).
   */
  async late(today = this.today()): Promise<LateSummaryDto> {
    const now = validDay(today, 'today');
    return this.read((q) => this.lateIn(q, now));
  }

  /** `late` berilgan o‘qishda (`read` ichida). */
  async lateIn(q: ReadQuery, today: string): Promise<LateSummaryDto> {
    const now = validDay(today, 'today');
    const [row] = await q<Array<{ count: number; amount: string }>>(lateSql(), [
      null,
      null,
      now,
    ]);
    return { count: Number(row.count), amount: moneyFromDb(row.amount) };
  }

  /**
   * Farqni izoh bilan yopish (FE-19 TC2). Pul harakati yo‘q — yozuvlar HOLD da qoladi [taklif, BE-46 savol 2].
   * Shu qator va buyurtmaning undan oldingi ochiq farqli qatorlari yopiladi (BE-22 farqni buyurtma bo‘yicha yozadi).
   * Moliya ko‘rgandan keyin yangi farqli o‘tkazma kelgan bo‘lsa — 409 (ko‘rilmagan farq yopilmaydi); yopilgandan
   * keyin kelgan o‘tkazma qatori yana ochiq farq bo‘lib chiqadi. Ochiq qisman o‘tkazma ham yopiladi.
   */
  async resolve(
    input: {
      id?: string;
      comment?: string;
      userId?: string;
    },
    today = this.today(),
  ): Promise<RemittanceItemDto> {
    const id = String(input?.id ?? '');
    if (!ID.test(id)) throw new BadRequestException('id noto‘g‘ri');
    const comment = String(input?.comment ?? '').trim();
    if (comment.length < 3 || comment.length > 1000)
      throw new BadRequestException('Izoh majburiy (3–1000 belgi)');
    const userId = String(input?.userId ?? '');
    if (!ID.test(userId)) throw new BadRequestException('userId noto‘g‘ri');
    const now = validDay(today, 'today');

    const orderId = await this.dataSource.transaction(async (m) => {
      const [item] = (await m.query(
        `SELECT order_id AS "orderId", match_state AS match, resolved_at AS "resolvedAt"
           FROM finance.remittance_item WHERE id = $1`,
        [id],
      )) as Array<{ orderId: string; match: string; resolvedAt: Date | null }>;
      if (!item) throw new NotFoundException('O‘tkazma qatori topilmadi');
      // Buyurtmaning qatorlari qulflanadi: BE-22 `applyRemittance` ham ularni buyurtma bo‘yicha yangilaydi.
      const locked = (await m.query(
        `SELECT id::text, match_state AS match, resolved_at AS "resolvedAt"
           FROM finance.remittance_item WHERE order_id = $1 ORDER BY id FOR UPDATE`,
        [item.orderId],
      )) as Array<{ id: string; match: string; resolvedAt: Date | null }>;
      const self = locked.find((r) => r.id === id)!;
      if (!['PARTIAL', 'MISMATCH'].includes(self.match))
        throw new ConflictException('Bu qatorda farq yo‘q');
      if (self.resolvedAt)
        throw new ConflictException('Farq allaqachon hal qilingan');
      if (
        locked.some(
          (r) =>
            BigInt(r.id) > BigInt(id) &&
            ['PARTIAL', 'MISMATCH'].includes(r.match) &&
            !r.resolvedAt,
        )
      )
        throw new ConflictException(
          'Bu buyurtmaga yangi o‘tkazma keldi — ro‘yxatni yangilab, farqni qayta ko‘ring',
        );
      // `id <= $4`: qulfdan keyin kelgan (hali ko‘rilmagan) qator yopilmaydi.
      await m.query(
        `UPDATE finance.remittance_item
            SET resolution_comment = $2, resolved_by = $3, resolved_at = now(), updated_at = now()
          WHERE order_id = $1 AND id <= $4 AND match_state IN ('PARTIAL','MISMATCH') AND resolved_at IS NULL`,
        [item.orderId, comment, userId, id],
      );
      return item.orderId;
    });
    const [row] = (await this.dataSource.query(
      `SELECT * FROM (${boardSql({ today: '$4', unpaid: 'none', orderParam: '$3' })}) v`,
      [null, null, orderId, now],
    )) as ItemRow[];
    return toItem(row);
  }
}
