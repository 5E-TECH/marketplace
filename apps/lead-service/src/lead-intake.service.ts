import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  In,
  IsNull,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';
import {
  AffiliatePostbackEvent,
  CheckoutDeliveryDestination,
  CreateLeadDto,
  LandingPageState,
  LeadCreatedDto,
  LeadErrorCode,
  LeadSource,
  LeadStatus,
  LeadVariant,
  MarketingConsentSource,
  PartnerLeadDto,
} from '@app/common';
import { countRejections } from './blacklist';
import { CatalogOfferClient } from './catalog-offer.client';
import { Click, Lead, LeadHistory, Stream } from './entities';
import { landingState } from './landing.service';
import { FraudService } from './fraud.service';
import { FraudRules } from './fraud-settings';
import { FraudSettingsService, fraudRulesAt } from './fraud-settings.service';
import { PostbackService } from './postback.service';
import { CapiService } from './capi.service';
import { LeadRules } from './lead-rule-settings';
import {
  leadRuleTimeline,
  LeadRuleSettingsService,
} from './lead-rule-settings.service';
import {
  LeadAddressService,
  ResolvedLeadAddress,
} from './lead-address.service';
import {
  afterOrderNote,
  afterRejectionNote,
  contactDeadline,
  duplicateDecision,
  DuplicateDecision,
  duplicateWindowStart,
  FinishedOrderLink,
  isHoneypotFilled,
  leadDeviceId,
  phoneOperatorAllowed,
  rateReviewNote,
  rejectedRepeatNote,
  RejectionLink,
  repeatLeadNote,
} from './lead-rules';
import { REJECT_LABELS } from './lead-admin-view';
// BE-141 (9-qoida): boshqa sotuvchining lidi bilan bog‘lash
import { linkOtherSellers, lockLeadKey } from './lead-links';
import { countRecentLeads } from './lead-rate';
import { recordOrderReasked } from './order-reasked';
import { CaptchaGateService } from './captcha/captcha-gate.service';
import { DeliveryTestService, PageDeliveryMode } from './delivery-test.service';
import {
  formMarketingConsentVersion,
  grantMarketingConsent,
} from './marketing-consent';
import { salePriceInMode } from './page-delivery-mode';

/** Lid yozish uchun umumiy kirish: sotuvchi sahifasi formasi (BE-12) yoki sotuvchi API si (BE-43). */
interface LeadForm {
  name: string;
  phone: string;
  addressLine: string | null;
  whereDeliver: CheckoutDeliveryDestination | null;
  variant?: LeadVariant | null;
  clickId?: string;
  sub1?: string;
  sub2?: string;
  sub3?: string;
  sub4?: string;
  sub5?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  fbclid?: string;
  consentVersion: string | null;
  /** BE-53: mijoz qurilmasi (sahifa formasi); API lidida yo‘q — qurilma qoidasi qo‘llanmaydi. */
  deviceId?: string | null;
}

/** Advisory lock kalit makonlari (ikki argumentli shakl: IP va raqam kalitlari to‘qnashmaydi); raqam — `lead-links.ts`. */
/** BE-34: sayt buyurtmasi ham shu IP qulfi bilan (bir IP dan sahifa va sayt arizalari birga sanaladi). */
export const LOCK_SPACE_IP = 2101;
/** BE-53: bir qurilmadan parallel arizalar ham hisobga tushadi (sahifa va sayt — bitta qulf). */
export const LOCK_SPACE_DEVICE = 2105;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Yashirin maydon to‘ldirilganda qaytadi: lid yozilmagan, sahifa piksel yubormaydi. */
export const HONEYPOT_LEAD_ID = '0';

/**
 * POST /leads (BE-12): sotuvchi sahifasi formasidan ariza. Javob bazaga yozilgandan keyin (LID-3).
 * Tartib: yashirin maydon → telefon → sahifa holati → manzil (BE-38) → shubhali bo‘lsa captcha (BE-86) →
 * tranzaksiyada dublikat, IP va qurilma (BE-53), qora ro‘yxat.
 */
