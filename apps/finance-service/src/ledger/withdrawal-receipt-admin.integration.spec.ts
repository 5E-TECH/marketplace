import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { OutboxEvent } from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { CreateFinanceTables1724673600000 } from '../migrations/1724673600000-create-finance-tables';
import { CreateCodReconciliation1724932800000 } from '../migrations/1724932800000-create-cod-reconciliation';
import { CreatePayoutSchedule1727568000000 } from '../migrations/1727568000000-create-payout-schedule';
import { CreateLedger1795478400000 } from '../migrations/1795478400000-create-ledger';
import { AddJournalLeadIndex1795564800000 } from '../migrations/1795564800000-add-journal-lead-index';
import { CreateWithdrawal1795651200000 } from '../migrations/1795651200000-create-withdrawal';
import { CreateWholesalerSettlement1795737600000 } from '../migrations/1795737600000-create-wholesaler-settlement';
import { CreateFeeHold1795824000000 } from '../migrations/1795824000000-create-fee-hold';
import { AddRemittanceResolution1796860800000 } from '../migrations/1796860800000-add-remittance-resolution';
import { CreateSettlementResponse1796947200000 } from '../migrations/1796947200000-create-settlement-response';
import { CreateTextSetting1796774400000 } from '../migrations/1796774400000-create-text-setting';
import { CreateSelfEmployed1798761600000 } from '../migrations/1798761600000-create-self-employed';
import { CreatePayoutCard1799107200000 } from '../migrations/1799107200000-create-payout-card';
import { CreateReturnPending1799193600000 } from '../migrations/1799193600000-create-return-pending';
import { CreateOrderFact1799280000000 } from '../migrations/1799280000000-create-order-fact';
import { AddDeliveryRoundingLineKind1799452800000 } from '../migrations/1799452800000-add-delivery-rounding-line-kind';
import { FinanceOutbox1800000006800 } from '../migrations/1800000006800-finance-outbox';
import { BalanceMovements1800000010407 } from '../migrations/1800000010407-balance-movements';
import { Be81OperatorFee1800000140081 } from '../migrations/1800000140081-be81-operator-fee';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { SelfEmployedService } from './self-employed.service';
import { FinanceDocumentsController } from './finance-documents.controller';
import {
  cardLast4,
  WithdrawalReceiptService,
} from './withdrawal-receipt.service';
import { WithdrawalService } from './withdrawal.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
let schemaLock: Client | undefined;

/**
 * BE-124: moliya kvitansiyasi — TC1 (to‘langan so‘rov → summa, soliq, sana; summa va soliq pul yechish yozuvi bilan bir
 * xil, qabul mezoni 1), TC3 (sotuvchi boshqa sotuvchi kvitansiyasini ololmaydi), karta — faqat oxirgi 4 raqam.
 * Haqiqiy PostgreSQL, ledger hodisalari orqali.
 */
