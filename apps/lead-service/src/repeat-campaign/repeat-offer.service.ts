import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import {
  BusinessException,
  ErrorCode,
  LeadStatus,
  RepeatOfferDto,
} from '@app/common';
import { Lead, LeadHistory } from '../entities';
import { unsubscribeSecret } from '../marketing-consent';
import { verifyRepeatOfferToken } from './repeat-offer.token';

interface OfferRow {
  campaignId: string;
  campaignName: string;
  categoryId: string | null;
  expiresAt: Date;
}

/** SMS ga berilgan havola (`link_expires_at` bor); bo‘lmasa — null. */
async function offerOf(
  manager: EntityManager,
  recipientId: string,
): Promise<OfferRow | null> {
  const [row] = (await manager.query(
    `SELECT c.id::text AS "campaignId", c.name AS "campaignName", c.category_id::text AS "categoryId",
            r.link_expires_at AS "expiresAt"
       FROM lead.repeat_campaign_recipient r JOIN lead.repeat_campaign c ON c.id = r.campaign_id
      WHERE r.id = $1 AND r.link_expires_at IS NOT NULL`,
    [recipientId],
  )) as OfferRow[];
  return row ?? null;
}

const markOpened = (manager: EntityManager, recipientId: string, now: Date) =>
  manager.query(
    `UPDATE lead.repeat_campaign_recipient SET opened_at = $2 WHERE id = $1 AND opened_at IS NULL`,
    [recipientId, now],
  );

/** BE-109: mijoz SMS dagi shaxsiy havolani ochdi. */
@Injectable()
export class RepeatOfferService {
  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
  ) {}

  /** Birinchi ochilish natijada sanaladi. Imzo noto‘g‘ri — 404; muddati o‘tgan (TC3) — 410, ochilgan sanalmaydi. */
  async open(
    input: { token?: unknown },
    now = new Date(),
  ): Promise<RepeatOfferDto> {
    const id = verifyRepeatOfferToken(
      input?.token,
      unsubscribeSecret(this.config),
    );
    const offer = id ? await offerOf(this.db.manager, id) : null;
    if (!id || !offer) throw new NotFoundException('Havola noto‘g‘ri');
    if (offer.expiresAt.getTime() <= now.getTime())
      throw new BusinessException(
        'Havola muddati o‘tgan',
        ErrorCode.REPEAT_OFFER_EXPIRED,
        HttpStatus.GONE,
      );
    await markOpened(this.db.manager, id, now);
    return {
      expiresAt: offer.expiresAt.toISOString(),
      categoryId: offer.categoryId,
    };
  }
}

/**
 * Shaxsiy havoladan kelgan sayt buyurtmasi (BE-34 tranzaksiyasida): kampaniya natijasiga +1 va lid tarixiga manba
 * «takroriy». Asl sotuvchi (BE-110) checkout da telefon bo‘yicha topiladi — `lead.source` SITE bo‘lib qoladi. Token
 * yo‘q, noto‘g‘ri yoki muddati o‘tgan — buyurtma oddiy sayt lidi.
 */
export async function recordRepeatOfferOrder(
  manager: EntityManager,
  input: { token: unknown; lead: Lead; secret: string | null; now: Date },
): Promise<void> {
  const id = verifyRepeatOfferToken(input.token, input.secret);
  const offer = id ? await offerOf(manager, id) : null;
  if (!id || !offer || offer.expiresAt.getTime() <= input.now.getTime()) return;
  await manager.query(
    `INSERT INTO lead.repeat_campaign_order (lead_id, recipient_id) VALUES ($1, $2)`,
    [input.lead.id, id],
  );
  await markOpened(manager, id, input.now);
  const status: LeadStatus = input.lead.status;
  await manager.getRepository(LeadHistory).insert({
    leadId: input.lead.id,
    fromStatus: status,
    toStatus: status,
    field: 'source',
    newValue: { source: 'REPEAT_CAMPAIGN', campaignId: offer.campaignId },
    note: `Manba: takroriy — «${offer.campaignName}» kampaniyasi SMS havolasidan`,
  });
}