@Injectable()
export class LeadIntakeService {
  constructor(
    private readonly db: DataSource,
    @InjectRepository(Stream) private readonly streams: Repository<Stream>,
    private readonly catalog: CatalogOfferClient,
    private readonly address: LeadAddressService,
    private readonly config: ConfigService,
    @Optional() private readonly postback?: PostbackService,
    @Optional() private readonly capi?: CapiService,
    @Optional() private readonly fraud?: FraudService,
    // BE-48: aloqa oynasi (2-qoida) superadmin sozlamasidan — ariza paytida kuchga kirgani
    @Optional() private readonly rules?: LeadRuleSettingsService,
    // BE-65: bir IP chegarasi va qora ro‘yxat rad soni — firibgarlik sozlamasidan
    @Optional() private readonly fraudSettings?: FraudSettingsService,
    // BE-102: yetkazish rejimi sinovi — sahifa rejimi lidga muhrlanadi, narx shu rejimda
    @Optional() private readonly deliveryTests?: DeliveryTestService,
    // BE-86: shubhali arizada captcha (provayder sozlanmagan bo‘lsa — hech narsa qilmaydi)
    @Optional() private readonly captcha?: CaptchaGateService,
  ) {}

  /** BE-102: sahifaning hozirgi sinov rejimi (sinovsiz — null). */
  private async pageMode(
    stream: Stream,
    now: Date,
  ): Promise<PageDeliveryMode | null> {
    if (!this.deliveryTests) return null;
    return this.deliveryTests.modeForStream(stream, now);
  }

  /** BE-65: shu paytda kuchga kirgan firibgarlik qoidalari (bir IP, bir qurilma, qora ro‘yxat). Sayt buyurtmasi ham ishlatadi. */
  fraudRules(now: Date): Promise<FraudRules> {
    return fraudRulesAt(this.fraudSettings, now);
  }

  /**
   * Shu paytda kuchga kirgan lid qoidalari (BE-48): aloqa oynasi (2-qoida) va 9-qoidaning yakunlangan buyurtma tarmog‘i
   * (BE-50). Tranzaksiyadan oldin olinadi (qulf ostida pool ulanishi band bo‘lmasin). Sayt buyurtmasi ham ishlatadi.
   */
  async leadRules(now: Date): Promise<LeadRules> {
    return (await leadRuleTimeline(this.rules)).at(now);
  }

  async create(input: {
    lead: CreateLeadDto;
    ip: string | null;
    userAgent: string | null;
  }): Promise<LeadCreatedDto> {
    const dto = input.lead;
    if (isHoneypotFilled(dto.website))
      return { leadId: HONEYPOT_LEAD_ID, duplicate: false };

    if (!phoneOperatorAllowed(dto.phone, this.operatorCodes()))
      throw new BadRequestException({
        message: ['phone O‘zbekiston operator kodi bilan bo‘lishi kerak'],
      });

    const stream = await this.streams.findOne({
      where: { code: dto.code, isDeleted: false },
    });
    if (!stream) throw new NotFoundException('Bunday sotuvchi sahifasi yo‘q');
    const offer = await this.catalog.get(stream.productId);
    if (!offer || landingState(stream, offer) !== LandingPageState.OPEN)
      throw new ConflictException({
        message: 'Sahifa hozir ariza qabul qilmaydi',
        errorCode: LeadErrorCode.LANDING_NOT_OPEN,
      });

    // BE-108: ixtiyoriy reklama roziligi — noma’lum versiya lid yozilishidan oldin 400
    const marketingConsentVersion = formMarketingConsentVersion(dto);
    // Geo tekshiruv tranzaksiyadan oldin (RPC paytida qulf ushlanmaydi).
    const address = await this.address.resolve(dto);
    const now = new Date();
    const rules = await this.leadRules(now);
    const pageMode = await this.pageMode(stream, now);
    // BE-86: hamma tekshiruvdan keyin — token bir martalik, boshqa xato uchun sarflanmasin
    const captchaPassed =
      (await this.captcha?.passed({
        lead: dto,
        ip: input.ip,
        now,
        rules: await this.fraudRules(now),
      })) ?? false;
    return this.db.transaction((manager) =>
      this.write(manager, {
        captchaPassed,
        dto: { ...dto, consentVersion: dto.consentVersion },
        source: LeadSource.LANDING,
        ipRule: true,
        apiKeyId: null,
        idempotencyKey: null,
        stream,
        address,
        now,
        contactDays: rules.contactWindowDays,
        finishedOrderNewLead: rules.finishedOrderNewLead,
        // Mijoz sahifada ko‘rgan narx: katalogning joriy chegarasida (BE-11), sinovda — sahifa rejimida (BE-102)
        salePrice: salePriceInMode(
          Number(stream.salePrice),
          offer,
          pageMode?.mode,
        ),
        pageMode,
        marketingConsentVersion,
        ...input,
      }),
    );
  }

