import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  ACCOUNT_PHONE_CHANGED_EVENT,
  AccountPhoneChangedEvent,
  CatalogInventoryProduct,
  INBOUND_DISPUTE_ANSWERED_EVENT,
  INBOUND_DISPUTE_OPENED_EVENT,
  INBOUND_RECEIVED_EVENT,
  InboundDisputeAnsweredEvent,
  InboundDisputeOpenedEvent,
  InboundReceivedEvent,
  InboundShipmentStatus,
  LEAD_OFFER_AFFILIATES_RPC,
  LOT_RETURN_REQUESTED_EVENT,
  LotReturnRequestedEvent,
  RmqClient,
  sendRpc,
  SETTLEMENT_PAID_EVENT,
  SettlementPaidEvent,
  STOCK_COUNT_DISCREPANCY_EVENT,
  StockCountDiscrepancyEvent,
  STOCK_DEPLETED_EVENT,
  StockDepletedEvent,
  WHOLESALER_CHANGE_REQUESTED_EVENT,
  WHOLESALER_CHANGE_REVIEWED_EVENT,
  WholesalerChangeDecision,
  WholesalerChangeKind,
  WholesalerChangeRequestedEvent,
  WholesalerChangeReviewedEvent,
} from '@app/common';
import { NotificationChannel } from './entities/notification-delivery.entity';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';
import { WholesalerContact, wholesalerContact } from './wholesaler-contact';

const money = (n: number) =>
  String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

const LOGIN_PHONE = /^\+998\d{9}$/;
const isChangeKind = (value: unknown): value is WholesalerChangeKind =>
  value === WholesalerChangeKind.BANK ||
  value === WholesalerChangeKind.REQUISITES;
const isDecision = (value: unknown): value is WholesalerChangeDecision =>
  value === WholesalerChangeDecision.APPROVE ||
  value === WholesalerChangeDecision.REJECT;
/** Admin izohi xabar oxirida (bo‘lsa). */
const withNote = (text: string, note: unknown) =>
  typeof note === 'string' && note.trim()
    ? `${text} Izoh: ${note.trim()}`
    : text;

/**
 * BE-25 13-tur (FE-23 §10): admin qarori — optovikka kabinet xabari matni. Bank hisobi almashgani — xavfsizlik
 * xabari (SMS ham shu matn bilan) [taklif]: hisobning faqat oxirgi 4 raqami.
 */
export function wholesalerChangeReviewedText(
  event: Pick<
    WholesalerChangeReviewedEvent,
    'kind' | 'decision' | 'note' | 'bankAccountLast4'
  >,
): { title: string; body: string } {
  const approved = event.decision === WholesalerChangeDecision.APPROVE;
  if (event.kind === WholesalerChangeKind.BANK) {
    const tail = /^\d{4}$/.test(String(event.bankAccountLast4 ?? ''))
      ? `…${event.bankAccountLast4} ga `
      : '';
    return approved
      ? {
          title: 'Bank hisobi almashtirildi',
          body: `Elchi: bank hisobingiz ${tail}almashtirildi. Siz so‘ramagan bo‘lsangiz, qo‘llab-quvvatlashga yozing.`,
        }
      : {
          title: 'Bank hisobi so‘rovi rad etildi',
          body: withNote(
            'Bank hisobini o‘zgartirish so‘rovingiz rad etildi — to‘lovlar avvalgi hisobga o‘tkaziladi.',
            event.note,
          ),
        };
  }
  return approved
    ? {
        title: 'Rekvizitlar yangilandi',
        body: 'Rekvizitlarni o‘zgartirish so‘rovingiz tasdiqlandi — profilda yangi rekvizitlar.',
      }
    : {
        title: 'Rekvizit so‘rovi rad etildi',
        body: withNote(
          'Rekvizitlarni o‘zgartirish so‘rovingiz rad etildi — avvalgi rekvizitlar amal qiladi.',
          event.note,
        ),
      };
}

