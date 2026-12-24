import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, QueryFailedError, Repository } from 'typeorm';
import {
  AdRulesDto,
  BannedItemDto,
  BannedItemListDto,
  BannedItemsQueryDto,
  CreateBannedItemDto,
  CreateModerationCheckItemDto,
  isLeadBigintId,
  ModerationCheckCode,
  ModerationCheckItemDto,
  ModerationChecklistDto,
  ModerationCheckScope,
  ModerationRulePlace,
  plainText,
  UpdateBannedItemDto,
  UpdateModerationCheckItemDto,
} from '@app/common';
import { loadCategoryFlags } from './category-flags';
import { Category } from './entities/category.entity';
import {
  BannedItem,
  CheckedItemSnapshot,
  ModerationCheckItem,
  ProductModerationCheck,
} from './entities/moderation-rules.entity';
import { Product } from './entities/product.entity';

/** Tasdiqda o‘tilgan tekshiruv (keyin `recordCheck` bilan yoziladi). */
export interface ChecklistResult {
  isBad: boolean;
  items: CheckedItemSnapshot[];
}

const actorOrNull = (value: unknown): string | null =>
  isLeadBigintId(String(value ?? '')) ? String(value) : null;

const UNIQUE_VIOLATION = '23505';

/**
 * BE-64 (ADM-1, TZ 8 «Reklama va BAD», EQ-10): taqiqlangan tovar turlari, tasdiqdagi tekshiruv ro‘yxati va sotuvchi
 * o‘qiydigan qoidalar. Har o‘zgarish gateway da auditga yoziladi (ADM-6); o‘chirish yumshoq. Ro‘yxat mazmuni
 * yuristdan — kod hech narsa qo‘shmaydi (faqat TZ 8 talab qilgan «Dori vositasi emas» tizim bandi, migratsiyada).
 */
@Injectable()
export class ModerationRulesService {
  private readonly logger = new Logger(ModerationRulesService.name);

  constructor(
    @InjectRepository(BannedItem)
    private readonly banned: Repository<BannedItem>,
    @InjectRepository(ModerationCheckItem)
    private readonly checks: Repository<ModerationCheckItem>,
    @InjectRepository(Category)
    private readonly categories: Repository<Category>,
  ) {}

  // ------------------------------------------------------------------ taqiqlangan ro‘yxat

  async listBanned(
    query: BannedItemsQueryDto = {},
  ): Promise<BannedItemListDto> {
    const rows = await this.banned.find({
      where: query?.includeDeleted === true ? {} : { isDeleted: false },
      order: { isDeleted: 'ASC', name: 'ASC', id: 'ASC' },
    });
    return { items: await this.bannedViews(rows) };
  }

  async createBanned(
    dto: CreateBannedItemDto,
    actorId?: string | null,
  ): Promise<BannedItemDto> {
    const actor = actorOrNull(actorId);
    const row = this.banned.create({
      name: requiredText(dto?.name, 'Nomi', 255),
      reason: requiredText(dto?.reason, 'Sabab', 1000),
      sourceDocument: requiredText(dto?.sourceDocument, 'Manba hujjati', 500),
      scope: optionalText(dto?.scope, 500),
      categoryId: await this.categoryOrNull(dto?.categoryId),
      createdById: actor,
      updatedById: actor,
      deletedAt: null,
      deletedById: null,
    });
    await this.assertBannedUnique(row);
    return this.bannedView(await this.saveBanned(row));
  }

