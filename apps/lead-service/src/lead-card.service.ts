import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { firstValueFrom, timeout } from 'rxjs';
import { In, IsNull, Not, Repository } from 'typeorm';
import {
  CatalogOfferQuote,
  CatalogOfferSnapshot,
  CheckoutDeliveryDestination,
  DEFAULT_USER_LANGUAGE,
  DeliveryDisplayMode,
  LEAD_CATALOG_RPC,
  LeadAddressDto,
  LeadAddressResolution,
  LeadCardDto,
  LeadCardItemDto,
  LeadHistoryChangeDto,
  LeadHistoryEntryDto,
  LeadOutcome,
  LeadPriceDto,
  LeadRegionGroupDto,
  LeadStatus,
  OperatorLeadListItemDto,
  parcelSnapshotItems,
  RmqClient,
  sendRpc,
  UserNameRow,
} from '@app/common';
import { countRejections } from './blacklist';
import { CatalogOfferClient } from './catalog-offer.client';
import {
  Lead,
  LeadAttempt,
  LeadHistory,
  LeadItem,
  OfferContent,
  Stream,
} from './entities';
import { FraudSettingsService, fraudRulesAt } from './fraud-settings.service';
import { IN_REVIEW } from './lead-admin-view'; // BE-141
import { visibleTo } from './lead-distribution';
import { reminderHorizon } from './lead-schedule';
import { pickCallScript } from './offer-script';
import {
  leadRuleTimeline,
  LeadRuleSettingsService,
} from './lead-rule-settings.service';
import { CallService } from './telephony/call.service';
import { UserNamesClient } from './user-names.client';

const ADDRESS_FIELDS = [
  'region_soato',
  'district_soato',
  'address_line',
  'where_deliver',
];
const ADDRESS_CONFIRMED = 'address_confirmed_at';
const CHANGE_FIELD: Record<string, LeadHistoryChangeDto['field']> = {
  region_soato: 'region',
  district_soato: 'district',
  address_line: 'addressLine',
  where_deliver: 'whereDeliver',
};
/** Viloyat/tuman nomlarini kutish: javob bo‘lmasa manzil va tarixda SOATO kodi qoladi [taklif]. */
const GEO_TIMEOUT_MS = 1_500;
/**
 * Karta va «Mening bronlarim» ni ko‘rsatishda katalogni kutish [taklif: 3 s]. Katalog jim — nomsiz va `price: null`.
 * Katalog 1–2 s ga sekinlashsa nom va narx yo‘qolmaydi; identity va integratsiya ham jim bo‘lsa (3 s + ismlar 1,5 s)
 * karta ~5 s da ochiladi. PATCH manzil kartani ikki marta yig‘adi: faqat katalog jim bo‘lsa ~6 s, gateway 10 s kutadi.
 * Summa hisobi (`/quote`), tasdiqlash va tovar qo‘shishda ISHLATILMAYDI — ular `RPC_TIMEOUT_MS` kutadi.
 */
const CARD_CATALOG_TIMEOUT_MS = 3_000;
const PREVIOUS_LIMIT = 10;
/** BE-141: bitta mijoz va tovarga bog‘langan arizalar kam bo‘ladi — chegara faqat himoya uchun. */
const LINKED_LIMIT = 20;

/** Ko‘rinadigan raqam — oxirgi 4 ta raqam: «****4567» (ega qarori 2026-11-23, DZ-11). */
export const maskPhone = (p: string) => `****${p.slice(-4)}`;

/**
 * Lid kartasi (OPR-2, BE-13; mijoz tarixi BE-42): mahsulot, narx obyekti, suhbat skripti, manzil «formadan»,
 * urinishlar, tarix va shu raqamdagi oldingi lidlar. Variant chiqmaydi (LID-8).
 * Ismlar identity dan (BE-25); identity javob bermasa `#ID`. BE-90 (OPR-10): skript lid operatorining profil tilida
 * (identity o‘sha so‘rovda beradi; javob bermasa — o‘zbekcha), rus skripti bo‘sh bo‘lsa — o‘zbekcha.
 */
@Injectable()
export class LeadCardService {
  private readonly logger = new Logger(LeadCardService.name);

