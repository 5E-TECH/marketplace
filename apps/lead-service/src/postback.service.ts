import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { lookup as dnsLookup, LookupAddress } from 'dns';
import { request as httpRequest } from 'http';
import { request as httpsRequest } from 'https';
import { DataSource, EntityManager, In } from 'typeorm';
import {
  AffiliateDeliveryDetailDto,
  AffiliatePostbackDto,
  AffiliatePostbackEvent,
  AffiliatePostbacksPageDto,
  AffiliatePostbackStatus,
  AffiliatePostbackTestDto,
  assertSafeUrl,
  decryptSecret,
  ErrorCode,
  isPrivateAddress,
  signHmacSha256,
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
  DELIVERY_LOG_RULES,
} from './delivery-journal';
import { Lead, PostbackDelivery, Stream } from './entities';
import { DeliveryRequestLog } from './entities/delivery.entity';

/** Namuna: notification-service `notification.service.ts:28, 216-219` — 5 urinish, 2^(n-1) daqiqa, ko‘pi bilan 60. */
export const POSTBACK_RULES = {
  maxAttempts: 5,
  maxDelayMinutes: 60,
  /** Gateway RPC kutishi bilan bir xil (`rpc.util.ts` RPC_TIMEOUT_MS). */
  timeoutMs: 10_000,
  /** Yuborish uchun «band» qilish muddati: bir nusxa yuborayotganda ikkinchisi olmaydi. */
  leaseMs: 2 * 60_000,
  batch: 20,
} as const;

/**
 * «Sinov postback» (FE-28 §1) cheklovi [taklif]: bitta sahifaga daqiqasiga 5 ta, soatiga 30 ta. «Qayta sinash» darhol
 * ishlaydi, lekin tugmani bosib turish trekerga so‘rov oqimiga aylanmaydi.
 */
export const POSTBACK_TEST_RULES = {
  perMinute: 5,
  perHour: 30,
} as const;

export const postbackRetryAt = (attempts: number, now: Date) =>
  new Date(
    now.getTime() +
      Math.min(2 ** (attempts - 1), POSTBACK_RULES.maxDelayMinutes) * 60_000,
  );

type MacroSource = Pick<
  Lead,
  'clickId' | 'productId' | 'sub1' | 'sub2' | 'sub3' | 'sub4' | 'sub5'
> & { id: string | null };

/** Sinov (FE-28 §1): `{lead_id}` va `{click_id}` bo‘sh, mahsulot va sub — sahifa sozlamasidan. */
export const testMacros = (
  stream: Pick<
    Stream,
    'productId' | 'sub1' | 'sub2' | 'sub3' | 'sub4' | 'sub5'
  >,
): MacroSource => ({
  id: null,
  clickId: null,
  productId: stream.productId,
  sub1: stream.sub1,
  sub2: stream.sub2,
  sub3: stream.sub3,
  sub4: stream.sub4,
  sub5: stream.sub5,
});

/** URL makrolari [taklif]. Variant (S1/S3) yo‘q (sinov-s1-s3.md). */
export function buildPostbackUrl(
  template: string,
  lead: MacroSource,
  event: AffiliatePostbackEvent,
): string {
  const values: Record<string, string> = {
    status: event,
    lead_id: lead.id ?? '',
    click_id: lead.clickId ?? '',
    product_id: lead.productId,
    sub1: lead.sub1 ?? '',
    sub2: lead.sub2 ?? '',
    sub3: lead.sub3 ?? '',
    sub4: lead.sub4 ?? '',
    sub5: lead.sub5 ?? '',
  };
  return template.replace(/\{(\w+)\}/g, (m, key: string) =>
    key in values ? encodeURIComponent(values[key]) : m,
  );
}

/** DNS javobidagi har manzil tekshiriladi va ulanish aynan shu manzilga (DNS rebinding oralig‘i yo‘q). */
function safeLookup(
  hostname: string,
  options: object,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number,
  ) => void,
): void {
  dnsLookup(hostname, { all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const list = addresses as LookupAddress[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address)))
      return callback(
        Object.assign(new Error('SSRF: ichki manzil'), { code: 'ESSRF' }),
        '',
        0,
      );
    if ((options as { all?: boolean }).all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

/** Treker javobi: kod va tananing boshi (1 KB gacha, FE-28 §2). */
export interface PostbackResponse {
  status: number;
  body: string | null;
}

export type PostbackSender = (
  url: string,
  headers: Record<string, string>,
) => Promise<PostbackResponse>;

const timeoutError = () =>
  Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });

type LookupFn = typeof safeLookup;

