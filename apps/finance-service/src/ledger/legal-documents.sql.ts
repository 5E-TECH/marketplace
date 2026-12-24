import { CLOSES_PERIOD } from './storage-fee.sql';

/**
 * BE-125: yuridik hujjatlar so‘rovlari — faqat o‘qish. Pul faqat `finance.ledger_entry` dan; akt jadvallari qaysi
 * yozuv qaysi aktga kirganini beradi.
 */

/** Summasi muzlatilgan aktlar: qatorlari endi o‘zgarmaydi (`SettlementService.freeze`). VOID — qatorsiz. */
const FROZEN = `('EXPORTED','PAID','NETTED')`;
const DAY = (col: string) =>
  `to_char((${col} AT TIME ZONE 'Asia/Tashkent')::date, 'YYYY-MM-DD')`;
/** Toshkent kunlari oralig‘i, ikkalasi ham kiradi. */
const IN_DAYS = (col: string, from: string, to: string) =>
  `${col} >= (${from}::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
     AND ${col} < (${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'`;

// ------------------------------------------------------------------ Elchi akt-sverkasi

const ELCHI = `(SELECT id FROM finance.account WHERE type = 'ELCHI' AND owner_id = '')`;

/**
 * $1 — oy boshi, $2 — keyingi oy boshi. Vaqt — yozuv yozilgan payt (`created_at`), hodisa vaqti emas: kechikkan hodisa
 * yopilgan (imzolangan) oy raqamini o‘zgartirmaydi. Hamma holat kiradi — qaytarilgan yozuv o‘z oyida, teskarisi
 * qaytarilgan oyda: qoldiqlar zanjiri uzilmaydi.
 */
export const ELCHI_TOTALS = `
  SELECT COALESCE(SUM(e.amount) FILTER (WHERE e.created_at < $1::timestamptz), 0)::text AS opening,
         COALESCE(SUM(e.amount) FILTER (WHERE e.created_at < $2::timestamptz), 0)::text AS closing,
         COALESCE(SUM(e.amount) FILTER (WHERE e.created_at >= $1::timestamptz AND e.created_at < $2::timestamptz
                                          AND e.amount > 0), 0)::text AS credit,
         COALESCE(-SUM(e.amount) FILTER (WHERE e.created_at >= $1::timestamptz AND e.created_at < $2::timestamptz
                                           AND e.amount < 0), 0)::text AS debit,
         COUNT(*) FILTER (WHERE e.created_at >= $1::timestamptz AND e.created_at < $2::timestamptz)::int AS entries,
         COALESCE(SUM(e.amount), 0)::text AS "entriesSum",
         COALESCE((SELECT hold_balance + available_balance FROM finance.account WHERE id = ${ELCHI}), 0)::text
           AS "accountBalance"
    FROM finance.ledger_entry e WHERE e.account_id = ${ELCHI}`;

export const ELCHI_LINES = `
  SELECT j.kind AS "journalKind", e.line_kind AS "lineKind", COUNT(DISTINCT j.order_id)::int AS orders,
         SUM(e.amount)::text AS amount
    FROM finance.ledger_entry e JOIN finance.journal j ON j.id = e.journal_id
   WHERE e.account_id = ${ELCHI} AND e.created_at >= $1::timestamptz AND e.created_at < $2::timestamptz
   GROUP BY j.kind, e.line_kind ORDER BY j.kind, e.line_kind`;

const KIND_SUM = (kinds: string, sign = '') =>
  `COALESCE(${sign}SUM(e.amount) FILTER (WHERE j.kind IN (${kinds})), 0)::text`;

export const ELCHI_DAYS = `
  SELECT ${DAY('e.created_at')} AS day,
         ${KIND_SUM(`'ORDER_DELIVERED','ORDER_REFUSED'`)} AS accrued,
         ${KIND_SUM(`'ELCHI_SETTLEMENT'`, '-')} AS withheld,
         ${KIND_SUM(`'ORDER_REVERSAL'`, '-')} AS cancelled
    FROM finance.ledger_entry e JOIN finance.journal j ON j.id = e.journal_id
   WHERE e.account_id = ${ELCHI} AND e.created_at >= $1::timestamptz AND e.created_at < $2::timestamptz
   GROUP BY 1 ORDER BY 1`;

