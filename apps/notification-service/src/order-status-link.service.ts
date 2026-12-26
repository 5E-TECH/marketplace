import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  LeadOrderStatus,
  orderStatusLink,
  OrderStatusChangedEvent,
} from '@app/common';

/** Havola qo‘shiladigan SMS lar [taklif]: buyurtma davom etayotganda; oxirgi holat SMS lari qisqa qoladi. */
const WITH_LINK: ReadonlySet<LeadOrderStatus> = new Set([
  LeadOrderStatus.CONFIRMED,
  LeadOrderStatus.IN_TRANSIT,
]);

/**
 * BE-137: mijoz SMS iga buyurtma holati havolasi. `ORDER_STATUS_URL` yoki `ORDER_STATUS_SECRET` sozlanmagan bo‘lsa
 * (sukut) matn o‘zgarmaydi — SMS avvalgidek ketadi.
 */
@Injectable()
export class OrderStatusLinkService {
  constructor(private readonly config: ConfigService) {}

  append(
    body: string,
    event: Pick<OrderStatusChangedEvent, 'leadId' | 'status'>,
  ): string {
    if (!event.leadId || !WITH_LINK.has(event.status)) return body;
    const link = orderStatusLink(this.config, String(event.leadId));
    return link ? `${body} Holati: ${link}` : body;
  }
}
