import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  AdminStreamChangeResult,
  AffiliateStreamStatus,
  FraudActionType,
  FraudMeasureEvent,
  LEAD_EVENTS,
  LeadErrorCode,
  OutboxEvent,
} from '@app/common';
import {
  AdminStreamListService,
  FraudStop,
  RawStop,
  stopOf,
} from './admin-stream-list.service';
import { changePayload } from './admin-stream.payload';
import { AffiliateIdentityClient } from './affiliate-identity.client';
import { FraudAction, Stream } from './entities';

/**
 * BE-55: admin sotuvchi sahifasini sabab bilan to‘xtatadi va qayta ochadi. To‘xtatilgan sahifa landingda NOT_ACCEPTED,
 * yangi lid — 409 LANDING_NOT_OPEN (BE-11, o‘zgarmagan). Har amal firibgarlik markazi choralarida (`fraud_action`,
 * faqat qo‘shiladi), to‘xtatish sotuvchiga xabar uchun outbox orqali (`fraud.measure.applied`) — bitta tranzaksiyada.
 * Admin belgisi (`admin_stopped_at`) sotuvchi blokdan chiqarilganda ham sahifani yopiq ushlaydi.
 */
@Injectable()
export class AdminStreamService {
  private readonly logger = new Logger(AdminStreamService.name);

  constructor(
    private readonly db: DataSource,
    private readonly identity: AffiliateIdentityClient,
    private readonly view: AdminStreamListService,
  ) {}

  async stop(input: unknown): Promise<AdminStreamChangeResult> {
    const { actorId, streamId, reason } = changePayload(input);
    const now = new Date();
    const done = await this.db.transaction(async (m) => {
      const stream = await this.lock(m, streamId);
      if (stream.adminStoppedAt)
        throw new ConflictException({
          message: 'Sahifa allaqachon to‘xtatilgan',
          errorCode: LeadErrorCode.STREAM_ALREADY_STOPPED,
        });
      const fraud = await this.fraudOf(m, stream);
      // Firibgarlik yoki blok bilan to‘xtagan sahifaga ham belgi qo‘yiladi: blok olinganda yopiq qoladi
      await m.getRepository(Stream).update(
        { id: stream.id },
        {
          status: AffiliateStreamStatus.STOPPED,
          adminStoppedAt: now,
          adminStoppedBy: actorId,
          adminStopReason: reason,
        },
      );
      await this.record(m, stream, actorId, reason, {
        action: FraudActionType.STOP_STREAM,
        evidence: { source: 'ADMIN', before: before(stream, fraud) },
      });
      const repo = m.getRepository(OutboxEvent);
      await repo.save(
        repo.create({
          aggregateType: 'fraud',
          aggregateId: String(stream.id),
          eventType: LEAD_EVENTS.FRAUD_MEASURE,
          payload: {
            eventId: randomUUID(),
            incidentId: null,
            affiliateId: String(stream.affiliateId),
            streamId: String(stream.id),
            streamCode: stream.code, // BE-66: xabar matnida
            action: FraudActionType.STOP_STREAM,
            reason,
            at: now.toISOString(),
          } satisfies FraudMeasureEvent,
        }),
      );
      return { stream, fraud };
    });
    return this.result(done.stream, done.fraud);
  }

