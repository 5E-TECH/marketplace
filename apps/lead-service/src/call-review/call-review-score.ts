import { BadRequestException } from '@nestjs/common';
import {
  CallReviewCriterionDto,
  CallReviewCriterionInputDto,
  CallReviewScoreDto,
  CallReviewScoreInputDto,
} from '@app/common';

/**
 * BE-89 (TEL-12): varaqa va ball hisobi — sof funksiyalar (bazasiz test qilinadi).
 * Umumiy ball [taklif]: Σ(ball / maxScore × og‘irlik) / Σ og‘irlik × 100, 2 xonagacha yaxlitlanadi (0–100).
 */

const DAY_MS = 86_400_000;
/** Toshkent — UTC+5, yozgi vaqt yo‘q. */
const TASHKENT_OFFSET_MS = 5 * 3_600_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Vaqt tushgan Toshkent haftasining dushanbasi (`YYYY-MM-DD`). Hafta — dushanba 00:00 dan yakshanba 24:00 gacha. */
export function tashkentWeekStart(at: Date): string {
  const localDay = Math.floor((at.getTime() + TASHKENT_OFFSET_MS) / DAY_MS);
  // 1970-01-01 — payshanba: (kun + 3) % 7 — dushanbadan beri o‘tgan kunlar
  const monday = localDay - ((localDay + 3) % 7);
  return new Date(monday * DAY_MS).toISOString().slice(0, 10);
}

/** `YYYY-MM-DD` kuni tushgan haftaning dushanbasi; noto‘g‘ri sana — 400. */
export function weekOfDay(day: string): string {
  const at = DAY.test(day) ? new Date(`${day}T00:00:00Z`) : null;
  if (
    !at ||
    Number.isNaN(at.getTime()) ||
    at.toISOString().slice(0, 10) !== day
  )
    throw new BadRequestException('week — YYYY-MM-DD sana');
  return tashkentWeekStart(new Date(at.getTime() - TASHKENT_OFFSET_MS));
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Toshkent kunining boshlanishi (UTC instant). */
export function tashkentDayStart(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) - TASHKENT_OFFSET_MS);
}

/** Admin kiritgan mezonlar: kalitlar takrorlanmaydi; matn qirqiladi. */
export function normalizeCriteria(
  criteria: CallReviewCriterionInputDto[] | undefined,
): CallReviewCriterionDto[] {
  if (!Array.isArray(criteria) || !criteria.length || criteria.length > 20)
    throw new BadRequestException('Varaqada 1–20 ta mezon bo‘ladi');
  const keys = new Set<string>();
  return criteria.map((c) => {
    const key = String(c?.key ?? '');
    const title = String(c?.title ?? '').trim();
    const weight = Number(c?.weight);
    const maxScore = Number(c?.maxScore);
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(key))
      throw new BadRequestException(`Mezon kaliti noto‘g‘ri: ${key}`);
    if (keys.has(key))
      throw new BadRequestException(`Mezon kaliti takrorlangan: ${key}`);
    keys.add(key);
    if (title.length < 2 || title.length > 120)
      throw new BadRequestException(`«${key}» nomi 2–120 belgi`);
    if (!Number.isInteger(weight) || weight < 1 || weight > 100)
      throw new BadRequestException(`«${key}» og‘irligi 1–100 butun son`);
    if (!Number.isInteger(maxScore) || maxScore < 1 || maxScore > 10)
      throw new BadRequestException(`«${key}» eng yuqori balli 1–10 butun son`);
    return { key, title, weight, maxScore };
  });
}

/**
 * Nazoratchi ballari shablonga mos: har mezonga aynan bitta ball (0..maxScore), ortiqcha kalit yo‘q. Natija — shablon
 * tartibida, mezon nomi va og‘irligi bilan (versiya o‘zgarsa ham baho o‘z varaqasi bilan ko‘rinadi).
 */
export function scoreReview(
  criteria: CallReviewCriterionDto[],
  scores: CallReviewScoreInputDto[] | undefined,
): { scores: CallReviewScoreDto[]; total: number } {
  if (!Array.isArray(scores))
    throw new BadRequestException('Har mezonga ball kerak');
  const given = new Map<string, number>();
  for (const s of scores) {
    const key = String(s?.key ?? '');
    if (given.has(key))
      throw new BadRequestException(`Ball takrorlangan: ${key}`);
    given.set(key, Number(s?.score));
  }
  for (const key of given.keys())
    if (!criteria.some((c) => c.key === key))
      throw new BadRequestException(`Varaqada bunday mezon yo‘q: ${key}`);
  let weighted = 0;
  let weights = 0;
  const result = criteria.map((c) => {
    if (!given.has(c.key))
      throw new BadRequestException(`«${c.title}» mezoniga ball qo‘yilmagan`);
    const score = given.get(c.key)!;
    if (!Number.isInteger(score) || score < 0 || score > c.maxScore)
      throw new BadRequestException(
        `«${c.title}» balli 0–${c.maxScore} butun son`,
      );
    weighted += (score / c.maxScore) * c.weight;
    weights += c.weight;
    return { ...c, score };
  });
  return {
    scores: result,
    total: Math.round((weighted / weights) * 100 * 100) / 100,
  };
}
