import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Ip,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CancelElchiTariffDto,
  CancelPolicyScheduleDto,
  CurrentUser,
  ElchiTariffDto,
  ElchiTariffValues,
  GlobalPricePolicyDto,
  JwtUser,
  MarketCheckDto,
  PolicyPreviewDto,
  PolicyScheduledDto,
  PriceDecisionDto,
  PriceDecisionViewDto,
  PricePolicyDto,
  PRICING_SETTINGS_RPC,
  PricingQueryDto,
  ProductPricePolicyDto,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  UpdateElchiTariffDto,
  UserNamesClient,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import {
  CATEGORY_POLICY_EXAMPLE,
  ELCHI_TARIFF_EXAMPLE,
  GLOBAL_POLICY_EXAMPLE,
  POLICY_PREVIEW_EXAMPLE,
  MARKET_CHECK_EXAMPLE,
  PRICE_DECISION_EXAMPLE,
  PRICING_VIEW_EXAMPLE,
  PRODUCT_POLICY_EXAMPLE,
} from './admin-pricing.examples';
import { writeAudit } from './audit-write';

/** Katalogdagi Elchi tarifi qatori (`catalog.pricing.tariff-list` / `tariff-add` javobi). */
interface ElchiTariffRow extends ElchiTariffValues {
  id: string;
  effectiveFrom: string;
}

/** Auditdagi tarif ko‘rinishi — faqat pul qiymatlari va kuchga kirish vaqti. */
const tariffSnapshot = (row: ElchiTariffRow) => ({
  id: String(row.id),
  centerBase: row.centerBase,
  baseWeightGrams: row.baseWeightGrams,
  perExtraKg: row.perExtraKg,
  addressExtra: row.addressExtra,
  effectiveFrom: new Date(row.effectiveFrom).toISOString(),
});

const COMMENT_400 =
  'Qiymat noto‘g‘ri yoki izoh yo‘q (izoh majburiy, kamida 3 belgi)';

/** `catalog.pricing.policy-set` javobi; `view` — global darajada mijozga (effektiv qiymat va `scheduled[]`). */
interface PolicySetResult {
  before: unknown;
  after: unknown;
  effectiveFrom?: string;
  view?: { scheduled?: PolicyScheduledDto[] } & Record<string, unknown>;
}

const SUPERADMIN_403 = 'Faqat superadmin o‘zgartiradi';

/**
 * BE-09: narx kalkulyatori (TZ 2-bo‘lim, 6.13). Mahsulot narxini tasdiqlash — admin (TZ 3: «Mahsulot, narx va
 * kreativni tasdiqlash»); kalkulyator sozlamalari va Elchi tarifi — faqat superadmin yozadi (TZ 3: «Narx
 * kalkulyatori … sozlamalari»). Elchi tariflari tarixini ADMIN va FINANCE ham o‘qiydi (FE-19 §7: sverkada «Nima farq
 * qildi» — Elchi tarifi bilan solishtirish). Har o‘zgarish audit jurnalida (TZ 2.6, ADM-6): BE-27 (QA 2026-12-16) —
 * sozlama va tarifda izoh majburiy, audit kutib yoziladi (bir marta qayta urinish, xato logda).
 */
@ApiTags('admin-pricing')
@ApiBearerAuth()
@ApiExtraModels(PolicyScheduledDto)
@Controller('admin')
export class AdminPricingController {
  /** BE-25 (FE-14 §1): rejalashtirgan xodim ismi — identity javob bermasa null (ekran ID siz ko‘rsatadi). */
  private readonly names: UserNamesClient;

  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {
    this.names = new UserNamesClient(this.identity);
  }

