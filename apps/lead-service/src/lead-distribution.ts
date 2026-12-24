import { EntityManager } from 'typeorm';
import { StreamDistributionMode } from '@app/common';
import type { Lead } from './entities';

/**
 * BE-82 (TZ 5-bo‘lim 16-qoida, OPR-1): «Keyingi lid» da sahifa taqsimlash rejimi. Sof qism — sozlama kalitlari,
 * sukutlar va navbat so‘roviga qo‘shiladigan shart. Navbat tartibi (7-qoida) va qulf (SKIP LOCKED) o‘zgarmaydi: shart
 * faqat `WHERE` ga qo‘shiladi, `lead.stream` bilan JOIN emas — `FOR UPDATE` sahifa qatorini qulflamaydi.
 */

export const DISTRIBUTION_SETTING = {
  SELECTED_FALLBACK_MINUTES: 'selected_fallback_minutes',
  OWN_MODE_ENABLED: 'own_mode_enabled',
} as const;

export interface DistributionSettings {
  /** SELECTED: tanlanganlar shuncha daqiqada olmasa — umumiy navbatga [taklif: 10]. */
  selectedFallbackMinutes: number;
  /** OWN rejimi (EQ-23): o‘chiq bo‘lsa OWN sahifa ALL kabi ishlaydi. */
  ownModeEnabled: boolean;
}

/** Sozlama qatori bo‘lmasa (migratsiyadagi boshlang‘ich qiymatlar bilan bir xil). */
export const DEFAULT_DISTRIBUTION_SETTINGS: Readonly<DistributionSettings> =
  Object.freeze({ selectedFallbackMinutes: 10, ownModeEnabled: false });

/** Operatorning taqsimlash konteksti: o‘z sotuvchisi (bo‘lsa) va amaldagi sozlamalar. */
export interface OperatorDistribution {
  operatorId: string;
  /** Sotuvchining o‘z operatori bo‘lsa va OWN yoqilgan — sotuvchi ID si (faqat o‘sha sotuvchi sahifalaridan oladi). */
  ownAffiliateId: string | null;
  settings: DistributionSettings;
}

export async function loadDistributionSettings(
  manager: EntityManager,
): Promise<DistributionSettings> {
  const rows = (await manager.query(
    `SELECT key, value FROM lead.lead_distribution_setting`,
  )) as Array<{ key: string; value: number }>;
  const value = (key: string) => rows.find((r) => r.key === key)?.value;
  const fallback = value(DISTRIBUTION_SETTING.SELECTED_FALLBACK_MINUTES);
  const own = value(DISTRIBUTION_SETTING.OWN_MODE_ENABLED);
  return {
    selectedFallbackMinutes:
      fallback ?? DEFAULT_DISTRIBUTION_SETTINGS.selectedFallbackMinutes,
    ownModeEnabled:
      own === undefined
        ? DEFAULT_DISTRIBUTION_SETTINGS.ownModeEnabled
        : own === 1,
  };
}

export async function loadOperatorDistribution(
  manager: EntityManager,
  operatorId: string,
): Promise<OperatorDistribution> {
  const [own] = (await manager.query(
    `SELECT affiliate_id::text AS id FROM lead.seller_operator WHERE operator_id = $1`,
    [operatorId],
  )) as Array<{ id: string }>;
  const settings = await loadDistributionSettings(manager);
  // OWN o‘chiq — biriktirish kuchga kirmaydi: operator oddiy platforma operatori (bayroq to‘liq o‘chiradi)
  return {
    operatorId,
    ownAffiliateId: settings.ownModeEnabled ? (own?.id ?? null) : null,
    settings,
  };
}

/**
 * BE-141: sotuvchining o‘z operatoriga (BE-82 OWN rejimi, sukutda o‘chiq) boshqa sotuvchining lidi berilmaydi, ko‘rsatilmaydi va
 * u orqali yopilmaydi: tanlovni o‘z sotuvchisi foydasiga hal qilib qo‘ymasin va begona ma’lumotni ko‘rmasin.
 */
export async function visibleTo(
  m: EntityManager,
  operatorId: string,
  leads: Lead[],
): Promise<Lead[]> {
  if (!leads.length) return leads;
  const { ownAffiliateId } = await loadOperatorDistribution(m, operatorId);
  return ownAffiliateId
    ? leads.filter((lead) => lead.affiliateId === ownAffiliateId)
    : leads;
}

const M = StreamDistributionMode;

/**
 * `alias` lid qatori uchun shart: shu operator bu lidni olishi mumkinmi.
 * - Platforma operatori: sahifasiz lid va ALL — ha; SELECTED — tanlanganlar yoki lid navbatga tushganidan
 *   `selectedFallbackMinutes` o‘tgan bo‘lsa (umumiy navbat); OWN — OWN o‘chiq bo‘lsa, sotuvchining o‘z operatori
 *   qolmagan bo‘lsa yoki xuddi shu muddat o‘tgan bo‘lsa [taklif] (o‘z operatorlari oflayn yoki bloklangan — lid
 *   yo‘qolmaydi).
 * - Sotuvchining o‘z operatori: faqat o‘z sotuvchisi sahifalaridan (SELECTED da — tanlangan bo‘lsa).
 * - Mijoz aytgan qayta qo‘ng‘iroq egasi (4-qoida) — rejimdan qat’i nazar.
 * «Navbatga tushgan vaqt» — `created_at` yoki undan keyingi `next_attempt_at` (qayta qo‘ng‘iroq vaqti).
 */
export function distributionCondition(
  alias: string,
  ctx: OperatorDistribution,
  now: Date,
): { sql: string; params: Record<string, unknown> } {
  const l = alias;
  const selected = `EXISTS (SELECT 1 FROM lead.stream_operator dso
      WHERE dso.stream_id = ds.id AND dso.operator_id = :distOp)`;
  const params: Record<string, unknown> = { distOp: ctx.operatorId };
  // lid navbatga tushganidan beri `selectedFallbackMinutes` o‘tdi — umumiy navbat
  const waited = `GREATEST(${l}.created_at, COALESCE(${l}.next_attempt_at, ${l}.created_at)) <= :distFallbackBefore`;
  let allowed: string;
  if (ctx.ownAffiliateId) {
    params.distOwnAffiliate = ctx.ownAffiliateId;
    allowed = `EXISTS (SELECT 1 FROM lead.stream ds WHERE ds.id = ${l}.stream_id
        AND ds.affiliate_id = :distOwnAffiliate
        AND (ds.distribution_mode <> '${M.SELECTED}' OR ${selected}))`;
  } else {
    params.distOwnOff = !ctx.settings.ownModeEnabled;
    params.distFallbackBefore = new Date(
      now.getTime() - ctx.settings.selectedFallbackMinutes * 60_000,
    );
    allowed = `NOT EXISTS (SELECT 1 FROM lead.stream ds WHERE ds.id = ${l}.stream_id AND NOT (
        ds.distribution_mode = '${M.ALL}'
        OR (ds.distribution_mode = '${M.SELECTED}' AND (${selected} OR ${waited}))
        OR (ds.distribution_mode = '${M.OWN}' AND (CAST(:distOwnOff AS boolean) OR ${waited} OR NOT EXISTS (
          SELECT 1 FROM lead.seller_operator dsx WHERE dsx.affiliate_id = ds.affiliate_id)))))`;
  }
  return { sql: `(${l}.operator_id = :distOp OR ${allowed})`, params };
}