/** $1 — oy oxiri: ushlangan (ELCHI_KEPT), buyurtmasi esa qaytarilgan — qoldiqning manfiy qismi (BE-62 ochiq savoli). */
export const ELCHI_RETURNED_KEPT = `
  SELECT COUNT(DISTINCT j.order_id)::int AS orders, COALESCE(-SUM(e.amount), 0)::text AS amount
    FROM finance.ledger_entry e JOIN finance.journal j ON j.id = e.journal_id
   WHERE e.account_id = ${ELCHI} AND e.line_kind = 'ELCHI_KEPT' AND e.created_at < $1::timestamptz
     AND EXISTS (SELECT 1 FROM finance.journal r
                  WHERE r.order_id = j.order_id AND r.kind = 'ORDER_REVERSAL' AND r.created_at < $1::timestamptz)`;

/** Yaxlitlash qoldig‘i (BE-54) — platforma hisobida; Elchi aktiga kirmaydi, faqat ma’lumot. */
export const ELCHI_ROUNDING = `
  SELECT COALESCE(SUM(e.amount), 0)::text AS amount FROM finance.ledger_entry e
   WHERE e.account_id = (SELECT id FROM finance.account WHERE type = 'PLATFORM_SERVICE' AND owner_id = '')
     AND e.line_kind = 'DELIVERY_ROUNDING'
     AND e.created_at >= $1::timestamptz AND e.created_at < $2::timestamptz`;

// ------------------------------------------------------------------ komissioner hisoboti va ESF

/**
 * `e` — optovikning bazaviy (WHOLESALER_BASE) yozuvi: shu tovar qatorining sotuv summasi va taqsimoti — o‘sha
 * ORDER_DELIVERED jurnalidagi shu `item_seq` qatorlari (COD_CLEARING — qarshi yozuv, kirmaydi).
 */
const SPLIT = `CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(l.amount), 0) AS sale,
           COALESCE(SUM(l.amount) FILTER (WHERE la.type = 'AFFILIATE'), 0) AS affiliate,
           COALESCE(SUM(l.amount) FILTER (WHERE la.type = 'CALL_CENTER'), 0) AS "callCenter",
           COALESCE(SUM(l.amount) FILTER (WHERE la.type = 'ELCHI'), 0) AS elchi,
           COALESCE(SUM(l.amount) FILTER (WHERE la.type = 'PLATFORM_SERVICE'), 0) AS platform
      FROM finance.ledger_entry l JOIN finance.account la ON la.id = l.account_id
     WHERE l.journal_id = e.journal_id AND l.item_seq = e.item_seq AND la.type <> 'COD_CLEARING') x`;

/** Aktlar: $1–$2 — davr (akt oxirgi kuni bo‘yicha), $3 — optovik yoki NULL. */
const ACT_SCOPE = `s.period_end BETWEEN $1::date AND $2::date AND ($3::text IS NULL OR s.wholesaler_id = $3::text)`;

export const COMMISSION_ACTS = `
  SELECT s.id::text AS id, to_char(s.period_start, 'YYYY-MM-DD') AS "periodStart",
         to_char(s.period_end, 'YYYY-MM-DD') AS "periodEnd", s.status, s.total_amount::text AS total,
         s.debt_deducted::text AS debt, s.storage_amount::text AS storage, s.early_payment_amount::text AS early,
         -- to‘langan summa — to‘lov jurnalidan (ledger), kutilayotgani — bank faylida muzlatilgani
         COALESCE(pj.gross_amount, s.exported_total)::text AS exported, ${DAY('s.paid_at')} AS "paidOn",
         COUNT(i.id)::int AS items, COALESCE(SUM(e.amount), 0)::text AS "entriesSum",
         ${DAY('MIN(i.delivered_at)')} AS "deliveredFrom", ${DAY('MAX(i.delivered_at)')} AS "deliveredTo"
    FROM finance.wholesaler_settlement s
    LEFT JOIN finance.journal pj ON pj.id = s.journal_id
    LEFT JOIN finance.wholesaler_settlement_item i ON i.settlement_id = s.id
    LEFT JOIN finance.ledger_entry e ON e.id = i.entry_id
   WHERE ${ACT_SCOPE}
   GROUP BY s.id, pj.gross_amount ORDER BY s.period_end, s.id`;

