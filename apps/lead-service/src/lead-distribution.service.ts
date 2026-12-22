import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource, EntityManager, In, Not } from 'typeorm';
import {
  DistributionOperatorDto,
  isLeadBigintId,
  LeadDistributionSettingsDto,
  LeadDistributionSettingsSetInput,
  LeadDistributionSettingsSetResult,
  Role,
  SELECTED_FALLBACK_MINUTES_MAX,
  SELECTED_FALLBACK_MINUTES_MIN,
  SellerOwnOperatorDto,
  SellerOwnOperatorSetInput,
  STREAM_SELECTED_OPERATORS_MAX,
  StreamDistributionDto,
  StreamDistributionMode,
  StreamDistributionSetInput,
  UserNamesClient,
} from '@app/common';
import {
  LeadDistributionSetting,
  SellerOperator,
  Stream,
  StreamOperator,
} from './entities';
import {
  DistributionIdentityClient,
  isActiveWithRole,
} from './distribution-identity.client';
import {
  DISTRIBUTION_SETTING,
  DistributionSettings,
  loadDistributionSettings,
} from './lead-distribution';
import { fieldError } from './lead-rule-settings';

const M = StreamDistributionMode;
/** Operatorni sotuvchiga biriktirish va sahifada tanlash — bitta qulf. */
const sellerOperatorLock = (operatorId: string) =>
  `lead.seller-operator:${operatorId}`;

/**
 * BE-82 (TZ 5-bo‘lim 16-qoida, OPR-1): sahifa taqsimlash rejimi — sotuvchi API si, superadmin sozlamalari va
 * sotuvchining o‘z operatorlari (BE-80 gacha). Navbatdagi shart — `lead-distribution.ts`.
 */
@Injectable()
export class LeadDistributionService {
  constructor(
    private readonly db: DataSource,
    private readonly identity: DistributionIdentityClient,
    @Optional() private readonly names?: UserNamesClient,
  ) {}

  /** Sotuvchi sahifasining rejimi va tanlangan operatorlari. Boshqa sotuvchining sahifasi — 404. */
  async getStream(
    affiliateId: string,
    streamId: string,
  ): Promise<StreamDistributionDto> {
    const stream = await this.ownStream(this.db.manager, affiliateId, streamId);
    return this.view(stream, await loadDistributionSettings(this.db.manager));
  }