  async updateBanned(
    id: string,
    dto: UpdateBannedItemDto,
    actorId?: string | null,
  ): Promise<BannedItemDto> {
    const row = await this.bannedRow(id);
    if (row.isDeleted)
      throw new ConflictException('O‘chirilgan yozuvni tahrirlab bo‘lmaydi');
    if (dto?.name !== undefined) row.name = requiredText(dto.name, 'Nomi', 255);
    if (dto?.reason !== undefined)
      row.reason = requiredText(dto.reason, 'Sabab', 1000);
    if (dto?.sourceDocument !== undefined)
      row.sourceDocument = requiredText(
        dto.sourceDocument,
        'Manba hujjati',
        500,
      );
    if (dto?.scope !== undefined) row.scope = optionalText(dto.scope, 500);
    if (dto?.categoryId !== undefined)
      row.categoryId = await this.categoryOrNull(dto.categoryId);
    row.updatedById = actorOrNull(actorId);
    await this.assertBannedUnique(row);
    return this.bannedView(await this.saveBanned(row));
  }

  /** Yumshoq o‘chirish: yozuv tarixda qoladi (`includeDeleted=true`), toifa belgisi yo‘qoladi. */
  async deleteBanned(
    id: string,
    actorId?: string | null,
  ): Promise<BannedItemDto> {
    const row = await this.bannedRow(id);
    if (row.isDeleted)
      throw new ConflictException('Yozuv allaqachon o‘chirilgan');
    row.isDeleted = true;
    row.deletedAt = new Date();
    row.deletedById = actorOrNull(actorId);
    return this.bannedView(await this.banned.save(row));
  }

  // ------------------------------------------------------------------ tekshiruv ro‘yxati

  async listChecklist(): Promise<ModerationChecklistDto> {
    return { items: (await this.activeChecks()).map(checkView) };
  }

  async createCheck(
    dto: CreateModerationCheckItemDto,
    actorId?: string | null,
  ): Promise<ModerationCheckItemDto> {
    const actor = actorOrNull(actorId);
    const row = this.checks.create({
      code: null,
      title: requiredText(dto?.title, 'Band matni', 255),
      description: optionalText(dto?.description),
      scope: scopeOf(dto?.scope),
      sortOrder: sortOrderOf(dto?.sortOrder),
      places: placesOf(dto?.places),
      createdById: actor,
      updatedById: actor,
      deletedAt: null,
      deletedById: null,
    });
    return checkView(await this.checks.save(row));
  }

  async updateCheck(
    id: string,
    dto: UpdateModerationCheckItemDto,
    actorId?: string | null,
  ): Promise<ModerationCheckItemDto> {
    const row = await this.checkRow(id);
    if (row.isDeleted)
      throw new ConflictException('O‘chirilgan bandni tahrirlab bo‘lmaydi');
    if (dto?.scope !== undefined) {
      const scope = scopeOf(dto.scope);
      // TZ 8: «Dori vositasi emas» — BAD mahsulot bandi; boshqa doiraga o‘tsa BAD tasdig‘ida majburiy bo‘lmay qoladi
      if (row.code && scope !== row.scope)
        throw new ConflictException(
          'Tizim bandining doirasini o‘zgartirib bo‘lmaydi',
        );
      row.scope = scope;
    }
    if (dto?.title !== undefined)
      row.title = requiredText(dto.title, 'Band matni', 255);
    if (dto?.description !== undefined)
      row.description = optionalText(dto.description);
    if (dto?.sortOrder !== undefined)
      row.sortOrder = sortOrderOf(dto.sortOrder);
    if (dto?.places !== undefined) {
      const places = placesOf(dto.places);
      // doira kabi: PRODUCT siz tizim bandi BAD tasdig‘ida majburiy bo‘lmay qolardi (`assertChecklist`)
      if (row.code && !places.includes(ModerationRulePlace.PRODUCT))
        throw new ConflictException(
          'Tizim bandi mahsulot tasdig‘ida majburiy — PRODUCT ni olib tashlab bo‘lmaydi',
        );
      row.places = places;
    }
    row.updatedById = actorOrNull(actorId);
    return checkView(await this.checks.save(row));
  }