  async resume(input: unknown): Promise<AdminStreamChangeResult> {
    const { actorId, streamId, reason, overrideFraud } = changePayload(input);
    const done = await this.db.transaction(async (m) => {
      const stream = await this.lock(m, streamId);
      if (stream.status === AffiliateStreamStatus.ACTIVE)
        throw new ConflictException({
          message: 'Sahifa to‘xtatilmagan — qayta ochish shart emas',
          errorCode: LeadErrorCode.STREAM_NOT_STOPPED,
        });
      if (stream.fraudStoppedAt && !overrideFraud)
        throw new ConflictException({
          message:
            'Sahifa firibgarlik qarori bilan to‘xtatilgan — qayta ochishni tasdiqlang',
          errorCode: LeadErrorCode.STREAM_FRAUD_STOPPED,
        });
      // Ataylab qulf ichida (bitta qator, faqat admin): blok va qayta ochish orasida poyga bo‘lmasin
      if (await this.blocked(stream.affiliateId))
        throw new ConflictException({
          message:
            'Sotuvchi bloklangan yoki o‘chirilgan: avval blokdan chiqaring',
          errorCode: LeadErrorCode.AFFILIATE_BLOCKED,
        });
      const fraud = await this.fraudOf(m, stream);
      await m.getRepository(Stream).update(
        { id: stream.id },
        {
          status: AffiliateStreamStatus.ACTIVE,
          adminStoppedAt: null,
          adminStoppedBy: null,
          adminStopReason: null,
          fraudStoppedAt: null,
        },
      );
      await this.record(m, stream, actorId, reason, {
        action: FraudActionType.RESUME_STREAM,
        evidence: {
          source: 'ADMIN',
          cleared: {
            admin: !!stream.adminStoppedAt,
            fraud: !!stream.fraudStoppedAt,
          },
          fraudIncidentId: fraud?.incidentId ?? null,
          before: before(stream, fraud),
        },
      });
      return { stream, fraud };
    });
    return this.result(done.stream, done.fraud);
  }

  private async lock(m: EntityManager, streamId: string): Promise<Stream> {
    const stream = await m.getRepository(Stream).findOne({
      where: { id: streamId, isDeleted: false },
      lock: { mode: 'pessimistic_write' },
    });
    if (!stream) throw new NotFoundException('Sahifa topilmadi');
    return stream;
  }

  /** Firibgarlik qarori bilan to‘xtatilgan bo‘lsa — oxirgi STOP_STREAM qarori (kim, sabab, hodisa). */
  private async fraudOf(
    m: EntityManager,
    stream: Stream,
  ): Promise<FraudStop | undefined> {
    if (!stream.fraudStoppedAt) return undefined;
    return (await this.view.fraudStops(m, [stream.id])).get(String(stream.id));
  }

  /** Identity xatosi yoki javobsizlik — 503, hech narsa o‘zgarmaydi (tranzaksiya qaytadi). */
  private async blocked(affiliateId: string): Promise<boolean> {
    try {
      return await this.identity.isBlocked(String(affiliateId));
    } catch (err) {
      this.logger.warn(
        `Sotuvchi ${affiliateId} holati olinmadi: ${(err as Error)?.message ?? String(err)}`,
      );
      throw new ServiceUnavailableException('Identity vaqtincha javob bermadi');
    }
  }

  private async record(
    m: EntityManager,
    stream: Stream,
    actorId: string,
    reason: string,
    a: { action: FraudActionType; evidence: Record<string, unknown> },
  ): Promise<void> {
    const repo = m.getRepository(FraudAction);
    await repo.save(
      repo.create({
        incidentId: null,
        action: a.action,
        rule: null,
        targetType: 'STREAM',
        targetId: String(stream.id),
        affiliateId: String(stream.affiliateId),
        reason,
        evidence: a.evidence,
        actorId,
      }),
    );
  }

  /** Tranzaksiyadan keyin: yangi holat va qulf ostida o‘qilgan oldingi holat (ismlar bilan). */
  private async result(
    locked: Stream,
    fraud: FraudStop | undefined,
  ): Promise<AdminStreamChangeResult> {
    const after = await this.db
      .getRepository(Stream)
      .findOneByOrFail({ id: locked.id });
    const { stream, stop } = await this.view.change(after, locked, fraud);
    return { stream, before: { status: locked.status, stop } };
  }
}

/** Dalil uchun oldingi holat (ismsiz, ID lar bilan). */
function before(
  stream: Stream,
  fraud: FraudStop | undefined,
): { status: AffiliateStreamStatus; stop: RawStop | null } {
  return { status: stream.status, stop: stopOf(stream, fraud) };
}
