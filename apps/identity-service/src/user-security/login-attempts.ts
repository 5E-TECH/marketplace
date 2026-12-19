import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import {
  AdminUserLoginDto,
  LOGIN_ATTEMPT_RETENTION_DAYS,
  LoginMethod,
  LoginOutcome,
} from '@app/common';
import { ClientInfo, describeAgent, normalizeClient } from './client-info';

const logger = new Logger('LoginAttempts');

export interface LoginAttempt {
  userId: string;
  outcome: LoginOutcome;
  method: LoginMethod;
  client?: unknown;
}

/**
 * BE-25 (FE-15 §7): kirish urinishini jurnalga yozadi — faqat mavjud foydalanuvchi uchun. Best-effort: jurnal
 * yozilmasa kirish buzilmaydi (xato logga), shuning uchun tranzaksiyadan tashqarida chaqiriladi.
 */
export async function recordLoginAttempt(
  ds: Pick<DataSource, 'query'>,
  attempt: LoginAttempt,
): Promise<void> {
  const client: ClientInfo = normalizeClient(attempt.client);
  try {
    await ds.query(
      `INSERT INTO identity.login_attempt (user_id, outcome, method, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        String(attempt.userId),
        attempt.outcome,
        attempt.method,
        client.ip,
        client.userAgent,
      ],
    );
  } catch (error) {
    logger.warn(
      `kirish urinishi jurnalga yozilmadi (user ${attempt.userId}, ${attempt.outcome}): ${(error as Error).message}`,
    );
  }
}

interface LoginAttemptRow {
  at: Date;
  outcome: LoginOutcome;
  method: LoginMethod;
  ip: string | null;
  userAgent: string | null;
}

/** Oxirgi `limit` ta urinish (yangisi tepada), saqlanish muddati ichida. */
export async function recentLoginAttempts(
  ds: Pick<DataSource, 'query'>,
  userId: string,
  limit: number,
): Promise<AdminUserLoginDto[]> {
  const rows = (await ds.query(
    `SELECT at, outcome, method, ip, user_agent AS "userAgent"
       FROM identity.login_attempt
      WHERE user_id = $1 AND at > now() - make_interval(days => $3)
      ORDER BY at DESC, id DESC
      LIMIT $2`,
    [String(userId), limit, LOGIN_ATTEMPT_RETENTION_DAYS],
  )) as LoginAttemptRow[];
  return rows.map((row) => ({
    at: row.at,
    outcome: row.outcome,
    method: row.method,
    ...describeAgent(row.userAgent),
    ip: row.ip ?? '',
  }));
}

/** Saqlanish muddatidan eski yozuvlarni o‘chiradi; o‘chirilganlar soni. */
export async function purgeLoginAttempts(
  ds: Pick<DataSource, 'query'>,
  days = LOGIN_ATTEMPT_RETENTION_DAYS,
): Promise<number> {
  const result = (await ds.query(
    `DELETE FROM identity.login_attempt WHERE at < now() - make_interval(days => $1)`,
    [days],
  )) as unknown;
  // TypeORM postgres DELETE: [rows, affected]
  return Array.isArray(result) && typeof result[1] === 'number' ? result[1] : 0;
}

/**
 * Kirish urinishlari jurnali 90 kun saqlanadi [taklif]: har kuni tunda eskisi o‘chiriladi. Bir nechta nusxa bir vaqtda
 * ishga tushsa ham zarari yo‘q (DELETE takrorlanuvchi). O‘qishda ham muddat filtri bor — tozalash kechiksa ham karta
 * 90 kundan eskini ko‘rsatmaydi.
 */
@Injectable()
export class LoginAttemptRetentionService {
  private readonly logger = new Logger(LoginAttemptRetentionService.name);

  constructor(private readonly dataSource: DataSource) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    name: 'identity-login-attempt-retention',
    timeZone: 'Asia/Tashkent',
  })
  async purge(): Promise<void> {
    try {
      const removed = await purgeLoginAttempts(this.dataSource);
      if (removed)
        this.logger.log(`kirish urinishlari jurnali: ${removed} ta eski yozuv`);
    } catch (error) {
      this.logger.error(
        `kirish urinishlari jurnali tozalanmadi: ${(error as Error).message}`,
      );
    }
  }
}