export const COMMISSION_PRODUCTS = `
  SELECT e.product_id AS "productId", SUM(e.quantity)::text AS quantity, SUM(e.amount)::text AS base,
         SUM(x.sale)::text AS sale, SUM(x.affiliate)::text AS affiliate, SUM(x."callCenter")::text AS "callCenter",
         SUM(x.elchi)::text AS elchi, SUM(x.platform)::text AS platform,
         -- READY aktdagi, lekin qaytgan qator: freeze uni bank faylida chiqaradi
         COALESCE(SUM(e.amount) FILTER (WHERE s.status = 'READY' AND e.state = 'REVERSED'), 0)::text
           AS "readyReturnedBase",
         COALESCE(SUM(x.sale) FILTER (WHERE s.status = 'READY' AND e.state = 'REVERSED'), 0)::text
           AS "readyReturnedSale"
    FROM finance.wholesaler_settlement s
    JOIN finance.wholesaler_settlement_item i ON i.settlement_id = s.id
    JOIN finance.ledger_entry e ON e.id = i.entry_id
    ${SPLIT}
   WHERE ${ACT_SCOPE}
   GROUP BY e.product_id ORDER BY SUM(e.amount) DESC, e.product_id`;

/**
 * Hozirgi yopilmagan qarz: muzlatilgan aktlardagi keyin qaytgan tovarlar, saqlash xizmati (BE-118) va erta to‘lov
 * (BE-120) − shu paytgacha aktlardan ushlangani (tovarlar jami − o‘tkazilgan). `SettlementService.freeze` dagi formula bilan ayniyat
 * (to‘lanmagan − (mavjud − bank faylidagi)). $1 — optovik.
 */
export const OUTSTANDING_DEBT = `
  SELECT ((SELECT COALESCE(SUM(e.amount), 0) FROM finance.wholesaler_settlement s
             JOIN finance.wholesaler_settlement_item i ON i.settlement_id = s.id
             JOIN finance.ledger_entry e ON e.id = i.entry_id AND e.state = 'REVERSED'
            WHERE s.wholesaler_id = $1::text AND s.status IN ${FROZEN})
        + (SELECT COALESCE(SUM(s.storage_amount + s.early_payment_amount - (s.total_amount - COALESCE(s.exported_total, 0))), 0)
             FROM finance.wholesaler_settlement s
            WHERE s.wholesaler_id = $1::text AND s.status IN ${FROZEN}))::text AS amount,
         EXISTS (SELECT 1 FROM finance.wholesaler_settlement s
                  WHERE s.wholesaler_id = $1::text AND s.storage_amount > 0) AS "includesStorage",
         EXISTS (SELECT 1 FROM finance.wholesaler_settlement s
                  WHERE s.wholesaler_id = $1::text AND s.early_payment_amount > 0) AS "includesEarly",
         -- BE-120: puli chiqqan, hali muzlatilgan aktda ayirilmagan erta to‘lovlar — "qarz" ga kirmaydi, alohida
         (SELECT COALESCE(SUM(p.amount), 0) FROM finance.early_payment p
            LEFT JOIN finance.wholesaler_settlement s ON s.id = p.settlement_id
           WHERE p.wholesaler_id = $1::text AND p.status IN ('EXPORTED','PAID')
             AND (s.id IS NULL OR s.status = 'READY'))::text AS "earlyOpen"`;