describePostgres('BE-124 moliya kvitansiyasi (integratsiya)', () => {
  let ds: DataSource;
  let ledger: LedgerService;
  let withdrawals: WithdrawalService;
  let receipts: WithdrawalReceiptService;
  let rpc: FinanceDocumentsController;

  const deliver = (orderId: string, affiliateId: string, at: string) =>
    ledger.onOrderStatusChanged(
      orderEvent(
        {
          eventId: `d-${orderId}`,
          orderId,
          orderNumber: `L-${orderId}`,
          leadId: `9${orderId}`,
          affiliateId,
          streamId: '31',
          codAmount: 251000 + 40000,
          occurredAt: at,
        },
        { salePrice: 251000 },
      ),
    );
  const remit = (orderId: string) =>
    ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${orderId}`,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: 251000 + 40000,
      elchiFee: 40000,
      marketPaidAmount: 251000,
      occurredAt: '2026-11-20T10:00:00.000Z',
    });
  const selfEmployed = (affiliateId: string, fullName: string) =>
    new SelfEmployedService(ds, { get: () => undefined } as never).setManually({
      affiliateId,
      selfEmployed: true,
      updatedBy: '7',
      fullName,
    });
  /** Sotuvchining mavjud haqi va to‘langan pul yechish so‘rovi. */
  const paid = async (
    affiliateId: string,
    orderId: string,
    amount: number,
    fullName: string,
  ) => {
    await deliver(orderId, affiliateId, '2026-11-10T05:00:00.000Z');
    await remit(orderId);
    await selfEmployed(affiliateId, fullName);
    const req = await withdrawals.create({ affiliateId, amount });
    await withdrawals.approve({
      id: req.id,
      approverId: '7',
      currentFullName: fullName,
    });
    await withdrawals.markPaid({ id: req.id, paidBy: '8' });
    return req.id;
  };

  beforeAll(async () => {
    if (!new URL(url!).pathname.endsWith('_finance_test'))
      throw new Error(
        'FINANCE_TEST_DATABASE_URL nomi _finance_test bilan tugashi kerak',
      );
    schemaLock = new Client({ connectionString: url });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      FINANCE_SCHEMA_TEST_LOCK,
    ]);
    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA IF EXISTS finance CASCADE');
    await admin.query('CREATE SCHEMA finance');
    await admin.end();
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'finance',
      entities: [OutboxEvent],
      migrations: [
        CreateFinanceTables1724673600000,
        CreateCodReconciliation1724932800000,
        CreatePayoutSchedule1727568000000,
        CreateLedger1795478400000,
        AddJournalLeadIndex1795564800000,
        CreateWithdrawal1795651200000,
        CreateWholesalerSettlement1795737600000,
        CreateFeeHold1795824000000,
        AddRemittanceResolution1796860800000,
        CreateSettlementResponse1796947200000,
        CreateTextSetting1796774400000,
        CreateSelfEmployed1798761600000,
        CreatePayoutCard1799107200000,
        CreateReturnPending1799193600000,
        CreateOrderFact1799280000000,
        AddDeliveryRoundingLineKind1799452800000,
        FinanceOutbox1800000006800,
        BalanceMovements1800000010407,
        Be81OperatorFee1800000140081,
      ],
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    ledger = new LedgerService(ds);
    withdrawals = new WithdrawalService(ds, ledger);
    receipts = new WithdrawalReceiptService(ds);
    rpc = new FinanceDocumentsController(receipts);
    await ds.query(
      `INSERT INTO finance.text_setting (key, value, effective_from) VALUES
         ('payer_name', 'Elchi Market MChJ', '2026-01-01T00:00:00Z'),
         ('payer_tin', '312345678', '2026-01-01T00:00:00Z')`,
    );
  }, 300_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await ds.destroy();
    }
    await schemaLock?.end();
  });

  it('TC1 + qabul mezoni 1: kvitansiyada summa, 1% soliq, sana va karta oxirgi 4 raqami — pul yechish yozuvidan', async () => {
    const id = await paid('42', '601', 60_000, 'Jasur Toshmatov');
    // karta orqali to‘langan (BE-58 provayder) — niqob saqlangan, PDF da faqat oxirgi 4 raqam
    await ds.query(
      `UPDATE finance.withdrawal_request
          SET payout_mode = 'CARD', card_mask = '8600 **** **** 1234', payout_ref = 'PX-1',
              paid_at = '2026-11-21T09:37:00Z'
        WHERE id = $1`,
      [id],
    );
    const [w] = (await ds.query(
      `SELECT amount::int, tax_amount::int AS tax, net_amount::int AS net FROM finance.withdrawal_request WHERE id = $1`,
      [id],
    )) as Array<{ amount: number; tax: number; net: number }>;
    expect(w).toEqual({ amount: 60_000, tax: 600, net: 59_400 });

    const file = await rpc.adminReceipt({ id });
    expect(file).toMatchObject({
      fileName: `kvitansiya_${id}.pdf`,
      contentType: 'application/pdf',
      withdrawalId: id,
      affiliateId: '42',
      amount: w.amount,
      taxAmount: w.tax,
      netAmount: w.net,
    });
    const { text, pages } = inspectPdf(Buffer.from(file.base64, 'base64'));
    expect(pages).toHaveLength(1);
    for (const part of [
      'PUL O‘TKAZILGANI HAQIDA KVITANSIYA',
      'Jasur Toshmatov (sotuvchi ID 42)',
      'To‘langan: \n21.11.2026 14:37',
      'kartaga, **** **** **** 1234',
      '60 000 so‘m',
      'Soliq (1%): \n−600 so‘m',
      '59 400 so‘m',
    ])
      expect(text).toContain(part);
    expect(text).not.toContain('8600');

    // sotuvchi kabinetidagi kvitansiya — xuddi shu fayl
    const own = await receipts.receipt({ affiliateId: '42', id });
    expect(Object.keys(own).sort()).toEqual([
      'base64',
      'contentType',
      'fileName',
    ]);
    expect(inspectPdf(Buffer.from(own.base64, 'base64')).text).toBe(text);
  });

  it('TC3: sotuvchi boshqa sotuvchi kvitansiyasini ololmaydi (404), moliya oladi; to‘lanmagan — ikkalasida 404', async () => {
    const other = await paid('43', '701', 50_000, 'Malika Yusupova');
    await expect(
      receipts.receipt({ affiliateId: '42', id: other }),
    ).rejects.toMatchObject({ status: 404, message: 'Kvitansiya topilmadi' });
    await expect(
      receipts.receipt({ affiliateId: '43', id: other }),
    ).resolves.toMatchObject({ fileName: `kvitansiya_${other}.pdf` });
    await expect(rpc.adminReceipt({ id: other })).resolves.toMatchObject({
      affiliateId: '43',
      amount: 50_000,
      taxAmount: 500,
    });

    await deliver('702', '43', '2026-11-12T05:00:00.000Z');
    await remit('702');
    await ds.query(
      `UPDATE finance.withdrawal_request SET request_day = request_day - 1`,
    );
    const open = await withdrawals.create({
      affiliateId: '43',
      amount: 50_000,
    });
    for (const id of [open.id, '999999', 'abc', '', undefined])
      await expect(
        rpc.adminReceipt({ id: id as string }),
      ).rejects.toMatchObject({ status: 404 });
    // sotuvchi yo‘li ID siz chaqirilmaydi (gateway tokendan beradi)
    await expect(
      receipts.receipt({ affiliateId: '', id: other }),
    ).rejects.toBeDefined();
  });

  it('karta niqobi: faqat oxirgi 4 raqam; buzilgan niqob — «—»', () => {
    expect(cardLast4('8600 **** **** 1234')).toBe('**** **** **** 1234');
    expect(cardLast4(null)).toBe('—');
    expect(cardLast4('xx')).toBe('—');
  });
});
