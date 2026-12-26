import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import {
  AffiliateCapiDeliveriesPageDto,
  AffiliateCapiDeliveryDto,
  AffiliateCapiEvent,
  AffiliateDeliveryDetailDto,
  decryptSecret,
  LeadSource,
} from '@app/common';
import {
  appendAttempt,
  applyJournalFilters,
  applyStatusFilter,
  capBody,
  DeliveryJournalQuery,
  deliveryDetail,
  deliveryStatus,
  isDeliveryId,
  journalPaging,
  journalSummary,
} from './delivery-journal';
import { Click, Lead, Stream } from './entities';
import {
  DeliveryRequestLog,
  ServerEventDeliveryRow,
} from './entities/delivery.entity';
import { POSTBACK_RULES, postbackRetryAt } from './postback.service';

/** Meta CAPI (BE-31) va TikTok Events API (BE-111) uchun umumiy qoidalar. */
export const SERVER_EVENT_RULES = {
  /** Undan eski hodisa yuborilmaydi (Meta 7 kundan eskisini rad etadi; TikTok da ham shu chegara [taklif]). */
  maxAgeMs: 7 * 24 * 3600 * 1000,
  /**
   * Lead: brauzer va server hodisasi (hodisa nomi + event_id) faqat 48 soat ichida birlashtiriladi (Meta va TikTok da
   * bir xil) — kechroq yuborilgan Lead ikki marta sanaladi, shuning uchun yuborilmaydi.
   */
  leadDedupWindowMs: 48 * 3600 * 1000,
} as const;

/** Tarmoqqa xos matnlar va sozlama kaliti. */
export interface ServerEventChannel {
  /** Yuborishni yoqadigan env: qiymati `on`. */
  flagEnv: string;
  /** Jurnaldagi token nomi: «CAPI tokeni», «TikTok tokeni». */
  tokenLabel: string;
  pixelPattern: RegExp;
  /** 7 kundan eski hodisa sababi. */
  tooOld: string;
}

export interface ServerEventCredentials {
  pixelId: string | null;
  tokenEnc: string | null;
}

/** Bitta hodisani tuzish uchun hamma ma’lumot (tekshiruvlardan o‘tgan). */
export interface ServerEventContext {
  event: AffiliateCapiEvent;
  lead: Lead;
  click: Click | null;
  pixelId: string;
  token: string;
  eventTime: Date;
  sourceUrl: string;
  /** Purchase summasi, so‘m. */
  value: number | null;
}

export interface ServerEventRequest {
  url: string;
  body: Record<string, unknown>;
  /** Jurnalga yoziladigan nusxa: tokensiz, mijoz IP si yashirilgan. */
  log: DeliveryRequestLog;
}

export interface ServerEventResponse {
  status: number;
  body: unknown;
}

export type ServerEventOutcome =
  { ok: true } | { ok: false; reason: string; permanent: boolean };

const short = (s: string) => (s.length > 500 ? `${s.slice(0, 497)}...` : s);

/** Matndagi token (tarmoq xatosida qaytsa ham) — `***`. */
const maskToken = (text: string, token: string) =>
  token ? text.split(token).join('***') : text;

/** Tarmoq javobi (1 KB gacha), tokensiz. */
function responseText(body: unknown, token: string): string | null {
  if (body === null || body === undefined) return null;
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return capBody(maskToken(text, token));
}

/** JSON javobni o‘qish: JSON bo‘lmasa — `null` (holat kodi baribir jurnalga tushadi). */
export async function jsonResponse(
  res: Response,
): Promise<ServerEventResponse> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

/**
 * Reklama tarmog‘iga server hodisalari: navbat, qayta urinish va sotuvchi jurnali (BE-31 dan ajratilgan, BE-111).
 * Lead — yangi lid, Purchase — buyurtma birinchi marta yetkazilganda. Faqat sotuvchi sahifasi lidlari: API lidida IP va
 * brauzer sotuvchi serveriniki [taklif]. Tarmoqqa xos qism (sozlama, so‘rov shakli, javobni o‘qish) — voris klassda.
 *
 * `@Injectable()` shu yerda ham shart: usiz konstruktor turlari yozilmaydi va o‘z konstruktori yo‘q vorisga Nest baza va
 * sozlamani bermaydi.
 */
@Injectable()
export abstract class ServerEventDelivery {
  protected abstract readonly logger: Logger;
  protected abstract readonly channel: ServerEventChannel;
  protected abstract readonly entity: new () => ServerEventDeliveryRow;

  constructor(
    protected readonly db: DataSource,
    protected readonly config: ConfigService,
  ) {}

  protected abstract credentials(stream: Stream): ServerEventCredentials;
  protected abstract buildRequest(ctx: ServerEventContext): ServerEventRequest;
  protected abstract send(
    request: ServerEventRequest,
    token: string,
  ): Promise<ServerEventResponse>;
  protected abstract outcome(res: ServerEventResponse): ServerEventOutcome;

