import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import {
  moneyFromDb,
  OPERATOR_EMPLOYMENT_BATCH,
  OPERATOR_FEE_RPC,
  OperatorEmployment,
  OperatorEmploymentAnswer,
  RmqClient,
  runAsLeader,
  sendRpc,
} from '@app/common';
import { LedgerService } from './ledger.service';

/** Hodisa navbati identity ni uzoq kutmasin: javob bo‘lmasa cron qayta so‘raydi. */
const IDENTITY_TIMEOUT_MS = 3_000;
/** Shundan uzoq aniqlanmagan haq — logda xato (odatda soniyalar ichida aniqlanadi). */
const STUCK_MS = 3_600_000;

interface PendingFee {
  orderId: string;
  operatorId: string;
  confirmedAt: Date;
  createdAt: Date;
}

/**
 * BE-81: yetkazilgan buyurtma haqini YaTT operatorga yozish. Qaror ikki bosqichda: `operator_fee` (PENDING, summa) taqsimot
 * bilan birga yoziladi, bu yerda identity dan lid tasdiqlangan paytdagi ish turi so‘raladi va bir marta yopiladi:
 * - FREELANCE — `OPERATOR_FEE` jurnali: CALL_CENTER −haq, OPERATOR +haq. Holati — buyurtmaning «Qo‘ng‘iroq markazi»
 *   yozuviniki: Elchi puli shu orada kelgan bo‘lsa darhol AVAILABLE, aks holda HOLD (RECORDED);
 * - STAFF yoki bunday foydalanuvchi yo‘q — haq yozilmaydi (SKIPPED);
 * - buyurtma shu orada qaytarilgan — yozilmaydi (RETURNED).
 *
 * Asosiy taqsimot (ORDER_DELIVERED) o‘zgarmaydi. Identity javob bermasa qator PENDING da qoladi va har 5 daqiqada qayta
 * uriniladi. Ikki marta yozilmaydi: qator va buyurtma qulfi, jurnal esa buyurtmaga bitta (`kind`, `reference_id`).
 */
@Injectable()
export class OperatorFeeService {
  private readonly logger = new Logger(OperatorFeeService.name);

  constructor(
    private readonly db: DataSource,
    private readonly ledger: LedgerService,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Cron('20 */5 * * * *', {
    name: 'finance-operator-fee',
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async retry(): Promise<void> {
    await runAsLeader(this.db, 'finance-operator-fee', () => this.resolve());
  }

  /**
   * Aniqlanmagan haqlar (hammasi yoki bitta buyurtma). Xato tashlamaydi: hodisa allaqachon ishlangan, haq qatori
   * bazada — keyingi yurishda qayta uriniladi. Qaytadi: yopilgan qatorlar soni.
   */
  async resolve(orderId?: string): Promise<number> {
    const pending = (await this.db.query(
      `SELECT order_id AS "orderId", operator_id AS "operatorId", confirmed_at AS "confirmedAt", created_at AS "createdAt"
         FROM finance.operator_fee
        WHERE status = 'PENDING' AND ($1::text IS NULL OR order_id = $1)
        ORDER BY created_at LIMIT ${OPERATOR_EMPLOYMENT_BATCH}`,
      [orderId ?? null],
    )) as PendingFee[];
    if (!pending.length) return 0;
    let answers: OperatorEmploymentAnswer[];
    try {
      answers = await sendRpc<OperatorEmploymentAnswer[]>(
        this.identity,
        { cmd: OPERATOR_FEE_RPC.EMPLOYMENT_AT },
        {
          items: pending.map((p) => ({
            operatorId: p.operatorId,
            at: new Date(p.confirmedAt).toISOString(),
          })),
        },
        IDENTITY_TIMEOUT_MS,
      );
      if (!Array.isArray(answers) || answers.length !== pending.length)
        throw new Error('identity javobi to‘liq emas');
    } catch (error) {
      const stuck =
        Date.now() - new Date(pending[0].createdAt).getTime() > STUCK_MS;
      this.logger[stuck ? 'error' : 'warn'](
        `Operator haqi: ish turi aniqlanmadi (${pending.length} ta buyurtma), qayta uriniladi — ${(error as Error).message}`,
      );
      return 0;
    }
    let closed = 0;
    for (const [i, { orderId: id }] of pending.entries())
      try {
        if (await this.close(id, answers[i].employment)) closed++;
      } catch (error) {
        this.logger.error(
          `Operator haqi, buyurtma ${id}: ${(error as Error).message}`,
        );
      }
    return closed;
  }

  /** Bitta qarorni yopish — yetkazish, o‘tkazma va qaytarish hodisalari bilan bir xil buyurtma qulfi ostida. */
  private close(
    orderId: string,
    employment: OperatorEmployment | null,
  ): Promise<boolean> {
    return this.db.transaction(async (m) => {
      await this.ledger.lockOrder(m, orderId);
      const [fee] = (await m.query(
        `SELECT operator_id AS "operatorId", amount::text AS amount, delivered_at AS "deliveredAt"
           FROM finance.operator_fee WHERE order_id = $1 AND status = 'PENDING' FOR UPDATE`,
        [orderId],
      )) as Array<{ operatorId: string; amount: string; deliveredAt: Date }>;
      if (!fee) return false; // parallel yurish yopgan
      const finish = (status: string, journalId: string | null = null) =>
        m.query(
          `UPDATE finance.operator_fee SET status = $2, employment = $3, journal_id = $4, resolved_at = now()
            WHERE order_id = $1`,
          [orderId, status, employment, journalId],
        );
      if (employment !== OperatorEmployment.FREELANCE) {
        if (!employment)
          this.logger.warn(
            `Buyurtma ${orderId}: operator ${fee.operatorId} topilmadi — haq yozilmadi`,
          );
        await finish('SKIPPED');
        return true;
      }
      const [source] = (await m.query(
        `SELECT e.state FROM finance.journal j
           JOIN finance.ledger_entry e ON e.journal_id = j.id AND e.line_kind = 'CALL_CENTER_FEE'
          WHERE j.kind = 'ORDER_DELIVERED' AND j.reference_id = $1 LIMIT 1`,
        [orderId],
      )) as Array<{ state: 'HOLD' | 'AVAILABLE' | 'REVERSED' }>;
      if (!source)
        throw new Error('«Qo‘ng‘iroq markazi» yozuvi yo‘q — haq ajratilmaydi');
      if (source.state === 'REVERSED') {
        await finish('RETURNED');
        return true;
      }
      const amount = moneyFromDb(fee.amount);
      const line = {
        lineKind: 'OPERATOR_FEE' as const,
        itemSeq: 0,
        productId: null,
      };
      const journalId = await this.ledger.writeJournal(
        m,
        {
          kind: 'OPERATOR_FEE',
          referenceId: orderId,
          orderId,
          eventId: `operator-fee:${orderId}`,
          occurredAt: new Date(fee.deliveredAt).toISOString(),
          gross: amount,
        },
        [
          { ...line, account: 'CALL_CENTER', ownerId: '', amount: -amount },
          { ...line, account: 'OPERATOR', ownerId: fee.operatorId, amount },
        ],
        source.state,
      );
      if (!journalId)
        throw new Error('haq jurnali allaqachon bor, qaror PENDING');
      await finish('RECORDED', journalId);
      return true;
    });
  }
}