  constructor(
    @InjectRepository(Lead) private readonly leads: Repository<Lead>,
    @InjectRepository(LeadAttempt)
    private readonly attempts: Repository<LeadAttempt>,
    @InjectRepository(LeadHistory)
    private readonly history: Repository<LeadHistory>,
    @InjectRepository(OfferContent)
    private readonly contents: Repository<OfferContent>,
    private readonly catalog: CatalogOfferClient,
    @Inject(RmqClient.CATALOG) private readonly catalogClient: ClientProxy,
    @Inject(RmqClient.INTEGRATION) private readonly integration: ClientProxy,
    @Optional() private readonly names?: UserNamesClient,
    @Optional() private readonly calls?: CallService,
    // BE-48: 8-qoida eslatma vaqti superadmin sozlamasidan
    @Optional() private readonly rules?: LeadRuleSettingsService,
    // BE-65: qora ro‘yxat belgisi — `blacklist_rejections` sozlamasidan
    @Optional() private readonly fraudSettings?: FraudSettingsService,
  ) {}

  /** Operator faqat o‘zidagi (bron yoki rejalashtirilgan) lidni ko‘radi; aks holda 404. */
  async forOperator(operatorId: string, leadId: string): Promise<LeadCardDto> {
    const lead = await this.leads.findOne({
      where: { id: leadId, isDeleted: false },
    });
    if (
      !lead ||
      lead.operatorId !== operatorId ||
      ![LeadStatus.BOOKED, LeadStatus.CALLBACK].includes(lead.status)
    )
      throw new NotFoundException('Lid topilmadi yoki bu operatorda emas');
    return this.build(lead, operatorId);
  }

  /** «Mening bronlarim va rejalashtirilgan qo‘ng‘iroqlar» (OPR-1). */
  async listMine(operatorId: string): Promise<OperatorLeadListItemDto[]> {
    const rows = await this.leads.find({
      where: {
        operatorId,
        status: In([LeadStatus.BOOKED, LeadStatus.CALLBACK]),
        isDeleted: false,
      },
      order: { status: 'ASC', nextAttemptAt: 'ASC', id: 'ASC' },
    });
    const offers = rows.length
      ? await this.catalog
          .list(
            { productIds: [...new Set(rows.map((r) => r.productId))] },
            CARD_CATALOG_TIMEOUT_MS,
          )
          .catch(() => [] as CatalogOfferSnapshot[])
      : [];
    const names = new Map(offers.map((o) => [o.productId, o.name]));
    // BE-25 (FE-08): har lidning oxirgi urinishi — «O‘ylab ko‘radi «…»» sababi ro‘yxatda
    const lastAttempts = rows.length
      ? ((await this.attempts.query(
          `SELECT DISTINCT ON (lead_id) lead_id::text AS "leadId", outcome, comment, created_at AS "at"
             FROM lead.lead_attempt WHERE lead_id = ANY($1::bigint[])
            ORDER BY lead_id, created_at DESC, id DESC`,
          [rows.map((r) => r.id)],
        )) as Array<{
          leadId: string;
          outcome: LeadOutcome;
          comment: string | null;
          at: Date;
        }>)
      : [];
    const last = new Map(lastAttempts.map((a) => [a.leadId, a]));
    const now = new Date();
    const horizon = reminderHorizon(
      now,
      (await leadRuleTimeline(this.rules)).at(now),
    );
    return rows.map((r) => {
      const callbackAt =
        r.status === LeadStatus.CALLBACK || r.bookedFromCallback
          ? r.nextAttemptAt
          : null;
      return {
        id: r.id,
        status: r.status,
        customerName: r.name,
        productName: names.get(r.productId) ?? '',
        bookedUntil: r.bookedUntil?.toISOString() ?? null,
        callbackAt: callbackAt?.toISOString() ?? null,
        reminderDue: !!callbackAt && callbackAt.getTime() <= horizon.getTime(),
        lastOutcome: last.get(r.id)?.outcome ?? null,
        lastComment: last.get(r.id)?.comment ?? null,
        lastAttemptAt: last.has(r.id)
          ? new Date(last.get(r.id)!.at).toISOString()
          : null,
      };
    });
  }

