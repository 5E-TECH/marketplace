import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import {
  AddPhoneNumberDto,
  PHONE_NUMBER_SETTING_LIMITS,
  PhoneNumberDto,
  PhoneNumberErrorCode,
  PhoneNumberListDto,
  PhoneNumberSettingDto,
  PhoneNumberSpamSource,
  PhoneNumberStatus,
  UpdatePhoneNumberDto,
  UpdatePhoneNumberSettingDto,
} from '@app/common';
import {
  CALL_STATS_COLUMNS,
  callStats,
  CallStatsRow,
  percent,
} from './call-stats';
import {
  PHONE_NUMBER_PROVISIONER,
  PhoneNumberProvisioner,
} from './phone-number-provisioner';

const ID = /^[1-9]\d{0,18}$/;
const NUMBER = /^\+998\d{9}$/;
const LIVE_INDEX = 'uq_lead_phone_number_live';

/** Yangi qo‘ng‘iroqda ishlatiladigan raqam (jadval — `lead.phone_number n`). */
export const USABLE_NUMBER = `n.status = 'ACTIVE' AND n.spam_at IS NULL AND n.deleted_at IS NULL`;

/** Navbat qulfi: qo‘ng‘iroqlar raqamni ketma-ket oladi (tranzaksiya — bir necha ms). */
const PICK_LOCK = 'lead.phone_number.pick';
/** Qulf shuncha kutiladi: osilib qolgan bitta tranzaksiya hamma qo‘ng‘iroqni to‘xtatib qo‘ymasin (TEL-2 — 3 s). */
const PICK_LOCK_TIMEOUT = '1s';
/**
 * Provayderga so‘rov ketgan va natijasi hali aniq emas (javob yo‘q yoki yangi raqam saqlanmagan): eski raqam endi
 * platformaniki bo‘lmasligi mumkin, admin uni navbatga qaytarmaydi. Kunlik tekshiruv har kuni qayta so‘raydi; birinchi
 * so‘rovdan ikki kun o‘tib ham aniqlanmasa — qaror adminda.
 */
const REPLACING = `n.replace_requested_at > now() - interval '2 days'`;

export interface PhoneNumberStatsRow extends CallStatsRow {
  id: string;
  number: string;
  provider: string | null;
  status: PhoneNumberStatus;
  spamAt: Date | null;
  spamSource: PhoneNumberSpamSource | null;
  spamReason: string | null;
  lastUsedAt: Date | null;
  checkedAt: Date | null;
  checkedReached: number | null;
  checkedAnswered: number | null;
  replacedBy: string | null;
  replaceError: string | null;
  createdAt: Date;
}

export interface PhoneNumberSetting {
  minAnswerPercent: number;
  windowDays: number;
  minCalls: number;
}

/**
 * Chiquvchi raqamlar to‘plami (BE-93; TZ TEL-15, TEL-1): qo‘ng‘iroqda raqamni navbat bilan tanlash, admin amallari va
 * tekshiruv sozlamasi. Audit — gateway (admin amali) va `PhoneNumberCheckService` (tizim).
 */
@Injectable()
export class PhoneNumberService {
  private readonly logger = new Logger(PhoneNumberService.name);

  constructor(
    private readonly db: DataSource,
    @Inject(PHONE_NUMBER_PROVISIONER)
    private readonly provisioner: PhoneNumberProvisioner,
  ) {}

  // ------------------------------------------------------------------ qo‘ng‘iroq