/**
 * HTTP qismi: `lookup` — DNS (prod’da doim `safeLookup`), `timeoutMs` — butun so‘rov muddati. Testlar mahalliy
 * serverga ulanish uchun `lookup` ni almashtiradi; prod kodi faqat `sendPostback` ni chaqiradi.
 */
export function requestPostback(
  url: string,
  headers: Record<string, string>,
  lookup: LookupFn,
  timeoutMs: number = POSTBACK_RULES.timeoutMs,
): Promise<PostbackResponse> {
  return new Promise((resolve, reject) => {
    const target = assertSafeUrl(url);
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn();
    };
    /** Javob kodi kelgach: tana uzilsa yoki muddat tugasa ham natija shu kod bilan. */
    let finish: (() => void) | null = null;
    const req = (target.protocol === 'https:' ? httpsRequest : httpRequest)(
      target,
      {
        method: 'GET',
        headers,
        lookup: lookup as never,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const done = () =>
          settle(() =>
            resolve({
              status: res.statusCode ?? 0,
              body: capBody(Buffer.concat(chunks)),
            }),
          );
        finish = done;
        res.on('data', (chunk: Buffer) => {
          if (size < DELIVERY_LOG_RULES.maxResponseBytes) {
            chunks.push(chunk);
            size += chunk.length;
          }
          if (size >= DELIVERY_LOG_RULES.maxResponseBytes) {
            done();
            res.destroy();
          }
        });
        res.on('end', done);
        res.on('error', done);
        res.on('close', done);
      },
    );
    const deadline = setTimeout(() => req.destroy(timeoutError()), timeoutMs);
    req.on('timeout', () => req.destroy(timeoutError()));
    req.on('error', (err) => (finish ? finish() : settle(() => reject(err))));
    req.end();
  });
}

/**
 * GET so‘rov; redirect kuzatilmaydi (3xx — muvaffaqiyatsiz). Javob kodi va tananing boshi (1 KB) qaytadi.
 * Butun so‘rov (DNS, ulanish, javob) `timeoutMs` ichida: sekin javob beradigan treker navbatni ushlab turmaydi.
 * SSRF (BE-14): URL dagi host `assertSafeUrl`, DNS javobidagi har manzil `safeLookup` da tekshiriladi.
 */
export const sendPostback: PostbackSender = (url, headers) =>
  requestPostback(url, headers, safeLookup);

const short = (s: string) => (s.length > 500 ? `${s.slice(0, 497)}...` : s);

/** Tarmoq xatosi → sotuvchiga tushunarli matn (FE-28 §4) [taklif]. */
export function postbackErrorText(err: unknown): string {
  const code = String((err as NodeJS.ErrnoException)?.code ?? '');
  const message = String((err as Error)?.message ?? '');
  if (code === 'ETIMEDOUT' || message === 'timeout')
    return `Javob kelmadi (${POSTBACK_RULES.timeoutMs / 1000} soniya)`;
  if (code === 'ESSRF' || message.includes('SSRF'))
    return "Ichki/xususiy manzilga so'rov taqiqlangan (SSRF)";
  if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA', 'EAI_NONAME'].includes(code))
    return 'Domen topilmadi';
  if (code === 'ECONNREFUSED') return 'Ulanish rad etildi';
  if (['ECONNRESET', 'EPIPE', 'ECONNABORTED'].includes(code))
    return 'Ulanish uzildi';
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code))
    return 'SSL sertifikati yaroqsiz';
  if (message === 'URL formati xato' || message.startsWith('Faqat http'))
    return message;
  return short(`Tarmoq: ${message || code || 'noma’lum xato'}`);
}

/** 2xx dan boshqa javob: «HTTP 500»; 3xx — yo‘naltirish kuzatilmaydi. */
export const httpErrorText = (status: number) =>
  status >= 300 && status < 400
    ? `HTTP ${status} (yo‘naltirish kuzatilmaydi)`
    : `HTTP ${status}`;

const NOT_FOUND = 'Yozuv topilmadi';

/**
 * Postback (BE-14; SOT-5): lid hodisasi o‘z tranzaksiyasida navbatga yoziladi (lead_id + event unikal),
 * har 30 soniyada yuboriladi, 5 urinishdan keyin FAILED. Sotuvchi jurnalni ko‘radi.
 * BE-25 / FE-28: «Sinov postback» (lidsiz `test`), jurnal filtrlari va sanoq, qator tafsiloti, «Qayta yuborish».
 */
