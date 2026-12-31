import { Controller, Get, Inject, Logger, Query } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  IDENTITY_AFFILIATE_RPC,
  IdentityAffiliatePage,
  IdentityAffiliateRow,
  RmqClient,
  Role,
  Roles,
  SELLER_RATINGS_RPC,
  SellerRatingRowDto,
  SellerRatingSort,
  SellerRatingSourceRow,
  SellerRatingsDay,
  SellerRatingsPageDto,
  SellerRatingsQueryDto,
  sendRpc,
} from '@app/common';

/** identity sahifasi (≤ 100) — kunning hamma sotuvchilari shu bo‘laklarda so‘raladi. */
const IDENTITY_PAGE = 100;
const RANK = { LOW: 0, NOT_RATED: 1, OK: 2 } as const;
const rate = (v: number | null) => v ?? Number.POSITIVE_INFINITY;
const byId = (a: { affiliateId: string }, b: { affiliateId: string }) =>
  Number(a.affiliateId) - Number(b.affiliateId);

/** FE-58 mock bilan bir xil saralash. */
export function compareRatings(sort: SellerRatingSort) {
  return (a: SellerRatingRowDto, b: SellerRatingRowDto): number => {
    switch (sort) {
      case 'leads':
        return b.leads - a.leads || byId(a, b);
      case 'lowDays':
        return (
          b.lowDays - a.lowDays ||
          RANK[a.quality] - RANK[b.quality] ||
          byId(a, b)
        );
      case 'validRate':
      case 'confirmRate':
      case 'saleRate':
        return rate(a[sort]) - rate(b[sort]) || byId(a, b);
      default:
        return (
          RANK[a.quality] - RANK[b.quality] ||
          rate(a.validRate) - rate(b.validRate) ||
          byId(a, b)
        );
    }
  };
}

/**
 * BE-143 (FE-58 §3.1, karta TC1): barcha sotuvchilarning kunlik sifat reytingi. Raqamlar — lead-service kunlik
 * jadvalidan (sotuvchi o‘z sahifasida ko‘rgan bilan bir xil), ism, niqoblangan telefon va blok — identity dan.
 * Jazo ustunligi admin «Sotuvchilar» bilan bir xil: BLOCKED > HOLD > WARNING. Faqat o‘qish.
 */
@ApiTags('admin-sellers')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@ApiForbiddenResponse({ description: 'ADMIN va SUPERADMIN dan boshqa rol' })
@Controller('admin/seller-ratings')
export class AdminSellerRatingsController {
  private readonly logger = new Logger(AdminSellerRatingsController.name);

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Sotuvchilar kunlik sifat reytingi (hamma sotuvchilar)',
    description:
      '`day` — sukut: oxirgi hisoblangan kun; kelajak — 400; hali hisoblanmagan kun — bo‘sh ro‘yxat, `computedAt` null. ' +
      '`counts` — qidiruvdan keyin, `quality`/`sanction` filtridan oldin. `previous` — oldingi kun qatori, `lowDays` — shu ' +
      'kun bilan tugaydigan ketma-ket LOW kunlar. `rules` — hisob paytidagi chegaralar. Qidiruv: ism, telefon (≥ 4 raqam) ' +
      'yoki ID. Raqamlar qayta hisoblanmaydi — sotuvchi `GET /affiliate/quality` da ko‘rgani bilan bir xil.',
  })
  @ApiOkResponse({ type: SellerRatingsPageDto })
  @ApiBadRequestResponse({
    description: 'Parametr noto‘g‘ri, kelajakdagi kun yoki ortiqcha parametr',
  })
  async list(
    @Query() query: SellerRatingsQueryDto,
  ): Promise<SellerRatingsPageDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const source = await sendRpc<SellerRatingsDay>(
      this.lead,
      { cmd: SELLER_RATINGS_RPC.DAY },
      { day: query.day },
    );
    const ids = source.rows.map((r) => r.affiliateId);
    const search = query.search?.trim();
    const [people, matched] = await Promise.all([
      this.people(ids),
      search ? this.people(ids, search) : Promise.resolve(null),
    ]);
    const rows = source.rows
      .filter((r) => !matched || matched.has(r.affiliateId))
      .map((r) => this.row(r, people.get(r.affiliateId)));
    const counts = { ALL: rows.length, OK: 0, LOW: 0, NOT_RATED: 0 };
    for (const r of rows) counts[r.quality] += 1;
    const filtered = rows
      .filter((r) => !query.quality || r.quality === query.quality)
      .filter(
        (r) =>
          !query.sanction ||
          (query.sanction === 'NONE'
            ? r.sanction === null
            : r.sanction === query.sanction),
      )
      .sort(compareRatings(query.sort ?? 'quality'));
    return {
      day: source.day,
      latest: source.latest,
      computedAt: source.computedAt,
      rules: source.rules,
      counts,
      items: filtered.slice((page - 1) * limit, page * limit),
      total: filtered.length,
      page,
      limit,
      totalPages: Math.ceil(filtered.length / limit),
    };
  }

  private row(
    r: SellerRatingSourceRow,
    person: IdentityAffiliateRow | undefined,
  ): SellerRatingRowDto {
    return {
      ...r,
      name: person?.name ?? null,
      phoneMasked: person?.phoneMasked ?? null,
      sanction: person?.isBlocked ? 'BLOCKED' : r.sanction,
    };
  }

  /** Kunning sotuvchilari identity dan (100 talik bo‘laklarda); `search` bilan — faqat mos kelganlar. */
  private async people(
    ids: string[],
    search?: string,
  ): Promise<Map<string, IdentityAffiliateRow>> {
    const found = new Map<string, IdentityAffiliateRow>();
    if (!ids.length) return found;
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += IDENTITY_PAGE)
      chunks.push(ids.slice(i, i + IDENTITY_PAGE));
    const pages = await Promise.all(
      chunks.map((chunk) =>
        sendRpc<IdentityAffiliatePage>(
          this.identity,
          { cmd: IDENTITY_AFFILIATE_RPC.ADMIN_LIST },
          { ids: chunk, search, searchIds: [], page: 1, limit: IDENTITY_PAGE },
        ).catch((error: Error) => {
          if (search) throw error;
          this.logger.warn(
            `Sotuvchilar reytingi: ismlar olinmadi — ${error.message}`,
          );
          return null;
        }),
      ),
    );
    for (const p of pages)
      for (const row of p?.items ?? []) found.set(String(row.id), row);
    return found;
  }
}