  async deleteCheck(
    id: string,
    actorId?: string | null,
  ): Promise<ModerationCheckItemDto> {
    const row = await this.checkRow(id);
    if (row.code)
      throw new ConflictException(
        'Tizim bandini o‘chirib bo‘lmaydi (BAD mahsulotda majburiy)',
      );
    if (row.isDeleted)
      throw new ConflictException('Band allaqachon o‘chirilgan');
    row.isDeleted = true;
    row.deletedAt = new Date();
    row.deletedById = actorOrNull(actorId);
    return checkView(await this.checks.save(row));
  }

  // ------------------------------------------------------------------ sotuvchi uchun (faqat o‘qish)

  async adRules(): Promise<AdRulesDto> {
    const [checks, banned, [stamp]] = await Promise.all([
      this.activeChecks(),
      this.banned.find({
        where: { isDeleted: false },
        order: { name: 'ASC', id: 'ASC' },
      }),
      this.banned.manager.query(
        `SELECT GREATEST(
                  (SELECT max(updated_at) FROM catalog.banned_item),
                  (SELECT max(updated_at) FROM catalog.moderation_check_item)
                ) AS at`,
      ) as Promise<Array<{ at: Date | null }>>,
    ]);
    const names = await this.categoryNames(banned);
    return {
      checklist: checks.map((item) => ({
        title: item.title,
        description: item.description,
        scope: item.scope,
      })),
      banned: banned.map((item) => ({
        name: item.name,
        reason: item.reason,
        sourceDocument: item.sourceDocument,
        categoryName: item.categoryId
          ? (names.get(String(item.categoryId)) ?? null)
          : null,
      })),
      updatedAt: stamp?.at ? new Date(stamp.at).toISOString() : null,
    };
  }

  // ------------------------------------------------------------------ mahsulot tasdig‘i

  /**
   * BE-64 (TC2): tasdiqda tekshiruv ro‘yxati majburiy — doirasi ALL bandlar va BAD mahsulotda (o‘z belgisi yoki toifasi)
   * BAD bandlari ham belgilangan bo‘lishi kerak; aks holda 400. Noma’lum yoki o‘chirilgan band — 400 (eski ekran).
   */
  async assertChecklist(
    product: Product,
    checklist: unknown,
  ): Promise<ChecklistResult> {
    if (!Array.isArray(checklist))
      throw new BadRequestException({
        message:
          'Tekshiruv ro‘yxati belgilanmagan — mahsulotni tasdiqlab bo‘lmaydi',
        details: [
          { field: 'checklist', error: 'Tekshiruv ro‘yxati yuborilmagan' },
        ],
      });
    const checked = new Set(checklist.map((id) => String(id)));
    const active = await this.activeChecks();
    const known = new Set(active.map((item) => String(item.id)));
    const unknown = [...checked].filter((id) => !known.has(id));
    if (unknown.length)
      throw new BadRequestException({
        message:
          'Tekshiruv bandi topilmadi yoki o‘chirilgan — ro‘yxatni yangilang',
        details: unknown.map((id) => ({
          field: 'checklist',
          error: `Band ${id} topilmadi`,
        })),
      });
    const flags = await loadCategoryFlags(this.checks.manager);
    const isBad = product.isBad || flags(product.categoryId).isBad;
    // BE-25 (FE-45): faqat mahsulotda tekshiriladigan bandlar (`places` da PRODUCT) — kreativ va sahifa bandlari emas
    const required = active.filter(
      (item) =>
        (item.places ?? [ModerationRulePlace.PRODUCT]).includes(
          ModerationRulePlace.PRODUCT,
        ) &&
        (item.scope === ModerationCheckScope.ALL ||
          (isBad && item.scope === ModerationCheckScope.BAD)),
    );
    const missing = required.filter((item) => !checked.has(String(item.id)));
    if (missing.length) {
      const notMedicine = missing.some(
        (item) => item.code === ModerationCheckCode.NOT_MEDICINE,
      );
      throw new BadRequestException({
        message: notMedicine
          ? 'BAD mahsulotda «Dori vositasi emas» bandi majburiy — tekshiruv ro‘yxati to‘liq emas'
          : `Tekshiruv ro‘yxati to‘liq emas: ${missing.map((item) => `«${item.title}»`).join(', ')} belgilanmagan`,
        details: missing.map((item) => ({
          field: 'checklist',
          error: `«${item.title}» belgilanmagan`,
          itemId: String(item.id),
        })),
      });
    }
    return {
      isBad,
      items: active
        .filter((item) => checked.has(String(item.id)))
        .map((item) => ({
          id: String(item.id),
          code: item.code,
          title: item.title,
          scope: item.scope,
        })),
    };
  }