/**
 * BE-47 (TZ 6.12): kabinet xabarlari — optovikka «Pul o‘tkazildi» (SMS va kabinet), «Postavka qabul qilindi, brak
 * topildi» (kabinet), sotuvchi va adminga «Offer qoldig‘i tugadi» (kabinet), adminga «Partiyani qaytarib olish
 * so‘rovi» (BE-25). BE-25 13-tur: adminga rekvizit/bank o‘zgarishi so‘rovi, optovikka qaror (bank almashganda SMS
 * ham), kirish raqami almashgani (eski raqamga SMS); qabul aktiga e’tiroz — admin, superadmin va omborchiga, javobi —
 * optovikka. Matnlar [taklif]; mijoz raqami va manzili yo‘q. Bir hodisaga har qabul qiluvchiga bitta xabar
 * (`dedupeKey`, TC6).
 */
@Controller()
export class CabinetMessagesController {
  private readonly logger = new Logger(CabinetMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
  ) {}

  /** TC3: optovikka haftalik o‘tkazma to‘landi — SMS (EQ-03 adapteri) va kabinet xabari. */
  @EventPattern(SETTLEMENT_PAID_EVENT)
  async onSettlementPaid(@Payload() event: SettlementPaidEvent): Promise<void> {
    if (!event?.settlementId || !event.wholesalerId) return;
    const wholesaler = await this.wholesaler(event.wholesalerId);
    if (!wholesaler) return;
    if (!wholesaler.phone && !wholesaler.ownerUserId) {
      this.logger.warn(
        `Optovik ${event.wholesalerId}: telefon ham, kabinet ham yo‘q — «Pul o‘tkazildi» yuborilmadi`,
      );
      return;
    }
    // BE-68: finance outboxidan, eventId bo‘yicha bir marta; `dedupeKey` — aktga bitta
    await this.notifications.createForEvent(
      { consumer: EVENT_CONSUMERS.SETTLEMENT_PAID, eventId: event.eventId },
      [
        {
          recipient: {
            userId: wholesaler.ownerUserId,
            phone: wholesaler.phone,
            channels: wholesaler.phone ? [NotificationChannel.SMS] : [],
          },
          type: 'wholesaler_paid',
          title: 'Pul o‘tkazildi',
          body: `Elchi Market: ${event.periodStart} – ${event.periodEnd} davri uchun ${money(event.amount)} so‘m o‘tkazildi (akt ${event.number}).`,
          data: { settlementId: event.settlementId, number: event.number },
          dedupeKey: `settlement:${event.settlementId}:PAID`,
        },
      ],
    );
  }

  /** TC2: postavka qabul qilindi (brak bo‘lsa soni bilan) — optovik kabineti (BE-30 gacha kabinet yo‘q bo‘lsa — yo‘q). */
  @EventPattern(INBOUND_RECEIVED_EVENT)
  async onInboundReceived(
    @Payload() event: InboundReceivedEvent,
  ): Promise<void> {
    if (!event?.shipmentId || !event.wholesalerId) return;
    const wholesaler = await this.wholesaler(event.wholesalerId);
    if (!wholesaler?.ownerUserId) return;
    const defective = Number(event.defectiveQty) || 0;
    // «qabul» — yaroqlisi (kelgan − brak), qabul akti va kabinetdagi akt bilan bir xil (dizayn `hujjat-qabul-akti`)
    const accepted = Math.max(0, (Number(event.receivedQty) || 0) - defective);
    const parts = [`${accepted} dona qabul qilindi`];
    if (defective > 0) parts.push(`brak ${defective} dona`);
    // kam yoki ortiq kelgan bo‘lsa — e’lon qilingan soni ham; jami teng, lekin qatorlarda farq bor (bir mahsulot ortiq,
    // boshqasi kam) — postavka DISCREPANCY, shuning uchun holat bo‘yicha ham
    const lineDiff =
      event.status === InboundShipmentStatus.DISCREPANCY && defective === 0;
    if (event.receivedQty !== event.declaredQty || lineDiff)
      parts.push(`e’lon qilingan ${event.declaredQty} dona`);
    await this.notifications.create({
      recipient: { userId: wholesaler.ownerUserId, channels: [] },
      type: defective > 0 ? 'inbound_defect' : 'inbound_received',
      title:
        defective > 0
          ? 'Postavka qabul qilindi, brak topildi'
          : 'Postavka qabul qilindi',
      body: `Postavka ${event.number}: ${parts.join(', ')}.`,
      data: { shipmentId: event.shipmentId, number: event.number },
      dedupeKey: `inbound:${event.shipmentId}:received`,
    });
  }