  /**
   * POST /partner/leads (BE-43, SOT-6). Kalit egasining sahifasi bo‘lishi kerak (TC5: boshqa sotuvchiniki → 403).
   * Takror Idempotency-Key o‘sha lidni qaytaradi (TC2). Variant bo‘sh (TC1). Manzil to‘rtala maydon birga yoki
   * hech biri — EQ-04 javobigacha ixtiyoriy; IP qoidasi qo‘llanmaydi (so‘rovlar sotuvchi serveridan).
   */
  async createFromApi(input: {
    apiKey: { id: string; affiliateId: string };
    idempotencyKey: string | null;
    lead: PartnerLeadDto;
    ip: string | null;
    userAgent: string | null;
  }): Promise<LeadCreatedDto> {
    const dto = input.lead;
    const idem = input.idempotencyKey?.trim().slice(0, 100) || null;
    const existing = idem
      ? await this.byIdempotency(input.apiKey.id, idem)
      : null;
    if (existing) return existing;

    if (!phoneOperatorAllowed(dto.phone, this.operatorCodes()))
      throw new BadRequestException({
        message: ['phone O‘zbekiston operator kodi bilan bo‘lishi kerak'],
      });
    const stream = await this.streams.findOne({
      where: { code: dto.code, isDeleted: false },
    });
    if (!stream) throw new NotFoundException('Bunday sotuvchi sahifasi yo‘q');
    if (stream.affiliateId !== input.apiKey.affiliateId)
      throw new ForbiddenException('Sahifa bu kalit egasiniki emas');
    const offer = await this.catalog.get(stream.productId);
    if (!offer || landingState(stream, offer) !== LandingPageState.OPEN)
      throw new ConflictException({
        message: 'Sahifa hozir ariza qabul qilmaydi',
        errorCode: LeadErrorCode.LANDING_NOT_OPEN,
      });

    const fields = [
      'regionSoato',
      'districtSoato',
      'addressLine',
      'whereDeliver',
    ] as const;
    const missing = fields.filter(
      (f) => dto[f] === undefined || dto[f] === null,
    );
    if (missing.length > 0 && missing.length < fields.length)
      throw new BadRequestException({
        message: missing.map(
          (f) => `${f} manzil to‘liq bo‘lishi kerak (yoki hech biri)`,
        ),
      });
    const address =
      missing.length === 0
        ? await this.address.resolve({
            regionSoato: dto.regionSoato!,
            districtSoato: dto.districtSoato!,
          })
        : null;

    const now = new Date();
    const rules = await this.leadRules(now);
    const pageMode = await this.pageMode(stream, now);
    try {
      return await this.db.transaction((manager) =>
        this.write(manager, {
          dto: {
            name: dto.name,
            phone: dto.phone,
            addressLine: dto.addressLine ?? null,
            whereDeliver: dto.whereDeliver ?? null,
            variant: null,
            sub1: dto.sub1,
            sub2: dto.sub2,
            sub3: dto.sub3,
            sub4: dto.sub4,
            sub5: dto.sub5,
            consentVersion: null,
          },
          source: LeadSource.API,
          ipRule: false,
          apiKeyId: input.apiKey.id,
          idempotencyKey: idem,
          stream,
          address,
          now,
          contactDays: rules.contactWindowDays,
          finishedOrderNewLead: rules.finishedOrderNewLead,
          salePrice: salePriceInMode(
            Number(stream.salePrice),
            offer,
            pageMode?.mode,
          ),
          pageMode,
          ip: input.ip,
          userAgent: input.userAgent,
        }),
      );
    } catch (err) {
      // Parallel takror so‘rov: unikal indeks (api_key_id, idempotency_key) — birinchisining lidini qaytaramiz.
      const again = idem
        ? await this.byIdempotency(input.apiKey.id, idem)
        : null;
      if (again) return again;
      throw err;
    }
  }