  /**
   * Navbatdagi chiquvchi raqam — eng uzoq ishlatilmagani. Qo‘ng‘iroq tranzaksiyasi ichida: qo‘ng‘iroq yozilmasa navbat
   * ham siljimaydi, parallel qo‘ng‘iroqlar ham navbat tartibida. Ishlatiladigan raqam yo‘q — BE-15 dagidek `fallback`
   * (`TELEPHONY_CALLER_ID`); u to‘plamda bo‘lgan bo‘lsa (demak spam, o‘chiq, almashtirilgan yoki o‘chirib tashlangan) —
   * null: provayder o‘zi tanlaydi. Navbat qulfi bo‘shamasa — navbatsiz, istalgan ishlatiladigan raqam.
   */
  async pick(
    manager: EntityManager,
    fallback: string | null,
  ): Promise<string | null> {
    const anyNumber = async () =>
      (
        (await manager.query(
          `SELECT n.number FROM lead.phone_number n WHERE ${USABLE_NUMBER} ORDER BY random() LIMIT 1`,
        )) as Array<{ number: string }>
      )[0]?.number;
    if (await anyNumber())
      try {
        // ichki tranzaksiya (savepoint): qulf kutish xatosi qo‘ng‘iroq tranzaksiyasini buzmaydi
        const number = await manager.transaction((m) => this.next(m));
        if (number) return number;
      } catch (error) {
        if (!isLockTimeout(error)) throw error;
        this.logger.warn('Raqamlar navbati band — navbatsiz raqam tanlanadi');
        // qayta o‘qiladi: kutish paytida admin raqamni spam qilgan yoki o‘chirgan bo‘lishi mumkin
        const number = await anyNumber();
        if (number) return number;
      }
    if (!fallback) return null;
    const [known] = (await manager.query(
      `SELECT 1 FROM lead.phone_number WHERE number = $1 LIMIT 1`,
      [fallback],
    )) as unknown[];
    if (!known) return fallback;
    this.logger.warn(
      'Ishlatiladigan raqam yo‘q, TELEPHONY_CALLER_ID ham to‘plamdan chiqarilgan — raqamni provayder tanlaydi',
    );
    return null;
  }