  @Get('products/:id/pricing')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Narx hisobi: tavsiya, zararsizlik, qat’iy chegara, taqsimot, holat (NRX-2)',
    description:
      '`price` va `affiliateFee` berilsa — shu qiymatlar bilan qayta hisoblanadi (tasdiqlashdan oldin).',
  })
  @ApiOkResponse({ schema: { example: PRICING_VIEW_EXAMPLE } })
  calculate(
    @Param('id', ParseLeadIdPipe) id: string,
    @Query() query: PricingQueryDto,
  ) {
    return sendRpc(
      this.catalog,
      { cmd: 'catalog.pricing.calculate' },
      { productId: id, query },
    );
  }

  @Post('products/:id/price-decision')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Narxni tasdiqlash (NRX-6): qizil — 400; to‘q sariq — sabab majburiy, superadminga xabar',
  })
  @ApiCreatedResponse({
    description:
      '`decision` — saqlangan qaror; qolgan maydonlar — qarordan KEYINGI narx hisobi (`GET …/pricing` javobi bilan bir xil): `approvedPrice`, `priceStatus`, `approvalCurrent`, `maxSalePrice` — shu qaror bo‘yicha',
    schema: { example: PRICE_DECISION_EXAMPLE },
  })
  async decide(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: PriceDecisionDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc<{ decision: { id: string; status: string } }>(
      this.catalog,
      { cmd: 'catalog.pricing.decide' },
      { productId: id, actorId: admin.sub, dto },
    );
    await this.audit(admin.sub, 'price.decision', 'Product', id, ip, {
      ...dto,
      status: result.decision.status,
      decisionId: result.decision.id,
    });
    return result;
  }

  @Get('products/:id/price-decisions')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Narx qarorlari tarixi: kim, qachon, holat, sabab' })
  @ApiOkResponse({ type: [PriceDecisionViewDto] })
  history(@Param('id', ParseLeadIdPipe) id: string) {
    return sendRpc(
      this.catalog,
      { cmd: 'catalog.pricing.history' },
      { productId: id },
    );
  }

  @Post('products/:id/market-check')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Bozor narxi tekshiruvi (NRX-5): «mos»/«qimmat» va optovik uchun eng yuqori bazaviy narx',
    description:
      'Summa va manba mahsulotda saqlanadi. `preview: true` — faqat natija, saqlanmaydi va auditga yozilmaydi (`checkedAt: null`).',
  })
  @ApiCreatedResponse({ schema: { example: MARKET_CHECK_EXAMPLE } })
  async market(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: MarketCheckDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    const result = await sendRpc(
      this.catalog,
      { cmd: 'catalog.pricing.market-check' },
      { productId: id, dto },
    );
    // BE-25: oldindan ko‘rish hech narsa o‘zgartirmaydi — auditga yozilmaydi
    if (!dto.preview)
      await this.audit(admin.sub, 'price.market-check', 'Product', id, ip, {
        ...dto,
      });
    return result;
  }

  @Put('products/:id/price-policy')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Mahsulot darajasidagi sozlama: faqat yetkazish rejimi va ko‘rinadigan summa (TZ 2.4, NRX-8); null — yuqori darajadan. Pul parametrlari — superadmin',
    description:
      'Izoh (`comment`) majburiy. Audit: `pricing.policy.update`, `entityType=Product` — eski, yangi, izoh.',
  })
  @ApiOkResponse({ schema: { example: PRODUCT_POLICY_EXAMPLE } })
  @ApiBadRequestResponse({ description: COMMENT_400 })
  setProductPolicy(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: ProductPricePolicyDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    return this.setPolicy('PRODUCT', id, dto, admin, ip);
  }

  @Get('pricing/policy')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Global narx sozlamasi (K, M, foizlar, sotuvchi haqi koeffitsienti, yetkazish)',
    description:
      'Qiymatlar — hozir amaldagi (vaqti kelgan rejalashtirilganlar bilan). BE-25 (FE-14 §1): `scheduled[]` — hali ' +
      'kuchga kirmagan rejalashtirilganlar (`PolicyScheduledDto`), eng yaqini birinchi (faqat o‘zgargan maydonlar); bo‘sh ' +
      'ro‘yxat ham bo‘ladi.',
  })
  @ApiOkResponse({ schema: { example: GLOBAL_POLICY_EXAMPLE } })
  async getGlobal() {
    const policy = await sendRpc<{ scheduled?: PolicyScheduledDto[] }>(
      this.catalog,
      { cmd: 'catalog.pricing.policy-get' },
      { scope: 'GLOBAL' },
    );
    return this.withNames(policy);
  }

  @Put('pricing/policy')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Global narx sozlamasini o‘zgartirish (ADM-2), BE-25 (FE-14 §1): `effectiveFrom` bilan — rejalashtirish',
    description:
      'Izoh (`comment`) majburiy. `effectiveFrom` berilmasa — darhol; kelajak — shu paytdan kuchga kiradi (faqat berilgan ' +
      'maydonlar saqlanadi, NRX-8 shu paytdagi Elchi tarifi bilan tekshiriladi); o‘tgan — 400; shu vaqtga bor — 409. ' +
      'Audit: `pricing.policy.update`, `entityType=PricePolicy`, `entityId=GLOBAL` — eski, yangi, izoh (rejalashtirilganda ' +
      '`before`/`after` — faqat o‘zgargan maydonlar va `effectiveFrom`). Javob — global ko‘rinish (`scheduled[]` bilan).',
  })
  @ApiOkResponse({ schema: { example: GLOBAL_POLICY_EXAMPLE } })
  @ApiBadRequestResponse({ description: COMMENT_400 })
  @ApiConflictResponse({
    description: 'Shu vaqtga allaqachon sozlama rejalashtirilgan',
  })
  @ApiForbiddenResponse({ description: SUPERADMIN_403 })
  setGlobal(
    @Body() dto: GlobalPricePolicyDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    return this.setPolicy('GLOBAL', null, dto, admin, ip);
  }

  @Post('pricing/policy/scheduled/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'BE-25 (FE-14 §1): rejalashtirilgan global sozlamani bekor qilish (hali kuchga kirmagan)',
    description:
      'Izoh majburiy (3–500). Audit: `pricing.policy.cancel`, `entityType=PricePolicy`, `entityId=GLOBAL` — ' +
      '`meta.cancelled` (values, effectiveFrom, changedBy, comment, createdAt), `effectiveFrom`, `comment`.',
  })
  @ApiNoContentResponse({ description: 'Bekor qilindi' })
  @ApiNotFoundResponse({
    description:
      'Shu vaqtga rejalashtirilgan sozlama topilmadi yoki allaqachon kuchga kirgan',
  })
  @ApiForbiddenResponse({ description: SUPERADMIN_403 })
  async cancelScheduled(
    @Body() dto: CancelPolicyScheduleDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<void> {
    const cancelled = await sendRpc<PolicyScheduledDto>(
      this.catalog,
      { cmd: PRICING_SETTINGS_RPC.POLICY_CANCEL },
      {
        effectiveFrom: dto.effectiveFrom,
        comment: dto.comment,
        actorId: admin.sub,
      },
    );
    await this.audit(
      admin.sub,
      'pricing.policy.cancel',
      'PricePolicy',
      'GLOBAL',
      ip,
      {
        scope: 'GLOBAL',
        cancelled,
        effectiveFrom: cancelled.effectiveFrom,
        comment: dto.comment,
      },
    );
  }

  @Post('pricing/policy/preview')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'BE-25 (FE-14 §2): narx sozlamasi ta’siri — tahrirdagi qiymatlar bilan namunalar hisobi (saqlanmaydi)',
    description:
      '`params` — global (amaldagi) sozlama ustiga; `samples` — 1–20 ta. Hisob — BE-09 kalkulyatori, joriy Elchi tarifi ' +
      'bilan: `calculation` (tavsiya, chegaralar, yetkazish, `maxSalePrice` — tavsiya narxdan ustama chegarasi bilan), ' +
      '`evaluation` (tavsiya narxdagi taqsimot va natija), `modes` (uch rejim). Sotuvchi haqi berilmasa — tavsiya ' +
      '(reklama × koeffitsient), og‘irlik — tarifning bazaviy og‘irligi, rejim — sozlamadagi. Auditga yozilmaydi.',
  })
  @ApiOkResponse({ schema: { example: POLICY_PREVIEW_EXAMPLE } })
  @ApiBadRequestResponse({
    description:
      'Namuna yoki qiymat noto‘g‘ri; soliq + to‘lov ≥ 50% — hisoblab bo‘lmaydi',
  })
  preview(@Body() dto: PolicyPreviewDto) {
    return sendRpc(
      this.catalog,
      { cmd: PRICING_SETTINGS_RPC.POLICY_PREVIEW },
      { params: dto.params ?? null, samples: dto.samples },
    );
  }

  @Get('pricing/policy/categories/:id')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @ApiOperation({ summary: 'Kategoriya darajasidagi narx sozlamasi' })
  @ApiOkResponse({
    description: 'Daraja hali saqlanmagan bo‘lsa — hamma maydon `null`',
    schema: { example: CATEGORY_POLICY_EXAMPLE },
  })
  getCategory(@Param('id', ParseLeadIdPipe) id: string) {
    return sendRpc(
      this.catalog,
      { cmd: 'catalog.pricing.policy-get' },
      { scope: 'CATEGORY', scopeId: id },
    );
  }

  @Put('pricing/policy/categories/:id')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Kategoriya darajasidagi narx sozlamasi (null — globaldan)',
    description:
      'Izoh (`comment`) majburiy. Audit: `pricing.policy.update`, `entityType=PricePolicy`, `entityId=<kategoriya ID>` — eski, yangi, izoh.',
  })
  @ApiOkResponse({ schema: { example: CATEGORY_POLICY_EXAMPLE } })
  @ApiBadRequestResponse({ description: COMMENT_400 })
  setCategory(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: PricePolicyDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    return this.setPolicy('CATEGORY', id, dto, admin, ip);
  }

  @Get('pricing/elchi-tariffs')
  @Roles(Role.ADMIN, Role.FINANCE, Role.SUPERADMIN)
  @ApiOperation({
    summary: 'Elchi tariflari tarixi (NRX-7)',
    description:
      'O‘qish — ADMIN, FINANCE (FE-19 §7: Elchi sverkasida tarif bilan solishtirish), SUPERADMIN; yangi tarif — faqat SUPERADMIN. ' +
      'BE-25 (FE-14 §3): bekor qilingan kelgusi tarif ro‘yxatda yo‘q.',
  })
  @ApiOkResponse({
    description: 'Yangisi birinchi (`effectiveFrom` kamayish tartibida)',
    schema: { example: [ELCHI_TARIFF_EXAMPLE] },
  })
  tariffs() {
    return sendRpc(this.catalog, { cmd: 'catalog.pricing.tariff-list' }, {});
  }

  @Post('pricing/elchi-tariffs')
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'Yangi Elchi tarifi kuchga kirish vaqti bilan (NRX-7); yaratilgan buyurtmalarga ta’sir qilmaydi',
    description:
      'Izoh (`comment`) majburiy. BE-25 (FE-14 §3) [taklif]: `effectiveFrom` o‘tgan (1 daqiqadan ko‘p) — 400; berilmasa — hozirdan. ' +
      'Kelgusi tarifni tuzatish — `PUT …/{id}`, bekor qilish — `POST …/{id}/cancel`. ' +
      'Audit: `pricing.elchi-tariff.add`, `entityType=ElchiTariff` — `before` (yangi tarif kuchga kirgan paytda amalda bo‘lgan tarif; yo‘q bo‘lsa null), `after` (yangi tarif), izoh.',
  })
  @ApiCreatedResponse({ schema: { example: ELCHI_TARIFF_EXAMPLE } })
  @ApiBadRequestResponse({ description: COMMENT_400 })
  async addTariff(
    @Body() dto: ElchiTariffDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ) {
    // BE-27: izoh faqat auditga — katalogga ketmaydi
    const { comment, ...tariff } = dto;
    // BE-27 (QA): eski tarif — yangisi kuchga kirgan paytda amalda bo‘lgani (katalogdagi `currentTariff` tartibi:
    // effectiveFrom, keyin ID kamayish bo‘yicha birinchisi)
    const from = tariff.effectiveFrom
      ? new Date(tariff.effectiveFrom)
      : new Date();
    const history = await sendRpc<ElchiTariffRow[]>(
      this.catalog,
      { cmd: 'catalog.pricing.tariff-list' },
      {},
    );
    const previous =
      (history ?? []).find(
        (row) => new Date(row.effectiveFrom).getTime() <= from.getTime(),
      ) ?? null;
    const row = await sendRpc<ElchiTariffRow>(
      this.catalog,
      { cmd: 'catalog.pricing.tariff-add' },
      { dto: tariff, actorId: admin.sub },
    );
    await this.audit(
      admin.sub,
      'pricing.elchi-tariff.add',
      'ElchiTariff',
      String(row.id),
      ip,
      {
        before: previous ? tariffSnapshot(previous) : null,
        after: tariffSnapshot(row),
        comment,
      },
    );
    return row;
  }

  @Put('pricing/elchi-tariffs/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'BE-25 (FE-14 §3): hali kuchga kirmagan Elchi tarifini tuzatish (qiymatlar va kuchga kirish vaqti)',
    description:
      'Izoh majburiy (BE-27). Kuchga kirgan tarif — 409 (yangi tarif kiritiladi, NRX-7); `effectiveFrom` o‘tgan — 400; ' +
      'topilmasa yoki bekor qilingan — 404. Audit: `pricing.elchi-tariff.update`, `entityType=ElchiTariff` — `before`, ' +
      '`after`, `fields` (o‘zgargan maydonlar), `effectiveFrom`, izoh.',
  })
  @ApiNoContentResponse({ description: 'Tuzatildi' })
  @ApiBadRequestResponse({
    description: 'Qiymat noto‘g‘ri, izoh yo‘q yoki kuchga kirish vaqti o‘tgan',
  })
  @ApiNotFoundResponse({ description: 'Tarif topilmadi' })
  @ApiConflictResponse({ description: 'Kuchga kirgan tarif o‘zgartirilmaydi' })
  @ApiForbiddenResponse({ description: SUPERADMIN_403 })
  async updateTariff(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: UpdateElchiTariffDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<void> {
    const { comment, ...tariff } = dto;
    const result = await sendRpc<{
      before: ElchiTariffRow;
      after: ElchiTariffRow;
      fields: string[];
    }>(
      this.catalog,
      { cmd: PRICING_SETTINGS_RPC.TARIFF_UPDATE },
      { id, dto: tariff, actorId: admin.sub },
    );
    await this.audit(
      admin.sub,
      'pricing.elchi-tariff.update',
      'ElchiTariff',
      id,
      ip,
      {
        before: tariffSnapshot(result.before),
        after: tariffSnapshot(result.after),
        fields: result.fields,
        effectiveFrom: tariffSnapshot(result.after).effectiveFrom,
        comment,
      },
    );
  }

  @Post('pricing/elchi-tariffs/:id/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(Role.SUPERADMIN)
  @ApiOperation({
    summary:
      'BE-25 (FE-14 §3): kelgusi Elchi tarifini bekor qilish — ro‘yxat va hisobdan chiqadi, audit qoladi',
    description:
      'Izoh ixtiyoriy (berilsa 3–500). Kuchga kirgan — 409; topilmasa — 404. Audit: `pricing.elchi-tariff.cancel`, ' +
      '`entityType=ElchiTariff` — tarif qiymatlari, `effectiveFrom`, izoh.',
  })
  @ApiNoContentResponse({ description: 'Bekor qilindi' })
  @ApiNotFoundResponse({ description: 'Tarif topilmadi' })
  @ApiConflictResponse({ description: 'Kuchga kirgan tarif bekor qilinmaydi' })
  @ApiForbiddenResponse({ description: SUPERADMIN_403 })
  async cancelTariff(
    @Param('id', ParseLeadIdPipe) id: string,
    @Body() dto: CancelElchiTariffDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<void> {
    const row = await sendRpc<ElchiTariffRow>(
      this.catalog,
      { cmd: PRICING_SETTINGS_RPC.TARIFF_CANCEL },
      { id, actorId: admin.sub, comment: dto.comment ?? null },
    );
    const { id: _id, ...values } = tariffSnapshot(row);
    await this.audit(
      admin.sub,
      'pricing.elchi-tariff.cancel',
      'ElchiTariff',
      id,
      ip,
      { ...values, comment: dto.comment ?? null },
    );
  }

  /** BE-25 (FE-14 §1): `scheduled[].changedByName` — identity dan (javob bermasa null). */
  private async withNames<T extends { scheduled?: PolicyScheduledDto[] }>(
    policy: T,
  ): Promise<T> {
    if (!policy?.scheduled?.length) return policy;
    const rows = await this.names.lookup(
      policy.scheduled.map((item) => item.changedBy),
    );
    return {
      ...policy,
      scheduled: policy.scheduled.map((item) => ({
        ...item,
        changedByName: item.changedBy
          ? (rows.get(String(item.changedBy))?.name ?? null)
          : null,
      })),
    };
  }

  private async setPolicy(
    scope: 'GLOBAL' | 'CATEGORY' | 'PRODUCT',
    scopeId: string | null,
    dto: PricePolicyDto | GlobalPricePolicyDto,
    admin: JwtUser,
    ip: string,
  ) {
    // BE-27: izoh faqat auditga — katalogga ketmaydi; BE-25 (FE-14 §1): rejalashtirilganda izoh qatorda ham saqlanadi
    // (`GET …/policy` → `scheduled[].comment`)
    const { comment, ...policy } = dto;
    const scheduled = 'effectiveFrom' in policy && !!policy.effectiveFrom;
    const result = await sendRpc<PolicySetResult>(
      this.catalog,
      { cmd: 'catalog.pricing.policy-set' },
      {
        scope,
        scopeId,
        dto: policy,
        actorId: admin.sub,
        ...(scheduled ? { comment } : {}),
      },
    );
    await this.audit(
      admin.sub,
      'pricing.policy.update',
      // mahsulot darajasidagi o‘zgarish «shu mahsulot auditi» da ko‘rinsin (FE-12, entityType=Product)
      scope === 'PRODUCT' ? 'Product' : 'PricePolicy',
      scopeId ?? 'GLOBAL',
      ip,
      {
        scope,
        before: result.before,
        after: result.after,
        ...(result.effectiveFrom
          ? { effectiveFrom: result.effectiveFrom }
          : {}),
        comment,
      },
    );
    return result.view ? this.withNames(result.view) : result.after;
  }

  /** BE-27 (QA 2026-12-16): kutib yoziladi, bir marta qayta urinish va xato logi bilan (`writeAudit`). */
  private audit(
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    ip: string | undefined,
    meta: Record<string, unknown>,
  ): Promise<boolean> {
    return writeAudit(this.identity, {
      actorId,
      action,
      entityType,
      entityId,
      meta,
      ip,
    });
  }
}