  /** `operatorId` — karta operatorga (o‘z sotuvchisi operatoriga begona ariza ko‘rsatilmaydi — BE-141); admin uchun berilmaydi. */
  async build(lead: Lead, operatorId?: string): Promise<LeadCardDto> {
    const offerRequest = this.catalog
      .get(lead.productId, CARD_CATALOG_TIMEOUT_MS)
      .catch(() => null);
    const [
      offer,
      content,
      attempts,
      { history, geo },
      previous,
      address,
      rejections,
      { items, price },
      { streamCode, linkedLeads },
    ] = await Promise.all([
      offerRequest,
      this.contents.findOne({
        where: { productId: lead.productId, isDeleted: false },
      }),
      this.attempts.find({
        where: { leadId: lead.id },
        order: { createdAt: 'ASC', id: 'ASC' },
      }),
      this.historyWithGeo(lead.id),
      this.previousLeads(lead),
      this.address(lead),
      // BE-64: qo‘lda chiqarilgan rad etishlar sanalmaydi — lid qabuli bilan bitta hisob
      countRejections(this.leads.manager, lead.phoneE164),
      this.itemsWithPrice(lead, offerRequest),
      this.linked(lead, offerRequest, operatorId),
    ]);
    // BE-90 (OPR-10): lid operatorining profil tili shu so‘rovda (ismlar bilan) — skript shu tilda
    const people = this.names
      ? await this.names.lookup([
          ...attempts.map((a) => a.operatorId),
          ...history.map((h) => h.actorId),
          lead.operatorId,
        ])
      : new Map<string, UserNameRow>();
    const nameOf = (id: string) => people.get(String(id))?.name || `#${id}`;
    const actorName = (id: string | null) => (id ? nameOf(id) : 'Tizim');
    const operatorLanguage =
      (lead.operatorId && people.get(String(lead.operatorId))?.language) ||
      DEFAULT_USER_LANGUAGE;
    const script = pickCallScript(content, operatorLanguage);
    const callOf = await this.calls?.forAttempts(attempts.map((a) => a.callId));
    return {
      id: lead.id,
      status: lead.status,
      source: lead.source,
      customerName: lead.name,
      phoneMasked: maskPhone(lead.phoneE164),
      phone: null, // BE-139: to‘liq raqamni faqat `PhoneRevealService` qo‘yadi (audit bilan)
      product: {
        id: lead.productId,
        name: offer?.name ?? '',
        salePrice: Number(lead.salePrice),
      },
      quantity: lead.quantity,
      items: items.length > 1 ? items : [],
      confirmMode: lead.confirmMode ?? 'CALL',
      address,
      price,
      rejectReason: lead.rejectReason,
      callScript: script.text,
      callScriptLanguage: script.language,
      operatorLanguage,
      stockShortage: !!lead.stockShortageAt,
      blacklistRejections:
        rejections >=
        (await fraudRulesAt(this.fraudSettings, new Date())).blacklistRejections
          ? rejections
          : null,
      attemptsCount: lead.attempts,
      bookedUntil: lead.bookedUntil?.toISOString() ?? null,
      nextAttemptAt: lead.nextAttemptAt?.toISOString() ?? null,
      orderId: lead.orderId,
      attempts: attempts.map((a) => ({
        at: a.createdAt,
        operatorName: actorName(a.operatorId),
        outcome: a.outcome,
        comment: a.comment,
        call: a.callId ? (callOf?.get(a.callId) ?? null) : null,
      })),
      history: this.historyView(history, geo, actorName),
      previousLeads: previous,
      streamCode,
      linkedLeads,
      createdAt: lead.createdAt,
    };
  }

  /**
   * Tovar qatorlari va kartada ko‘rinadigan narx. Narx mahsulot nomi bilan parallel so‘raladi: katalog jim bo‘lsa
   * kutishlar qo‘shilmaydi. Katalog javob bermasa — `null` (faqat ko‘rinish: buyurtma summasini checkout o‘zi hisoblaydi).
   */
  private async itemsWithPrice(
    lead: Lead,
    offer: Promise<CatalogOfferSnapshot | null>,
  ): Promise<{ items: LeadCardItemDto[]; price: LeadPriceDto | null }> {
    const lines = await this.leads.manager.getRepository(LeadItem).find({
      where: { leadId: lead.id },
      order: { position: 'ASC', id: 'ASC' },
    });
    // birinchi qator soni — lidning o‘z soni (operator o‘zgartirishi mumkin)
    const items = lines.map((line, index) => {
      const quantity = index === 0 ? lead.quantity : line.quantity;
      const unitPrice = Number(line.salePrice);
      return {
        itemId: String(line.id),
        productId: String(line.productId),
        name: line.productName,
        quantity,
        unitPrice,
        lineTotal: unitPrice * quantity,
        upsell: line.isUpsell, // BE-45
      };
    });
    if (!lead.whereDeliver) return { items, price: null };
    const price =
      items.length > 1
        ? await this.parcelPrice(
            items,
            lead.whereDeliver,
            lead,
            CARD_CATALOG_TIMEOUT_MS,
          )
        : await this.price(
            lead,
            offer,
            lead.quantity,
            lead.whereDeliver,
            CARD_CATALOG_TIMEOUT_MS,
          );
    return { items, price };
  }