  /**
   * Tasdiq yozilgandan keyin: o‘tilgan ro‘yxat (dalil). Yozilmasa tasdiq bekor qilinmaydi — gateway auditida ham bor;
   * xato logga.
   */
  async recordCheck(
    productId: string,
    actorId: string | null | undefined,
    result: ChecklistResult,
  ): Promise<void> {
    try {
      const repo = this.checks.manager.getRepository(ProductModerationCheck);
      await repo.save(
        repo.create({
          productId: String(productId),
          actorId: actorOrNull(actorId),
          isBad: result.isBad,
          items: result.items,
        }),
      );
    } catch (error) {
      this.logger.error(
        `Mahsulot ${productId} tekshiruv ro‘yxati yozilmadi: ${(error as Error)?.message}`,
      );
    }
  }

  // ------------------------------------------------------------------ yordamchilar

  private activeChecks(): Promise<ModerationCheckItem[]> {
    return this.checks.find({
      where: { isDeleted: false },
      order: { sortOrder: 'ASC', id: 'ASC' },
    });
  }

  private async bannedRow(id: string): Promise<BannedItem> {
    const row = isLeadBigintId(String(id ?? ''))
      ? await this.banned.findOne({ where: { id: String(id) } })
      : null;
    if (!row)
      throw new NotFoundException('Taqiqlangan ro‘yxat yozuvi topilmadi');
    return row;
  }

  private async checkRow(id: string): Promise<ModerationCheckItem> {
    const row = isLeadBigintId(String(id ?? ''))
      ? await this.checks.findOne({ where: { id: String(id) } })
      : null;
    if (!row) throw new NotFoundException('Tekshiruv bandi topilmadi');
    return row;
  }

  private async categoryOrNull(value: unknown): Promise<string | null> {
    if (value === undefined || value === null) return null;
    const id = String(value);
    const found =
      isLeadBigintId(id) &&
      (await this.categories.findOne({
        where: { id, isDeleted: false },
        select: ['id'],
      }));
    if (!found)
      throw new BadRequestException({
        message: 'Toifa topilmadi',
        details: [{ field: 'categoryId', error: 'Toifa topilmadi' }],
      });
    return id;
  }

  /** Faol yozuvlarda nom (katta-kichik harfsiz) va toifa takrorlanmaydi — tushunarli 409 (indeks poygada ushlaydi). */
  private async assertBannedUnique(row: BannedItem): Promise<void> {
    const qb = this.banned
      .createQueryBuilder('b')
      .where('NOT b.is_deleted')
      .andWhere(
        row.categoryId
          ? '(lower(b.name) = lower(:name) OR b.category_id = :categoryId)'
          : 'lower(b.name) = lower(:name)',
        { name: row.name, categoryId: row.categoryId },
      );
    if (row.id) qb.andWhere('b.id <> :id', { id: row.id });
    const others = await qb.getMany();
    const sameName = others.find(
      (other) => other.name.toLowerCase() === row.name.toLowerCase(),
    );
    if (sameName)
      throw new ConflictException(
        `«${sameName.name}» ro‘yxatda allaqachon bor`,
      );
    const sameCategory = others.find(
      (other) =>
        row.categoryId && String(other.categoryId) === String(row.categoryId),
    );
    if (sameCategory)
      throw new ConflictException(
        `Bu toifa allaqachon taqiqlangan: «${sameCategory.name}»`,
      );
  }

