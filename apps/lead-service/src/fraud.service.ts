import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  AffiliateStreamStatus,
  CreateFraudIncidentDto,
  FRAUD_DECISIONS,
  FraudActionDto,
  FraudActionPageDto,
  FraudActionQueryDto,
  FraudActionType,
  FraudDecisionDto,
  FraudFeeEvent,
  FraudFeeOverdueEvent,
  FraudFeeOverdueHold,
  FraudIncidentDetailDto,
  FraudIncidentDto,
  FraudIncidentPageDto,
  FraudIncidentQueryDto,
  FraudIncidentStatus,
  FraudMeasureEvent,
  FraudRule,
  isLeadBigintId,
  LEAD_EVENTS,
  LeadErrorCode,
  LeadSource,
  OutboxEvent,
} from '@app/common';
import { AffiliateIdentityClient, phoneKey } from './affiliate-identity.client';
import { DEFAULT_FRAUD_RULES, FraudRules } from './fraud-settings';
import { FraudSettingsService, fraudRulesAt } from './fraud-settings.service';
import {
  FraudAction,
  FraudIncident,
  Lead,
  LeadHistory,
  Stream,
} from './entities';
import { maskPhone } from './lead-card.service';
import { tashkentDayStart } from './lead-schedule';
import {
  BonusRevokeScope,
  revokeOperatorBonuses,
} from './operator-bonus.service';

/**
 * Firibgarlik qoidalari raqamlarining kod sukuti. BE-65: amaldagi qiymat — superadmin sozlamasida
 * (`FraudSettingsService`, `lead.fraud_setting`); bu yerda — sozlama servisi ulanmagan joy uchun.
 */
export const FRAUD_RULES = {
  /** TZ 7: «Oqimda yaroqli lid < 60% yoki tasdiq < 25% (kamida 50 lidda)». */
  qualityMinLeads: DEFAULT_FRAUD_RULES.qualityMinLeads,
  qualityMinValidPercent: DEFAULT_FRAUD_RULES.qualityMinValidPercent,
  qualityMinConfirmPercent: DEFAULT_FRAUD_RULES.qualityMinConfirmPercent,
  /** [taklif] Sifat davri 7 kun — dizayn E-Admin-Firibgarlik («Davr: 08.01–14.01.2027», «7 kunda»). */
  qualityWindowDays: DEFAULT_FRAUD_RULES.qualityWindowDays,
  /** [taklif] «Sotuvchining o‘z raqami» tekshiruvi oxirgi 24 soat lidlarini ko‘radi (soatbay ish; identity vaqtincha ishlamasa ham lid qolmaydi). */
  selfOrderLookbackHours: DEFAULT_FRAUD_RULES.selfOrderLookbackHours,
} as const;

/** BE-65: avtomatik tekshiruv natijasi (topilgan yoki yangilangan hodisalar, muddati o‘tgan ushlashlar). */
export interface FraudDetectorResult {
  quality: number;
  selfOrder: number;
  sameAddress: number;
  sameDevice: number;
  fakeConfirm: number;
  overdueHolds: number;
}

/** `lead.fraud_check_run` dagi ish nomi. */
export const FRAUD_CHECK_JOB = 'lead-fraud-detect';
/**
 * Cron har soat boshida uradi, ish bir necha soniya kech boshlanishi mumkin: oraliq shu qadar kam bo‘lsa ham tekshiruv
 * o‘tkazib yuborilmaydi (1 soatlik oraliq — har soat).
 */
const CHECK_TOLERANCE_MS = 5 * 60 * 1000;
/** Bir tekshiruvda ko‘pi bilan shuncha muddati o‘tgan ushlash (qolgani — keyingisida). */
const OVERDUE_BATCH = 100;
/** Hodisa dalilida ko‘pi bilan shuncha lid ID si. */
const EVIDENCE_LEADS = 20;
/** Manzilni solishtirish: kichik harf, bo‘shliq va tinish belgilarisiz (tuman SOATO bilan). */
const ADDRESS_NORM_SQL = `regexp_replace(lower(l.address_line), '[[:space:][:punct:]‘’ʻʼ«»“”№]+', '', 'g')`;

/**
 * Qora ro‘yxat yozuvi bir raqamga bir marta (bir vaqtda ikki ariza kelsa ham) [taklif]: 2104 — BE-35. BE-64: qo‘lda
 * chiqarish ham shu qulf bilan.
 */
export const LOCK_SPACE_FRAUD = 2104;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_LIMIT = 20;

type Target = FraudAction['targetType'];

export interface IncidentInput {
  rule: FraudRule;
  subjectKey: string;
  affiliateId?: string | null;
  streamId?: string | null;
  leadId?: string | null;
  operatorId?: string | null;
  summary: string;
  evidence: Record<string, unknown>;
  proposedAction?: FraudActionType | null;
  detectedBy?: string | null;
}

/**
 * Firibgarlik markazi (ADM-4, TZ 7-bo‘lim; BE-35). Har qoida avtomatik tekshiriladi: hodisa qoidaning o‘z chorasi
 * bilan ochiladi, qolgan qarorni admin sabab va dalil bilan qiladi (dizayn E-Admin-Firibgarlik). Har chora
 * `fraud_action` da (faqat qo‘shiladi). Pul choralari moliyaga outbox orqali (`fraud.fee.*`).
 */
@Injectable()
export class FraudService {
  private readonly logger = new Logger(FraudService.name);

  constructor(
    private readonly db: DataSource,
    @Optional() private readonly identity?: AffiliateIdentityClient,
    // BE-65: qoidalar raqamlari superadmin sozlamasidan (yo‘q bo‘lsa — kod sukuti)
    @Optional() private readonly settings?: FraudSettingsService,
  ) {}

  /** `at` paytida amaldagi firibgarlik qoidalari (BE-65). */
  rules(at: Date = new Date()): Promise<FraudRules> {
    return fraudRulesAt(this.settings, at);
  }

  // ------------------------------------------------------------ lid qabul qilishdagi tizim choralari

  /** BE-12 bir IP dan ko‘p ariza → tekshiruvga: hodisa (bir IP — bitta ochiq) va «Lidlar tekshiruvga olindi». */
  async onIpReview(
    m: EntityManager,
    lead: Pick<Lead, 'id' | 'ip' | 'affiliateId' | 'streamId'>,
    leadsInWindow: number,
    windowMinutes: number,
  ): Promise<void> {
    if (!lead.ip) return;
    const { id, inserted } = await this.upsertOpen(m, {
      rule: FraudRule.SPAM_IP,
      subjectKey: `ip:${lead.ip}`,
      affiliateId: lead.affiliateId,
      streamId: lead.streamId,
      summary: `Bir IP dan ${windowMinutes} daqiqada ${leadsInWindow} ta ariza`,
      evidence: {
        ip: lead.ip,
        windowMinutes,
        leadsInWindow,
        lastLeadId: lead.id,
      },
    });
    if (inserted)
      await this.record(m, {
        incidentId: id,
        action: FraudActionType.REVIEW_HOLD,
        rule: FraudRule.SPAM_IP,
        targetType: 'IP',
        targetId: lead.ip,
        affiliateId: lead.affiliateId,
        reason: `Bir IP dan ${windowMinutes} daqiqada ${leadsInWindow} ta ariza — lidlar tekshiruvga olindi (BE-12)`,
        evidence: { leadId: lead.id },
      });
  }

  /**
   * BE-53 (LID-5) bir qurilmadan ko‘p ariza → tekshiruvga: hodisa `SPAM_IP` qoidasida (FE-21: «Bir qurilma yoki IP dan
   * ko‘p lid» — bitta qoida), sub’ekt `device:<deviceId>` (bir qurilma — bitta ochiq), «Lidlar tekshiruvga olindi».
   */
  async onDeviceReview(
    m: EntityManager,
    lead: Pick<Lead, 'id' | 'deviceId' | 'ip' | 'affiliateId' | 'streamId'>,
    leadsInWindow: number,
    windowMinutes: number,
  ): Promise<void> {
    if (!lead.deviceId) return;
    const { id, inserted } = await this.upsertOpen(m, {
      rule: FraudRule.SPAM_IP,
      subjectKey: `device:${lead.deviceId}`,
      affiliateId: lead.affiliateId,
      streamId: lead.streamId,
      summary: `Bir qurilmadan ${windowMinutes} daqiqada ${leadsInWindow} ta ariza`,
      evidence: {
        match: 'DEVICE',
        deviceId: lead.deviceId,
        ip: lead.ip,
        windowMinutes,
        leadsInWindow,
        lastLeadId: lead.id,
      },
    });
    if (inserted)
      await this.record(m, {
        incidentId: id,
        action: FraudActionType.REVIEW_HOLD,
        rule: FraudRule.SPAM_IP,
        targetType: 'DEVICE',
        targetId: lead.deviceId,
        affiliateId: lead.affiliateId,
        reason: `Bir qurilmadan ${windowMinutes} daqiqada ${leadsInWindow} ta ariza — lidlar tekshiruvga olindi (BE-53)`,
        evidence: { leadId: lead.id },
      });
  }

