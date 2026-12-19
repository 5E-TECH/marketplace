import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import {
  BROADCAST_CHANNELS,
  BroadcastChannel,
  BroadcastDto,
  BroadcastPreviewDto,
  BroadcastPreviewResultDto,
  BroadcastSendDto,
  BroadcastsQueryDto,
  isLeadBigintId,
  runAsLeader,
  SellerSegmentDto,
} from '@app/common';
import { In, LessThan, QueryFailedError, Repository } from 'typeorm';
import { Broadcast } from './entities/broadcast.entity';
import { NotificationChannel } from './entities/notification-delivery.entity';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';
import { SellerSegmentService } from './seller-segment.service';
import { smsQuietUntil } from './sms-quiet-hours';

interface BroadcastMessage {
  segment: SellerSegmentDto;
  offerId: string | null;
  channels: BroadcastChannel[];
  title: string;
  body: string;
}

/** Bir bo'lakda yuboriladigan foydalanuvchilar — kursor shu qadamda saqlanadi. */
export const BROADCAST_BATCH = 50;
/** Shu vaqt yangilanmagan SENDING — servis to'xtagan deb qayta olinadi. */
export const BROADCAST_STALE_MS = 2 * 60_000;
export const BROADCAST_MAX_ATTEMPTS = 5;
/** BE-87: kabinet xabaridagi amal — FE «Sahifa yaratish» tugmasini chiqaradi (`POST /affiliate/streams { offerId }`). */
export const BROADCAST_OFFER_ACTION = 'CREATE_STREAM';
/** Qabul qiluvchilar bitta INSERT da shuncha tadan yoziladi. */
const RECIPIENT_INSERT_CHUNK = 5_000;

const CHANNELS: Record<BroadcastChannel, NotificationChannel> = {
  sms: NotificationChannel.SMS,
  email: NotificationChannel.EMAIL,
};

/**
 * C6.8 — ommaviy xabar. Kuchli qurol: xato yuborilsa qaytarib bo'lmaydi.
 * Shuning uchun:
 *  - yuborish faqat `preview` bergan token bilan — token xabar matni,
 *    kanallar, segment, offer va qabul qiluvchilar sonidan hisoblanadi;
 *    biror narsa o'zgarsa 409, admin qayta ko'rib chiqadi;
 *  - token noyob — ikki marta bosish ikki marta yubormaydi;
 *  - yuborish fonda, bo'lak-bo'lak, kursor bilan: servis qayta ishga tushsa
 *    yoki identity vaqtincha javob bermasa, xabar boshidan emas, to'xtagan
 *    joyidan davom etadi (foydalanuvchiga takror bormaydi).
 *
 * BE-87 (ADM-7): auditoriya — sotuvchilar (AFFILIATE) segmenti (`SellerSegmentService`). Qabul qiluvchilar yuborish
 * bosilganda `broadcast_recipient` ga yoziladi (segment keyin o‘zgarsa ham aynan ko‘rib chiqilganlarga). Har sotuvchiga
 * xabar `processOnce` bilan `broadcast:<xabar id>:<sotuvchi id>` bo‘yicha bir marta (`EVENT_CONSUMERS.BROADCAST`):
 * uzilgan bo‘lak qayta ishlansa ikkinchi xabar yaratilmaydi. SMS 18:00–09:00 (Toshkent) da 09:00 ga suriladi
 * (`sms-quiet-hours.ts`), kabinet xabari darhol. Xabar ma’lumotida faqat xabar va offer — mijoz ma’lumoti yo‘q.
 */
@Injectable()
export class BroadcastService {
  private readonly logger = new Logger(BroadcastService.name);
  private readonly running = new Set<string>();

  constructor(
    @InjectRepository(Broadcast)
    private readonly broadcasts: Repository<Broadcast>,
    private readonly notifications: NotificationService,
    private readonly segments: SellerSegmentService,
  ) {}

