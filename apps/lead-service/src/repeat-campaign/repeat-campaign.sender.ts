import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import {
  CUSTOMER_MARKETING_RPC,
  CUSTOMER_MARKETING_STATUS_MAX,
  CustomerMarketingSmsInput,
  CustomerMarketingSmsStatus,
  returningRows,
  RmqClient,
  runAsLeader,
  sendRpc,
  smsQuietUntil,
} from '@app/common';
import { RepeatSkipReason } from '../entities/repeat-campaign.entity';
import { MarketingConsentService } from '../marketing-consent.service';
import {
  countedSms,
  MARKETING_SMS_MONTHLY_MAX,
  monthlyWindowStart,
} from './repeat-campaign.sql';
import { RepeatCampaignService } from './repeat-campaign.service';
import { repeatOfferLinkBuilder } from './repeat-offer.token';

export const REPEAT_CAMPAIGN_JOB = 'repeat-campaign-sender';
/** Bir vaqtda shuncha SMS (notification navbatini to‘ldirmaslik uchun) [taklif]. */
const PARALLEL = 5;
/** Bir daqiqada ko‘pi bilan [taklif]: 09:00–18:00 da ~108 000 SMS. */
const MAX_PER_TICK = 200;
const TICK_BUDGET_MS = 50_000;
/** notification-service SMS ni shundan keyin yaratmaydi. */
const SEND_WITHIN_MS = 60_000;
/** Shundan keyin ham notification-service da yo‘q SMS — aniq yaratilmagan (`SEND_WITHIN_MS` + zaxira). */
const LOST_AFTER_MS = 3 * 60_000;

const KEY = /^repeat-campaign:([1-9]\d{0,18})$/;
const keyOf = (recipientId: string) => `repeat-campaign:${recipientId}`;

interface PendingRow {
  id: string;
  campaignId: string;
  phone: string;
}

/**
 * BE-109: kampaniya SMS larini yuborish — har daqiqa, bitta nusxada (BE-03).
 *
 * Bir mijozga bir kampaniyada bitta SMS va 31 kunda ko‘pi bilan 2 ta: SMS berilishidan OLDIN mijoz qatori (rozilik)
 * qulf ostida chegarada joy band qilinadi (`QUEUED`), keyin notification-service ga `repeat-campaign:<id>` kaliti bilan
 * beriladi — u kalit bo‘yicha SMS ni bir marta yaratadi. Javob kelmasa yoki jarayon to‘xtasa qator `QUEUED` da qoladi:
 * keyingi daqiqada holati so‘raladi; yaratilmagani aniq bo‘lsagina navbatga qaytadi.
 */
@Injectable()
export class RepeatCampaignSender {
  private readonly logger = new Logger(RepeatCampaignSender.name);
  /** Joriy vaqt (testda almashtiriladi). */
  clock: () => Date = () => new Date();

  constructor(
    private readonly db: DataSource,
    private readonly campaigns: RepeatCampaignService,
    private readonly consents: MarketingConsentService,
    private readonly config: ConfigService,
    @Inject(RmqClient.NOTIFICATION) private readonly notification: ClientProxy,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, {
    name: REPEAT_CAMPAIGN_JOB,
    waitForCompletion: true,
  })
  async tick(): Promise<void> {
    try {
      await runAsLeader(this.db, REPEAT_CAMPAIGN_JOB, () => this.run());
    } catch (error) {
      this.logger.error(
        `Kampaniya SMS lari xato: ${(error as Error).message} — keyingi daqiqada davom etadi`,
      );
    }
  }

  async run(): Promise<void> {
    await this.collect();
    // 8-bo‘lim: 18:00–09:00 (Toshkent) da berilmaydi — navbat 09:00 da davom etadi (TC5)
    if (this.campaigns.sendingEnabled() && !smsQuietUntil(this.clock()))
      await this.send();
    await this.finish();
  }