  private rows(
    manager: EntityManager = this.db.manager,
  ): Repository<ServerEventDeliveryRow> {
    return manager.getRepository<ServerEventDeliveryRow>(this.entity);
  }

  /** Yangi lid (tekshiruvdagi ariza va dublikat — yo‘q; chaqiruvchi tekshiradi). */
  enqueueLead(
    manager: EntityManager,
    lead: Pick<Lead, 'id' | 'streamId' | 'source' | 'createdAt'>,
  ): Promise<void> {
    return this.enqueue(
      manager,
      lead,
      AffiliateCapiEvent.LEAD,
      lead.createdAt ?? new Date(),
      null,
    );
  }

  /** Yetkazildi: summa — mijoz to‘lagan jami (COD), so‘m [taklif; dizayn p-s6 «292 000»]. */
  enqueuePurchase(
    manager: EntityManager,
    lead: Pick<Lead, 'id' | 'streamId' | 'source'>,
    value: number,
    at: Date,
  ): Promise<void> {
    return this.enqueue(manager, lead, AffiliateCapiEvent.PURCHASE, at, value);
  }

  private async enqueue(
    manager: EntityManager,
    lead: Pick<Lead, 'id' | 'streamId' | 'source'>,
    event: AffiliateCapiEvent,
    eventTime: Date,
    value: number | null,
  ): Promise<void> {
    if (lead.source !== LeadSource.LANDING || !lead.streamId) return;
    const stream = await manager
      .getRepository(Stream)
      .findOne({ where: { id: lead.streamId } });
    if (!stream) return;
    const { pixelId, tokenEnc } = this.credentials(stream);
    if (!pixelId || !tokenEnc) return;
    await this.rows(manager)
      .createQueryBuilder()
      .insert()
      .values({
        leadId: lead.id,
        streamId: stream.id,
        event,
        attempts: 0,
        nextAttemptAt: new Date(),
        eventTime,
        value:
          value !== null && Number.isSafeInteger(value) && value >= 0
            ? String(value)
            : null,
      })
      .orIgnore()
      .execute();
  }

  /** Cron tanasi: bayroq o‘chiq bo‘lsa navbat yig‘iladi, lekin yuborilmaydi. */
  protected async runIfEnabled(label: string): Promise<void> {
    if (this.config.get<string>(this.channel.flagEnv) !== 'on') return;
    try {
      await this.sendDue();
    } catch (error) {
      this.logger.error(`${label} yuborish xato: ${(error as Error).message}`);
    }
  }

  /** Vaqti kelganlarni qisqa tranzaksiyada band qiladi, HTTP ni tranzaksiyadan tashqarida yuboradi (BE-14 namunasi). */
  async sendDue(now = new Date()): Promise<number> {
    const claimed = await this.db.transaction(async (manager) => {
      const repo = this.rows(manager);
      const rows = await repo
        .createQueryBuilder('d')
        .where('d.delivered_at IS NULL AND d.next_attempt_at <= :now', { now })
        .orderBy('d.next_attempt_at', 'ASC')
        .take(POSTBACK_RULES.batch)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();
      if (rows.length)
        await repo.update(
          { id: In(rows.map((r) => r.id)) },
          { nextAttemptAt: new Date(now.getTime() + POSTBACK_RULES.leaseMs) },
        );
      return rows;
    });
    let sent = 0;
    for (const row of claimed) if (await this.deliver(row, now)) sent++;
    return sent;
  }

  /** So‘rov yuborilmaydi: qator darhol FAILED («O‘tkazib yuborildi»), sabab jurnalda. */
  private async skip(row: ServerEventDeliveryRow, reason: string) {
    await this.rows().update(row.id, {
      nextAttemptAt: null,
      lastError: short(reason),
    });
    return false;
  }

  private landingUrl(code: string): string {
    const base = (
      this.config.get<string>('LEAD_LANDING_BASE_URL') ?? ''
    ).replace(/\/+$/, '');
    return `${base}/${code}`;
  }