  async preview(dto: BroadcastPreviewDto): Promise<BroadcastPreviewResultDto> {
    const message = this.normalize(dto);
    const [offer, ids] = await Promise.all([
      this.segments.offer(message.offerId),
      this.segments.resolve(message.segment),
    ]);
    const sms = message.channels.includes('sms');
    return {
      segment: message.segment,
      offer,
      channels: message.channels,
      title: message.title,
      body: message.body,
      recipientsCount: ids.length,
      previewToken: this.token(message, ids.length),
      smsDeferredUntil: sms
        ? (smsQuietUntil(this.notifications.clock())?.toISOString() ?? null)
        : null,
      smsAvailable: this.notifications.channelConfigured(
        NotificationChannel.SMS,
      ),
    };
  }

  async send(
    dto: BroadcastSendDto,
    actorId?: string | null,
  ): Promise<BroadcastDto> {
    const previewToken = String(dto?.previewToken ?? '');
    // Mikroservisda ValidationPipe yo‘q: ko‘rib chiqilmagan (tokensiz) xabar — 400
    if (!/^[a-f0-9]{64}$/.test(previewToken))
      throw new BadRequestException(
        'previewToken majburiy — avval xabarni ko‘rib chiqing (preview)',
      );
    const existing = await this.broadcasts.findOneBy({ previewToken });
    if (existing) return { ...this.toDto(existing), idempotent: true };

    const message = this.normalize(dto);
    const [offer, ids] = await Promise.all([
      this.segments.offer(message.offerId),
      this.segments.resolve(message.segment),
    ]);
    const recipientsCount = ids.length;
    if (this.token(message, recipientsCount) !== previewToken) {
      throw new ConflictException(
        'Xabar yoki qabul qiluvchilar soni ko‘rib chiqilgandan keyin o‘zgardi — qayta ko‘rib chiqing',
      );
    }
    if (recipientsCount === 0) {
      throw new BadRequestException('Tanlangan segmentda sotuvchi yo‘q');
    }

    let saved: Broadcast;
    try {
      saved = await this.broadcasts.manager.transaction(async (manager) => {
        const row = await manager.save(
          manager.create(Broadcast, {
            audience: 'sellers',
            segment: message.segment,
            offerId: offer?.id ?? null,
            offerName: offer?.name ?? null,
            channels: message.channels,
            title: message.title,
            body: message.body,
            recipientsCount,
            previewToken,
            status: 'QUEUED',
            createdBy: actorId ? String(actorId) : null,
          }),
        );
        for (let i = 0; i < ids.length; i += RECIPIENT_INSERT_CHUNK)
          await manager.query(
            `INSERT INTO notification.broadcast_recipient (broadcast_id, user_id)
             SELECT $1, unnest($2::bigint[])`,
            [row.id, ids.slice(i, i + RECIPIENT_INSERT_CHUNK)],
          );
        return row;
      });
    } catch (error) {
      // Parallel ikkinchi so'rov bir xil token bilan — birinchisini qaytaramiz.
      const raced =
        error instanceof QueryFailedError &&
        (error as QueryFailedError & { code?: string }).code === '23505'
          ? await this.broadcasts.findOneBy({ previewToken })
          : null;
      if (raced) return { ...this.toDto(raced), idempotent: true };
      throw error;
    }
    // Javob darhol qaytadi; yuborish fonda. Xato servisni yiqitmasin — cron qayta oladi.
    void this.process(saved.id).catch((error: unknown) =>
      this.logger.error(
        `Ommaviy xabar ${saved.id} boshlanmadi: ${String(error)}`,
      ),
    );
    return this.toDto(saved);
  }