  /** TC4: offer qoldig‘i 0 — admin, superadmin va shu offerda sahifasi bor sotuvchilarga (kuniga bir marta [taklif]). */
  @EventPattern(STOCK_DEPLETED_EVENT)
  async onStockDepleted(@Payload() event: StockDepletedEvent): Promise<void> {
    const variantIds = (event?.variantIds ?? []).map(String).filter(Boolean);
    if (!variantIds.length) return;
    const products = await sendRpc<CatalogInventoryProduct[]>(
      this.catalog,
      { cmd: 'inventory.variant-details' },
      { shopId: null, variantIds },
    );
    // «kuniga bir marta» — Toshkent kuni
    const at = new Date(String(event.at ?? ''));
    const day = (
      Number.isNaN(at.getTime()) ? new Date() : at
    ).toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' });
    const staff = (
      await Promise.all(
        ['ADMIN', 'SUPERADMIN'].map((role) =>
          sendRpc<Array<{ id: string }>>(
            this.identity,
            { cmd: 'identity.user.active-by-role' },
            { role },
          ),
        ),
      )
    )
      .flat()
      .map((user) => String(user.id));
    for (const product of products ?? []) {
      const write = (userId: string) =>
        this.notifications.create({
          recipient: { userId, channels: [] },
          type: 'offer_out_of_stock',
          title: 'Offer qoldig‘i tugadi',
          body: `«${product.productName}» omborda qolmadi — yangi buyurtma qoldiq kelguncha yaratilmaydi.`,
          data: { productId: String(product.productId) },
          dedupeKey: `stock:${product.variantId}:${day}:user:${userId}`,
        });
      // avval xodimlar — lid-service javob bermasa ham admin xabarni oladi
      for (const userId of new Set(staff)) await write(userId);
      let affiliates: string[] = [];
      try {
        affiliates = await sendRpc<string[]>(
          this.lead,
          { cmd: LEAD_OFFER_AFFILIATES_RPC },
          { productId: String(product.productId) },
        );
      } catch (error) {
        this.logger.warn(
          `«Qoldiq tugadi» (${product.productId}): sotuvchilar olinmadi — ${(error as Error)?.message}`,
        );
      }
      for (const userId of new Set(affiliates ?? []))
        if (!staff.includes(userId)) await write(userId);
    }
  }

  /**
   * BE-25 (FE-23 §9): optovik partiyani qaytarib olishni so‘radi — admin va superadminga kabinet xabari (muddat bloki
   * xabari kabi; ishlov — OMB-6, M2). Bir so‘rovga har qabul qiluvchiga bitta. Optovik nomi — ko‘rinish ma’lumoti:
   * katalog javob bermasa ID bilan.
   */
  @EventPattern(LOT_RETURN_REQUESTED_EVENT)
  async onLotReturnRequested(
    @Payload() event: LotReturnRequestedEvent,
  ): Promise<void> {
    if (!event?.requestId || !event.wholesalerId) return;
    const staff = await this.activeStaff();
    if (!staff.size) {
      this.logger.warn(
        `Qaytarib olish so‘rovi ${event.number}: faol admin yo‘q`,
      );
      return;
    }
    let name: string | null = null;
    try {
      name = (await this.wholesaler(event.wholesalerId))?.name ?? null;
    } catch (error) {
      this.logger.warn(
        `Qaytarib olish so‘rovi ${event.number}: optovik nomi olinmadi — ${(error as Error)?.message}`,
      );
    }
    for (const userId of staff)
      await this.notifications.create({
        recipient: { userId, channels: [] },
        type: 'lot_return_requested',
        title: 'Partiyani qaytarib olish so‘rovi',
        body: `${name ?? `Optovik #${event.wholesalerId}`}: «${event.productName}» (${event.sku}), partiya ${event.lotNumber} — ${event.quantity} dona qaytarib olishni so‘radi (${event.number}). Ombor → Qaytarib olish so‘rovlari.`,
        data: {
          requestId: event.requestId,
          number: event.number,
          lotId: event.lotId,
          wholesalerId: event.wholesalerId,
        },
        dedupeKey: `lot-return-request:${event.requestId}:user:${userId}`,
      });
  }

