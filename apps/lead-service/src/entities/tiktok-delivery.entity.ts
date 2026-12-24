import { Entity, Index } from 'typeorm';
import { ServerEventDeliveryRow } from './delivery.entity';

/** TikTok Events API yuborish navbati va sotuvchi jurnali (BE-111); ustunlar `capi_delivery` bilan bir xil. */
@Entity('tiktok_delivery')
@Index('uq_lead_tiktok_delivery_lead_event', ['leadId', 'event'], {
  unique: true,
})
export class TiktokDelivery extends ServerEventDeliveryRow {}