  /** LID-5: tekshiruvdagi ariza bo‘yicha admin qarori choralar tarixida (hodisa o‘zi alohida yopiladi). */
  async onReviewDecision(
    m: EntityManager,
    lead: Pick<Lead, 'id' | 'ip' | 'deviceId' | 'affiliateId' | 'reviewReason'>,
    action: FraudActionType.REVIEW_QUEUE | FraudActionType.REVIEW_SPAM,
    actorId: string,
    reason: string,
  ): Promise<void> {
    await this.record(m, {
      incidentId: null,
      action,
      rule: FraudRule.SPAM_IP,
      targetType: 'LEAD',
      targetId: lead.id,
      affiliateId: lead.affiliateId,
      actorId,
      reason,
      evidence: {
        leadId: lead.id,
        ip: lead.ip,
        deviceId: lead.deviceId,
        reviewReason: lead.reviewReason,
      },
    });
  }

  /**
   * Qora ro‘yxat (TZ 7: bir raqam 2 marta rad etgan). Chorasi EQ-04 javobida: «yetkazish puli oldindan» onlayn
   * to‘lovsiz bo‘lmaydi (BE-34). Hozir [taklif]: lid kartasida belgi va choralar tarixida bir marta yozuv.
   */
  async onBlacklisted(
    m: EntityManager,
    lead: Pick<Lead, 'id' | 'phoneE164' | 'affiliateId'>,
    rejections: number,
  ): Promise<void> {
    await m.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
      LOCK_SPACE_FRAUD,
      `phone:${lead.phoneE164}`,
    ]);
    // BE-64: admin qo‘lda chiqargan bo‘lsa — chiqarishdan keyingi birinchi qayta tushish yana yoziladi
    const [done] = (await m.query(
      `SELECT 1 FROM lead.fraud_action
        WHERE action = 'BLACKLIST' AND target_type = 'PHONE' AND target_id = $1
          AND created_at > COALESCE(
            (SELECT max(created_at) FROM lead.blacklist_release WHERE phone_e164 = $1), '-infinity'::timestamptz)
        LIMIT 1`,
      [lead.phoneE164],
    )) as unknown[];
    if (done) return;
    await this.record(m, {
      incidentId: null,
      action: FraudActionType.BLACKLIST,
      rule: FraudRule.BLACKLIST,
      targetType: 'PHONE',
      targetId: lead.phoneE164,
      affiliateId: lead.affiliateId,
      reason: `Ketma-ket rad etuvchi mijoz: ${rejections} marta rad etgan. Keyingi buyurtma chorasi — EQ-04 javobidan keyin; hozir lid kartasida belgi`,
      evidence: { leadId: lead.id, rejections },
    });
  }

  // ------------------------------------------------------------ avtomatik tekshiruv (soatbay)

  /**
   * Cron (har soat) chaqiradi: oxirgi tekshiruvdan `check_interval_hours` o‘tgan bo‘lsa — hamma detektor va muddati
   * o‘tgan ushlangan haq; aks holda null (BE-65). Yetakchi qulfi chaqiruvchida (`FraudScheduler`).
   */
  async runScheduled(now = new Date()): Promise<FraudDetectorResult | null> {
    const rules = await this.rules(now);
    const [last] = (await this.db.query(
      `SELECT last_run_at AS at FROM lead.fraud_check_run WHERE job = $1`,
      [FRAUD_CHECK_JOB],
    )) as Array<{ at: Date }>;
    if (
      last &&
      now.getTime() - new Date(last.at).getTime() <
        rules.checkIntervalHours * HOUR_MS - CHECK_TOLERANCE_MS
    )
      return null;
    const result = await this.runDetectors(now, rules);
    await this.db.query(
      `INSERT INTO lead.fraud_check_run (job, last_run_at) VALUES ($1, $2)
       ON CONFLICT (job) DO UPDATE SET last_run_at = EXCLUDED.last_run_at`,
      [FRAUD_CHECK_JOB, now],
    );
    return result;
  }

  /** Hamma avtomatik tekshiruv — bir paytdagi qoidalar bilan (TC2: sozlama o‘zgarsa keyingi tekshiruv yangisi bilan). */
  async runDetectors(
    now = new Date(),
    rules?: FraudRules,
  ): Promise<FraudDetectorResult> {
    const r = rules ?? (await this.rules(now));
    return {
      quality: await this.detectQuality(now, r),
      selfOrder: await this.detectSelfOrders(now, r),
      sameAddress: await this.detectSameAddress(now, r),
      sameDevice: await this.detectSameDevice(now, r),
      fakeConfirm: await this.detectFakeConfirm(now, r),
      overdueHolds: await this.checkOverdueHolds(now, r),
    };
  }

  /**
   * Sifatsiz trafik (TZ 7): faol sahifada natijasi kiritilgan lidlar ≥ 50 bo‘lsa — yaroqli < 60% yoki tasdiq < 25%.
   * - lid soni — natijasi bor lidlar (urinish bo‘lgan yoki dublikat); navbat va brondagi yangi lidlar natijadan
   *   keyin qo‘shiladi (dizayn); tekshiruvdagi lidlar kirmaydi;
   * - yaroqli = lidlar − yaroqsiz − dublikat; tasdiq = tasdiqlangan / yaroqli (BE-28 bilan bir xil ta’rif);
   *   «Takror» (BE-141) ham dublikat, lekin dalilda soni alohida — admin sababni ko‘rib qaror qiladi [taklif];
   * - davr — 7 kun [taklif], lekin sahifaning oldingi qaroridan keyin boshlanadi: ogohlantirishdan keyin faqat
   *   yangi trafik o‘lchanadi («keyin to‘xtatish») [taklif];
   * - taklif qilinadigan chora: avval ogohlantirish, ogohlantirilgan sahifaga — to‘xtatish (TZ 7).
   */
  async detectQuality(now = new Date(), rules?: FraudRules): Promise<number> {
    const q = rules ?? (await this.rules(now));
    const windowStart = new Date(now.getTime() - q.qualityWindowDays * DAY_MS);
    const rows = (await this.db.query(
      `WITH last AS (
         SELECT stream_id, max(closed_at) AS at FROM lead.fraud_incident
          WHERE rule = 'QUALITY' AND status <> 'OPEN' AND stream_id IS NOT NULL GROUP BY stream_id
       )
       SELECT s.id::text AS "streamId", s.affiliate_id::text AS "affiliateId", s.code,
              GREATEST($1::timestamptz, COALESCE(last.at, $1::timestamptz)) AS "from",
              count(*)::int AS leads,
              count(*) FILTER (WHERE l.status = 'INVALID')::int AS invalid,
              count(*) FILTER (WHERE l.status = 'MERGED')::int AS duplicate,
              count(*) FILTER (WHERE l.closed_as_repeat)::int AS repeat,
              count(*) FILTER (WHERE l.status = 'CONFIRMED')::int AS confirmed,
              count(*) FILTER (WHERE l.status = 'REJECTED')::int AS rejected,
              count(*) FILTER (WHERE l.status = 'NO_CONTACT')::int AS "noContact",
              count(*) FILTER (WHERE l.status IN ('NEW','BOOKED','CALLBACK'))::int AS callback
         FROM lead.stream s
         LEFT JOIN last ON last.stream_id = s.id
         JOIN lead.lead l ON l.stream_id = s.id AND l.is_deleted = false AND l.review_reason IS NULL
              AND l.created_at >= GREATEST($1::timestamptz, COALESCE(last.at, $1::timestamptz))
              AND l.created_at < $2
              AND (l.attempts > 0 OR l.status IN ('MERGED','INVALID','CONFIRMED','REJECTED','NO_CONTACT'))
        WHERE s.is_deleted = false AND s.status = $4
        GROUP BY s.id, s.affiliate_id, s.code, last.at
       HAVING count(*) >= $3
        ORDER BY s.id`,
      [windowStart, now, q.qualityMinLeads, AffiliateStreamStatus.ACTIVE],
    )) as Array<{
      streamId: string;
      affiliateId: string;
      code: string;
      from: Date;
      leads: number;
      invalid: number;
      duplicate: number;
      repeat: number;
      confirmed: number;
      rejected: number;
      noContact: number;
      callback: number;
    }>;
    let opened = 0;
    for (const r of rows) {
      const valid = r.leads - r.invalid - r.duplicate;
      const lowValid = valid * 100 < q.qualityMinValidPercent * r.leads;
      const lowConfirm =
        valid === 0 || r.confirmed * 100 < q.qualityMinConfirmPercent * valid;
      if (!lowValid && !lowConfirm) continue;
      const validRate = Math.round((valid * 100) / r.leads);
      const confirmRate = valid ? Math.round((r.confirmed * 100) / valid) : 0;
      await this.db.transaction(async (m) => {
        const [warned] = (await m.query(
          `SELECT 1 FROM lead.fraud_action WHERE action = 'WARN' AND target_type = 'STREAM' AND target_id = $1 LIMIT 1`,
          [r.streamId],
        )) as unknown[];
        await this.upsertOpen(m, {
          rule: FraudRule.QUALITY,
          subjectKey: `stream:${r.streamId}`,
          affiliateId: r.affiliateId,
          streamId: r.streamId,
          summary: `Sahifa ${r.code}: yaroqli lid ${validRate}%, tasdiq ${confirmRate}% (${r.leads} lid${r.repeat ? `, shundan ${r.repeat} ta «Takror»` : ''})`,
          evidence: {
            from: new Date(r.from).toISOString(),
            to: now.toISOString(),
            leads: r.leads,
            valid,
            invalid: r.invalid,
            duplicate: r.duplicate,
            // BE-141: dublikatdan «Takror» — mijoz boshqa sotuvchining arizasini tanlagani
            repeat: r.repeat,
            confirmed: r.confirmed,
            rejected: r.rejected,
            noContact: r.noContact,
            callback: r.callback,
            validRate,
            confirmRate,
            thresholds: {
              windowDays: q.qualityWindowDays,
              minLeads: q.qualityMinLeads,
              validPercent: q.qualityMinValidPercent,
              confirmPercent: q.qualityMinConfirmPercent,
            },
          },
          proposedAction: warned
            ? FraudActionType.STOP_STREAM
            : FraudActionType.WARN,
        });
      });
      opened++;
    }
    return opened;
  }

  /**
   * Sotuvchining o‘z buyurtmasi (TZ 7: «sotuvchi raqami mijoz sifatida» → «haq tekshiruvgacha ushlab turiladi»):
   * mijoz raqami sotuvchi profilidagi raqam bilan bir xil bo‘lsa — hodisa va haq avtomatik ushlanadi.
   * «Bir qurilma» va «bir manzil» — BE-65 `detectSameDevice`, `detectSameAddress` (chegaralar [taklif], sozlamada).
   */
  async detectSelfOrders(
    now = new Date(),
    rules?: FraudRules,
  ): Promise<number> {
    if (!this.identity) return 0;
    const r = rules ?? (await this.rules(now));
    const since = new Date(now.getTime() - r.selfOrderLookbackHours * HOUR_MS);
    const leads = (await this.db.query(
      `SELECT l.id::text AS id, l.affiliate_id::text AS "affiliateId", l.stream_id::text AS "streamId",
              l.phone_e164 AS phone
         FROM lead.lead l
        WHERE l.created_at >= $1 AND l.created_at < $2 AND l.affiliate_id IS NOT NULL
          AND l.merged_into_id IS NULL AND l.is_deleted = false
          AND NOT EXISTS (SELECT 1 FROM lead.fraud_incident i
                           WHERE i.rule = 'SELF_ORDER' AND i.subject_key = 'lead:' || l.id)
        ORDER BY l.id`,
      [since, now],
    )) as Array<{
      id: string;
      affiliateId: string;
      streamId: string | null;
      phone: string;
    }>;
    const phones = new Map<string, string | null>();
    let found = 0;
    for (const lead of leads) {
      if (!phones.has(lead.affiliateId)) {
        try {
          phones.set(
            lead.affiliateId,
            phoneKey(await this.identity.phoneOf(lead.affiliateId)),
          );
        } catch (e) {
          this.logger.warn(
            `Sotuvchi #${lead.affiliateId} telefoni olinmadi: ${(e as Error).message}; keyingi tekshiruvda`,
          );
          phones.set(lead.affiliateId, null);
        }
      }
      const own = phones.get(lead.affiliateId);
      if (!own || own !== phoneKey(lead.phone)) continue;
      await this.db.transaction(async (m) => {
        const { id, inserted } = await this.upsertOpen(m, {
          rule: FraudRule.SELF_ORDER,
          subjectKey: `lead:${lead.id}`,
          affiliateId: lead.affiliateId,
          streamId: lead.streamId,
          leadId: lead.id,
          summary: `Lid #${lead.id}: mijoz raqami sotuvchi profilidagi raqam bilan bir xil`,
          evidence: { leadId: lead.id, match: 'AFFILIATE_PHONE' },
        });
        if (inserted)
          await this.holdFee(
            m,
            id,
            lead.id,
            lead.affiliateId,
            null,
            'Mijoz raqami sotuvchi profilidagi raqam bilan bir xil; haq tekshiruvgacha ushlab turiladi (TZ 7)',
          );
      });
      found++;
    }
    return found;
  }

  /**
   * BE-65 «Bir manzilga ko‘p buyurtma» (TZ 7, sotuvchining o‘z/tanishlari buyurtmasi): bir sotuvchining lidlarida bir
   * manzilga (tuman + ko‘cha/uy, kichik harf, bo‘shliq va tinish belgilarisiz) `same_address_window_days` ichida
   * kamida `same_address_min_leads` xil raqamdan ariza [taklif: 7 kunda 3]. Faqat eshikkacha yetkazish (markazdan
   * olish manzili — markaz, hisobga olinmaydi). Hodisa `SELF_ORDER` (`address:<sotuvchi>:<xesh>`), taklif — WARN;
   * pulga avtomatik tegilmaydi (guruhda oila yoki ofis ham bo‘lishi mumkin — admin dalil bilan qaror qiladi).
   * Hodisa yopilgach shu manzil uchun faqat keyingi arizalar sanaladi.
   */
  async detectSameAddress(
    now = new Date(),
    rules?: FraudRules,
  ): Promise<number> {
    const r = rules ?? (await this.rules(now));
    const since = new Date(now.getTime() - r.sameAddressWindowDays * DAY_MS);
    const groups = (await this.db.query(
      `WITH l AS (
         SELECT l.id, l.affiliate_id, l.stream_id, l.phone_e164, l.created_at, l.district_soato, l.address_line,
                'address:' || l.affiliate_id || ':' ||
                  md5(COALESCE(l.district_soato, '') || '|' || ${ADDRESS_NORM_SQL}) AS subject
           FROM lead.lead l
          WHERE l.created_at >= $1 AND l.created_at < $2 AND l.affiliate_id IS NOT NULL AND l.is_deleted = false
            AND l.address_line IS NOT NULL AND COALESCE(l.where_deliver, 'ADDRESS') <> 'CENTER'
            AND length(${ADDRESS_NORM_SQL}) >= 5
       ), last AS (
         SELECT subject_key, max(closed_at) AS at FROM lead.fraud_incident
          WHERE rule = 'SELF_ORDER' AND status <> 'OPEN' AND subject_key LIKE 'address:%' GROUP BY subject_key
       )
       SELECT l.subject, l.affiliate_id::text AS "affiliateId",
              count(DISTINCT l.phone_e164)::int AS phones, count(*)::int AS leads,
              (array_agg(l.id::text ORDER BY l.id DESC))[1:${EVIDENCE_LEADS}] AS "leadIds",
              (array_agg(l.stream_id::text ORDER BY l.id DESC))[1] AS "streamId",
              (array_agg(l.district_soato ORDER BY l.id DESC))[1] AS district,
              (array_agg(l.address_line ORDER BY l.id DESC))[1] AS address,
              min(l.created_at) AS "firstAt", max(l.created_at) AS "lastAt"
         FROM l LEFT JOIN last ON last.subject_key = l.subject
        WHERE last.at IS NULL OR l.created_at > last.at
        GROUP BY l.subject, l.affiliate_id
       HAVING count(DISTINCT l.phone_e164) >= $3
        ORDER BY l.subject`,
      [since, now, r.sameAddressMinLeads],
    )) as Array<{
      subject: string;
      affiliateId: string;
      phones: number;
      leads: number;
      leadIds: string[];
      streamId: string | null;
      district: string | null;
      address: string;
      firstAt: Date;
      lastAt: Date;
    }>;
    for (const g of groups)
      await this.db.transaction((m) =>
        this.upsertOpen(m, {
          rule: FraudRule.SELF_ORDER,
          subjectKey: g.subject,
          affiliateId: g.affiliateId,
          streamId: g.streamId,
          summary: `Bir manzilga ${r.sameAddressWindowDays} kunda ${g.phones} xil raqamdan ${g.leads} ta ariza`,
          evidence: {
            match: 'SAME_ADDRESS',
            districtSoato: g.district,
            address: g.address,
            phones: g.phones,
            leads: g.leads,
            leadIds: g.leadIds,
            firstAt: new Date(g.firstAt).toISOString(),
            lastAt: new Date(g.lastAt).toISOString(),
            thresholds: {
              windowDays: r.sameAddressWindowDays,
              minLeads: r.sameAddressMinLeads,
            },
          },
          proposedAction: FraudActionType.WARN,
        }),
      );
    return groups.length;
  }

  /**
   * BE-65 «Bir qurilmadan ko‘p lid» (TZ 7): bir sotuvchi sahifalariga bir qurilmadan `same_device_window_hours` ichida
   * kamida `same_device_min_leads` xil raqamdan ariza [taklif: 24 soatda 3]. Qurilma — BE-53 dan `device_id` (sahifa
   * yuborgan bo‘lsa), aks holda bir IP va bir xil brauzer satri. Faqat sahifa formasi (LANDING): API lidida IP —
   * sotuvchi serveriniki. Bir IP yoki qurilmadan qisqa vaqtda ko‘p ariza — BE-12/BE-53 (`SPAM_IP`, qabulda). Hodisa
   * `SELF_ORDER` (`device:<sotuvchi>:<xesh>`), taklif — WARN; pulga avtomatik tegilmaydi.
   */
  async detectSameDevice(
    now = new Date(),
    rules?: FraudRules,
  ): Promise<number> {
    const r = rules ?? (await this.rules(now));
    const since = new Date(now.getTime() - r.sameDeviceWindowHours * HOUR_MS);
    const groups = (await this.db.query(
      `WITH l AS (
         SELECT l.id, l.affiliate_id, l.stream_id, l.phone_e164, l.created_at, host(l.ip) AS ip, l.user_agent,
                l.device_id,
                -- BE-53: qurilma ID si bor lid — shu bo‘yicha (IP o‘zgarsa ham bitta qurilma); yo‘q — IP + brauzer
                'device:' || l.affiliate_id || ':' || md5(CASE WHEN l.device_id IS NOT NULL
                  THEN 'id|' || l.device_id ELSE host(l.ip) || '|' || l.user_agent END) AS subject
           FROM lead.lead l
          WHERE l.created_at >= $1 AND l.created_at < $2 AND l.affiliate_id IS NOT NULL AND l.is_deleted = false
            AND l.source = $4
            AND (l.device_id IS NOT NULL
                 OR (l.ip IS NOT NULL AND l.user_agent IS NOT NULL AND btrim(l.user_agent) <> ''))
       ), last AS (
         SELECT subject_key, max(closed_at) AS at FROM lead.fraud_incident
          WHERE rule = 'SELF_ORDER' AND status <> 'OPEN' AND subject_key LIKE 'device:%' GROUP BY subject_key
       )
       SELECT l.subject, l.affiliate_id::text AS "affiliateId", min(l.ip) AS ip, min(l.user_agent) AS "userAgent",
              min(l.device_id) AS "deviceId",
              count(DISTINCT l.phone_e164)::int AS phones, count(*)::int AS leads,
              (array_agg(l.id::text ORDER BY l.id DESC))[1:${EVIDENCE_LEADS}] AS "leadIds",
              (array_agg(l.stream_id::text ORDER BY l.id DESC))[1] AS "streamId",
              min(l.created_at) AS "firstAt", max(l.created_at) AS "lastAt"
         FROM l LEFT JOIN last ON last.subject_key = l.subject
        WHERE last.at IS NULL OR l.created_at > last.at
        GROUP BY l.subject, l.affiliate_id
       HAVING count(DISTINCT l.phone_e164) >= $3
        ORDER BY l.subject`,
      [since, now, r.sameDeviceMinLeads, LeadSource.LANDING],
    )) as Array<{
      subject: string;
      affiliateId: string;
      ip: string | null;
      userAgent: string | null;
      deviceId: string | null;
      phones: number;
      leads: number;
      leadIds: string[];
      streamId: string | null;
      firstAt: Date;
      lastAt: Date;
    }>;
    for (const g of groups)
      await this.db.transaction((m) =>
        this.upsertOpen(m, {
          rule: FraudRule.SELF_ORDER,
          subjectKey: g.subject,
          affiliateId: g.affiliateId,
          streamId: g.streamId,
          summary: `Bir qurilmadan ${r.sameDeviceWindowHours} soatda ${g.phones} xil raqamdan ${g.leads} ta ariza`,
          evidence: {
            match: 'SAME_DEVICE',
            // BE-53: qurilma ID si bilan topilgan guruhda — ID; IP va brauzer satri (birinchisi) ma’lumot uchun
            ...(g.deviceId ? { deviceId: g.deviceId } : {}),
            ip: g.ip,
            userAgent: g.userAgent?.slice(0, 300) ?? null,
            phones: g.phones,
            leads: g.leads,
            leadIds: g.leadIds,
            firstAt: new Date(g.firstAt).toISOString(),
            lastAt: new Date(g.lastAt).toISOString(),
            thresholds: {
              windowHours: r.sameDeviceWindowHours,
              minLeads: r.sameDeviceMinLeads,
            },
          },
          proposedAction: FraudActionType.WARN,
        }),
      );
    return groups.length;
  }

  /**
   * BE-65 «Soxta tasdiq» (TZ 7: operator bonus uchun soxta tasdiqlaydi — rad foizi «o‘rtachadan ancha yuqori»; TC1):
   * operator qo‘ng‘iroqda tasdiqlagan (SMS tasdig‘i emas) va natijasi ma’lum (yetkazildi yoki mijoz olmadi)
   * buyurtmalari `fake_confirm_window_days` ichida. Hodisa: kamida `fake_confirm_min_orders` buyurtma, rad foizi qolgan
   * operatorlar o‘rtachasining kamida `fake_confirm_ratio_percent` foizi va undan kamida `fake_confirm_min_gap_points`
   * punkt yuqori [taklif: 30 kun, 20, 150%, +10]. Taqqoslash uchun qolganlarda ham kamida shuncha buyurtma bo‘lishi
   * kerak. Operator davri oxirgi yopilgan hodisasidan keyin boshlanadi. Taklif qilinadigan chora — REVOKE_BONUS.
   */
  async detectFakeConfirm(
    now = new Date(),
    rules?: FraudRules,
  ): Promise<number> {
    const r = rules ?? (await this.rules(now));
    const windowStart = new Date(
      now.getTime() - r.fakeConfirmWindowDays * DAY_MS,
    );
    const rows = (await this.db.query(
      `WITH done AS (
         SELECT l.confirmed_by AS operator_id, l.confirmed_at, (l.refused_at IS NOT NULL) AS refused
           FROM lead.lead l
          WHERE l.confirmed_by IS NOT NULL AND l.confirmed_at >= $1 AND l.confirmed_at < $2
            AND l.is_deleted = false AND COALESCE(l.confirmed_via, 'OPERATOR') = 'OPERATOR'
            AND (l.delivered_at IS NOT NULL OR l.refused_at IS NOT NULL)
       ), platform AS (
         SELECT count(*)::int AS orders, count(*) FILTER (WHERE refused)::int AS refused FROM done
       ), last AS (
         SELECT operator_id, max(closed_at) AS at FROM lead.fraud_incident
          WHERE rule = 'FAKE_CONFIRM' AND status <> 'OPEN' AND operator_id IS NOT NULL GROUP BY operator_id
       )
       SELECT d.operator_id::text AS "operatorId",
              GREATEST($1::timestamptz, COALESCE(last.at, $1::timestamptz)) AS "from",
              count(*) FILTER (WHERE last.at IS NULL OR d.confirmed_at > last.at)::int AS orders,
              count(*) FILTER (WHERE d.refused AND (last.at IS NULL OR d.confirmed_at > last.at))::int AS refused,
              count(*)::int AS "windowOrders", count(*) FILTER (WHERE d.refused)::int AS "windowRefused",
              p.orders AS "platformOrders", p.refused AS "platformRefused"
         FROM done d CROSS JOIN platform p
         LEFT JOIN last ON last.operator_id = d.operator_id
        GROUP BY d.operator_id, last.at, p.orders, p.refused
        ORDER BY d.operator_id`,
      [windowStart, now],
    )) as Array<{
      operatorId: string;
      from: Date;
      orders: number;
      refused: number;
      windowOrders: number;
      windowRefused: number;
      platformOrders: number;
      platformRefused: number;
    }>;
    let found = 0;
    for (const row of rows) {
      const othersOrders = row.platformOrders - row.windowOrders;
      const othersRefused = row.platformRefused - row.windowRefused;
      if (
        row.orders < r.fakeConfirmMinOrders ||
        othersOrders < r.fakeConfirmMinOrders
      )
        continue;
      const rate = (row.refused * 100) / row.orders;
      const average = (othersRefused * 100) / othersOrders;
      if (
        rate * 100 < average * r.fakeConfirmRatioPercent ||
        rate - average < r.fakeConfirmMinGapPoints
      )
        continue;
      const rateText = Math.round(rate);
      const averageText = Math.round(average);
      await this.db.transaction((m) =>
        this.upsertOpen(m, {
          rule: FraudRule.FAKE_CONFIRM,
          subjectKey: `operator:${row.operatorId}`,
          operatorId: row.operatorId,
          summary: `Operator #${row.operatorId}: tasdiqlagan ${row.orders} ta buyurtmaning ${rateText}% i rad etildi (o‘rtacha ${averageText}%)`,
          evidence: {
            from: new Date(row.from).toISOString(),
            to: now.toISOString(),
            orders: row.orders,
            refused: row.refused,
            delivered: row.orders - row.refused,
            refuseRate: rateText,
            averageRate: averageText,
            othersOrders,
            thresholds: {
              windowDays: r.fakeConfirmWindowDays,
              minOrders: r.fakeConfirmMinOrders,
              ratioPercent: r.fakeConfirmRatioPercent,
              minGapPoints: r.fakeConfirmMinGapPoints,
            },
          },
          proposedAction: FraudActionType.REVOKE_BONUS,
        }),
      );
      found++;
    }
    return found;
  }

  /**
   * BE-65 (TC3; EQ-17 [taklif]): ushlangan haq `fee_hold_max_days` dan oshdi. Sukut (`fee_hold_auto_release = 0`) —
   * haq qo‘yib yuborilmaydi, admin va superadminga bitta eslatma (`fraud.fee.overdue`, REMIND): dizayn «o‘zi
   * qaytmaydi — admin qaror qiladi». `fee_hold_auto_release = 1` — haq avtomatik qo‘yib yuboriladi (choralar tarixida
   * tizim RELEASE_FEE sabab va dalil bilan, moliyaga `fraud.fee.release`, sotuvchi tarixida ko‘rinadi) va adminga
   * xabar (RELEASED). Har ushlash bir marta (`lead.fraud_hold_overdue`); hodisa ochiq qoladi — keyingi qaror adminda.
   */
  async checkOverdueHolds(
    now = new Date(),
    rules?: FraudRules,
  ): Promise<number> {
    const r = rules ?? (await this.rules(now));
    const cutoff = new Date(now.getTime() - r.feeHoldMaxDays * DAY_MS);
    return this.db.transaction(async (m) => {
      const rows = (await m.query(
        `SELECT h.id::text AS "holdId", h.target_id AS "leadId", h.affiliate_id::text AS "affiliateId",
                h.incident_id::text AS "incidentId", h.created_at AS "heldAt"
           FROM lead.fraud_action h
          WHERE h.action = 'HOLD_FEE' AND h.target_type = 'LEAD' AND h.created_at <= $1
            AND NOT EXISTS (SELECT 1 FROM lead.fraud_action x WHERE x.target_type = 'LEAD' AND x.target_id = h.target_id
                             AND x.action IN ('HOLD_FEE','RELEASE_FEE') AND x.id > h.id)
            AND NOT EXISTS (SELECT 1 FROM lead.fraud_action b WHERE b.action = 'BLOCK_AFFILIATE'
                             AND b.affiliate_id = h.affiliate_id AND b.id > h.id)
            AND NOT EXISTS (SELECT 1 FROM lead.fraud_hold_overdue o WHERE o.hold_action_id = h.id)
          ORDER BY h.id
          LIMIT ${OVERDUE_BATCH}`,
        [cutoff],
      )) as Array<{
        holdId: string;
        leadId: string;
        affiliateId: string | null;
        incidentId: string | null;
        heldAt: Date;
      }>;
      const byMode: Record<
        FraudFeeOverdueEvent['mode'],
        FraudFeeOverdueHold[]
      > = { REMIND: [], RELEASED: [] };
      for (const row of rows) {
        const heldAt = new Date(row.heldAt);
        const days = Math.floor((now.getTime() - heldAt.getTime()) / DAY_MS);
        // hodisasiz ushlash bo‘lmaydi (BE-35), bo‘lsa ham — faqat eslatma
        const mode =
          r.feeHoldAutoRelease && row.incidentId ? 'RELEASED' : 'REMIND';
        const [marked] = (await m.query(
          `INSERT INTO lead.fraud_hold_overdue
             (hold_action_id, lead_id, affiliate_id, incident_id, held_at, max_days, mode)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (hold_action_id) DO NOTHING
           RETURNING hold_action_id`,
          [
            row.holdId,
            row.leadId,
            row.affiliateId,
            row.incidentId,
            heldAt,
            r.feeHoldMaxDays,
            mode,
          ],
        )) as unknown[];
        if (!marked) continue;
        if (mode === 'RELEASED')
          await this.releaseFee(
            m,
            row.incidentId!,
            row.leadId,
            null,
            `Haq ${days} kun ushlab turildi (ko‘pi bilan ${r.feeHoldMaxDays} kun) — avtomatik qo‘yib yuborildi`,
            {
              auto: true,
              holdActionId: row.holdId,
              heldAt: heldAt.toISOString(),
              days,
              maxDays: r.feeHoldMaxDays,
            },
            now,
          );
        byMode[mode].push({
          leadId: row.leadId,
          affiliateId: row.affiliateId ?? '',
          incidentId: row.incidentId,
          heldAt: heldAt.toISOString(),
          days,
        });
      }
      for (const mode of ['REMIND', 'RELEASED'] as const) {
        const holds = byMode[mode];
        if (!holds.length) continue;
        await this.outbox(
          m,
          LEAD_EVENTS.FRAUD_FEE_OVERDUE,
          holds[0].incidentId ?? holds[0].leadId,
          {
            eventId: randomUUID(),
            mode,
            maxDays: r.feeHoldMaxDays,
            holds,
            at: now.toISOString(),
          } satisfies FraudFeeOverdueEvent,
        );
      }
      return byMode.REMIND.length + byMode.RELEASED.length;
    });
  }

  // ------------------------------------------------------------ admin

  async list(query: FraudIncidentQueryDto): Promise<FraudIncidentPageDto> {
    const q = query ?? {};
    const page = Math.max(1, Math.trunc(Number(q.page)) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Math.trunc(Number(q.limit)) || DEFAULT_LIMIT),
    );
    const qb = this.db.getRepository(FraudIncident).createQueryBuilder('i');
    if (q.state === 'OPEN')
      qb.andWhere('i.status = :s', { s: FraudIncidentStatus.OPEN });
    if (q.state === 'CLOSED')
      qb.andWhere('i.status <> :s', { s: FraudIncidentStatus.OPEN });
    if (q.rule) qb.andWhere('i.rule = :rule', { rule: q.rule });
    if (q.from)
      qb.andWhere('i.detected_at >= :from', { from: tashkentDayStart(q.from) });
    if (q.to)
      qb.andWhere('i.detected_at < :to', { to: tashkentDayStart(q.to, 1) });
    const [rows, total] = await qb
      .orderBy('i.detected_at', 'DESC')
      .addOrderBy('i.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    const open = await this.db
      .getRepository(FraudIncident)
      .count({ where: { status: FraudIncidentStatus.OPEN } });
    return {
      items: rows.map(toIncidentDto),
      total,
      open,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async get(id: string): Promise<FraudIncidentDetailDto> {
    if (!isLeadBigintId(id)) throw new BadRequestException('id noto‘g‘ri');
    const incident = await this.db
      .getRepository(FraudIncident)
      .findOne({ where: { id } });
    if (!incident) throw new NotFoundException('Hodisa topilmadi');
    const actions = (await this.db.query(
      `SELECT * FROM lead.fraud_action
        WHERE incident_id = $1 OR ($2::text IS NOT NULL AND target_type = 'STREAM' AND target_id = $2)
        ORDER BY id DESC LIMIT 50`,
      [id, incident.streamId],
    )) as RawAction[];
    return { ...toIncidentDto(incident), actions: actions.map(toActionDto) };
  }

  async actions(query: FraudActionQueryDto): Promise<FraudActionPageDto> {
    const q = query ?? {};
    const page = Math.max(1, Math.trunc(Number(q.page)) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Math.trunc(Number(q.limit)) || DEFAULT_LIMIT),
    );
    const where: string[] = ['true'];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (q.incidentId) add('incident_id = ?', q.incidentId);
    if (q.streamId) add(`target_type = 'STREAM' AND target_id = ?`, q.streamId);
    if (q.affiliateId) add('affiliate_id = ?', q.affiliateId);
    if (q.by === 'SYSTEM') where.push('actor_id IS NULL');
    if (q.by === 'ADMIN') where.push('actor_id IS NOT NULL');
    if (q.from) add('created_at >= ?', tashkentDayStart(q.from));
    if (q.to) add('created_at < ?', tashkentDayStart(q.to, 1));
    const cond = where.join(' AND ');
    const [{ total }] = (await this.db.query(
      `SELECT count(*)::int AS total FROM lead.fraud_action WHERE ${cond}`,
      params,
    )) as Array<{ total: number }>;
    const rows = (await this.db.query(
      `SELECT * FROM lead.fraud_action WHERE ${cond} ORDER BY id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      params,
    )) as RawAction[];
    return {
      items: rows.map(toActionDto),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Admin hodisani qo‘lda ochadi: TZ da avtomatik chegara yo‘q xavflar (soxta tasdiq — «o‘rtachadan ancha yuqori»,
   * mijoz bazasini o‘g‘irlash, aldovli reklama, bir qurilma/manzildan ko‘p buyurtma) va shikoyatlar uchun [taklif].
   */
  async create(
    actorId: string,
    dto: CreateFraudIncidentDto,
  ): Promise<FraudIncidentDetailDto> {
    if (!Object.values(FraudRule).includes(dto?.rule))
      throw new BadRequestException({ message: ['rule noto‘g‘ri'] });
    const reason = String(dto.reason ?? '').trim();
    if (!reason)
      throw new BadRequestException({
        message: ['reason dalil va sabab majburiy'],
      });
    for (const k of [
      'affiliateId',
      'streamId',
      'leadId',
      'operatorId',
    ] as const)
      if (dto[k] !== undefined && !isLeadBigintId(dto[k]))
        throw new BadRequestException({ message: [`${k} noto‘g‘ri`] });
    let { affiliateId = null, streamId = null } = dto;
    const { leadId = null, operatorId = null } = dto;
    if (leadId) {
      const lead = await this.db
        .getRepository(Lead)
        .findOne({ where: { id: leadId, isDeleted: false } });
      if (!lead) throw new NotFoundException('Lid topilmadi');
      affiliateId ??= lead.affiliateId;
      streamId ??= lead.streamId;
    }
    if (streamId && !affiliateId) {
      const stream = await this.db
        .getRepository(Stream)
        .findOne({ where: { id: streamId, isDeleted: false } });
      if (!stream) throw new NotFoundException('Sahifa topilmadi');
      affiliateId = stream.affiliateId;
    }
    const subjectKey = leadId
      ? `lead:${leadId}`
      : streamId
        ? `stream:${streamId}`
        : operatorId
          ? `operator:${operatorId}`
          : affiliateId
            ? `affiliate:${affiliateId}`
            : null;
    if (!subjectKey)
      throw new BadRequestException({
        message: [
          'Kim yoki nima: affiliateId, streamId, leadId yoki operatorId kerak',
        ],
      });
    const id = await this.db.transaction(async (m) => {
      const res = await this.upsertOpen(
        m,
        {
          rule: dto.rule,
          subjectKey,
          affiliateId,
          streamId,
          leadId,
          operatorId,
          summary: reason,
          evidence: { note: reason },
          detectedBy: actorId,
        },
        false,
      );
      if (!res.inserted)
        throw new ConflictException(
          `Bu qoida bo‘yicha ochiq hodisa bor (#${res.id})`,
        );
      return res.id;
    });
    return this.get(id);
  }

  /**
   * Admin qarori (dizayn: chora — sabab va dalil bilan; «Asossiz — hodisani yopish»). Jazo zinasi TZ 7:
   * ogohlantirish → haqni ushlab turish → bloklash va ushlab turilgan haqni bekor qilish.
   * - WARN, STOP_STREAM, RELEASE_FEE, BLOCK_AFFILIATE, REVOKE_BONUS — hodisa yopiladi (RESOLVED);
   * - HOLD_FEE — hodisa ochiq qoladi (tekshiruv davom etadi), keyingi qaror — RELEASE_FEE yoki BLOCK_AFFILIATE;
   * - DISMISS — «Asossiz»: DISMISSED, ushlangan haq bo‘lsa qo‘yib yuboriladi.
   * Sotuvchi akkauntini bloklash identity da (gateway BLOCK_AFFILIATE da chaqiradi); bu yerda sahifalar to‘xtaydi
   * va ushlangan haq bekor qilinadi. REVOKE_BONUS (BE-51) — operator bonuslari haqiqatan bekor qilinadi (`revokeBonus`).
   */
  async decide(
    actorId: string,
    incidentId: string,
    dto: FraudDecisionDto,
    now = new Date(),
  ): Promise<FraudIncidentDetailDto> {
    if (!isLeadBigintId(incidentId))
      throw new BadRequestException('id noto‘g‘ri');
    if (!(FRAUD_DECISIONS as readonly string[]).includes(dto?.action))
      throw new BadRequestException({ message: ['action noto‘g‘ri'] });
    const reason = String(dto.reason ?? '').trim();
    if (!reason)
      throw new BadRequestException({
        message: ['reason sabab va dalil majburiy'],
      });
    await this.db.transaction(async (m) => {
      const repo = m.getRepository(FraudIncident);
      const incident = await repo.findOne({
        where: { id: incidentId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!incident) throw new NotFoundException('Hodisa topilmadi');
      if (incident.status !== FraudIncidentStatus.OPEN)
        throw new ConflictException({
          message: 'Hodisa allaqachon yopilgan',
          errorCode: LeadErrorCode.FRAUD_INCIDENT_CLOSED,
        });
      const need = (value: string | null, what: string): string => {
        if (!value)
          throw new BadRequestException({
            message: `Bu chora uchun hodisada ${what} yo‘q`,
            errorCode: LeadErrorCode.FRAUD_ACTION_NOT_APPLICABLE,
          });
        return value;
      };
      const base = {
        incidentId,
        rule: incident.rule,
        affiliateId: incident.affiliateId,
        actorId,
        reason,
      };
      let status = FraudIncidentStatus.RESOLVED;
      switch (dto.action) {
        case FraudActionType.WARN: {
          const affiliateId = need(incident.affiliateId, 'sotuvchi');
          await this.record(m, {
            ...base,
            action: FraudActionType.WARN,
            targetType: incident.streamId ? 'STREAM' : 'AFFILIATE',
            targetId: incident.streamId ?? affiliateId,
            evidence: incident.evidence,
          });
          await this.measure(
            m,
            incidentId,
            affiliateId,
            incident.streamId,
            dto.action,
            reason,
            now,
          );
          break;
        }
        case FraudActionType.STOP_STREAM: {
          const streamId = need(incident.streamId, 'sahifa');
          await m
            .getRepository(Stream)
            .update(
              { id: streamId, isDeleted: false },
              { status: AffiliateStreamStatus.STOPPED, fraudStoppedAt: now },
            );
          await this.record(m, {
            ...base,
            action: dto.action,
            targetType: 'STREAM',
            targetId: streamId,
            evidence: incident.evidence,
          });
          await this.measure(
            m,
            incidentId,
            need(incident.affiliateId, 'sotuvchi'),
            streamId,
            dto.action,
            reason,
            now,
          );
          break;
        }
        case FraudActionType.HOLD_FEE: {
          const leadId = need(incident.leadId, 'lid');
          const affiliateId = need(incident.affiliateId, 'sotuvchi');
          await this.holdFee(
            m,
            incidentId,
            leadId,
            affiliateId,
            actorId,
            reason,
          );
          status = FraudIncidentStatus.OPEN;
          break;
        }
        case FraudActionType.RELEASE_FEE: {
          const leadId = need(incident.leadId, 'lid');
          if (!(await this.releaseFee(m, incidentId, leadId, actorId, reason)))
            throw new BadRequestException({
              message: 'Bu lid bo‘yicha ushlangan haq yo‘q',
              errorCode: LeadErrorCode.FRAUD_ACTION_NOT_APPLICABLE,
            });
          break;
        }
        case FraudActionType.BLOCK_AFFILIATE: {
          const affiliateId = need(incident.affiliateId, 'sotuvchi');
          await this.blockAffiliate(m, { ...base, affiliateId }, now);
          break;
        }
        case FraudActionType.REVOKE_BONUS: {
          const lead = incident.leadId
            ? await m
                .getRepository(Lead)
                .findOne({ where: { id: incident.leadId } })
            : null;
          // lid hodisasida operator yozilmagan bo‘lsa — lidni tasdiqlagan operator
          const operatorId = need(
            incident.operatorId ?? lead?.confirmedBy ?? null,
            'operator',
          );
          await this.revokeBonus(m, { ...base, incident, operatorId }, now);
          break;
        }
        case FraudActionType.DISMISS: {
          if (incident.leadId)
            await this.releaseFee(
              m,
              incidentId,
              incident.leadId,
              actorId,
              `Asossiz: ${reason}`,
            );
          const [targetType, targetId] = targetOf(incident);
          await this.record(m, {
            ...base,
            action: dto.action,
            targetType,
            targetId,
            evidence: {},
          });
          status = FraudIncidentStatus.DISMISSED;
          break;
        }
      }
      // Haq ushlangan lid bo‘yicha hodisa faqat haq taqdiri hal bo‘lganda yopiladi: qo‘yib yuborish, bloklash yoki «Asossiz»
      if (
        status === FraudIncidentStatus.RESOLVED &&
        incident.leadId &&
        dto.action !== FraudActionType.RELEASE_FEE &&
        dto.action !== FraudActionType.BLOCK_AFFILIATE &&
        (await this.activeHolds(m, { leadId: incident.leadId, incidentId }))
          .length
      )
        status = FraudIncidentStatus.OPEN;
      if (status !== FraudIncidentStatus.OPEN) {
        incident.status = status;
        incident.closedAt = now;
        incident.closedBy = actorId;
        await repo.save(incident);
      }
    });
    return this.get(incidentId);
  }

  // ------------------------------------------------------------ yordamchilar

  /**
   * BE-51 (TZ 7: «soxta tasdiq → bonus qaytariladi»; 14-qoida): REVOKE_BONUS — operator bonuslari (sotuv va upsell)
   * bekor qilinadi [taklif]:
   * - lid hodisasi — shu lidning bonuslari (kimniki bo‘lsa ham: buyurtma soxta deb topildi);
   * - operator hodisasi (FAKE_CONFIRM) — dalildagi davrda (`evidence.from`–`evidence.to`) tasdiqlagan buyurtmalari
   *   bonuslari; dalilda davr bo‘lmasa (qo‘lda ochilgan) — hodisadan `fake_confirm_window_days` oldin — qarorgacha.
   * Doiradagi hali yozilmagan bonus (buyurtma yo‘lda) keyin ham yozilmaydi (`fraud_action.evidence.scope`). Bekor qilish
   * qaror paytida — qaror oyida ayiriladi, o‘tgan oy hisoboti o‘zgarmaydi. Tarixda: choralar tarixi (doira, bonuslar,
   * summa) va har lid tarixi.
   */
  private async revokeBonus(
    m: EntityManager,
    b: {
      incidentId: string;
      incident: FraudIncident;
      operatorId: string;
      rule: FraudRule | null;
      affiliateId: string | null;
      actorId: string;
      reason: string;
    },
    now: Date,
  ): Promise<void> {
    let scope: BonusRevokeScope;
    let scopeEvidence: Record<string, unknown>;
    if (b.incident.leadId) {
      scope = { leadId: b.incident.leadId };
      scopeEvidence = { leadId: b.incident.leadId, operatorId: b.operatorId };
    } else {
      const window = await this.bonusWindow(b.incident, now);
      scope = { operatorId: b.operatorId, ...window };
      scopeEvidence = {
        operatorId: b.operatorId,
        confirmedFrom: window.confirmedFrom.toISOString(),
        confirmedTo: window.confirmedTo.toISOString(),
      };
    }
    const revoked = await revokeOperatorBonuses(m, {
      scope,
      incidentId: b.incidentId,
      actorId: b.actorId,
      at: now,
    });
    const amount = revoked.reduce((sum, x) => sum + x.amount, 0);
    await this.record(m, {
      incidentId: b.incidentId,
      rule: b.rule,
      affiliateId: b.affiliateId,
      actorId: b.actorId,
      reason: b.reason,
      action: FraudActionType.REVOKE_BONUS,
      targetType: 'OPERATOR',
      targetId: b.operatorId,
      evidence: {
        scope: scopeEvidence,
        count: revoked.length,
        amount,
        bonuses: revoked,
        ...(revoked.length
          ? {}
          : {
              note: 'Bekor qilinadigan bonus yo‘q — doiradagi buyurtmalarga bonus keyin ham yozilmaydi',
            }),
      },
    });
    const byLead = new Map<string, typeof revoked>();
    if (b.incident.leadId) byLead.set(b.incident.leadId, []);
    for (const x of revoked)
      byLead.set(x.leadId, [...(byLead.get(x.leadId) ?? []), x]);
    for (const [leadId, bonuses] of byLead)
      await this.leadNote(
        m,
        leadId,
        b.actorId,
        bonuses.length
          ? `Operator bonusi bekor qilindi (firibgarlik qarori, ${bonuses.reduce((sum, x) => sum + x.amount, 0)} so‘m)`
          : 'Operator bonusi bekor qilindi (firibgarlik qarori) — bonus yozilmaydi',
        {
          incidentId: b.incidentId,
          bonuses: bonuses.map((x) => ({
            id: x.id,
            kind: x.kind,
            operatorId: x.operatorId,
            amount: x.amount,
          })),
        },
      );
  }

  /** Operator hodisasi doirasi: dalildagi davr (FAKE_CONFIRM) yoki sozlamadagi oyna [taklif]. */
  private async bonusWindow(
    incident: FraudIncident,
    now: Date,
  ): Promise<{ confirmedFrom: Date; confirmedTo: Date }> {
    const dateOf = (value: unknown): Date | null => {
      if (typeof value !== 'string') return null;
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    const evidence = incident.evidence ?? {};
    const from = dateOf(evidence.from);
    const to = dateOf(evidence.to);
    if (from && to && from < to)
      return { confirmedFrom: from, confirmedTo: to };
    const r = await this.rules(now);
    return {
      confirmedFrom: new Date(
        new Date(incident.detectedAt).getTime() -
          r.fakeConfirmWindowDays * DAY_MS,
      ),
      confirmedTo: now,
    };
  }

  /**
   * Sotuvchini bloklash chorasi (TZ 7 jazo zinasining oxiri): hamma sahifasi to‘xtaydi, ushlangan haqi bekor qilinadi
   * (`fraud.fee.cancel`), choralar tarixida BLOCK_AFFILIATE va sotuvchiga xabar (`fraud.measure.applied`). Akkauntni
   * bloklash identity da — chaqiruvchi gateway (`identity.user.set-blocked`). Admin qarori (`decide`) va mijoz shikoyati
   * (BE-67) bir yo‘ldan foydalanadi; tranzaksiyani chaqiruvchi ochadi.
   */
  async blockAffiliate(
    m: EntityManager,
    b: {
      incidentId: string;
      rule: FraudRule | null;
      affiliateId: string;
      actorId: string;
      reason: string;
    },
    now = new Date(),
  ): Promise<void> {
    const stopped = await m.query(
      // fraud_stopped_at qo‘yilmaydi: blok olinsa (BE-27) sahifalar qayta ochiladi, alohida to‘xtatilgani — yo‘q
      `UPDATE lead.stream SET status = $2, updated_at = now()
        WHERE affiliate_id = $1 AND is_deleted = false RETURNING id::text`,
      [b.affiliateId, AffiliateStreamStatus.STOPPED],
    );
    const held = await this.activeHolds(m, { affiliateId: b.affiliateId });
    await this.record(m, {
      incidentId: b.incidentId,
      rule: b.rule,
      affiliateId: b.affiliateId,
      actorId: b.actorId,
      reason: b.reason,
      action: FraudActionType.BLOCK_AFFILIATE,
      targetType: 'AFFILIATE',
      targetId: b.affiliateId,
      evidence: {
        streamsStopped: rowsOf(stopped).length,
        cancelledLeadIds: held,
      },
    });
    if (held.length)
      await this.outbox(m, LEAD_EVENTS.FRAUD_FEE_CANCEL, b.incidentId, {
        eventId: randomUUID(),
        incidentId: b.incidentId,
        affiliateId: b.affiliateId,
        leadIds: held,
        reason: b.reason,
        at: now.toISOString(),
      } satisfies FraudFeeEvent);
    await this.measure(
      m,
      b.incidentId,
      b.affiliateId,
      null,
      FraudActionType.BLOCK_AFFILIATE,
      b.reason,
      now,
    );
  }

  /** Ushlangan haq (oxirgi chorasi HOLD_FEE, keyin qo‘yib yuborilmagan va sotuvchi bloklanmagan) lidlari. */
  async activeHolds(
    m: EntityManager,
    by: { leadId?: string; affiliateId?: string; incidentId?: string },
  ): Promise<string[]> {
    const rows = (await m.query(
      `SELECT h.target_id AS "leadId" FROM lead.fraud_action h
        WHERE h.action = 'HOLD_FEE' AND h.target_type = 'LEAD'
          AND ($1::text IS NULL OR h.target_id = $1) AND ($2::bigint IS NULL OR h.affiliate_id = $2)
          AND ($3::bigint IS NULL OR h.incident_id = $3)
          AND NOT EXISTS (SELECT 1 FROM lead.fraud_action r WHERE r.target_type = 'LEAD' AND r.target_id = h.target_id
                           AND r.action IN ('HOLD_FEE','RELEASE_FEE') AND r.id > h.id)
          AND NOT EXISTS (SELECT 1 FROM lead.fraud_action b WHERE b.action = 'BLOCK_AFFILIATE'
                           AND b.affiliate_id = h.affiliate_id AND b.id > h.id)
        ORDER BY h.id`,
      [by.leadId ?? null, by.affiliateId ?? null, by.incidentId ?? null],
    )) as Array<{ leadId: string }>;
    return rows.map((r) => r.leadId);
  }

  private async holdFee(
    m: EntityManager,
    incidentId: string,
    leadId: string,
    affiliateId: string,
    actorId: string | null,
    reason: string,
  ): Promise<void> {
    await m.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
      LOCK_SPACE_FRAUD,
      `fee:${leadId}`,
    ]);
    if ((await this.activeHolds(m, { leadId })).length) return;
    await this.record(m, {
      incidentId,
      action: FraudActionType.HOLD_FEE,
      rule: null,
      targetType: 'LEAD',
      targetId: leadId,
      affiliateId,
      actorId,
      reason,
      evidence: {},
    });
    await this.outbox(m, LEAD_EVENTS.FRAUD_FEE_HOLD, incidentId, {
      eventId: randomUUID(),
      incidentId,
      affiliateId,
      leadIds: [leadId],
      reason,
      at: new Date().toISOString(),
    } satisfies FraudFeeEvent);
    await this.leadNote(
      m,
      leadId,
      actorId,
      'Sotuvchi haqi tekshiruvgacha ushlab turildi (TZ 7)',
      { incidentId },
    );
  }

  /** `actorId = null` — tizim (BE-65: muddati o‘tgan haqni avtomatik qo‘yib yuborish), dalil bilan. */
  private async releaseFee(
    m: EntityManager,
    incidentId: string,
    leadId: string,
    actorId: string | null,
    reason: string,
    evidence: Record<string, unknown> = {},
    now = new Date(),
  ): Promise<boolean> {
    await m.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
      LOCK_SPACE_FRAUD,
      `fee:${leadId}`,
    ]);
    // Faqat shu hodisa ushlagan haq: boshqa ochiq hodisaning ushlashi saqlanadi
    if (!(await this.activeHolds(m, { leadId, incidentId })).length)
      return false;
    const [lead] = (await m.query(
      `SELECT affiliate_id::text AS a FROM lead.lead WHERE id = $1`,
      [leadId],
    )) as Array<{ a: string | null }>;
    const affiliateId = lead?.a ?? '';
    await this.record(m, {
      incidentId,
      action: FraudActionType.RELEASE_FEE,
      rule: null,
      targetType: 'LEAD',
      targetId: leadId,
      affiliateId: affiliateId || null,
      actorId,
      reason,
      evidence,
    });
    await this.outbox(m, LEAD_EVENTS.FRAUD_FEE_RELEASE, incidentId, {
      eventId: randomUUID(),
      incidentId,
      affiliateId,
      leadIds: [leadId],
      reason,
      at: now.toISOString(),
    } satisfies FraudFeeEvent);
    await this.leadNote(
      m,
      leadId,
      actorId,
      'Ushlab turilgan sotuvchi haqi qo‘yib yuborildi',
      { incidentId },
    );
    return true;
  }

  private async leadNote(
    m: EntityManager,
    leadId: string,
    actorId: string | null,
    note: string,
    value: Record<string, unknown>,
  ): Promise<void> {
    const lead = await m.getRepository(Lead).findOne({ where: { id: leadId } });
    if (!lead) return;
    const history = m.getRepository(LeadHistory);
    await history.save(
      history.create({
        leadId,
        fromStatus: lead.status,
        toStatus: lead.status,
        actorId,
        field: 'fraud',
        newValue: value,
        note,
      }),
    );
  }

  private async measure(
    m: EntityManager,
    incidentId: string,
    affiliateId: string,
    streamId: string | null,
    action: string,
    reason: string,
    now: Date,
  ): Promise<void> {
    // BE-66: sahifa kodi sotuvchiga xabar matnida (notification-service)
    const [stream] = streamId
      ? ((await m.query(`SELECT code FROM lead.stream WHERE id = $1`, [
          streamId,
        ])) as Array<{ code: string }>)
      : [];
    await this.outbox(m, LEAD_EVENTS.FRAUD_MEASURE, incidentId, {
      eventId: randomUUID(),
      incidentId,
      affiliateId,
      streamId,
      streamCode: stream?.code ?? null,
      action,
      reason,
      at: now.toISOString(),
    } satisfies FraudMeasureEvent);
  }

  private async outbox(
    m: EntityManager,
    eventType: string,
    aggregateId: string,
    payload: object,
  ): Promise<void> {
    const repo = m.getRepository(OutboxEvent);
    await repo.save(
      repo.create({
        aggregateType: 'fraud',
        aggregateId,
        eventType,
        payload: payload as Record<string, unknown>,
      }),
    );
  }

  /** Choralar tarixiga yozuv (faqat qo‘shiladi). BE-67: shikoyat choralari ham shu yerdan. */
  async record(
    m: EntityManager,
    a: {
      incidentId: string | null;
      action: FraudActionType;
      rule: FraudRule | null;
      targetType: Target;
      targetId: string;
      affiliateId: string | null;
      actorId?: string | null;
      reason: string;
      evidence: Record<string, unknown>;
    },
  ): Promise<void> {
    const repo = m.getRepository(FraudAction);
    await repo.save(
      repo.create({
        incidentId: a.incidentId,
        action: a.action,
        rule: a.rule,
        targetType: a.targetType,
        targetId: a.targetId,
        affiliateId: a.affiliateId,
        reason: a.reason,
        evidence: a.evidence,
        actorId: a.actorId ?? null,
      }),
    );
  }

  /**
   * Bir qoida + obyekt uchun bitta ochiq hodisa: bor bo‘lsa dalil yangilanadi (`update = false` — tegilmaydi).
   * BE-67: mijoz shikoyatlari ham shu yo‘l bilan firibgarlik markaziga tushadi.
   */
  async upsertOpen(
    m: EntityManager,
    i: IncidentInput,
    update = true,
  ): Promise<{ id: string; inserted: boolean }> {
    const rows = rowsOf(
      await m.query(
        `INSERT INTO lead.fraud_incident
           (rule, subject_key, affiliate_id, stream_id, lead_id, operator_id, summary, evidence, proposed_action, detected_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (rule, subject_key) WHERE status = 'OPEN'
         DO UPDATE SET ${
           update
             ? `summary = EXCLUDED.summary, evidence = EXCLUDED.evidence, proposed_action = EXCLUDED.proposed_action,
                affiliate_id = COALESCE(EXCLUDED.affiliate_id, fraud_incident.affiliate_id),
                stream_id = COALESCE(EXCLUDED.stream_id, fraud_incident.stream_id), updated_at = now()`
             : 'rule = fraud_incident.rule'
         }
         RETURNING id::text AS id, (xmax = 0) AS inserted`,
        [
          i.rule,
          i.subjectKey,
          i.affiliateId ?? null,
          i.streamId ?? null,
          i.leadId ?? null,
          i.operatorId ?? null,
          i.summary,
          JSON.stringify(i.evidence),
          i.proposedAction ?? null,
          i.detectedBy ?? null,
        ],
      ),
    ) as Array<{ id: string; inserted: boolean }>;
    return rows[0];
  }
}

