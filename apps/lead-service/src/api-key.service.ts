import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'crypto';
import { IsNull, Repository } from 'typeorm';
import {
  AffiliateApiKeyCreatedDto,
  AffiliateApiKeyDto,
  ErrorCode,
  SharedRateLimiter,
  tashkentDate,
} from '@app/common';
import { AffiliateApiKey } from './entities';

const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** Kalit ko‘rinishi «elk_» + 32 belgi [taklif]. */
const KEY_PREFIX = 'elk_';
const KEY_BODY = 32;
const SHOWN_PREFIX = 8;
const MINUTE_MS = 60_000;
/** FE-28 §6: kalit nomi uzunligi. */
const NAME_MAX = 60;

/** BE-36: lid API kaliti chegarasi hisoblagichi (lead.module — `REDIS_URL` bilan umumiy). */
export const API_KEY_RATE_LIMITER = Symbol('API_KEY_RATE_LIMITER');

export const hashApiKey = (key: string) =>
  createHash('sha256').update(key).digest('hex');

/**
 * Sotuvchining lid API kaliti (BE-43, SOT-6). Bazada faqat xesh; bekor qilingan kalit darhol ishlamaydi.
 * Daqiqasiga so‘rovlar chegarasi — `rate_limit_per_minute` (sukut 60, SOT-6). BE-36: `REDIS_URL` berilsa hisob
 * Redis’da (lead-service bir nechta nusxada ham umumiy), berilmasa yoki Redis uzilsa — shu nusxa xotirasida.
 * FE-28 §6: kalit nomi, oxirgi 4 belgisi (to‘liq kalit emas) va bugungi 429 sanog‘i.
 */
@Injectable()
export class ApiKeyService {
  private readonly limiter: SharedRateLimiter;

  constructor(
    @InjectRepository(AffiliateApiKey)
    private readonly keys: Repository<AffiliateApiKey>,
    @Optional()
    @Inject(API_KEY_RATE_LIMITER)
    limiter?: SharedRateLimiter | null,
  ) {
    this.limiter =
      limiter ??
      new SharedRateLimiter({ prefix: 'mp:rl:apikey:', name: 'lead-service' });
  }

  async create(
    affiliateId: string,
    name?: string | null,
  ): Promise<AffiliateApiKeyCreatedDto> {
    const bytes = randomBytes(KEY_BODY);
    let body = '';
    for (const b of bytes) body += ALPHABET[b % ALPHABET.length];
    const key = `${KEY_PREFIX}${body}`;
    const title = typeof name === 'string' ? name.trim() : '';
    if (title.length > NAME_MAX)
      throw new BadRequestException({
        message: [`name ${NAME_MAX} belgidan oshmasin`],
      });
    const row = await this.keys.save(
      this.keys.create({
        affiliateId,
        keyHash: hashApiKey(key),
        keyPrefix: key.slice(0, SHOWN_PREFIX),
        keyLast4: key.slice(-4),
        name: title || null,
      }),
    );
    return { ...this.toDto(row), key };
  }

  async list(affiliateId: string): Promise<AffiliateApiKeyDto[]> {
    const rows = await this.keys.find({
      where: { affiliateId, isDeleted: false },
      order: { id: 'DESC' },
    });
    return rows.map((r) => this.toDto(r));
  }

  async revoke(affiliateId: string, id: string): Promise<AffiliateApiKeyDto> {
    const row = await this.keys.findOne({
      where: { id, affiliateId, isDeleted: false },
    });
    if (!row) throw new NotFoundException('Kalit topilmadi');
    if (!row.revokedAt) {
      row.revokedAt = new Date();
      await this.keys.save(row);
    }
    return this.toDto(row);
  }

  /** TC4: kalitsiz yoki bekor qilingan → 401; TC3: chegaradan oshsa → 429. */
  async authenticate(
    raw: string | null | undefined,
    now = new Date(),
  ): Promise<AffiliateApiKey> {
    if (!raw) throw new UnauthorizedException('X-Api-Key sarlavhasi kerak');
    const row = await this.keys.findOne({
      where: {
        keyHash: hashApiKey(raw),
        revokedAt: IsNull(),
        isDeleted: false,
      },
    });
    if (!row)
      throw new UnauthorizedException('Kalit noto‘g‘ri yoki bekor qilingan');
    await this.consume(row, now);
    row.lastUsedAt = now;
    await this.keys.update(row.id, { lastUsedAt: now });
    return row;
  }

  private async consume(row: AffiliateApiKey, now: Date): Promise<void> {
    // Oyna birinchi so‘rovdan bir daqiqa; oshgan so‘rov rad etiladi, blok yo‘q (oyna tugagach yana ochiladi).
    const hit = await this.limiter.hit(
      row.id,
      MINUTE_MS,
      row.rateLimitPerMinute,
      0,
      now.getTime(),
    );
    if (hit.isBlocked) {
      await this.countThrottled(row, now);
      throw new HttpException(
        {
          message: `Daqiqasiga ${row.rateLimitPerMinute} tadan ortiq so‘rov`,
          errorCode: ErrorCode.RATE_LIMITED,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * FE-28 §6: 429 sanog‘i Toshkent kuni bo‘yicha (yangi kun — 1 dan). Bitta atomar UPDATE — qabul qilingan so‘rovdagi
   * `last_used_at` yozuvidan og‘ir emas. Xato bo‘lsa ham 429 javobi o‘zgarmaydi.
   */
  private async countThrottled(row: AffiliateApiKey, now: Date) {
    try {
      await this.keys.query(
        `UPDATE lead.affiliate_api_key
            SET throttled_count = CASE WHEN throttled_day = $2::date THEN throttled_count + 1 ELSE 1 END,
                throttled_day = $2::date,
                last_throttled_at = $3
          WHERE id = $1`,
        [row.id, tashkentDate(now), now],
      );
    } catch {
      // sanoq — ma’lumot uchun; chegara baribir ishlaydi
    }
  }

  private toDto(r: AffiliateApiKey, now = new Date()): AffiliateApiKeyDto {
    return {
      id: r.id,
      prefix: r.keyPrefix,
      rateLimitPerMinute: r.rateLimitPerMinute,
      createdAt: r.createdAt,
      lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
      revokedAt: r.revokedAt?.toISOString() ?? null,
      name: r.name ?? null,
      last4: r.keyLast4 ?? null,
      throttledToday:
        r.throttledDay && r.throttledDay === tashkentDate(now)
          ? r.throttledCount
          : 0,
      lastThrottledAt: r.lastThrottledAt?.toISOString() ?? null,
    };
  }
}