@Injectable()
export class PostbackService {
  private readonly logger = new Logger(PostbackService.name);
  sender: PostbackSender = sendPostback;

  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
  ) {}

  /** Sahifada postback URL bo‘lsa navbatga qo‘yadi (takror hodisa e’tiborsiz). */
  async enqueue(
    manager: EntityManager,
    lead: Pick<Lead, 'id' | 'streamId'>,
    event: AffiliatePostbackEvent,
  ): Promise<void> {
    if (!lead.streamId) return;
    const stream = await manager
      .getRepository(Stream)
      .findOne({ where: { id: lead.streamId } });
    if (!stream?.postbackUrl) return;
    await manager
      .createQueryBuilder()
      .insert()
      .into(PostbackDelivery)
      .values({
        leadId: lead.id,
        streamId: stream.id,
        event,
        attempts: 0,
        nextAttemptAt: new Date(),
      })
      .orIgnore()
      .execute();
  }

  @Cron(CronExpression.EVERY_30_SECONDS, {
    name: 'lead-postback',
    waitForCompletion: true,
  })
  async run(): Promise<void> {
    try {
      await this.sendDue();
    } catch (error) {
      this.logger.error(`Postback yuborish xato: ${(error as Error).message}`);
    }
  }

  /** Vaqti kelganlarni qisqa tranzaksiyada band qiladi, HTTP ni tranzaksiyadan tashqarida yuboradi. */
  async sendDue(now = new Date()): Promise<number> {
    const claimed = await this.db.transaction(async (manager) => {
      const rows = await manager
        .getRepository(PostbackDelivery)
        .createQueryBuilder('d')
        .where('d.delivered_at IS NULL AND d.next_attempt_at <= :now', { now })
        .orderBy('d.next_attempt_at', 'ASC')
        .take(POSTBACK_RULES.batch)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();
      if (rows.length)
        await manager
          .getRepository(PostbackDelivery)
          .update(
            { id: In(rows.map((r) => r.id)) },
            { nextAttemptAt: new Date(now.getTime() + POSTBACK_RULES.leaseMs) },
          );
      return rows;
    });
    let sent = 0;
    for (const row of claimed) if (await this.deliver(row, now)) sent++;
    return sent;
  }

  /** Jurnal (BE-14; FE-28 §4–§5): filtrlar, sanoq va xato matni bilan. */
  async journal(
    affiliateId: string,
    query: DeliveryJournalQuery,
  ): Promise<AffiliatePostbacksPageDto> {
    const { page, limit } = journalPaging(query);
    const filtered = applyJournalFilters(
      this.db.getRepository(PostbackDelivery).createQueryBuilder('d'),
      affiliateId,
      query,
      Object.values(AffiliatePostbackEvent),
    );
    const [[rows, total], summary] = await Promise.all([
      applyStatusFilter(filtered.clone(), query.status)
        .orderBy('d.id', 'DESC')
        .skip((page - 1) * limit)
        .take(limit)
        .getManyAndCount(),
      journalSummary(filtered),
    ]);
    const codes = await this.streamCodes(rows.map((r) => r.streamId));
    return {
      items: rows.map((r) => this.toDto(r, codes.get(r.streamId) ?? '')),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      summary,
    };
  }

  /** Qator tafsiloti (FE-28 §2): faqat o‘z sahifasining qatori, aks holda 404. */
  async detail(
    affiliateId: string,
    id: string,
  ): Promise<AffiliateDeliveryDetailDto> {
    const { row } = await this.own(affiliateId, id);
    return deliveryDetail(row);
  }

  /**
   * «Qayta yuborish» (FE-28 §3): faqat 5 urinishdan keyin «Xato» bo‘lgan qator — yangi 5 urinish, birinchisi hozir
   * (keyingi navbat aylanishida, imzo yangi vaqt bilan). Urinishlar tarixi saqlanadi.
   */
  async retry(
    affiliateId: string,
    id: string,
    now = new Date(),
  ): Promise<AffiliatePostbackDto> {
    const { row, stream } = await this.own(affiliateId, id);
    if (row.event === AffiliatePostbackEvent.TEST)
      throw new ConflictException(
        'Sinov postback qayta yuborilmaydi — «Sinov postback» tugmasini qayta bosing',
      );
    const failed =
      deliveryStatus(row) === AffiliatePostbackStatus.FAILED &&
      row.attempts >= POSTBACK_RULES.maxAttempts;
    if (!failed)
      throw new ConflictException(
        'Faqat 5 urinishdan keyin «Xato» bo‘lgan postback qayta yuboriladi',
      );
    if (!stream.postbackUrl)
      throw new ConflictException('Postback manzili saqlanmagan');
    const res = await this.db
      .getRepository(PostbackDelivery)
      .createQueryBuilder()
      .update(PostbackDelivery)
      .set({ attempts: 0, nextAttemptAt: now, lastError: null })
      .where(
        'id = :id AND delivered_at IS NULL AND next_attempt_at IS NULL AND attempts >= :max',
        { id: row.id, max: POSTBACK_RULES.maxAttempts },
      )
      .execute();
    if (!res.affected)
      throw new ConflictException(
        'Faqat 5 urinishdan keyin «Xato» bo‘lgan postback qayta yuboriladi',
      );
    const saved = await this.db
      .getRepository(PostbackDelivery)
      .findOneByOrFail({ id: row.id });
    return this.toDto(saved, stream.code);
  }

  /**
   * «Sinov postback» (FE-28 §1): lidsiz «test» hodisasi jurnalga yoziladi, birinchi urinish shu so‘rov ichida
   * (10 soniya); o‘tmasa — odatdagi 1, 2, 4, 8 daqiqa navbati. Faqat o‘z sahifasi (404), manzil saqlangan bo‘lishi
   * kerak (409), sahifaga daqiqasiga 5 / soatiga 30 ta (429) [taklif].
   */
  async test(
    affiliateId: string,
    streamId: string,
    now = new Date(),
  ): Promise<AffiliatePostbackTestDto> {
    if (!isDeliveryId(streamId))
      throw new NotFoundException('Sahifa bu sotuvchiniki emas');
    const { row, stream } = await this.db.transaction(async (m) => {
      // Sahifa qatori qulflanadi: bir vaqtda bosilgan ikki sinov chegarani birga aylanib o‘tolmaydi
      const stream = await m
        .getRepository(Stream)
        .createQueryBuilder('s')
        .setLock('pessimistic_write')
        .where(
          's.id = :id AND s.affiliate_id = :affiliateId AND s.is_deleted = FALSE',
          { id: streamId, affiliateId },
        )
        .getOne();
      if (!stream) throw new NotFoundException('Sahifa bu sotuvchiniki emas');
      if (!stream.postbackUrl)
        throw new ConflictException('Postback manzili saqlanmagan');
      const [recent] = (await m.query(
        `SELECT count(*) FILTER (WHERE created_at > now() - interval '1 minute')::int AS minute,
                count(*)::int AS hour
           FROM lead.postback_delivery
          WHERE stream_id = $1 AND event = $2 AND created_at > now() - interval '1 hour'`,
        [stream.id, AffiliatePostbackEvent.TEST],
      )) as Array<{ minute: number; hour: number }>;
      if (
        recent.minute >= POSTBACK_TEST_RULES.perMinute ||
        recent.hour >= POSTBACK_TEST_RULES.perHour
      )
        throw new HttpException(
          {
            message:
              recent.minute >= POSTBACK_TEST_RULES.perMinute
                ? `Sinov postback daqiqasiga ${POSTBACK_TEST_RULES.perMinute} tadan ko‘p emas — birozdan so‘ng qayta urinib ko‘ring`
                : `Sinov postback soatiga ${POSTBACK_TEST_RULES.perHour} tadan ko‘p emas — keyinroq qayta urinib ko‘ring`,
            errorCode: ErrorCode.RATE_LIMITED,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      const repo = m.getRepository(PostbackDelivery);
      const row = await repo.save(
        repo.create({
          leadId: null,
          streamId: stream.id,
          event: AffiliatePostbackEvent.TEST,
          attempts: 0,
          // Band: shu so‘rov yuboradi, cron olmaydi
          nextAttemptAt: new Date(now.getTime() + POSTBACK_RULES.leaseMs),
          attemptLog: [],
        }),
      );
      return { row, stream };
    });
    await this.deliver(row, now);
    const saved = await this.db
      .getRepository(PostbackDelivery)
      .findOneByOrFail({ id: row.id });
    return {
      ...this.toDto(saved, stream.code),
      url:
        saved.request?.url ??
        buildPostbackUrl(
          stream.postbackUrl!,
          testMacros(stream),
          AffiliatePostbackEvent.TEST,
        ),
      responseBody: saved.responseBody,
    };
  }

  /** O‘z sahifasining qatori (boshqa sotuvchiniki yoki yo‘q — bir xil 404). */
  private async own(
    affiliateId: string,
    id: string,
  ): Promise<{ row: PostbackDelivery; stream: Stream }> {
    if (!isDeliveryId(id)) throw new NotFoundException(NOT_FOUND);
    const row = await this.db
      .getRepository(PostbackDelivery)
      .createQueryBuilder('d')
      .innerJoin(Stream, 's', 's.id = d.stream_id')
      .where('d.id = :id AND s.affiliate_id = :affiliateId', {
        id,
        affiliateId,
      })
      .getOne();
    if (!row) throw new NotFoundException(NOT_FOUND);
    const stream = await this.db
      .getRepository(Stream)
      .findOneByOrFail({ id: row.streamId });
    return { row, stream };
  }

  private async streamCodes(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const streams = await this.db
      .getRepository(Stream)
      .find({ where: { id: In([...new Set(ids)]) } });
    return new Map(streams.map((s) => [s.id, s.code]));
  }

  private toDto(r: PostbackDelivery, streamCode: string): AffiliatePostbackDto {
    const status = deliveryStatus(r);
    return {
      id: r.id,
      leadId: r.leadId,
      streamCode,
      event: r.event as AffiliatePostbackEvent,
      status,
      attempts: r.attempts,
      responseCode: r.responseCode,
      deliveredAt: r.deliveredAt?.toISOString() ?? null,
      nextAttemptAt: r.nextAttemptAt?.toISOString() ?? null,
      lastError: status === AffiliatePostbackStatus.SENT ? null : r.lastError,
      createdAt: r.createdAt,
    };
  }

  private async deliver(row: PostbackDelivery, now: Date): Promise<boolean> {
    const repo = this.db.getRepository(PostbackDelivery);
    const test = row.event === AffiliatePostbackEvent.TEST;
    const [lead, stream] = await Promise.all([
      test || !row.leadId
        ? null
        : this.db.getRepository(Lead).findOne({ where: { id: row.leadId } }),
      this.db.getRepository(Stream).findOne({ where: { id: row.streamId } }),
    ]);
    if (!stream?.postbackUrl || (!test && !lead)) {
      // So‘rov yuborilmaydi — «O‘tkazib yuborildi» (FAILED, urinish 0)
      await repo.update(row.id, {
        nextAttemptAt: null,
        lastError: !stream?.postbackUrl
          ? 'Sahifada postback manzili yo‘q — yuborilmadi'
          : 'Lid topilmadi — yuborilmadi',
      });
      return false;
    }
    const url = buildPostbackUrl(
      stream.postbackUrl,
      test ? testMacros(stream) : lead!,
      row.event as AffiliatePostbackEvent,
    );
    const headers: Record<string, string> = {
      'user-agent': 'Elchi-Postback/1.0',
    };
    const attempts = row.attempts + 1;
    if (stream.postbackSecretEnc) {
      const ts = String(Math.floor(now.getTime() / 1000));
      let secret: string;
      try {
        secret = decryptSecret(
          stream.postbackSecretEnc,
          this.config.getOrThrow<string>('INTEGRATION_CREDENTIAL_SECRET'),
        );
      } catch {
        // Kalit almashgan yoki yozuv buzuq: imzosiz yubormaymiz, qator abadiy navbatda qolmasin — FAILED
        const error = 'Postback sirini ochib bo‘lmadi — sirni qayta saqlang';
        await repo.update(row.id, {
          attempts,
          nextAttemptAt: null,
          lastError: error,
          attemptLog: appendAttempt(row.attemptLog, {
            at: new Date().toISOString(),
            responseCode: null,
            error,
          }),
        });
        return false;
      }
      headers['x-elchi-timestamp'] = ts;
      headers['x-elchi-signature'] =
        `sha256=${signHmacSha256(`${ts}.${url}`, secret)}`;
    }
    // Jurnalga: sarlavhalarda imzo bor, sir yo‘q (FE-28 §2)
    const request: DeliveryRequestLog = {
      method: 'GET',
      url,
      headers: { ...headers },
      body: null,
    };
    let res: PostbackResponse | null = null;
    let error: string | null = null;
    try {
      res = await this.sender(url, headers);
    } catch (err) {
      error = postbackErrorText(err);
    }
    const code = res ? res.status : null;
    const ok = code !== null && code >= 200 && code < 300;
    if (!ok && code !== null) error = httpErrorText(code);
    const common = {
      attempts,
      responseCode: code,
      request,
      responseBody: capBody(res?.body ?? null),
      lastError: ok ? null : error,
      attemptLog: appendAttempt(row.attemptLog, {
        at: new Date().toISOString(),
        responseCode: code,
        error: ok ? null : error,
      }),
    };
    if (ok) {
      await repo.update(row.id, {
        ...common,
        deliveredAt: now,
        nextAttemptAt: null,
      });
      return true;
    }
    await repo.update(row.id, {
      ...common,
      nextAttemptAt:
        attempts >= POSTBACK_RULES.maxAttempts
          ? null
          : postbackRetryAt(attempts, now),
    });
    return false;
  }
}