interface RawAction {
  id: string;
  incident_id: string | null;
  action: FraudActionType;
  rule: FraudRule | null;
  target_type: string;
  target_id: string;
  affiliate_id: string | null;
  reason: string;
  evidence: Record<string, unknown>;
  actor_id: string | null;
  created_at: Date;
}

/** `INSERT … RETURNING` — massiv; `UPDATE … RETURNING` — [qatorlar, soni] (TypeORM). */
const rowsOf = (res: unknown): unknown[] =>
  Array.isArray(res) && Array.isArray(res[0])
    ? (res[0] as unknown[])
    : (res as unknown[]);

function targetOf(i: FraudIncident): [Target, string] {
  if (i.streamId) return ['STREAM', i.streamId];
  if (i.leadId) return ['LEAD', i.leadId];
  if (i.operatorId) return ['OPERATOR', i.operatorId];
  if (i.affiliateId) return ['AFFILIATE', i.affiliateId];
  const [kind, ...rest] = i.subjectKey.split(':');
  return [
    kind === 'phone' ? 'PHONE' : kind === 'device' ? 'DEVICE' : 'IP',
    rest.join(':'),
  ];
}

function toIncidentDto(i: FraudIncident): FraudIncidentDto {
  return {
    id: String(i.id),
    rule: i.rule,
    status: i.status,
    summary: i.summary,
    affiliateId: i.affiliateId,
    streamId: i.streamId,
    leadId: i.leadId,
    operatorId: i.operatorId,
    evidence: i.evidence,
    proposedAction: i.proposedAction,
    detectedBy: i.detectedBy,
    detectedAt: i.detectedAt,
    closedAt: i.closedAt,
    closedBy: i.closedBy,
  };
}

function toActionDto(a: RawAction): FraudActionDto {
  return {
    id: String(a.id),
    incidentId: a.incident_id === null ? null : String(a.incident_id),
    action: a.action,
    rule: a.rule,
    targetType: a.target_type,
    target: a.target_type === 'PHONE' ? maskPhone(a.target_id) : a.target_id,
    affiliateId: a.affiliate_id === null ? null : String(a.affiliate_id),
    reason: a.reason,
    evidence: a.evidence,
    actorId: a.actor_id === null ? null : String(a.actor_id),
    createdAt: a.created_at,
  };
}