  /** Tarix va undagi hududlar nomi — `address()` bilan parallel: integratsiya jim bo‘lsa kutishlar qo‘shilmaydi. */
  private async historyWithGeo(
    leadId: string,
  ): Promise<{ history: LeadHistory[]; geo: Map<string, string> }> {
    const history = await this.history.find({
      where: { leadId },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    const geo = history.some(
      (h) => h.field === 'region_soato' || h.field === 'district_soato',
    )
      ? await this.geoNames()
      : new Map<string, string>();
    return { history, geo };
  }

  /**
   * Tarix. BE-25 (FE-09 TC5): bitta manzil saqlash (tuzatilgan maydonlar va tasdiq — bitta tranzaksiya, bir xil vaqt va
   * odam) bitta yozuv, eski va yangi qiymat bilan; o‘zgarishsiz tasdiq — `changes: []`.
   */
  private historyView(
    history: LeadHistory[],
    geo: Map<string, string>,
    actorName: (id: string | null) => string,
  ): LeadHistoryEntryDto[] {
    const isAddress = (h: LeadHistory) =>
      h.field !== null &&
      (h.field in CHANGE_FIELD || h.field === ADDRESS_CONFIRMED);
    const keyOf = (h: LeadHistory) =>
      `${h.actorId ?? ''}|${new Date(h.createdAt).getTime()}`;
    const text = (h: LeadHistory, value: Record<string, unknown> | null) => {
      const raw = value?.value;
      if (typeof raw !== 'string' || !raw) return null;
      return h.field === 'region_soato' || h.field === 'district_soato'
        ? (geo.get(raw) ?? raw)
        : raw;
    };
    const saves = new Map<string, LeadHistoryEntryDto>();
    const view: LeadHistoryEntryDto[] = [];
    for (const h of history) {
      const base = {
        at: h.createdAt,
        fromStatus: h.fromStatus,
        toStatus: h.toStatus,
        actor: actorName(h.actorId),
        note: h.note,
      };
      if (!isAddress(h)) {
        view.push({ ...base, changes: null });
        continue;
      }
      let entry = saves.get(keyOf(h));
      if (!entry) {
        entry = { ...base, changes: [] };
        saves.set(keyOf(h), entry);
        view.push(entry);
      }
      const field = CHANGE_FIELD[h.field!];
      if (!field) continue;
      entry.note = h.note; // «Operator manzilni tuzatdi» — tasdiq izohidan ustun
      entry.changes!.push({
        field,
        from: text(h, h.oldValue),
        to: text(h, h.newValue),
      });
    }
    return view;
  }

  /** Viloyat va tuman nomlari SOATO bo‘yicha; geo keshi javob bermasa — bo‘sh (kod ko‘rsatiladi). */
  async geoNames(): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    try {
      const tree = await firstValueFrom(
        this.integration
          .send<LeadRegionGroupDto[]>(
            { cmd: 'integration.geo.region-tree' },
            {},
          )
          .pipe(timeout(GEO_TIMEOUT_MS)),
      );
      for (const region of Array.isArray(tree) ? tree : []) {
        names.set(region.satoCode, region.name);
        for (const district of region.districts)
          names.set(district.satoCode, district.name);
      }
    } catch (error) {
      this.logger.warn(
        `Lid tarixi: viloyat/tuman nomlari olinmadi — ${(error as Error).message}`,
      );
    }
    return names;
  }

  /**
   * Narx obyekti (FE-09): yetkazish og‘irlikka qarab katalogdan (BE-09); bitta dona — sahifadagi ko‘rinadigan yetkazish.
   * `timeoutMs` ni faqat karta beradi; `/quote` — sukutdagi kutish bilan.
   */
  async price(
    lead: Pick<Lead, 'productId' | 'salePrice'> &
      Partial<Pick<Lead, 'deliveryTestMode'>>,
    offer: CatalogOfferSnapshot | null | Promise<CatalogOfferSnapshot | null>,
    quantity: number,
    whereDeliver: CheckoutDeliveryDestination,
    timeoutMs?: number,
  ): Promise<LeadPriceDto | null> {
    const unitPrice = Number(lead.salePrice);
    let deliveryFee: number | null = null;
    let quote: CatalogOfferQuote | null = null;
    try {
      quote = await sendRpc<CatalogOfferQuote>(
        this.catalogClient,
        { cmd: LEAD_CATALOG_RPC.OFFER_QUOTE },
        {
          productId: lead.productId,
          quantity,
          whereDeliver,
          // BE-102: sinovdagi lid — o‘z rejimida (narx nusxasi bilan bir xil)
          ...(lead.deliveryTestMode
            ? { deliveryMode: lead.deliveryTestMode }
            : {}),
        },
        timeoutMs,
      );
      deliveryFee = quote.deliveryFee;
    } catch {
      const shown = await offer;
      if (shown && quantity === 1 && !lead.deliveryTestMode)
        deliveryFee =
          whereDeliver === CheckoutDeliveryDestination.CENTER
            ? shown.centerDeliveryFee
            : shown.addressDeliveryFee;
    }
    if (deliveryFee === null) return null;
    const subtotal = unitPrice * quantity;
    return {
      unitPrice,
      quantity,
      subtotal,
      whereDeliver,
      deliveryFee,
      totalAmount: subtotal + deliveryFee,
      // BE-25 (FE-09): hisob izohi — katalogdan (yo‘q bo‘lsa null)
      deliveryMode: quote?.deliveryMode ?? null,
      weightGrams: quote?.weightGrams ?? null,
      deliveryOptions: quote?.deliveryOptions ?? null,
      deliveryFormula: quote?.deliveryFormula ?? null,
    };
  }

  /**
   * BE-34: ko‘p tovarli lid — butun posilka (buyurtma bilan bir xil hisob, `catalog.order.snapshot-many`).
   * BE-102: `lead` — sinov rejimi faqat lidning o‘z tovariga (`parcelSnapshotItems`).
   * `timeoutMs` ni faqat karta beradi; `/quote` — sukutdagi kutish bilan.
   */
  async parcelPrice(
    items: Array<{
      productId: string;
      quantity: number;
      unitPrice: number;
      upsell?: boolean;
    }>,
    whereDeliver: CheckoutDeliveryDestination,
    lead: Pick<Lead, 'productId' | 'deliveryTestMode'>,
    timeoutMs?: number,
  ): Promise<LeadPriceDto | null> {
    let deliveryFee: number | null = null;
    let deliveryMode: DeliveryDisplayMode | null = null;
    let weightGrams: number | null = null;
    try {
      const snapshot = await this.catalog.orderSnapshotMany(
        parcelSnapshotItems(items, {
          productId: lead.productId,
          deliveryMode: lead.deliveryTestMode,
        }),
        whereDeliver,
        timeoutMs,
      );
      deliveryFee = snapshot?.delivery?.shown ?? null;
      deliveryMode =
        (snapshot?.delivery?.mode as DeliveryDisplayMode | undefined) ?? null;
      const lines = snapshot?.items ?? [];
      if (lines.length === items.length && lines.every(Boolean))
        weightGrams = lines.reduce(
          (sum, line, index) => sum + line!.weightGrams * items[index].quantity,
          0,
        );
    } catch {
      deliveryFee = null;
    }
    if (deliveryFee === null) return null;
    const subtotal = items.reduce(
      (sum, item) => sum + item.unitPrice * item.quantity,
      0,
    );
    return {
      unitPrice: items[0].unitPrice,
      quantity: items.reduce((sum, item) => sum + item.quantity, 0),
      subtotal,
      whereDeliver,
      deliveryFee,
      totalAmount: subtotal + deliveryFee,
      deliveryMode,
      weightGrams,
      deliveryOptions: null,
      deliveryFormula: null,
    };
  }

  /** BE-102: lid muhrlangan sinov rejimi (sinovsiz — null). */
  async testModeOf(leadId: string): Promise<Lead['deliveryTestMode']> {
    const lead = await this.leads.findOne({
      where: { id: leadId },
      select: { id: true, deliveryTestMode: true },
    });
    return lead?.deliveryTestMode ?? null;
  }

  /** POST /operator/leads/:id/quote: miqdor yoki yetkazish turi o‘zgarganda (FE-09 TC2, TC3). Bo‘sh — hisoblab bo‘lmadi. */
  async priceFor(
    productId: string,
    salePrice: number,
    quantity: number,
    whereDeliver: CheckoutDeliveryDestination,
    deliveryTestMode: Lead['deliveryTestMode'] = null,
  ): Promise<LeadPriceDto | null> {
    const offer = await this.catalog.get(productId).catch(() => null);
    return this.price(
      { productId, salePrice: String(salePrice), deliveryTestMode },
      offer,
      quantity,
      whereDeliver,
    );
  }

  private async address(lead: Lead): Promise<LeadAddressDto | null> {
    if (
      !lead.regionSoato ||
      !lead.districtSoato ||
      !lead.addressLine ||
      !lead.whereDeliver
    )
      return null;
    let names = {
      regionName: lead.regionSoato,
      districtName: lead.districtSoato,
    };
    try {
      const r = await sendRpc<LeadAddressResolution>(
        this.integration,
        { cmd: 'integration.geo.resolve-address' },
        { regionSoato: lead.regionSoato, districtSoato: lead.districtSoato },
        GEO_TIMEOUT_MS, // gateway chegarasi (10 s) dan ancha oldin — zaxira yo‘l ulgursin
      );
      if (r.ok)
        names = { regionName: r.regionName, districtName: r.districtName };
    } catch {
      // Geo kesh ishlamasa ham karta ochiladi: nom o‘rnida SOATO kodi.
    }
    const edits = await this.history.count({
      where: {
        leadId: lead.id,
        field: In(ADDRESS_FIELDS),
        actorId: Not(IsNull()),
      },
    });
    return {
      regionSoato: lead.regionSoato,
      districtSoato: lead.districtSoato,
      addressLine: lead.addressLine,
      whereDeliver: lead.whereDeliver,
      confirmedAt: lead.addressConfirmedAt?.toISOString() ?? null,
      editedByOperator: edits > 0,
      ...names,
    };
  }

  /**
   * BE-141 (FE-108): lid sahifasi kodi va shu tovarga boshqa sahifalardan bog‘langan arizalar. Rad etilgani bu yerda emas —
   * `previousLeads` da sababi bilan (10-qoida); tekshiruvdagisi (LID-5) operatorga ko‘rsatilmaydi: u hali tanlanmaydi.
   */
  private async linked(
    lead: Lead,
    offerRequest: Promise<CatalogOfferSnapshot | null>,
    operatorId?: string,
  ): Promise<Pick<LeadCardDto, 'streamCode' | 'linkedLeads'>> {
    const group = lead.linkGroupId
      ? await this.leads
          .createQueryBuilder('l')
          .where('l.link_group_id = :group AND l.id <> :id', {
            group: lead.linkGroupId,
            id: lead.id,
          })
          .andWhere(
            `l.is_deleted = false AND l.status <> 'REJECTED' AND NOT ${IN_REVIEW}`,
          )
          .orderBy('l.created_at', 'DESC')
          .addOrderBy('l.id', 'DESC')
          .take(LINKED_LIMIT)
          .getMany()
      : [];
    const rows = operatorId
      ? await visibleTo(this.leads.manager, operatorId, group)
      : group;
    const streamIds = [lead, ...rows].flatMap((row) => row.streamId ?? []);
    const streams = streamIds.length
      ? await this.leads.manager.getRepository(Stream).find({
          where: { id: In([...new Set(streamIds)]) },
          select: { id: true, code: true },
        })
      : [];
    const codes = new Map(streams.map((stream) => [stream.id, stream.code]));
    const codeOf = (row: Lead) =>
      row.streamId ? (codes.get(row.streamId) ?? null) : null;
    const productName = rows.length ? ((await offerRequest)?.name ?? '') : '';
    return {
      streamCode: codeOf(lead),
      linkedLeads: rows.reverse().map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        status: row.status,
        streamCode: codeOf(row),
        productName, // guruh — bitta mahsulot
        quantity: row.quantity,
        salePrice: Number(row.salePrice),
      })),
    };
  }

  private async previousLeads(
    lead: Lead,
  ): Promise<LeadCardDto['previousLeads']> {
    const rows = await this.leads.find({
      where: {
        phoneE164: lead.phoneE164,
        id: Not(lead.id),
        mergedIntoId: IsNull(),
        isDeleted: false,
      },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: PREVIOUS_LIMIT,
    });
    if (!rows.length) return [];
    const offers = await this.catalog
      .list(
        { productIds: [...new Set(rows.map((r) => r.productId))] },
        CARD_CATALOG_TIMEOUT_MS,
      )
      .catch(() => [] as CatalogOfferSnapshot[]);
    const names = new Map(offers.map((o) => [o.productId, o.name]));
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      productName: names.get(r.productId) ?? '',
      status: r.status,
      orderId: r.orderId,
      // BE-42 TC4 (OPR-2): buyurtmaning oxirgi holati — `order.status.changed` dan (BE-28)
      orderStatus: r.orderStatus,
      rejectReason: r.rejectReason,
    }));
  }
}
