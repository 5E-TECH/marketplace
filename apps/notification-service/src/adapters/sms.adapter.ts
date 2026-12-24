import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationChannel } from '../entities/notification-delivery.entity';
import { createSmsProvider } from '../sms/create-sms-provider';
import { SmsProvider } from '../sms/sms-provider';
import {
  AdapterMessage,
  DeliveryReceipt,
  NotificationAdapter,
} from './notification-adapter';

/** Hamma SMS shu adapterdan o‘tadi; provayder — `SMS_PROVIDER` (BE-71). */
@Injectable()
export class SmsAdapter implements NotificationAdapter, OnModuleInit {
  readonly channel = NotificationChannel.SMS;
  private readonly logger = new Logger(SmsAdapter.name);
  private readonly provider: SmsProvider | null;

  constructor(config: ConfigService) {
    this.provider = createSmsProvider(config);
  }

  onModuleInit(): void {
    this.logger.log(
      this.provider
        ? `SMS provayderi: ${this.provider.describe()}`
        : 'SMS provayderi yo‘q — SMS yuborilmaydi',
    );
  }

  isConfigured(): boolean {
    return this.provider !== null;
  }

  async send(message: AdapterMessage): Promise<DeliveryReceipt | void> {
    if (!this.provider) throw new Error('sms adapter sozlanmagan');
    return this.provider.send(message);
  }
}
