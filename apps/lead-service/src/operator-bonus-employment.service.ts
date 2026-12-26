import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import {
  OPERATOR_EMPLOYMENT_BATCH,
  OPERATOR_FEE_RPC,
  OperatorEmployment,
  OperatorEmploymentAnswer,
  RmqClient,
  runAsLeader,
  sendRpc,
} from '@app/common';

/** Hodisa navbati identity ni uzoq kutmasin: javob bo‘lmasa cron qayta so‘raydi. */
const IDENTITY_TIMEOUT_MS = 3_000;

/**
 * BE-81 [taklif]: YaTT operatorga ish haqi bonuslari (BE-51 sotuv, BE-45 upsell) yozilmaydi — u shu buyurtma uchun
 * haqini moliyadan oladi (`OPERATOR` hisobi). Bonus yozilganda tekshirilmagan bo‘ladi (hisobot va statistikada yo‘q),
 * keyin identity dan lid tasdiqlangan paytdagi ish turi olinadi: YaTT niki o‘chiriladi, qolgani hisobga kiradi. Identity
 * javob bermasa har 5 daqiqada qayta uriniladi — shtatdagi operator bonusi yo‘qolmaydi.
 */
@Injectable()
export class OperatorBonusEmploymentService {
  private readonly logger = new Logger(OperatorBonusEmploymentService.name);

  constructor(
    private readonly db: DataSource,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Cron('40 */5 * * * *', {
    name: 'lead-operator-bonus-employment',
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async retry(): Promise<void> {
    await runAsLeader(this.db, 'lead-operator-bonus-employment', () =>
      this.resolve(),
    );
  }

  /** Tekshirilmagan bonuslar (hammasi yoki bitta lid). Xato tashlamaydi — bonus bazada, keyin qayta uriniladi. */
  async resolve(leadId?: string): Promise<void> {
    try {
      const rows = (await this.db.query(
        `SELECT b.id::text AS id, b.operator_id::text AS "operatorId", COALESCE(l.confirmed_at, b.earned_at) AS at
           FROM lead.operator_bonus b JOIN lead.lead l ON l.id = b.lead_id
          WHERE NOT b.employment_checked AND ($1::bigint IS NULL OR b.lead_id = $1)
          ORDER BY b.id LIMIT ${OPERATOR_EMPLOYMENT_BATCH}`,
        [leadId ?? null],
      )) as Array<{ id: string; operatorId: string; at: Date }>;
      if (!rows.length) return;
      const answers = await sendRpc<OperatorEmploymentAnswer[]>(
        this.identity,
        { cmd: OPERATOR_FEE_RPC.EMPLOYMENT_AT },
        {
          items: rows.map((r) => ({
            operatorId: r.operatorId,
            at: new Date(r.at).toISOString(),
          })),
        },
        IDENTITY_TIMEOUT_MS,
      );
      if (!Array.isArray(answers) || answers.length !== rows.length)
        throw new Error('identity javobi to‘liq emas');
      const freelance = rows
        .filter(
          (_, i) => answers[i].employment === OperatorEmployment.FREELANCE,
        )
        .map((r) => r.id);
      // bitta so‘rovda: YaTT niki o‘chadi, qolgani hisobga kiradi — yarim holat yo‘q
      await this.db.query(
        `WITH d AS (
           DELETE FROM lead.operator_bonus WHERE id = ANY($2::bigint[]) AND NOT employment_checked)
         UPDATE lead.operator_bonus SET employment_checked = true
          WHERE id = ANY($1::bigint[]) AND NOT id = ANY($2::bigint[])`,
        [rows.map((r) => r.id), freelance],
      );
    } catch (error) {
      this.logger.warn(
        `Operator bonusi: ish turi aniqlanmadi, qayta uriniladi — ${(error as Error).message}`,
      );
    }
  }
}