  private async next(m: EntityManager): Promise<string | null> {
    await m.query(`SET LOCAL lock_timeout = '${PICK_LOCK_TIMEOUT}'`);
    await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [PICK_LOCK]);
    const [rows] = (await m.query(
      // `now()` — tranzaksiya boshi; navbat uchun tanlangan payt kerak
      `UPDATE lead.phone_number SET last_used_at = clock_timestamp()
        WHERE id = (SELECT n.id FROM lead.phone_number n WHERE ${USABLE_NUMBER}
                     ORDER BY n.last_used_at NULLS FIRST, n.id LIMIT 1 FOR UPDATE)
        RETURNING number`,
    )) as [Array<{ number: string }>, number];
    await m.query(`SET LOCAL lock_timeout TO DEFAULT`);
    return rows[0]?.number ?? null;
  }

  // ------------------------------------------------------------------ admin

  async list(replaced = false, now = new Date()): Promise<PhoneNumberListDto> {
    const rows = await this.rows(now, {
      where: replaced ? undefined : `n.status <> 'REPLACED'`,
    });
    const items = rows.map(view);
    return {
      items,
      usable: items.filter((item) => item.usable).length,
      replacementEnabled: this.provisioner.isConfigured(),
    };
  }

  async add(dto: AddPhoneNumberDto, actorId: string): Promise<PhoneNumberDto> {
    const number = String(dto?.number ?? '');
    if (!NUMBER.test(number))
      throw new BadRequestException({
        message: ['number +998XXXXXXXXX ko‘rinishida'],
      });
    try {
      const [row] = (await this.db.query(
        `INSERT INTO lead.phone_number (number, provider, created_by) VALUES ($1, $2, $3) RETURNING id::text AS id`,
        [number, dto.provider || null, this.id(actorId)],
      )) as Array<{ id: string }>;
      return await this.one(row.id);
    } catch (error) {
      if (isDuplicateNumber(error))
        throw new ConflictException({
          message: 'Bu raqam to‘plamda bor',
          errorCode: PhoneNumberErrorCode.PHONE_NUMBER_EXISTS,
        });
      throw error;
    }
  }

  /** Holat va spam belgisi. Belgi olinsa javob foizi shu paytdan: aks holda eski qo‘ng‘iroqlar ertaga yana spam qiladi. */
  async update(
    phoneNumberId: string,
    dto: UpdatePhoneNumberDto,
  ): Promise<{ before: PhoneNumberDto; after: PhoneNumberDto }> {
    const id = this.id(phoneNumberId);
    if (dto?.status === undefined && dto?.spam === undefined)
      throw new BadRequestException({
        message: ['status yoki spam berilishi kerak'],
      });
    return this.db.transaction(async (m) => {
      await this.lock(m, id);
      const before = await this.one(id, m);
      const set: string[] = [];
      const params: unknown[] = [id];
      if (dto.status !== undefined)
        set.push(`status = $${params.push(dto.status)}`);
      if (dto.spam === true && !before.spam)
        set.push(
          `spam_at = now(), spam_source = 'ADMIN', spam_reason = $${params.push(dto.reason || null)}`,
        );
      // belgi bor, admin sababini yozdi — sabab adminniki bo‘ladi (belgi vaqti o‘zgarmaydi)
      if (dto.spam === true && before.spam && dto.reason)
        set.push(
          `spam_source = 'ADMIN', spam_reason = $${params.push(dto.reason)}`,
        );
      if (dto.spam === false && before.spam)
        set.push(
          `spam_at = NULL, spam_source = NULL, spam_reason = NULL, replace_error = NULL, replace_requested_at = NULL,
           replace_attempted_on = NULL, stats_from = now()`,
        );
      if (set.length)
        await m.query(
          `UPDATE lead.phone_number SET ${set.join(', ')}, updated_at = now() WHERE id = $1`,
          params,
        );
      return { before, after: await this.one(id, m) };
    });
  }

  /** To‘plamdan olib tashlash: qator qoladi (hisobot va audit), raqam qayta qo‘shilishi mumkin. */
  async remove(phoneNumberId: string): Promise<{ deleted: PhoneNumberDto }> {
    const id = this.id(phoneNumberId);
    return this.db.transaction(async (m) => {
      await this.lock(m, id);
      const deleted = await this.one(id, m);
      await m.query(
        `UPDATE lead.phone_number SET deleted_at = now(), updated_at = now() WHERE id = $1`,
        [id],
      );
      return { deleted };
    });
  }

  // ------------------------------------------------------------------ sozlama

  async setting(
    m: Pick<EntityManager, 'query'> = this.db,
  ): Promise<PhoneNumberSettingDto> {
    const [row] = (await m.query(
      `SELECT min_answer_percent AS "minAnswerPercent", window_days AS "windowDays", min_calls AS "minCalls",
              updated_by::text AS "updatedBy", updated_at AS "updatedAt"
         FROM lead.phone_number_setting WHERE id = 1`,
    )) as Array<Omit<PhoneNumberSettingDto, 'updatedAt'> & { updatedAt: Date }>;
    return { ...row, updatedAt: row.updatedAt.toISOString() };
  }

  /** Superadmin (gateway): keyingi tekshiruvdan qo‘llanadi, mavjud spam belgilari o‘zgarmaydi. */
  async setSetting(
    dto: UpdatePhoneNumberSettingDto,
    actorId: string,
  ): Promise<{ before: PhoneNumberSettingDto; after: PhoneNumberSettingDto }> {
    const actor = this.id(actorId);
    const errors = (
      Object.keys(PHONE_NUMBER_SETTING_LIMITS) as Array<
        keyof typeof PHONE_NUMBER_SETTING_LIMITS
      >
    )
      .filter((key) => {
        const { min, max } = PHONE_NUMBER_SETTING_LIMITS[key];
        const value = dto?.[key];
        return !Number.isInteger(value) || value < min || value > max;
      })
      .map((key) => {
        const { min, max } = PHONE_NUMBER_SETTING_LIMITS[key];
        return `${key} ${min}–${max} oralig‘ida butun son`;
      });
    if (errors.length) throw new BadRequestException({ message: errors });
    return this.db.transaction(async (m) => {
      await m.query(
        `SELECT 1 FROM lead.phone_number_setting WHERE id = 1 FOR UPDATE`,
      );
      const before = await this.setting(m);
      await m.query(
        `UPDATE lead.phone_number_setting SET min_answer_percent = $1, window_days = $2, min_calls = $3,
                updated_by = $4, updated_at = now() WHERE id = 1`,
        [dto.minAnswerPercent, dto.windowDays, dto.minCalls, actor],
      );
      return { before, after: await this.setting(m) };
    });
  }

  // ------------------------------------------------------------------ o‘qish

  /**
   * To‘plam qatorlari va joriy ko‘rsatkichlari: sozlamadagi davr, raqam qo‘shilgan (yoki spam olingan) paytdan. Faqat
   * chiquvchi qo‘ng‘iroqlar. Ro‘yxat va kunlik tekshiruv shu bitta hisobdan foydalanadi.
   */
  async rows(
    now: Date,
    options: { where?: string; id?: string } = {},
    m: Pick<EntityManager, 'query'> = this.db,
  ): Promise<PhoneNumberStatsRow[]> {
    const params: unknown[] = [now];
    const where = ['n.deleted_at IS NULL'];
    if (options.where) where.push(options.where);
    if (options.id) where.push(`n.id = $${params.push(options.id)}`);
    return (await m.query(
      `SELECT n.id::text AS id, n.number, n.provider, n.status, n.spam_at AS "spamAt", n.spam_source AS "spamSource",
              n.spam_reason AS "spamReason", n.last_used_at AS "lastUsedAt",
              n.checked_at AS "checkedAt", n.checked_reached AS "checkedReached",
              n.checked_answered AS "checkedAnswered", r.number AS "replacedBy", n.replace_error AS "replaceError",
              n.created_at AS "createdAt", s.*
         FROM lead.phone_number n
         JOIN lead.phone_number_setting t ON t.id = 1
         LEFT JOIN lead.phone_number r ON r.id = n.replaced_by_id
         CROSS JOIN LATERAL (
           SELECT ${CALL_STATS_COLUMNS} FROM lead.call c
            WHERE c.platform_number = n.number AND c.direction = 'OUT' AND c.requested_at <= $1
              AND c.requested_at >= GREATEST(n.stats_from, $1::timestamptz - make_interval(days => t.window_days))
              -- almashtirilgan raqam keyin qayta qo‘shilsa, uning qo‘ng‘iroqlari eski qatorga tushmaydi
              AND (n.status <> 'REPLACED' OR c.requested_at <= n.updated_at)
         ) s
        WHERE ${where.join(' AND ')}
        ORDER BY n.id`,
      params,
    )) as PhoneNumberStatsRow[];
  }

  private async one(
    id: string,
    m: Pick<EntityManager, 'query'> = this.db,
  ): Promise<PhoneNumberDto> {
    const [row] = await this.rows(new Date(), { id }, m);
    if (!row) throw new NotFoundException('Raqam topilmadi');
    return view(row);
  }

  private async lock(m: EntityManager, id: string): Promise<void> {
    const [row] = (await m.query(
      `SELECT n.status, ${REPLACING} AS replacing FROM lead.phone_number n
        WHERE n.id = $1 AND n.deleted_at IS NULL FOR UPDATE`,
      [id],
    )) as Array<{ status: PhoneNumberStatus; replacing: boolean | null }>;
    if (!row) throw new NotFoundException('Raqam topilmadi');
    if (row.status === PhoneNumberStatus.REPLACED)
      throw new ConflictException({
        message: 'Almashtirilgan raqam o‘zgartirilmaydi',
        errorCode: PhoneNumberErrorCode.PHONE_NUMBER_REPLACED,
      });
    if (row.replacing)
      throw new ConflictException({
        message:
          'Raqam provayderda almashtirilmoqda, natijasi hali aniq emas — keyinroq qayta urinib ko‘ring',
        errorCode: PhoneNumberErrorCode.PHONE_NUMBER_REPLACING,
      });
  }

  private id(value: unknown): string {
    const id = String(value ?? '');
    if (!ID.test(id)) throw new NotFoundException('Topilmadi');
    return id;
  }
}

