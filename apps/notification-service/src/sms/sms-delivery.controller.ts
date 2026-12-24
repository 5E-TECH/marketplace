import { Controller, Logger } from '@nestjs/common';
import { EventPattern, Payload } from '@nestjs/microservices';
import { SMS_DELIVERY_STATUS_EVENT, SmsDeliveryStatusEvent } from '@app/common';
import { SmsJournalService } from './sms-journal.service';

/** BE-71 (TC4): gateway qabul qilgan yetkazish holati — jurnalga. */
@Controller()
export class SmsDeliveryController {
  private readonly logger = new Logger(SmsDeliveryController.name);

  constructor(private readonly journal: SmsJournalService) {}

  @EventPattern(SMS_DELIVERY_STATUS_EVENT)
  async onStatus(@Payload() event: SmsDeliveryStatusEvent): Promise<void> {
    if (
      !/^[a-z]{1,20}$/.test(String(event?.provider)) ||
      !/^[\w-]{1,100}$/.test(String(event?.messageId)) ||
      !/^[A-Z_]{1,30}$/.test(String(event?.status)) ||
      Number.isNaN(Date.parse(String(event?.receivedAt)))
    ) {
      this.logger.warn('SMS yetkazish holati noto‘g‘ri — tashlandi');
      return;
    }
    await this.journal.status(event);
  }
}