/** $1 — optovik, $2 — davr oxiri: yetkazilgan, qaytarilmagan, hech bir aktda yo‘q bazaviy yozuvlar. */
export const NOT_IN_ACT = `
  SELECT COUNT(*) FILTER (WHERE e.state = 'HOLD')::int AS "holdItems",
         COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'HOLD'), 0)::text AS "holdAmount",
         COUNT(*) FILTER (WHERE e.state = 'AVAILABLE')::int AS "availableItems",
         COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'AVAILABLE'), 0)::text AS "availableAmount"
    FROM finance.ledger_entry e
    JOIN finance.account a ON a.id = e.account_id AND a.type = 'WHOLESALER' AND a.owner_id = $1::text
    JOIN finance.journal j ON j.id = e.journal_id AND j.kind = 'ORDER_DELIVERED'
   WHERE e.line_kind = 'WHOLESALER_BASE' AND e.reverses_entry_id IS NULL AND e.state IN ('HOLD','AVAILABLE')
     AND j.occurred_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'
     AND NOT EXISTS (SELECT 1 FROM finance.wholesaler_settlement_item i WHERE i.entry_id = e.id)`;

/** $1 — hozir: qaytarish muddati (EQ-10); qator yo‘q — haftalik aktlar umuman tuzilmaydi. */
export const RETURN_WINDOW_DAYS = `
  SELECT value::int AS days FROM finance.setting
   WHERE key = 'return_window_days' AND effective_from <= $1::timestamptz
   ORDER BY effective_from DESC LIMIT 1`;

/**
 * Haftaga hali akt qo‘shiladimi (SettlementService.run qoidasi): bironta akti READY dan chiqmagan va muddati shu
 * haftada o‘tgan, qaytarilmagan, aktsiz sotuv bor. HOLD ham — Elchi puli kelsa, qayta ishga tushirish uni shu haftaga
 * oladi. BE-118: aktga kirmagan saqlash haqi ham akt ochadi. $1 — hafta oxiri (yakshanba), $2 — optovik yoki NULL,
 * $3 — qaytarish muddati (kun).
 */
export const WEEK_OPEN = `
  SELECT NOT EXISTS (SELECT 1 FROM finance.wholesaler_settlement s
                      WHERE s.period_end = $1::date AND ${CLOSES_PERIOD})
     AND (EXISTS (SELECT 1 FROM finance.storage_charge c
                   WHERE c.settlement_id IS NULL AND c.day <= $1::date
                     AND ($2::text IS NULL OR c.wholesaler_id = $2::text))
       OR EXISTS (
       SELECT 1 FROM finance.ledger_entry e
         JOIN finance.account a ON a.id = e.account_id AND a.type = 'WHOLESALER'
         JOIN finance.journal j ON j.id = e.journal_id AND j.kind = 'ORDER_DELIVERED'
        WHERE e.line_kind = 'WHOLESALER_BASE' AND e.reverses_entry_id IS NULL AND e.state IN ('HOLD','AVAILABLE')
          AND ($2::text IS NULL OR a.owner_id = $2::text)
          AND j.occurred_at + make_interval(days => $3::int)
              <= ($1::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'
          AND NOT EXISTS (SELECT 1 FROM finance.wholesaler_settlement_item i WHERE i.entry_id = e.id))) AS open`;

/** Muzlatilgan aktlardagi sotuv qatorlari ($1–$3 — `ACT_SCOPE`). */
const SALES = `finance.wholesaler_settlement s
    JOIN finance.wholesaler_settlement_item i ON i.settlement_id = s.id
    JOIN finance.ledger_entry e ON e.id = i.entry_id
    JOIN finance.journal j ON j.id = e.journal_id
    ${SPLIT}
   WHERE s.status IN ${FROZEN} AND ${ACT_SCOPE}`;