  private async send(): Promise<void> {
    const until = Date.now() + TICK_BUDGET_MS;
    for (let taken = 0; taken < MAX_PER_TICK && Date.now() < until;) {
      const pending = (await this.db.query(
        `SELECT r.id::text AS id, r.campaign_id::text AS "campaignId", m.phone_e164 AS phone
           FROM lead.repeat_campaign_recipient r
           JOIN lead.repeat_campaign c ON c.id = r.campaign_id
           JOIN lead.marketing_consent m ON m.id = r.consent_id
          WHERE r.status = 'PENDING' AND c.status = 'SENDING'
          ORDER BY r.id LIMIT ${PARALLEL}`,
      )) as PendingRow[];
      if (!pending.length) return;
      taken += pending.length;
      // Rozilik va obunadan chiqish havolasi — faqat BE-108 filtridan
      const { recipients } = await this.consents.recipients({
        phones: pending.map((row) => row.phone),
      });
      const unsubscribe = new Map(
        recipients.map((r) => [r.phone, r.unsubscribeUrl]),
      );
      const results = await Promise.allSettled(
        pending.map((row) => this.sendOne(row, unsubscribe.get(row.phone))),
      );
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
      const outcomes = results.map((r) =>
        r.status === 'fulfilled' ? r.value : 'WAIT',
      );
      // Provayder yoki notification-service da muammo (yoki 18:00 bo‘ldi) — qolganlari keyingi daqiqada. Bitta raqam rad
      // etilsa davom etadi; partiyadan hech biri ketmasa (masalan matn Eskizda tasdiqlanmagan) — to‘xtaydi
      if (
        outcomes.includes('WAIT') ||
        (outcomes.includes('REJECTED') && !outcomes.includes('SENT'))
      )
        return;
    }
  }

  /** WAIT — SMS yakunlanmadi; NONE — SMS berilmadi. `unsubscribeUrl` undefined — filtr raqamni qaytarmadi. */
  private async sendOne(
    row: PendingRow,
    unsubscribeUrl: string | null | undefined,
  ): Promise<'SENT' | 'REJECTED' | 'NONE' | 'WAIT'> {
    // Bitta lahza: `queued_at` va `sendBefore` — yo‘qolgan SMS ni aniqlash (`LOST_AFTER_MS`) shunga tayanadi
    const now = this.clock();
    const text = await this.reserve(row, unsubscribeUrl, now);
    if (!text) return 'NONE';
    const status = await sendRpc<CustomerMarketingSmsStatus | null>(
      this.notification,
      { cmd: CUSTOMER_MARKETING_RPC.SEND },
      {
        key: keyOf(row.id),
        phone: row.phone,
        text,
        sendBefore: new Date(now.getTime() + SEND_WITHIN_MS).toISOString(),
      } satisfies CustomerMarketingSmsInput,
    );
    if (!status) return 'WAIT';
    await this.apply(status);
    if (status.status === 'SENT') return 'SENT';
    return status.status === 'SKIPPED' ? 'REJECTED' : 'WAIT';
  }

  /**
   * Bitta mijoz uchun joy band qilish; SMS matni qaytadi. Rozilik qatori qulflanadi — parallel kampaniyalar va obunadan
   * chiqish shu yerda navbatga turadi. null — SMS ketmaydi (roziligi yo‘q, chegara to‘lgan yoki kampaniya to‘xtatilgan).
   */
  private async reserve(
    row: PendingRow,
    unsubscribeUrl: string | null | undefined,
    now: Date,
  ): Promise<string | null> {
    return this.db.transaction(async (manager) => {
      const [campaign] = (await manager.query(
        `SELECT status, text, link_ttl_days AS "linkTtlDays" FROM lead.repeat_campaign WHERE id = $1 FOR SHARE`,
        [row.campaignId],
      )) as Array<{ status: string; text: string; linkTtlDays: number }>;
      if (campaign?.status !== 'SENDING') return null;
      const [consent] = (await manager.query(
        `SELECT id::text AS id, status FROM lead.marketing_consent WHERE phone_e164 = $1 FOR UPDATE`,
        [row.phone],
      )) as Array<{ id: string; status: string }>;
      const skip = async (reason: RepeatSkipReason) => {
        await manager.query(
          `UPDATE lead.repeat_campaign_recipient SET status = 'SKIPPED', skip_reason = $2
            WHERE id = $1 AND status = 'PENDING'`,
          [row.id, reason],
        );
        return null;
      };
      if (unsubscribeUrl === undefined || consent?.status !== 'GRANTED')
        return skip(RepeatSkipReason.NO_CONSENT);
      const [{ used }] = (await manager.query(
        `SELECT count(*)::int AS used FROM lead.repeat_campaign_recipient r
          WHERE r.consent_id = $1 AND ${countedSms('r', '$2')}`,
        [consent.id, monthlyWindowStart(now)],
      )) as Array<{ used: number }>;
      if (used >= MARKETING_SMS_MONTHLY_MAX)
        return skip(RepeatSkipReason.MONTHLY_LIMIT);
      const link = repeatOfferLinkBuilder(this.config);
      if (!link || !unsubscribeUrl)
        throw new Error('shaxsiy yoki obunadan chiqish havolasi sozlanmagan');
      const reserved = returningRows(
        await manager.query(
          `UPDATE lead.repeat_campaign_recipient
              SET status = 'QUEUED', queued_at = $2, link_expires_at = $2::timestamptz + make_interval(days => $3)
            WHERE id = $1 AND status = 'PENDING' RETURNING id`,
          [row.id, now, campaign.linkTtlDays],
        ),
      );
      return reserved.length
        ? `${campaign.text}\n${link(row.id)}\nObunadan chiqish: ${unsubscribeUrl}`
        : null;
    });
  }