  /**
   * Rejimni o‘zgartirish. SELECTED — 1–20 ta faol operator; boshqa sotuvchining o‘z operatori yoki faol bo‘lmagan
   * operator — 400. OWN — sozlamada yoqilgan va sotuvchining o‘z operatori bor bo‘lsa. Yangi rejim navbatdagi lidlarga
   * darhol qo‘llanadi (shart «Keyingi lid» paytida tekshiriladi); bron qilingan lid o‘z operatorida qoladi.
   */
  async setStream(
    input: StreamDistributionSetInput,
  ): Promise<StreamDistributionDto> {
    const mode = input?.mode;
    if (!Object.values(M).includes(mode))
      throw fieldError('mode', `ALL, SELECTED yoki OWN bo‘lishi kerak`);
    const operatorIds = [...new Set((input.operatorIds ?? []).map(String))];
    if (operatorIds.some((id) => !isLeadBigintId(id)))
      throw fieldError('operatorIds', 'musbat son ID lar bo‘lishi kerak');
    const settings = await loadDistributionSettings(this.db.manager);
    // sahifa egasi — identity ga so‘rovdan oldin (boshqa sotuvchining sahifasi 404)
    await this.ownStream(this.db.manager, input.affiliateId, input.streamId);

    if (mode !== M.SELECTED && operatorIds.length)
      throw fieldError(
        'operatorIds',
        'faqat SELECTED rejimida beriladi (ALL — hamma operator, OWN — sotuvchining o‘z operatorlari)',
      );
    if (mode === M.SELECTED) {
      if (
        !operatorIds.length ||
        operatorIds.length > STREAM_SELECTED_OPERATORS_MAX
      )
        throw fieldError(
          'operatorIds',
          `SELECTED rejimida 1–${STREAM_SELECTED_OPERATORS_MAX} ta operator tanlanadi`,
        );
      await this.assertSelectable(
        this.db.manager,
        input.affiliateId,
        operatorIds,
      );
      // identity — tranzaksiyadan tashqarida (qulf ostida tarmoq kutilmaydi)
      const users = await Promise.all(
        operatorIds.map((id) => this.identity.user(id)),
      );
      const inactive = operatorIds.filter(
        (_, i) => !isActiveWithRole(users[i], Role.OPERATOR_LEAD),
      );
      if (inactive.length)
        throw fieldError(
          'operatorIds',
          `faqat faol operator tanlanadi: ${inactive.join(', ')}`,
        );
    }
    if (mode === M.OWN && !settings.ownModeEnabled)
      throw fieldError(
        'mode',
        'OWN (sotuvchining o‘z operatori) hali yoqilmagan (EQ-23)',
      );

    return this.db.transaction(async (m) => {
      const stream = await this.ownStream(
        m,
        input.affiliateId,
        input.streamId,
        true,
      );
      if (mode === M.SELECTED) {
        // superadmin shu payt operatorni boshqa sotuvchiga biriktirayotgan bo‘lishi mumkin — `setOwn` bilan bir qulf
        // (tartib bilan — o‘zaro kutish bo‘lmasin), qulf ostida qayta tekshiriladi
        for (const id of [...operatorIds].sort())
          await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
            sellerOperatorLock(id),
          ]);
        await this.assertSelectable(m, input.affiliateId, operatorIds);
      }
      if (
        mode === M.OWN &&
        !(await m
          .getRepository(SellerOperator)
          .count({ where: { affiliateId: input.affiliateId } }))
      )
        throw fieldError(
          'mode',
          'OWN uchun sotuvchining o‘z operatori kerak — hali biriktirilmagan',
        );
      const links = m.getRepository(StreamOperator);
      await links.delete(
        mode === M.SELECTED
          ? { streamId: stream.id, operatorId: Not(In(operatorIds)) }
          : { streamId: stream.id },
      );
      if (mode === M.SELECTED)
        await links
          .createQueryBuilder()
          .insert()
          .values(
            operatorIds.map((operatorId) => ({
              streamId: stream.id,
              operatorId,
            })),
          )
          .orIgnore()
          .execute();
      stream.distributionMode = mode;
      await m
        .getRepository(Stream)
        .update({ id: stream.id }, { distributionMode: mode });
      return this.view(stream, settings, m);
    });
  }

  /**
   * Sotuvchi tanlay oladigan operatorlar: faol platforma operatorlari va sotuvchining o‘z operatorlari (boshqa
   * sotuvchining o‘z operatori ko‘rinmaydi). Telefon va boshqa shaxsiy ma’lumot qaytmaydi — faqat ID va ism.
   */
  async operators(affiliateId: string): Promise<DistributionOperatorDto[]> {
    const [active, owned] = await Promise.all([
      this.identity.activeOperatorIds(),
      this.db.getRepository(SellerOperator).find(),
    ]);
    const ownerOf = new Map(owned.map((r) => [r.operatorId, r.affiliateId]));
    const ids = active.filter(
      (id) => !ownerOf.has(id) || ownerOf.get(id) === String(affiliateId),
    );
    return this.withNames(ids, (id) => ownerOf.has(id));
  }

  async getSettings(): Promise<LeadDistributionSettingsDto> {
    return this.settingsView(this.db.manager);
  }

  /** Superadmin: SELECTED muddati va OWN bayrog‘i. Berilmagan maydon o‘zgarmaydi. */
  async setSettings(
    input: LeadDistributionSettingsSetInput,
  ): Promise<LeadDistributionSettingsSetResult> {
    const fallback = input?.selectedFallbackMinutes;
    if (
      fallback !== undefined &&
      (!Number.isSafeInteger(fallback) ||
        fallback < SELECTED_FALLBACK_MINUTES_MIN ||
        fallback > SELECTED_FALLBACK_MINUTES_MAX)
    )
      throw fieldError(
        'selectedFallbackMinutes',
        `${SELECTED_FALLBACK_MINUTES_MIN}–${SELECTED_FALLBACK_MINUTES_MAX} daqiqa oralig‘ida butun son bo‘lishi kerak`,
      );
    const own = input?.ownModeEnabled;
    if (own !== undefined && typeof own !== 'boolean')
      throw fieldError('ownModeEnabled', 'true yoki false bo‘lishi kerak');
    if (fallback === undefined && own === undefined)
      throw fieldError(
        'selectedFallbackMinutes',
        'kamida bitta sozlama berilishi kerak',
      );
    return this.db.transaction(async (m) => {
      await m.query(`SELECT 1 FROM lead.lead_distribution_setting FOR UPDATE`);
      const before = await this.settingsView(m);
      const repo = m.getRepository(LeadDistributionSetting);
      const now = new Date();
      const save = (key: string, value: number) =>
        repo.save({ key, value, updatedBy: input.actorId, updatedAt: now });
      if (fallback !== undefined)
        await save(DISTRIBUTION_SETTING.SELECTED_FALLBACK_MINUTES, fallback);
      if (own !== undefined)
        await save(DISTRIBUTION_SETTING.OWN_MODE_ENABLED, own ? 1 : 0);
      return { before, after: await this.settingsView(m) };
    });
  }

  /** Superadmin: sotuvchilarning o‘z operatorlari (sotuvchi bo‘yicha filtr ixtiyoriy). */
  async listOwn(affiliateId?: string): Promise<SellerOwnOperatorDto[]> {
    if (affiliateId !== undefined && !isLeadBigintId(affiliateId))
      throw fieldError('affiliateId', 'musbat son bo‘lishi kerak');
    const rows = await this.db.getRepository(SellerOperator).find({
      where: affiliateId ? { affiliateId } : {},
      order: { affiliateId: 'ASC', operatorId: 'ASC' },
    });
    const names = await this.lookupNames(rows.map((r) => r.operatorId));
    return rows.map((r) => ({
      operatorId: r.operatorId,
      name: names.get(r.operatorId) ?? null,
      affiliateId: r.affiliateId,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /**
   * Superadmin (BE-80 gacha): operatorni sotuvchiga biriktirish. Operator faol, sotuvchi — faol sotuvchi bo‘lishi
   * kerak (400). Boshqa sotuvchiga biriktirilgan — 409 (avval olib tashlanadi). Boshqa sotuvchilar sahifalarida
   * tanlangan bo‘lsa — o‘sha tanlovdan chiqariladi (u endi faqat o‘z sotuvchisiniki).
   */
  async setOwn(
    input: SellerOwnOperatorSetInput,
  ): Promise<SellerOwnOperatorDto> {
    if (!isLeadBigintId(input?.operatorId))
      throw fieldError('operatorId', 'musbat son bo‘lishi kerak');
    if (!isLeadBigintId(input?.affiliateId))
      throw fieldError('affiliateId', 'musbat son bo‘lishi kerak');
    const [operator, affiliate] = await Promise.all([
      this.identity.user(input.operatorId),
      this.identity.user(input.affiliateId),
    ]);
    if (!isActiveWithRole(operator, Role.OPERATOR_LEAD))
      throw fieldError('operatorId', 'faol operator emas');
    if (!isActiveWithRole(affiliate, Role.AFFILIATE))
      throw fieldError('affiliateId', 'faol sotuvchi emas');
    const row = await this.db.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        sellerOperatorLock(input.operatorId),
      ]);
      const repo = m.getRepository(SellerOperator);
      const existing = await repo.findOne({
        where: { operatorId: input.operatorId },
      });
      if (existing && existing.affiliateId !== String(input.affiliateId))
        throw new ConflictException(
          'Operator boshqa sotuvchiga biriktirilgan — avval olib tashlang',
        );
      const saved =
        existing ??
        (await repo.save(
          repo.create({
            operatorId: input.operatorId,
            affiliateId: input.affiliateId,
            createdBy: input.actorId,
          }),
        ));
      await m.query(
        `DELETE FROM lead.stream_operator so USING lead.stream s
          WHERE so.stream_id = s.id AND so.operator_id = $1 AND s.affiliate_id <> $2`,
        [input.operatorId, input.affiliateId],
      );
      return saved;
    });
    const names = await this.lookupNames([row.operatorId]);
    return {
      operatorId: row.operatorId,
      name: names.get(row.operatorId) ?? null,
      affiliateId: row.affiliateId,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /**
   * Biriktirishni olib tashlash — operator yana platforma operatori. Sotuvchida o‘z operatori qolmasa OWN sahifa
   * lidlari hamma operatorga beriladi (navbat sharti, lid yo‘qolmaydi).
   */
  async removeOwn(operatorId: string): Promise<{ operatorId: string }> {
    if (!isLeadBigintId(operatorId))
      throw fieldError('operatorId', 'musbat son bo‘lishi kerak');
    const result = await this.db.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        sellerOperatorLock(operatorId),
      ]);
      return m.getRepository(SellerOperator).delete({ operatorId });
    });
    if (!result.affected)
      throw new NotFoundException('Operator sotuvchiga biriktirilmagan');
    return { operatorId };
  }

  /** Sotuvchining o‘chirilmagan sahifasi; aks holda 404. */
  private async ownStream(
    m: EntityManager,
    affiliateId: string,
    streamId: string,
    lock = false,
  ): Promise<Stream> {
    const stream =
      isLeadBigintId(streamId) && isLeadBigintId(affiliateId)
        ? await m.getRepository(Stream).findOne({
            where: { id: streamId, affiliateId, isDeleted: false },
            // FOR NO KEY UPDATE: lid/klik qabulidagi FK tekshiruvi (FOR KEY SHARE) kutib qolmaydi
            ...(lock ? { lock: { mode: 'for_no_key_update' as const } } : {}),
          })
        : null;
    if (!stream) throw new NotFoundException('Sahifa topilmadi');
    return stream;
  }

  /** Boshqa sotuvchining o‘z operatori tanlanmaydi — 400 (TC5). */
  private async assertSelectable(
    m: EntityManager,
    affiliateId: string,
    operatorIds: string[],
  ): Promise<void> {
    const foreign = await m.getRepository(SellerOperator).find({
      where: { operatorId: In(operatorIds), affiliateId: Not(affiliateId) },
    });
    if (foreign.length)
      throw fieldError(
        'operatorIds',
        `boshqa sotuvchining operatori tanlanmaydi: ${foreign
          .map((r) => r.operatorId)
          .join(', ')}`,
      );
  }

  private async view(
    stream: Stream,
    settings: DistributionSettings,
    m: EntityManager = this.db.manager,
  ): Promise<StreamDistributionDto> {
    const ids =
      stream.distributionMode === M.SELECTED
        ? (
            await m.getRepository(StreamOperator).find({
              where: { streamId: stream.id },
              order: { operatorId: 'ASC' },
            })
          ).map((r) => r.operatorId)
        : [];
    const own = new Set(
      ids.length
        ? (
            await m.getRepository(SellerOperator).find({
              where: { operatorId: In(ids) },
            })
          ).map((r) => r.operatorId)
        : [],
    );
    return {
      streamId: stream.id,
      mode: stream.distributionMode,
      operators: await this.withNames(ids, (id) => own.has(id)),
      fallbackMinutes: settings.selectedFallbackMinutes,
      ownModeEnabled: settings.ownModeEnabled,
    };
  }

  private async settingsView(
    m: EntityManager,
  ): Promise<LeadDistributionSettingsDto> {
    const settings = await loadDistributionSettings(m);
    const [last] = await m.getRepository(LeadDistributionSetting).find({
      order: { updatedAt: 'DESC' },
      take: 1,
    });
    return {
      ...settings,
      updatedBy: last?.updatedBy ?? null,
      updatedAt: last?.updatedBy ? last.updatedAt.toISOString() : null,
    };
  }

  private async withNames(
    ids: string[],
    own: (id: string) => boolean,
  ): Promise<DistributionOperatorDto[]> {
    const names = await this.lookupNames(ids);
    return ids.map((id) => ({
      id,
      name: names.get(id) ?? null,
      own: own(id),
    }));
  }

  private async lookupNames(ids: string[]): Promise<Map<string, string>> {
    const rows = this.names ? await this.names.lookup(ids) : new Map();
    const result = new Map<string, string>();
    for (const [id, row] of rows) if (row?.name) result.set(id, row.name);
    return result;
  }
}
