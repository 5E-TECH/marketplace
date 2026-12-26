import { ApiProperty } from '@nestjs/swagger';

/** BE-26 (T8 «Kuzatuv»): monitor ko‘rsatkichlari — servislardan ichki RPC. */
export const OPS_RPC = {
  /** elchi-integration: oxirgi N daqiqadagi Elchi API xatolari soni. */
  ELCHI_ERRORS: 'integration.ops.errors',
  /** lead-service: operator navbatida kutayotgan yangi lidlar va eng eskisining kutish vaqti. */
  LEAD_QUEUE: 'lead.ops.queue',
  /** lead-service: lid API kaliti chegarasi qayerda sanalmoqda (BE-36). */
  LEAD_RATE_LIMIT: 'lead.ops.rate-limit',
} as const;

export interface LeadQueueStats {
  /** Navbatda (qo‘ng‘iroq qilinmagan, vaqti kelgan) yangi lidlar. */
  waiting: number;
  /** Eng eskisi necha daqiqa kutyapti; navbat bo‘sh — null. */
  oldestMinutes: number | null;
}

/** BE-36: gateway so‘rov chegarasi qayerda sanalmoqda. */
export interface RateLimitHealth {
  /** `REDIS_URL` berilganmi (bir nechta gateway nusxasi uchun umumiy limit). */
  redisConfigured: boolean;
  /** `redis` — umumiy hisob; `memory` — shu nusxa xotirasi (Redis berilmagan yoki uzilgan). */
  store: 'redis' | 'memory';
}

/** BE-74 (T8 «Pul»): oxirgi kechki balans tekshiruvi. */
export interface BalanceCheckHealth {
  /** Farq 0 mi; hali bir marta ham o‘tmagan — null. */
  ok: boolean | null;
  /** Farqlar moduli yig‘indisi, so‘m. */
  diffAbsTotal: number;
  /** Tekshiruv vaqti; hali o‘tmagan — null. */
  checkedAt: string | null;
}

export class OpsHealthDto {
  @ApiProperty({
    example: 2,
    nullable: true,
    type: Number,
    description:
      'Oxirgi 5 daqiqadagi Elchi API xatolari; null — servis javob bermadi',
  })
  elchiApiErrors5m: number | null;

  @ApiProperty({
    example: { waiting: 12, oldestMinutes: 4 },
    nullable: true,
    description: 'Operator navbati; null — servis javob bermadi',
  })
  leadQueue: LeadQueueStats | null;

  @ApiProperty({
    example: { redisConfigured: true, store: 'redis' },
    description:
      'BE-36: so‘rov chegarasi; Redis berilgan, lekin `memory` — nusxalar limitni bo‘lishmayapti',
  })
  rateLimit: RateLimitHealth;

  @ApiProperty({
    example: { redisConfigured: true, store: 'redis' },
    nullable: true,
    description:
      'BE-36: lead-service dagi lid API kaliti chegarasi; null — servis javob bermadi',
  })
  leadRateLimit: RateLimitHealth | null;

  @ApiProperty({
    example: {
      ok: true,
      diffAbsTotal: 0,
      checkedAt: '2026-12-22T22:00:04.000Z',
    },
    nullable: true,
    description:
      'BE-74: oxirgi kechki balans tekshiruvi; null — servis javob bermadi',
  })
  balanceCheck: BalanceCheckHealth | null;
}
