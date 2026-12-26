import { ApiProperty, OmitType } from '@nestjs/swagger';
import {
  AffiliateCapiDeliveriesPageDto,
  AffiliateCapiDeliveryDto,
} from './lead-affiliate.dto';

// BE-111: TikTok Events API. Hodisalar, holatlar va jurnal filtrlari Meta CAPI (BE-31) niki bilan bir xil.

/** TikTok Events API yuborish jurnali (BE-111 TC3: token xato — FAILED, sababi sotuvchiga ko‘rinadi). */
export class AffiliateTiktokDeliveryDto extends OmitType(
  AffiliateCapiDeliveryDto,
  ['leadId', 'responseCode', 'lastError'] as const,
) {
  @ApiProperty({ example: '7001', description: 'Lid ID — TikTok event_id' })
  leadId: string;

  @ApiProperty({
    example: 200,
    nullable: true,
    type: Number,
    description:
      'HTTP kodi. TikTok xatoni ham 200 bilan qaytaradi — natija `status` da, TikTok kodi `lastError` da',
  })
  responseCode: number | null;

  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description:
      'TikTok xatosi yoki sabab (masalan, «40105: Access token is incorrect or has been revoked»)',
  })
  lastError: string | null;
}

export class AffiliateTiktokDeliveriesPageDto extends OmitType(
  AffiliateCapiDeliveriesPageDto,
  ['items'] as const,
) {
  @ApiProperty({ type: [AffiliateTiktokDeliveryDto] })
  items: AffiliateTiktokDeliveryDto[];
}
