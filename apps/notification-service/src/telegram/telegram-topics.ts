import { Role, TelegramTopic, TelegramTopicDto } from '@app/common';

interface TopicDefinition {
  title: string;
  roles: readonly Role[];
  /** Kabinet xabari turlari (`notification.type`). */
  types: readonly string[];
}

const SELLER = [Role.AFFILIATE] as const;
const WHOLESALER = [Role.WHOLESALER] as const;

/**
 * BE-84 (TZ 6.12, BE-47): Telegramga boradigan kabinet xabarlari — FAQAT shu ro‘yxat. Yangi `type` avtomatik ketmaydi:
 * bu yerga qo‘shishdan oldin matnida mijoz ismi, raqami va manzili yo‘qligi tekshiriladi. Ataylab yo‘q: xodim xabarlari
 * (operator, moliya, admin), mijoz SMS lari, ommaviy xabar (BE-87) va eski do‘kon buyurtmalari (`order_*`, `return_*` —
 * lid-sotuvga tegishli emas, matnida xaridor izohi bo‘lishi mumkin).
 */
export const TELEGRAM_TOPICS: Readonly<Record<TelegramTopic, TopicDefinition>> =
  {
    [TelegramTopic.NEW_SALE]: {
      title: 'Yangi sotuv',
      roles: SELLER,
      types: ['seller_new_sale'],
    },
    [TelegramTopic.DELIVERED]: {
      title: 'Buyurtma yetkazildi',
      roles: SELLER,
      types: ['seller_delivered'],
    },
    [TelegramTopic.REFUSED]: {
      title: 'Buyurtma rad etildi',
      roles: SELLER,
      types: ['seller_refused'],
    },
    [TelegramTopic.PAYOUT]: {
      title: 'To‘lovlar',
      roles: [Role.AFFILIATE, Role.WHOLESALER],
      types: ['withdrawal_paid', 'withdrawal_failed', 'wholesaler_paid'],
    },
    [TelegramTopic.OFFER]: {
      title: 'Offer tugashi va narxi',
      roles: SELLER,
      types: ['offer_out_of_stock', 'offer_price_changed'],
    },
    [TelegramTopic.MEASURE]: {
      title: 'Ogohlantirish va choralar',
      roles: SELLER,
      types: ['fraud_measure'],
    },
    [TelegramTopic.INBOUND]: {
      title: 'Postavka qabuli',
      roles: WHOLESALER,
      types: ['inbound_received', 'inbound_defect', 'inbound_dispute_answered'],
    },
    [TelegramTopic.STOCK]: {
      title: 'Partiya muddati va sotilmayotgan tovar',
      roles: WHOLESALER,
      types: [
        'lot_blocked_wholesaler',
        'lot_expiry_warning',
        'lot_stale_weekly',
      ],
    },
    [TelegramTopic.LOT_RETURN]: {
      title: 'Tovarni qaytarib olish',
      roles: WHOLESALER,
      types: [
        'lot_return_scheduled',
        'lot_return_rejected',
        'wholesaler_return_ready',
        'wholesaler_return_handed',
        'wholesaler_return_cancelled',
      ],
    },
    [TelegramTopic.PRODUCT]: {
      title: 'Bazaviy narx va mahsulot qarori',
      roles: WHOLESALER,
      types: ['base_price_approved', 'base_price_rejected', 'product_hidden'],
    },
    [TelegramTopic.ACCOUNT]: {
      title: 'Rekvizit va kirish raqami',
      roles: WHOLESALER,
      types: ['wholesaler_change_reviewed', 'account_phone_changed'],
    },
  };

const ENTRIES = Object.entries(TELEGRAM_TOPICS) as Array<
  [TelegramTopic, TopicDefinition]
>;

/** SQL uchun juft massivlar: `types[i]` xabar turi `topics[i]` guruhida. */
export const TELEGRAM_TYPE_MAP = ENTRIES.flatMap(([topic, definition]) =>
  definition.types.map((type) => ({ type, topic })),
);

/** Rolga tegishli guruhlar va ularning holati (kabinet sozlamasi). */
export function topicsFor(
  role: Role,
  muted: readonly string[],
): TelegramTopicDto[] {
  return ENTRIES.filter(([, definition]) =>
    definition.roles.includes(role),
  ).map(([key, definition]) => ({
    key,
    title: definition.title,
    enabled: !muted.includes(key),
  }));
}

export const isTopicOf = (role: Role, topic: unknown): topic is TelegramTopic =>
  ENTRIES.some(
    ([key, definition]) => key === topic && definition.roles.includes(role),
  );