  /**
   * BE-97 (OMB-7): inventarizatsiya farqi 0,5% dan oshdi — admin va superadminga kabinet xabari (SMS yo‘q) [taklif].
   * Vazifaga har qabul qiluvchiga bitta; `data` — vazifa sahifasiga havola uchun.
   */
  @EventPattern(STOCK_COUNT_DISCREPANCY_EVENT)
  async onStockCountDiscrepancy(
    @Payload() event: StockCountDiscrepancyEvent,
  ): Promise<void> {
    if (!event?.countId || !event.number) return;
    const staff = await this.activeStaff();
    if (!staff.size) {
      this.logger.warn(`Inventarizatsiya ${event.number}: faol admin yo‘q`);
      return;
    }
    const percent =
      event.diffPercent === null || event.diffPercent === undefined
        ? ''
        : ` (${String(event.diffPercent).replace('.', ',')}%)`;
    for (const userId of staff)
      await this.notifications.create({
        recipient: { userId, channels: [] },
        type: 'stock_count_discrepancy',
        title: 'Inventarizatsiyada farq',
        body: `${event.number}: ${event.linesOverLimit} ta SKU da farq 0,5% dan oshdi, jami farq ${event.diffQuantity} dona${percent}. Ombor → Inventarizatsiya: farqni tekshirib tasdiqlang.`,
        data: { countId: String(event.countId), number: event.number },
        dedupeKey: `stock-count:${event.countId}:discrepancy:user:${userId}`,
      });
  }

  /**
   * BE-25 13-tur (FE-23 §10): optovik rekvizit yoki bank hisobini o‘zgartirishni so‘radi (admin tekshiruviga tushdi) —
   * admin va superadminga kabinet xabari (SMS yo‘q) [taklif]. «Diqqat» ro‘yxatiga yangi tur qo‘shilmaydi (frontend
   * noma’lum turda yiqiladi) — admin so‘rovni shu xabar va optovik kartasidan ko‘radi. Bir so‘rovga har qabul
   * qiluvchiga bitta; `data` — optovik kartasiga havola uchun. Optovik nomi hodisada (katalogga so‘rov yo‘q).
   */
  @EventPattern(WHOLESALER_CHANGE_REQUESTED_EVENT)
  async onWholesalerChangeRequested(
    @Payload() event: WholesalerChangeRequestedEvent,
  ): Promise<void> {
    if (!event?.requestId || !event.wholesalerId || !isChangeKind(event.kind))
      return;
    const staff = await this.activeStaff();
    if (!staff.size) {
      this.logger.warn(
        `Optovik ${event.wholesalerId} o‘zgarish so‘rovi ${event.requestId}: faol admin yo‘q`,
      );
      return;
    }
    const requestId = String(event.requestId);
    const wholesalerId = String(event.wholesalerId);
    const name =
      (typeof event.wholesalerName === 'string' &&
        event.wholesalerName.trim()) ||
      `Optovik #${wholesalerId}`;
    const bank = event.kind === WholesalerChangeKind.BANK;
    for (const userId of staff)
      await this.notifications.create({
        recipient: { userId, channels: [] },
        type: 'wholesaler_change_requested',
        title: bank
          ? 'Bank hisobini o‘zgartirish so‘rovi'
          : 'Rekvizitlarni o‘zgartirish so‘rovi',
        body: bank
          ? `${name} bank hisobini o‘zgartirishni so‘radi. Optovik kartasida ko‘rib chiqing — tasdiqlanguncha to‘lovlar eski hisobga.`
          : `${name} rekvizitlarini o‘zgartirishni so‘radi. Optovik kartasida ko‘rib chiqing — tasdiqlanguncha eski rekvizitlar amal qiladi.`,
        data: { wholesalerId, requestId, kind: event.kind },
        dedupeKey: `wholesaler-change:${requestId}:requested:user:${userId}`,
      });
  }

