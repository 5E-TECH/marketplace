import type { DatabaseDefinition } from '@app/common';
import { CreateNotificationTables1722686400000 } from './migrations/1722686400000-create-notification-tables';
import { CreateTemplatesAndBroadcasts1727136000000 } from './migrations/1727136000000-create-templates-and-broadcasts';
import { CustomerSms1797811200000 } from './migrations/1797811200000-customer-sms';
import { OrderSmsIndex1799020800000 } from './migrations/1799020800000-order-sms-index';
import { NotificationProcessedEvent1800000006600 } from './migrations/1800000006600-processed-event';
import { BroadcastSegment1800000008700 } from './migrations/1800000008700-broadcast-segment';
import { Be71SmsMessage1800000071000 } from './migrations/1800000071000-be71-sms-message';
import { Be84TelegramBot1800000084000 } from './migrations/1800000084000-be84-telegram-bot';
import { Notification } from './entities/notification.entity';
import { NotificationDelivery } from './entities/notification-delivery.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { Broadcast } from './entities/broadcast.entity';
import { BroadcastRecipient } from './entities/broadcast-recipient.entity';
import { TelegramConnection } from './entities/telegram-connection.entity';
import { TelegramDelivery } from './entities/telegram-delivery.entity';
import { SmsMessage } from './entities/sms-message.entity';
// BE-136: «Qaytganda xabar bering» obunalari
import { Be136BackInStock1800000136001 } from './migrations/1800000136001-be136-back-in-stock';
import { BackInStockSubscription } from './entities/back-in-stock-subscription.entity';

/**
 * notification-service bazasi (BE-04): sxema, entity va migratsiyalar bitta joyda — modul (`notification.module.ts`) va migratsiya CLI
 * (`migrate.ts`) shu ro‘yxatdan foydalanadi. Yangi migratsiya shu yerga qo‘shiladi.
 */
export const NOTIFICATION_DB: DatabaseDefinition = {
  schema: 'notification',
  entities: [
    Notification,
    NotificationDelivery,
    NotificationTemplate,
    Broadcast,
    BroadcastRecipient,
    // BE-84
    TelegramConnection,
    TelegramDelivery,
    SmsMessage, // BE-71
    BackInStockSubscription, // BE-136
  ],
  migrations: [
    CreateNotificationTables1722686400000,
    CreateTemplatesAndBroadcasts1727136000000,
    CustomerSms1797811200000,
    OrderSmsIndex1799020800000,
    NotificationProcessedEvent1800000006600,
    BroadcastSegment1800000008700,
    Be71SmsMessage1800000071000,
    Be84TelegramBot1800000084000,
    Be136BackInStock1800000136001, // BE-136
  ],
};