  /** Berilgan SMS lar holati; notification-service da yo‘qlari — navbatga (to‘xtatilgan kampaniyada — `CANCELLED`). */
  private async collect(): Promise<void> {
    const rows = (await this.db.query(
      `SELECT id::text AS id, queued_at AS "queuedAt" FROM lead.repeat_campaign_recipient
        WHERE status = 'QUEUED' ORDER BY queued_at, id LIMIT ${CUSTOMER_MARKETING_STATUS_MAX}`,
    )) as Array<{ id: string; queuedAt: Date }>;
    if (!rows.length) return;
    const statuses = await sendRpc<CustomerMarketingSmsStatus[]>(
      this.notification,
      { cmd: CUSTOMER_MARKETING_RPC.STATUSES },
      { keys: rows.map((row) => keyOf(row.id)) },
    );
    for (const status of statuses) await this.apply(status);
    const known = new Set(statuses.map((status) => status.key));
    const lostBefore = this.clock().getTime() - LOST_AFTER_MS;
    const lost = rows.filter(
      (row) => !known.has(keyOf(row.id)) && row.queuedAt.getTime() < lostBefore,
    );
    if (lost.length)
      await this.db.query(
        // Kampaniya qulfi: bir vaqtdagi «To‘xtatish» dan keyin qator navbatda qolib ketmasin
        `WITH c AS (
           SELECT id, status FROM lead.repeat_campaign
            WHERE id IN (SELECT campaign_id FROM lead.repeat_campaign_recipient WHERE id = ANY($1::bigint[]))
            ORDER BY id FOR SHARE)
         UPDATE lead.repeat_campaign_recipient r
            SET status = CASE WHEN c.status = 'SENDING' THEN 'PENDING' ELSE 'SKIPPED' END,
                skip_reason = CASE WHEN c.status = 'SENDING' THEN NULL ELSE 'CANCELLED' END
           FROM c
          WHERE c.id = r.campaign_id AND r.status = 'QUEUED' AND r.id = ANY($1::bigint[])`,
        [lost.map((row) => row.id)],
      );
  }

  private async apply(sms: CustomerMarketingSmsStatus): Promise<void> {
    const id = KEY.exec(sms.key)?.[1];
    if (!id || sms.status === 'PENDING') return;
    await this.db.query(
      `UPDATE lead.repeat_campaign_recipient r
          SET status = $2::varchar, sent_at = $3,
              skip_reason = CASE WHEN $2::varchar <> 'SKIPPED' THEN NULL
                                 WHEN c.status = 'GRANTED' THEN 'NOT_SENT' ELSE 'NO_CONSENT' END
         FROM lead.marketing_consent c
        WHERE c.id = r.consent_id AND r.id = $1 AND r.status = 'QUEUED'`,
      [id, sms.status, sms.sentAt],
    );
  }

  private async finish(): Promise<void> {
    await this.db.query(
      `UPDATE lead.repeat_campaign c SET status = 'DONE', finished_at = $1
        WHERE c.status = 'SENDING' AND NOT EXISTS (
          SELECT 1 FROM lead.repeat_campaign_recipient r
           WHERE r.campaign_id = c.id AND r.status IN ('PENDING', 'QUEUED'))`,
      [this.clock()],
    );
  }
}