  private async saveBanned(row: BannedItem): Promise<BannedItem> {
    try {
      return await this.banned.save(row);
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string })?.code === UNIQUE_VIOLATION
      )
        throw new ConflictException(
          'Shu nom yoki toifa bilan faol yozuv allaqachon bor',
        );
      throw error;
    }
  }

  private async categoryNames(
    rows: Array<Pick<BannedItem, 'categoryId'>>,
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        rows.map((row) => row.categoryId).filter((id): id is string => !!id),
      ),
    ];
    if (!ids.length) return new Map();
    const categories = await this.categories.find({
      where: { id: In(ids) },
      select: ['id', 'name'],
    });
    return new Map(categories.map((c) => [String(c.id), c.name]));
  }

  private async bannedViews(rows: BannedItem[]): Promise<BannedItemDto[]> {
    const names = await this.categoryNames(rows);
    return rows.map((row) => bannedViewOf(row, names));
  }

  private async bannedView(row: BannedItem): Promise<BannedItemDto> {
    return bannedViewOf(row, await this.categoryNames([row]));
  }
}

function bannedViewOf(
  row: BannedItem,
  names: Map<string, string>,
): BannedItemDto {
  return {
    id: String(row.id),
    name: row.name,
    reason: row.reason,
    sourceDocument: row.sourceDocument,
    scope: row.scope ?? null,
    createdBy: row.createdById ? String(row.createdById) : null,
    categoryId: row.categoryId ? String(row.categoryId) : null,
    categoryName: row.categoryId
      ? (names.get(String(row.categoryId)) ?? null)
      : null,
    isDeleted: row.isDeleted,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function checkView(row: ModerationCheckItem): ModerationCheckItemDto {
  return {
    id: String(row.id),
    code: row.code ?? null,
    title: row.title,
    description: row.description,
    scope: row.scope,
    sortOrder: row.sortOrder,
    places: row.places ?? [ModerationRulePlace.PRODUCT],
    createdBy: row.createdById ? String(row.createdById) : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Gateway DTO si tozalagan; RPC to‘g‘ridan chaqirilsa ham bo‘sh yoki uzun matn yozilmasin. */
function requiredText(value: unknown, label: string, max: number): string {
  const text = typeof value === 'string' ? plainText(value) : '';
  if (!text) throw new BadRequestException(`${label} majburiy`);
  if (text.length > max)
    throw new BadRequestException(`${label} ${max} belgidan oshmasin`);
  return text;
}

function optionalText(value: unknown, max = 2000): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (text.length > max)
    throw new BadRequestException(`Izoh ${max} belgidan oshmasin`);
  return text || null;
}

/** BE-25 (FE-45): `places` — 1…3 ta takrorsiz joy; berilmasa — `[PRODUCT]`. */
function placesOf(value: unknown): ModerationRulePlace[] {
  if (value === undefined || value === null)
    return [ModerationRulePlace.PRODUCT];
  const allowed = Object.values(ModerationRulePlace) as string[];
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.some((place) => !allowed.includes(String(place)))
  )
    throw new BadRequestException({
      message: 'places — PRODUCT, CREATIVE yoki LANDING (kamida bittasi)',
      details: [{ field: 'places', error: 'Joy noto‘g‘ri' }],
    });
  return [...new Set(value.map(String))] as ModerationRulePlace[];
}

function scopeOf(value: unknown): ModerationCheckScope {
  if (!Object.values(ModerationCheckScope).includes(value as never))
    throw new BadRequestException('Doira ALL yoki BAD bo‘lishi kerak');
  return value as ModerationCheckScope;
}

function sortOrderOf(value: unknown): number {
  if (value === undefined || value === null) return 0;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1000)
    throw new BadRequestException('Tartib 0–1000 oralig‘ida butun son');
  return n;
}