  async list(query: BroadcastsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [rows, total] = await this.broadcasts.findAndCount({
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return {
      items: rows.map((row) => this.toDto(row)),
      total,
      page,
      limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    };
  }

  /** BE-03: bir nechta nusxada faqat qulfni olgan nusxa davom ettiradi. */
  @Cron(CronExpression.EVERY_MINUTE, {
    name: 'broadcast-resume-stale',
    waitForCompletion: true,
  })
  async resumeStaleTick(): Promise<void> {
    await runAsLeader(
      this.broadcasts.manager.connection,
      'broadcast-resume-stale',
      () => this.resumeStale(),
    );
  }

  /** To'xtab qolgan (servis qayta ishga tushgan / identity xatosi) xabarlarni davom ettiradi. */
  async resumeStale(): Promise<void> {
    const stale = await this.broadcasts.find({
      select: { id: true },
      where: {
        status: In(['QUEUED', 'SENDING']),
        updatedAt: LessThan(new Date(Date.now() - BROADCAST_STALE_MS)),
      },
      take: 10,
    });
    for (const row of stale) await this.process(row.id);
  }

  async process(id: string): Promise<void> {
    if (this.running.has(id)) return;
    // Bir vaqtda faqat bitta ishchi: QUEUED yoki to'xtab qolgan SENDING olinadi.
    const claimed = await this.broadcasts
      .createQueryBuilder()
      .update()
      .set({ status: 'SENDING' })
      .where('id = :id', { id })
      .andWhere(
        `(status = 'QUEUED' OR (status = 'SENDING' AND updated_at < :staleBefore))`,
        { staleBefore: new Date(Date.now() - BROADCAST_STALE_MS) },
      )
      .execute();
    if (!claimed.affected) return;
    this.running.add(id);
    try {
      await this.run(id);
    } finally {
      this.running.delete(id);
    }
  }

  private async run(id: string): Promise<void> {
    const broadcast = await this.broadcasts.findOneByOrFail({ id });
    if (!broadcast.segment) {
      // BE-87 dan oldingi `all/sellers/buyers` xabari — qabul qiluvchilar ro‘yxati yo‘q, davom ettirilmaydi
      await this.broadcasts.update(id, {
        status: 'FAILED',
        finishedAt: new Date(),
        lastError:
          'Eski auditoriyali xabar (BE-87 dan oldin) — segment bilan qayta yuboring',
      });
      return;
    }
    let cursor = broadcast.cursor;
    const channels = broadcast.channels.map((channel) => CHANNELS[channel]);
    const data = this.messageData(broadcast);
    try {
      for (;;) {
        const rows = (await this.broadcasts.query(
          `SELECT user_id::text AS id FROM notification.broadcast_recipient
            WHERE broadcast_id = $1 AND ($2::bigint IS NULL OR user_id > $2::bigint)
            ORDER BY user_id LIMIT $3`,
          [id, cursor, BROADCAST_BATCH],
        )) as Array<{ id: string }>;
        if (!rows.length) break;
        const ids = rows.map((row) => row.id);
        // Shu orada bloklangan, o‘chirilgan yoki nofaol bo‘lgan sotuvchiga yuborilmaydi
        const contacts = await this.segments.contacts(ids);
        let sent = 0;
        for (const userId of ids) {
          const contact = contacts.get(userId);
          if (!contact) continue;
          // Takror (uzilgan bo‘lak qayta ishlansa) — null, lekin xabar oldingi urinishda yaratilgan: sanaladi
          await this.notifications.createOnce(
            {
              consumer: EVENT_CONSUMERS.BROADCAST,
              eventId: `broadcast:${id}:${userId}`,
            },
            [
              {
                recipient: {
                  userId,
                  phone: contact.phone,
                  email: contact.email,
                  channels,
                },
                type: 'broadcast',
                title: broadcast.title,
                body: broadcast.body,
                data,
              },
            ],
          );
          sent++;
        }
        cursor = ids[ids.length - 1];
        // Har bo'lakdan keyin kursor va hisob — uzilsa shu joydan davom etadi.
        await this.broadcasts.update(id, {
          cursor,
          sentCount: () => `sent_count + ${sent}`,
          attempts: 0,
          lastError: null,
        });
        if (rows.length < BROADCAST_BATCH) break;
      }
      await this.broadcasts.update(id, {
        status: 'DONE',
        finishedAt: new Date(),
      });
    } catch (error) {
      const message = String((error as Error)?.message ?? error).slice(0, 2000);
      const attempts = broadcast.attempts + 1;
      const failed = attempts >= BROADCAST_MAX_ATTEMPTS;
      // SENDING qoladi — cron to'xtagan joydan qayta urinadi; chegaradan keyin FAILED.
      await this.broadcasts.update(id, {
        attempts,
        lastError: message,
        ...(failed
          ? { status: 'FAILED' as const, finishedAt: new Date() }
          : {}),
      });
      this.logger.warn(
        `Ommaviy xabar ${id} (${attempts}-urinish) to‘xtadi: ${message}`,
      );
    }
  }

  /**
   * Kabinet xabari ma’lumoti: xabar va (bo‘lsa) offer — FE «Sahifa yaratish» ni chiqaradi. Mijoz ma’lumoti
   * (telefon, manzil, lid) bu yerga yozilmaydi.
   */
  private messageData(broadcast: Broadcast): Record<string, unknown> {
    return broadcast.offerId
      ? {
          broadcastId: String(broadcast.id),
          offerId: String(broadcast.offerId),
          offerName: broadcast.offerName,
          action: BROADCAST_OFFER_ACTION,
        }
      : { broadcastId: String(broadcast.id) };
  }

  private normalize(dto: BroadcastPreviewDto): BroadcastMessage {
    const title = String(dto?.title ?? '').trim();
    const body = String(dto?.body ?? '').trim();
    if (!title || !body)
      throw new BadRequestException('Sarlavha va matn bo‘sh bo‘lmasin');
    if (title.length > 255 || body.length > 2000)
      throw new BadRequestException(
        'Sarlavha 255, matn 2000 belgidan oshmasin',
      );
    const channels = [...new Set(dto.channels ?? [])].sort();
    if (
      !channels.every((channel) =>
        (BROADCAST_CHANNELS as readonly string[]).includes(channel),
      )
    )
      throw new BadRequestException(
        `Kanal ${BROADCAST_CHANNELS.join(', ')} dan biri bo‘lsin`,
      );
    const offerId =
      dto.offerId === undefined || dto.offerId === null || dto.offerId === ''
        ? null
        : String(dto.offerId);
    if (offerId !== null && !isLeadBigintId(offerId))
      throw new BadRequestException('offerId musbat son bo‘lsin');
    return {
      segment: this.segments.normalize(dto.segment),
      offerId,
      channels,
      title,
      body,
    };
  }

  /** Xabar + qabul qiluvchilar soni barmoq izi (maxfiy emas — mos kelishni tekshiradi). */
  private token(message: BroadcastMessage, recipientsCount: number): string {
    return createHash('sha256')
      .update(
        JSON.stringify([
          'BE-87',
          message.segment,
          message.offerId,
          message.channels,
          message.title,
          message.body,
          recipientsCount,
        ]),
      )
      .digest('hex');
  }

  private toDto(row: Broadcast): BroadcastDto {
    return {
      id: String(row.id),
      audience: row.audience,
      segment: row.segment ?? null,
      offer: row.offerId
        ? { id: String(row.offerId), name: row.offerName ?? '' }
        : null,
      channels: row.channels ?? [],
      title: row.title,
      body: row.body,
      recipientsCount: Number(row.recipientsCount),
      sentCount: Number(row.sentCount),
      status: row.status,
      createdBy: row.createdBy ? String(row.createdBy) : null,
      createdAt: new Date(row.createdAt).toISOString(),
      finishedAt: row.finishedAt
        ? new Date(row.finishedAt).toISOString()
        : null,
      lastError: row.lastError ?? null,
    };
  }
}