/**
 * Akt muzlatilgandan keyingi qaytarishlar: optovikning teskari (`m`) yozuvi davrda yozilgan ($1–$2), asl yozuvi (`e`)
 * muzlatilgan aktda. Akt READY paytida qaytgan tovar aktdan chiqadi — unda sotuv ham, qaytarish ham yo‘q.
 */
const RETURNS = `finance.ledger_entry m
    JOIN finance.account a ON a.id = m.account_id AND a.type = 'WHOLESALER'
    JOIN finance.ledger_entry e ON e.id = m.reverses_entry_id
    JOIN finance.wholesaler_settlement_item i ON i.entry_id = e.id
    JOIN finance.wholesaler_settlement s ON s.id = i.settlement_id AND s.status IN ${FROZEN}
    JOIN finance.journal j ON j.id = e.journal_id
    ${SPLIT}
   WHERE m.line_kind = 'WHOLESALER_BASE' AND ${IN_DAYS('m.created_at', '$1', '$2')}
     AND ($3::text IS NULL OR s.wholesaler_id = $3::text)`;

/** Qator ustunlari; `sign` — qaytarishda «-» (soni va summalar manfiy). */
const ROW = (sign: '' | '-', id: string, returnedOn: string) => `
  SELECT ${id}::text AS "rowId", s.id::text AS "actId", to_char(s.period_start, 'YYYY-MM-DD') AS "actPeriodStart",
         to_char(s.period_end, 'YYYY-MM-DD') AS "actPeriodEnd", s.wholesaler_id AS "wholesalerId",
         COALESCE(j.order_number, 'L-' || j.order_id) AS "orderNumber", ${DAY('j.occurred_at')} AS "deliveredOn",
         ${returnedOn} AS "returnedOn", e.product_id AS "productId", ${sign}COALESCE(e.quantity, 0) AS quantity,
         (${sign}e.amount)::text AS base, (${sign}x.sale)::text AS sale, (${sign}x.affiliate)::text AS affiliate,
         (${sign}x."callCenter")::text AS "callCenter", (${sign}x.elchi)::text AS elchi,
         (${sign}x.platform)::text AS platform`;

/** Hisobotdagi qaytarishlar — hammasi ($1–$3). */
export const RETURN_ROWS = `${ROW('-', 'm.id', DAY('m.created_at'))}
    FROM ${RETURNS} ORDER BY m.id`;

/** ESF bo‘laklari: $4 — oxirgi qator ID si, $5 — bo‘lak hajmi. */
export const ESF_SALES_CHUNK = `${ROW('', 'i.id', 'NULL')}
    FROM ${SALES} AND i.id > $4::bigint ORDER BY i.id LIMIT $5`;
export const ESF_RETURNS_CHUNK = `${ROW('-', 'm.id', DAY('m.created_at'))}
    FROM ${RETURNS} AND m.id > $4::bigint ORDER BY m.id LIMIT $5`;

const TOTALS = (sign: '' | '-') => `
  SELECT COUNT(*)::int AS rows, COALESCE(${sign}SUM(e.amount), 0)::text AS base,
         COALESCE(${sign}SUM(x.sale), 0)::text AS sale,
         COALESCE(array_agg(DISTINCT s.wholesaler_id), '{}') AS "wholesalerIds"`;
export const ESF_SALES_TOTALS = `${TOTALS('')} FROM ${SALES}`;
export const ESF_RETURNS_TOTALS = `${TOTALS('-')} FROM ${RETURNS}`;

/** Faylga kirmagan READY aktlar. */
export const ESF_READY = `
  SELECT COUNT(DISTINCT s.id)::int AS acts, COUNT(i.id)::int AS items, COALESCE(SUM(e.amount), 0)::text AS amount
    FROM finance.wholesaler_settlement s
    LEFT JOIN finance.wholesaler_settlement_item i ON i.settlement_id = s.id
    LEFT JOIN finance.ledger_entry e ON e.id = i.entry_id
   WHERE s.status = 'READY' AND ${ACT_SCOPE}`;