  /**
   * BE-25 13-tur: admin rekvizit yoki bank so‘rovini tasdiqladi yoki rad etdi — optovikka kabinet xabari (izoh bilan).
   * SMS faqat bank hisobi almashganda [taklif] — xavfsizlik xabari, kabinet egasining KIRISH raqamiga (identity):
   * optovik yozuvidagi aloqa raqami eski yoki boshqa odamniki bo‘lishi mumkin. Egasi yo‘q — xabar yo‘q.
   */
  @EventPattern(WHOLESALER_CHANGE_REVIEWED_EVENT)
  async onWholesalerChangeReviewed(
    @Payload() event: WholesalerChangeReviewedEvent,
  ): Promise<void> {
    if (
      !event?.requestId ||
      !event.wholesalerId ||
      !isChangeKind(event.kind) ||
      !isDecision(event.decision)
    )
      return;
    const owner = event.ownerUserId ? String(event.ownerUserId) : null;
    if (!owner) {
      this.logger.warn(
        `Optovik ${event.wholesalerId} so‘rovi ${event.requestId}: kabinet egasi yo‘q — qaror xabari yuborilmadi`,
      );
      return;
    }
    const requestId = String(event.requestId);
    const smsPhone =
      event.kind === WholesalerChangeKind.BANK &&
      event.decision === WholesalerChangeDecision.APPROVE
        ? await this.loginPhone(owner)
        : null;
    await this.notifications.create({
      recipient: {
        userId: owner,
        phone: smsPhone,
        channels: smsPhone ? [NotificationChannel.SMS] : [],
      },
      type: 'wholesaler_change_reviewed',
      ...wholesalerChangeReviewedText(event),
      data: {
        wholesalerId: String(event.wholesalerId),
        requestId,
        kind: event.kind,
        decision: event.decision,
      },
      dedupeKey: `wholesaler-change:${requestId}:${event.decision}:user:${owner}`,
    });
  }

  /**
   * BE-25 13-tur [taklif, 99-savol]: optovik kirish raqamini almashtirdi — ESKI raqamga SMS (hisob o‘g‘irlangan bo‘lsa
   * egasi darhol bilsin) va kabinet xabari. Yangi raqamning faqat oxirgi 2 raqami.
   */
  @EventPattern(ACCOUNT_PHONE_CHANGED_EVENT)
  async onAccountPhoneChanged(
    @Payload() event: AccountPhoneChangedEvent,
  ): Promise<void> {
    if (!event?.requestId || !event.userId) return;
    const userId = String(event.userId);
    const requestId = String(event.requestId);
    const oldPhone = LOGIN_PHONE.test(String(event.oldPhone ?? ''))
      ? String(event.oldPhone)
      : null;
    const tail = /^\d{2}$/.test(String(event.newPhoneTail ?? ''))
      ? `…${event.newPhoneTail} ga `
      : '';
    await this.notifications.create({
      recipient: {
        userId,
        phone: oldPhone,
        channels: oldPhone ? [NotificationChannel.SMS] : [],
      },
      type: 'account_phone_changed',
      title: 'Kirish raqami almashtirildi',
      body: `Elchi: kirish raqamingiz ${tail}almashtirildi. Siz bo‘lmasangiz, darhol qo‘llab-quvvatlashga yozing.`,
      data: { requestId, kind: 'PHONE' },
      dedupeKey: `phone-change:${requestId}:user:${userId}`,
    });
  }

  /**
   * BE-25 13-tur (FE-23 §6.5): optovik qabul aktiga e’tiroz bildirdi — admin, superadmin va omborchiga kabinet xabari
   * (SMS yo‘q) [taklif: «E’tiroz admin va omborga boradi»; javobni admin beradi, omborchi ko‘radi]. Bir e’tirozga har
   * qabul qiluvchiga bitta (rollar birlashmasi, takrorsiz). E’tiroz matni xabarga kirmaydi (hodisada yo‘q). Optovik
   * nomi — ko‘rinish ma’lumoti: katalog javob bermasa ID bilan.
   */
  @EventPattern(INBOUND_DISPUTE_OPENED_EVENT)
  async onInboundDisputeOpened(
    @Payload() event: InboundDisputeOpenedEvent,
  ): Promise<void> {
    if (!event?.disputeId || !event.wholesalerId || !event.shipmentId) return;
    const disputeId = String(event.disputeId);
    const staff = await this.activeStaff(['ADMIN', 'SUPERADMIN', 'WAREHOUSE']);
    if (!staff.size) {
      this.logger.warn(
        `Qabul aktiga e’tiroz ${event.number}: faol admin va omborchi yo‘q`,
      );
      return;
    }
    let name: string | null = null;
    try {
      name = (await this.wholesaler(event.wholesalerId))?.name ?? null;
    } catch (error) {
      this.logger.warn(
        `Qabul aktiga e’tiroz ${event.number}: optovik nomi olinmadi — ${(error as Error)?.message}`,
      );
    }
    const files = Math.max(0, Math.trunc(Number(event.files) || 0));
    for (const userId of staff)
      await this.notifications.create({
        recipient: { userId, channels: [] },
        type: 'inbound_dispute_opened',
        title: 'Qabul aktiga e’tiroz',
        body: `${name ?? `Optovik #${event.wholesalerId}`}: ${event.shipmentNumber} qabul aktiga e’tiroz bildirdi (${event.number})${files ? `, ${files} ta ilova` : ''}. Ombor → Postavkalar → ${event.shipmentNumber}.`,
        data: {
          disputeId,
          number: event.number,
          shipmentId: String(event.shipmentId),
          wholesalerId: String(event.wholesalerId),
        },
        dedupeKey: `inbound-dispute:${disputeId}:opened:user:${userId}`,
      });
  }