function isDuplicateNumber(error: unknown): boolean {
  const driver = (error as QueryFailedError)?.driverError as
    { code?: string; constraint?: string } | undefined;
  return (
    error instanceof QueryFailedError &&
    driver?.code === '23505' &&
    driver.constraint === LIVE_INDEX
  );
}

/** `lock_not_available` — `lock_timeout` tugadi. */
function isLockTimeout(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string })?.code === '55P03'
  );
}

const iso = (at: Date | null): string | null => at?.toISOString() ?? null;

function view(row: PhoneNumberStatsRow): PhoneNumberDto {
  return {
    id: row.id,
    number: row.number,
    provider: row.provider,
    status: row.status,
    usable: row.status === PhoneNumberStatus.ACTIVE && !row.spamAt,
    spam: row.spamAt
      ? {
          at: row.spamAt.toISOString(),
          source: row.spamSource!,
          reason: row.spamReason,
        }
      : null,
    stats: callStats(row),
    lastCheck: row.checkedAt
      ? {
          at: row.checkedAt.toISOString(),
          reached: row.checkedReached!,
          answerRate: percent(row.checkedAnswered!, row.checkedReached!),
        }
      : null,
    lastUsedAt: iso(row.lastUsedAt),
    replacedBy: row.replacedBy,
    replaceError: row.replaceError,
    createdAt: row.createdAt.toISOString(),
  };
}