  private async deliver(
    row: ServerEventDeliveryRow,
    now: Date,
  ): Promise<boolean> {
    const { tokenLabel, pixelPattern, tooOld } = this.channel;
    const [lead, stream] = await Promise.all([
      this.db.getRepository(Lead).findOne({ where: { id: row.leadId } }),
      this.db.getRepository(Stream).findOne({ where: { id: row.streamId } }),
    ]);
    const { pixelId, tokenEnc } = stream
      ? this.credentials(stream)
      : { pixelId: null, tokenEnc: null };
    if (!lead || !stream || !pixelId || !tokenEnc)
      return this.skip(row, `Sahifada piksel ID yoki ${tokenLabel} yo‘q`);
    if (!pixelPattern.test(pixelId))
      return this.skip(row, 'Piksel ID noto‘g‘ri');
    const purchase = row.event === (AffiliateCapiEvent.PURCHASE as string);
    // Purchase: eng erta yetkazilgan vaqt (tartibsiz hodisada navbatdagi qatorda kechroq vaqt qolgan bo‘lishi mumkin)
    const eventTime =
      (purchase && lead.deliveredAt) || row.eventTime || row.createdAt;
    const age = now.getTime() - eventTime.getTime();
    if (age > SERVER_EVENT_RULES.maxAgeMs) return this.skip(row, tooOld);
    if (!purchase && age > SERVER_EVENT_RULES.leadDedupWindowMs)
      return this.skip(
        row,
        'Lead 48 soatdan kech — brauzer pikseli bilan birlashtirib bo‘lmaydi, yuborilmadi',
      );
    if (purchase && row.value === null)
      return this.skip(row, 'Purchase summasi noma’lum — yuborilmadi');
    let token: string;
    try {
      token = decryptSecret(
        tokenEnc,
        this.config.getOrThrow<string>('INTEGRATION_CREDENTIAL_SECRET'),
      );
    } catch {
      return this.skip(
        row,
        `${tokenLabel}ni ochib bo‘lmadi — tokenni qayta kiriting`,
      );
    }
    const click = lead.clickId
      ? await this.db
          .getRepository(Click)
          .findOne({ where: { id: lead.clickId } })
      : null;
    const request = this.buildRequest({
      event: row.event as AffiliateCapiEvent,
      lead,
      click,
      pixelId,
      token,
      eventTime,
      sourceUrl: this.landingUrl(stream.code),
      value: row.value === null ? null : Number(row.value),
    });

    const attempts = row.attempts + 1;
    let res: ServerEventResponse | null = null;
    let outcome: ServerEventOutcome;
    try {
      res = await this.send(request, token);
      outcome = this.outcome(res);
    } catch (err) {
      outcome = {
        ok: false,
        reason: `Tarmoq: ${(err as Error).message || 'tarmoq xatosi'}`,
        permanent: false,
      };
    }
    const lastError = outcome.ok
      ? null
      : short(maskToken(outcome.reason, token));
    await this.rows().update(row.id, {
      attempts,
      responseCode: res?.status ?? null,
      lastError,
      request: request.log,
      responseBody: responseText(res?.body, token),
      attemptLog: appendAttempt(row.attemptLog, {
        at: new Date().toISOString(),
        responseCode: res?.status ?? null,
        error: lastError,
      }),
      ...(outcome.ok ? { deliveredAt: now } : {}),
      nextAttemptAt:
        outcome.ok ||
        outcome.permanent ||
        attempts >= POSTBACK_RULES.maxAttempts
          ? null
          : postbackRetryAt(attempts, now),
    });
    return outcome.ok;
  }

  /** Sotuvchi jurnali (FE-28): hodisa, holat, urinishlar, javob kodi va xato sababi; filtrlar va sanoq (§5). */
  async journal(
    affiliateId: string,
    query: DeliveryJournalQuery,
  ): Promise<AffiliateCapiDeliveriesPageDto> {
    const { page, limit } = journalPaging(query);
    const filtered = applyJournalFilters(
      this.rows().createQueryBuilder('d'),
      affiliateId,
      query,
      Object.values(AffiliateCapiEvent),
    );
    const [[rows, total], summary] = await Promise.all([
      applyStatusFilter(filtered.clone(), query.status)
        .orderBy('d.id', 'DESC')
        .skip((page - 1) * limit)
        .take(limit)
        .getManyAndCount(),
      journalSummary(filtered),
    ]);
    const codes = new Map(
      rows.length
        ? (
            await this.db.getRepository(Stream).find({
              where: { id: In([...new Set(rows.map((r) => r.streamId))]) },
            })
          ).map((s) => [s.id, s.code])
        : [],
    );
    return {
      items: rows.map((r): AffiliateCapiDeliveryDto => ({
        id: r.id,
        leadId: r.leadId,
        streamCode: codes.get(r.streamId) ?? '',
        event: r.event as AffiliateCapiEvent,
        status: deliveryStatus(r),
        attempts: r.attempts,
        responseCode: r.responseCode,
        lastError: r.lastError,
        value: r.value === null ? null : Number(r.value),
        deliveredAt: r.deliveredAt?.toISOString() ?? null,
        nextAttemptAt: r.nextAttemptAt?.toISOString() ?? null,
        createdAt: r.createdAt,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      summary,
    };
  }

  /** Qator tafsiloti (FE-28 §2): urinishlar, so‘rov (tokensiz), tarmoq javobi. Faqat o‘z sahifasi, aks holda 404. */
  async detail(
    affiliateId: string,
    id: string,
  ): Promise<AffiliateDeliveryDetailDto> {
    if (!isDeliveryId(id)) throw new NotFoundException('Yozuv topilmadi');
    const row = await this.rows()
      .createQueryBuilder('d')
      .innerJoin(Stream, 's', 's.id = d.stream_id')
      .where('d.id = :id AND s.affiliate_id = :affiliateId', {
        id,
        affiliateId,
      })
      .getOne();
    if (!row) throw new NotFoundException('Yozuv topilmadi');
    return deliveryDetail(row);
  }
}