  /**
   * BE-25 13-tur (FE-23 §6.5): e’tirozga javob berildi — optovik kabineti egasiga kabinet xabari (SMS yo‘q). Javob
   * matni va xodim ismi xabarga kirmaydi — kartada (muallif qisqa ism bilan). Egasi yo‘q — xabar yo‘q; katalog
   * ishlamasa — xato (hodisa DLQ ga, `ops:rmq-dlq-replay`).
   */
  @EventPattern(INBOUND_DISPUTE_ANSWERED_EVENT)
  async onInboundDisputeAnswered(
    @Payload() event: InboundDisputeAnsweredEvent,
  ): Promise<void> {
    if (!event?.disputeId || !event.wholesalerId || !event.shipmentId) return;
    const wholesaler = await this.wholesaler(event.wholesalerId);
    const owner = wholesaler?.ownerUserId ?? null;
    if (!owner) {
      this.logger.warn(
        `Qabul aktiga e’tiroz ${event.number}: optovik ${event.wholesalerId} kabinet egasi yo‘q — javob xabari yuborilmadi`,
      );
      return;
    }
    const disputeId = String(event.disputeId);
    await this.notifications.create({
      recipient: { userId: owner, channels: [] },
      type: 'inbound_dispute_answered',
      title: 'E’tirozingizga javob keldi',
      body: `Postavka ${event.shipmentNumber}: qabul aktiga e’tirozingizga (${event.number}) javob berildi — postavka kartasida.`,
      data: {
        disputeId,
        number: event.number,
        shipmentId: String(event.shipmentId),
      },
      dedupeKey: `inbound-dispute:${disputeId}:answered:user:${owner}`,
    });
  }

  /** Faol xodimlar (identity) — sukut bo‘yicha admin va superadmin; takrorsiz. */
  private async activeStaff(
    roles: readonly string[] = ['ADMIN', 'SUPERADMIN'],
  ): Promise<Set<string>> {
    return new Set(
      (
        await Promise.all(
          roles.map((role) =>
            sendRpc<Array<{ id: string }>>(
              this.identity,
              { cmd: 'identity.user.active-by-role' },
              { role },
            ),
          ),
        )
      )
        .flat()
        .map((user) => String(user.id)),
    );
  }

  /**
   * Kabinet egasining kirish raqami (identity). Foydalanuvchi yo‘q (4xx) yoki raqami yaroqsiz — null (SMS yo‘q,
   * kabinet xabari baribir); identity ishlamasa — xato (hodisa DLQ ga, keyin qayta).
   */
  private async loginPhone(userId: string): Promise<string | null> {
    try {
      const user = await sendRpc<{ phone?: string | null }>(
        this.identity,
        { cmd: 'identity.user.admin-get' },
        { userId },
      );
      const phone = String(user?.phone ?? '');
      return LOGIN_PHONE.test(phone) ? phone : null;
    } catch (error) {
      const status = Number((error as { status?: number })?.status ?? 0);
      if (status >= 400 && status < 500) {
        this.logger.warn(`Kabinet egasi topilmadi (${userId})`);
        return null;
      }
      throw error;
    }
  }

  private wholesaler(id: string): Promise<WholesalerContact | null> {
    return wholesalerContact(this.catalog, id, this.logger);
  }
}