  private async byIdempotency(
    apiKeyId: string,
    key: string,
  ): Promise<LeadCreatedDto | null> {
    const lead = await this.db.getRepository(Lead).findOne({
      where: { apiKeyId, idempotencyKey: key },
    });
    return lead
      ? {
          leadId: lead.id,
          // BE-141: «Takror» bilan yopilgani — arizaning o‘zi yangi lid edi; takror so‘rov avvalgi javobni oladi
          duplicate: lead.status === LeadStatus.MERGED && !lead.closedAsRepeat,
        }
      : null;
  }

  private async write(
    manager: EntityManager,
    ctx: {
      dto: LeadForm;
      source: LeadSource;
      /** BE-12 IP qoidasi faqat sotuvchi sahifasi uchun: API lidi sotuvchi serveridan keladi (chegara — kalit bo‘yicha). */
      ipRule: boolean;
      apiKeyId: string | null;
      idempotencyKey: string | null;
      stream: Stream;
      address: ResolvedLeadAddress | null;
      salePrice: number;
      /** BE-102: sahifa sinov rejimi (sinovsiz — null). */
      pageMode?: PageDeliveryMode | null;
      /** BE-86: mijoz captcha’dan o‘tdi — IP va qurilma chegarasi arizani tekshiruvga qo‘ymaydi. */
      captchaPassed?: boolean;
      /** BE-108: mijoz reklama roziligi matni versiyasi (belgilanmagan yoki API lidi — null/yo‘q). */
      marketingConsentVersion?: string | null;
      now: Date;
      /** 2-qoida aloqa oynasi, kun — ariza paytidagi sozlama (BE-48). */
      contactDays: number;
      /** 9-qoida: yakunlangan buyurtmadan keyingi ariza yangi lid (BE-50) — ariza paytidagi sozlama. */
      finishedOrderNewLead: boolean;
      ip: string | null;
      userAgent: string | null;
    },
  ): Promise<LeadCreatedDto> {
    const { dto, stream, address, now } = ctx;
    const leads = manager.getRepository(Lead);
    const history = manager.getRepository(LeadHistory);

    // Qulflar tartibi doim bir xil (IP, qurilma, keyin raqam + mahsulot) — o‘zaro kutish yo‘q.
    // IP: bir IP dan parallel arizalar ham hisobga tushadi (bot himoyasi).
    if (ctx.ipRule && ctx.ip)
      await manager.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        LOCK_SPACE_IP,
        ctx.ip,
      ]);
    // BE-53: qurilma ID si bor ariza (API lidida yo‘q — qoida qo‘llanmaydi, TC2)
    const deviceId = leadDeviceId(dto.deviceId);
    if (deviceId)
      await manager.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        LOCK_SPACE_DEVICE,
        deviceId,
      ]);
    // Raqam + mahsulot: ikki marta bosilgan forma ikkita yangi lid ochmaydi.
    await lockLeadKey(manager, {
      phoneE164: dto.phone,
      productId: stream.productId,
    });

    const click = dto.clickId
      ? await manager
          .getRepository(Click)
          .findOne({ where: { id: dto.clickId, streamId: stream.id } })
      : null;

    const decision = await this.decide(
      manager,
      {
        phoneE164: dto.phone,
        productId: stream.productId,
        affiliateId: stream.affiliateId,
      },
      now,
      ctx.finishedOrderNewLead,
    );

    const fraudRules = await this.fraudRules(now);
    const { ipLeads, deviceLeads, review } = await countRecentLeads(leads, {
      ip: ctx.ipRule ? ctx.ip : null,
      deviceId,
      now,
      rules: fraudRules,
    });
    // BE-86: captcha’dan o‘tgan ariza chegaradan oshsa ham navbatga
    const reviewReason = ctx.captchaPassed ? null : review.reason;
    const heldForReview = reviewReason !== null;
    const reviewNote = rateReviewNote(review, ctx.captchaPassed);

    const submission = leads.create({
      source: ctx.source,
      apiKeyId: ctx.apiKeyId,
      idempotencyKey: ctx.idempotencyKey,
      streamId: stream.id,
      clickId: click?.id ?? null,
      affiliateId: stream.affiliateId,
      productId: stream.productId,
      name: dto.name,
      phoneE164: dto.phone,
      regionSoato: address?.regionSoato ?? null,
      districtSoato: address?.districtSoato ?? null,
      addressLine: dto.addressLine,
      whereDeliver: dto.whereDeliver,
      variant: dto.variant ?? click?.variant ?? null,
      quantity: 1,
      salePrice: String(ctx.salePrice),
      sub1: dto.sub1 ?? click?.sub1 ?? null,
      sub2: dto.sub2 ?? click?.sub2 ?? null,
      sub3: dto.sub3 ?? click?.sub3 ?? null,
      sub4: dto.sub4 ?? click?.sub4 ?? null,
      sub5: dto.sub5 ?? click?.sub5 ?? null,
      utmSource: dto.utmSource ?? click?.utmSource ?? null,
      utmMedium: dto.utmMedium ?? click?.utmMedium ?? null,
      utmCampaign: dto.utmCampaign ?? click?.utmCampaign ?? null,
      utmContent: dto.utmContent ?? click?.utmContent ?? null,
      utmTerm: dto.utmTerm ?? click?.utmTerm ?? null,
      fbclid: dto.fbclid ?? click?.fbclid ?? null,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      deviceId,
      consentVersion: dto.consentVersion,
      consentAt: dto.consentVersion ? now : null,
      reviewReason,
      deliveryTestId: ctx.pageMode?.testId ?? null,
      deliveryTestMode: ctx.pageMode?.mode ?? null,
    });

    let resultLead: Lead;
    let target: Lead;
    if (decision.kind === 'NEW') {
      submission.status = LeadStatus.NEW;
      submission.nextAttemptAt = now;
      submission.expiresAt = contactDeadline(now, ctx.contactDays);
      resultLead = await leads.save(submission);
      await history.save(
        history.create({
          leadId: resultLead.id,
          fromStatus: null,
          toStatus: LeadStatus.NEW,
          note: reviewNote
            ? `Sotuvchi sahifasidan ariza — ${reviewNote}`
            : 'Sotuvchi sahifasidan ariza',
        }),
      );
      target = resultLead;
      // BE-50: avvalgi lid buyurtmasi yakunlangan — ikkala lid tarixida havola
      if (decision.afterOrder)
        await this.linkAfterOrder(manager, resultLead, [decision.afterOrder]);
      // BE-141 (10-qoida): avvalgi lid rad etilgan — darhol yangi lid, ikkala lid tarixida havola
      if (decision.afterRejection)
        await this.linkAfterRejection(
          manager,
          resultLead,
          decision.afterRejection,
        );
      // SOT-5: «lid» hodisasi; tekshiruvga tushgan ariza ko‘rib chiqilmaguncha yuborilmaydi [taklif]
      if (!heldForReview) {
        await this.postback?.enqueue(
          manager,
          resultLead,
          AffiliatePostbackEvent.LEAD,
        );
        // BE-31: Meta CAPI Lead (event_id = lid ID — brauzer pikseli bilan bitta hodisa)
        await this.capi?.enqueueLead(manager, resultLead);
      }
    } else {
      const root = await leads.findOneOrFail({
        where: { id: decision.rootId },
      });
      submission.status = LeadStatus.MERGED;
      submission.mergedIntoId = root.id;
      const merged = await leads.save(submission);
      await history.save([
        history.create({
          leadId: merged.id,
          fromStatus: null,
          toStatus: LeadStatus.MERGED,
          // BE-86: captcha’dan o‘tgan shubhali arizada chegara oshgani shu yerda qoladi (hodisa ochilmaydi)
          note: `Dublikat: ${root.id} lidiga qo‘shildi (9-qoida)${ctx.captchaPassed && reviewNote ? ` — ${reviewNote}` : ''}`,
        }),
        history.create({
          leadId: root.id,
          fromStatus: root.status,
          toStatus: root.status,
          field: 'duplicate',
          newValue: { leadId: merged.id, streamId: stream.id },
          note: 'Shu raqam va mahsulotdan yana ariza (9-qoida)',
        }),
      ]);
      if (decision.kind === 'REOPEN_AND_MERGE') {
        const from = root.status;
        const wasSpam = root.reviewReason !== null;
        root.status = LeadStatus.NEW;
        // Tekshiruvga tushgan ariza qayta ochilgan lidni ham navbatdan ushlab turadi; oddiy ariza esa avval spam deb
        // yopilgan lidni ham navbatga qaytaradi (belgi qolsa lid hech qachon operatorga tushmasdi).
        root.reviewReason = reviewReason;
        root.attempts = 0;
        root.nextAttemptAt = now;
        root.expiresAt = contactDeadline(now, ctx.contactDays);
        root.operatorId = null;
        root.bookedUntil = null;
        await leads.save(root);
        await history.save(
          history.create({
            leadId: root.id,
            fromStatus: from,
            toStatus: LeadStatus.NEW,
            note: wasSpam
              ? 'Qayta ochildi: mijoz yana ariza qoldirdi (10-qoida); avval spam deb yopilgan edi'
              : 'Qayta ochildi: mijoz yana ariza qoldirdi (10-qoida)',
          }),
        );
        // tekshiruvda ushlangan lidga «lid» hodisasi yozilmagan edi; takrori yozilmaydi (lid + hodisa unikal)
        if (!heldForReview && wasSpam) {
          await this.postback?.enqueue(
            manager,
            root,
            AffiliatePostbackEvent.LEAD,
          );
          await this.capi?.enqueueLead(manager, root);
        }
      }
      resultLead = merged;
      target = root;
    }
    // BE-141 (9-qoida): boshqa sotuvchining lidi bilan bog‘lash — bitta operatorga birga beriladi
    if (decision.kind !== 'MERGE')
      await this.linkOthers(manager, target, now, ctx.contactDays);

    // BE-35: firibgarlik markazida hodisa «Spam lid» va «Lidlar tekshiruvga olindi»; ikkala qoida oshsa — ikkala hodisa
    if (heldForReview && review.ip)
      await this.fraud?.onIpReview(
        manager,
        resultLead,
        ipLeads + 1,
        fraudRules.spamIpWindowMinutes,
      );
    if (heldForReview && review.device)
      await this.fraud?.onDeviceReview(
        manager,
        resultLead,
        deviceLeads! + 1,
        fraudRules.spamDeviceWindowMinutes,
      );
    await this.markBlacklisted(manager, dto.phone, target);
    // BE-96: shu raqamda yetkazilmagan buyurtma bor — nazoratchiga «Mijoz qayta so‘ragan»
    await recordOrderReasked(manager, dto.phone, resultLead, now);
    // BE-108: reklama roziligi lid bilan bir tranzaksiyada; tekshiruvga tushgan (bot gumoni) arizadan yozilmaydi [taklif]
    if (ctx.marketingConsentVersion && !heldForReview)
      await grantMarketingConsent(manager, {
        phone: dto.phone,
        source: MarketingConsentSource.LANDING,
        textVersion: ctx.marketingConsentVersion,
        leadId: resultLead.id,
        now,
      });
    return { leadId: resultLead.id, duplicate: decision.kind !== 'NEW' };
  }

  /**
   * BE-50 (9-qoida, EQ-04 [taklif]): yakunlangan buyurtmali avvalgi lid(lar) va yangi lid orasidagi havola — ikkala lid
   * tarixida (operator kartasi «Tarix» izohi; `field`/`new_value` — qidiruv va hisobot uchun). Avvalgi lid holati
   * o‘zgarmaydi. Sayt buyurtmasi ham ishlatadi (savatdagi bir necha tovar — bir necha avvalgi lid).
   */
  async linkAfterOrder(
    manager: EntityManager,
    lead: Lead,
    links: readonly FinishedOrderLink[],
  ): Promise<void> {
    if (!links.length) return;
    const history = manager.getRepository(LeadHistory);
    await history.save(
      links.flatMap((link) => [
        history.create({
          leadId: lead.id,
          fromStatus: lead.status,
          toStatus: lead.status,
          field: 'previous_lead',
          newValue: {
            leadId: link.leadId,
            orderId: link.orderId,
            orderStatus: link.orderStatus,
          },
          note: afterOrderNote(link),
        }),
        history.create({
          leadId: link.leadId,
          fromStatus: LeadStatus.CONFIRMED,
          toStatus: LeadStatus.CONFIRMED,
          field: 'repeat_lead',
          newValue: { leadId: lead.id, streamId: lead.streamId },
          note: repeatLeadNote(link, lead.id),
        }),
      ]),
    );
  }

  /** BE-141 (10-qoida): rad etilgan lid va undan keyin darhol ochilgan yangi lid orasidagi havola — ikkala lid tarixida. */
  async linkAfterRejection(
    manager: EntityManager,
    lead: Lead,
    link: RejectionLink,
  ): Promise<void> {
    const history = manager.getRepository(LeadHistory);
    await history.save([
      history.create({
        leadId: lead.id,
        fromStatus: lead.status,
        toStatus: lead.status,
        field: 'previous_lead',
        newValue: { leadId: link.leadId, rejectReason: link.rejectReason },
        note: afterRejectionNote(
          link.leadId,
          link.rejectReason && REJECT_LABELS[link.rejectReason],
        ),
      }),
      history.create({
        leadId: link.leadId,
        fromStatus: LeadStatus.REJECTED,
        toStatus: LeadStatus.REJECTED,
        field: 'repeat_lead',
        newValue: { leadId: lead.id, streamId: lead.streamId },
        note: rejectedRepeatNote(lead.id),
      }),
    ]);
  }

  /**
   * BE-141: navbatga tushgan lidni boshqa sotuvchilarning lidlari bilan bog‘lash (`linkOtherSellers`); ularniki yakunlangan
   * buyurtma bo‘lsa — BE-50 havolasi. Sayt buyurtmasi ham ishlatadi.
   */
  async linkOthers(
    manager: EntityManager,
    lead: Lead,
    now: Date,
    contactDays: number,
  ): Promise<void> {
    const finished = await linkOtherSellers(manager, lead, {
      now,
      contactDays,
    });
    if (finished) await this.linkAfterOrder(manager, lead, [finished]);
  }

  /** Qora ro‘yxat (7-bo‘lim: 2 marta rad). Ishga tushishdagi chora EQ-04 javobida; hozircha belgi lid tarixida. */
  /** Raqamning rad etilgan asosiy lidlari soni (qora ro‘yxat, 7-bo‘lim). BE-34: SMS tanlovi shu bilan o‘chadi. */
  rejectionsOf(manager: EntityManager, phone: string): Promise<number> {
    // BE-64: admin qo‘lda chiqargan paytdagi rad etishlar sanalmaydi (`blacklist.ts`)
    return countRejections(manager, phone);
  }

  /** BE-34: sayt buyurtmasi ham ishlatadi. */
  async markBlacklisted(
    manager: EntityManager,
    phone: string,
    target: Lead,
  ): Promise<void> {
    const rejections = await this.rejectionsOf(manager, phone);
    const { blacklistRejections } = await this.fraudRules(new Date());
    if (rejections < blacklistRejections) return;
    const history = manager.getRepository(LeadHistory);
    await history.save(
      history.create({
        leadId: target.id,
        fromStatus: target.status,
        toStatus: target.status,
        field: 'blacklist',
        newValue: { rejections },
        note: `Qora ro‘yxat: bu raqam ${rejections} marta rad etgan (7-bo‘lim). Ishga tushishdagi chora — EQ-04`,
      }),
    );
    await this.fraud?.onBlacklisted(manager, target, rejections);
  }

  /**
   * 9 va 10-qoidalar qarori: shu raqam, mahsulot va shu sotuvchining avvalgi lidi bo‘yicha (BE-141). Sayt buyurtmasi ham
   * ishlatadi (`affiliateId` — null: sayt — o‘zi alohida «sotuvchi»).
   */
  async decide(
    manager: EntityManager,
    key: Pick<Lead, 'phoneE164' | 'productId' | 'affiliateId'>,
    now: Date,
    finishedOrderNewLead: boolean,
  ): Promise<DuplicateDecision> {
    const previous = await this.previousLead(manager, key, now);
    return duplicateDecision(previous, {
      finishedOrderNewLead,
      rejectedToday:
        previous?.status === LeadStatus.REJECTED
          ? await this.rejectedToday(manager, key, now)
          : 0,
    });
  }

  /**
   * Shu sotuvchining shu raqam va mahsulotdagi asosiy lidi. 9-qoida oynasi oxirgi arizadan o‘lchanadi (dublikat qatorlar
   * ham hisob): 30 kun ichidagi eng so‘nggi ariza → uning asosiy lidi. Faol asosiy lid (yangi, bron, qayta qo‘ng‘iroq)
   * yoshidan qat’i nazar topiladi — bitta raqam, mahsulot va sotuvchiga ikkita faol lid ochilmaydi (LID-4).
   * BE-141: «Takror» bilan yopilgan yoki (eski tartibda) boshqa sotuvchi lidiga qo‘shilgan ariza — o‘z lidi yo‘q.
   */
  private async previousLead(
    manager: EntityManager,
    key: Pick<Lead, 'phoneE164' | 'productId' | 'affiliateId'>,
    now: Date,
  ): Promise<Lead | null> {
    const leads = manager.getRepository(Lead);
    const base = {
      phoneE164: key.phoneE164,
      productId: key.productId,
      affiliateId: key.affiliateId ?? IsNull(),
      isDeleted: false,
    };
    const active = await leads.findOne({
      where: {
        ...base,
        mergedIntoId: IsNull(),
        status: In([LeadStatus.NEW, LeadStatus.BOOKED, LeadStatus.CALLBACK]),
      },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    if (active) return active;
    let root = await leads.findOne({
      where: { ...base, createdAt: MoreThanOrEqual(duplicateWindowStart(now)) },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    // operator «Takror» deb belgilagan lidga avvalroq dublikat qo‘shilgan bo‘lishi mumkin — zanjir oxirigacha
    for (let depth = 0; root?.mergedIntoId && depth < 20; depth++)
      root = root.closedAsRepeat
        ? null
        : await leads.findOne({ where: { id: root.mergedIntoId } });
    return root &&
      root.status !== LeadStatus.MERGED &&
      root.affiliateId === key.affiliateId
      ? root
      : null;
  }

  /** Oxirgi 24 soatda ochilib rad etilgan lidlar soni (10-qoida spam to‘sig‘i, `rejectedDailyMax`). */
  private rejectedToday(
    manager: EntityManager,
    key: Pick<Lead, 'phoneE164' | 'productId' | 'affiliateId'>,
    now: Date,
  ): Promise<number> {
    return manager.getRepository(Lead).count({
      where: {
        phoneE164: key.phoneE164,
        productId: key.productId,
        affiliateId: key.affiliateId ?? IsNull(),
        status: LeadStatus.REJECTED,
        isDeleted: false,
        createdAt: MoreThanOrEqual(new Date(now.getTime() - DAY_MS)),
      },
    });
  }

  private operatorCodes(): string[] {
    return (this.config.get<string>('LEAD_PHONE_OPERATOR_CODES') ?? '')
      .split(',')
      .map((c) => c.trim())
      .filter((c) => /^\d{2}$/.test(c));
  }
}
