import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import {
  AdminMarketingConsentDto,
  MARKETING_CONSENT_CURRENT_VERSION,
  MARKETING_CONSENT_TEXTS,
  MARKETING_RECIPIENTS_MAX,
  MarketingConsentSource,
  MarketingConsentStatus,
  MarketingRecipientsResult,
  MarketingUnsubscribeInfoDto,
  MarketingUnsubscribeResultDto,
  maskPhone,
  SmsInboundResultDto,
} from '@app/common';
import { MarketingConsent, MarketingConsentEvent } from './entities';
import {
  grantMarketingConsent,
  isStopReply,
  normalizeUzPhone,
  revokeMarketingConsent,
  UNSUBSCRIBE_SECRET_MIN_LENGTH,
  unsubscribeToken,
  verifyUnsubscribeToken,
} from './marketing-consent';

const PHONE = /^\+998\d{9}$/;
const NOT_FOUND = 'Havola noto‘g‘ri yoki eskirgan';

/**
 * BE-108 (SAYT-4, TZ 6.11; 8-bo‘lim): reklama roziligi — obunadan chiqish havolasi, STOP javobi, kabinet [taklif],
 * admin ko‘rishi va reklama yuborish filtri. Rozilikni lid qabuli o‘zi yozadi (`marketing-consent.ts`).
 *
 * Filtr (`recipients`) — server darajasidagi qoida: roziligi `GRANTED` bo‘lmagan raqam hech qachon qaytmaydi
 * (qabul mezoni, TC1, TC2). Reklama SMS ini yuboradigan har qanday yo‘l qabul qiluvchilarni shu filtrdan olishi shart.
 */
@Injectable()
export class MarketingConsentService {
  private readonly logger = new Logger(MarketingConsentService.name);

  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
  ) {}

  /** Reklama yuborish filtri: faqat roziligi bor raqamlar, har biriga obunadan chiqish havolasi. */
  async recipients(input: {
    phones?: unknown;
  }): Promise<MarketingRecipientsResult> {
    if (!Array.isArray(input?.phones))
      throw new BadRequestException('phones massiv bo‘lsin');
    if (input.phones.length > MARKETING_RECIPIENTS_MAX)
      throw new BadRequestException(
        `Bir so‘rovda ko‘pi bilan ${MARKETING_RECIPIENTS_MAX} ta raqam`,
      );
    const asked = new Set(
      input.phones.map((phone) => String(phone ?? '')).filter(Boolean),
    );
    const valid = [...asked].filter((phone) => PHONE.test(phone));
    const rows = valid.length
      ? ((await this.db.query(
          `SELECT id::text AS id, phone_e164 AS phone FROM lead.marketing_consent
            WHERE phone_e164 = ANY($1::varchar[]) AND status = 'GRANTED'
            ORDER BY phone_e164`,
          [valid],
        )) as Array<{ id: string; phone: string }>)
      : [];
    const link = this.linkBuilder();
    return {
      recipients: rows.map((row) => ({
        phone: row.phone,
        unsubscribeUrl: link ? link(row.id) : null,
      })),
      excluded: asked.size - rows.length,
    };
  }

  async unsubscribeInfo(token: string): Promise<MarketingUnsubscribeInfoDto> {
    const consent = await this.byToken(token);
    return {
      phoneMasked: maskPhone(consent.phoneE164)!,
      subscribed: consent.status === MarketingConsentStatus.GRANTED,
    };
  }

  /** Havola orqali chiqish. Takror bosish xavfsiz — o‘sha javob. */
  async unsubscribe(token: string): Promise<MarketingUnsubscribeResultDto> {
    const consent = await this.byToken(token);
    const changed = await this.db.transaction((manager) =>
      revokeMarketingConsent(manager, {
        phone: consent.phoneE164,
        source: MarketingConsentSource.UNSUBSCRIBE_LINK,
        now: new Date(),
      }),
    );
    return {
      phoneMasked: maskPhone(consent.phoneE164)!,
      subscribed: false,
      alreadyUnsubscribed: !changed,
    };
  }

  /** SMS provayderidan mijoz javobi [taklif]: STOP — obunadan chiqadi. Boshqa matn e’tiborsiz. */
  async smsInbound(input: {
    from?: unknown;
    text?: unknown;
  }): Promise<SmsInboundResultDto> {
    const phone = normalizeUzPhone(String(input?.from ?? ''));
    if (!phone || !isStopReply(String(input?.text ?? '')))
      return { unsubscribed: false };
    const changed = await this.db.transaction((manager) =>
      revokeMarketingConsent(manager, {
        phone,
        source: MarketingConsentSource.SMS_STOP,
        now: new Date(),
      }),
    );
    if (changed)
      this.logger.log(`STOP javobi: ${maskPhone(phone)} obunadan chiqdi`);
    return { unsubscribed: changed };
  }

  /** Mijoz kabineti [taklif]: rozilik berish yoki bekor qilish (kabinet tayyor bo‘lganda gateway shu RPC ni chaqiradi). */
  async set(input: {
    phone?: unknown;
    granted?: unknown;
    textVersion?: unknown;
  }): Promise<AdminMarketingConsentDto> {
    const phone = this.phone(input?.phone);
    if (typeof input?.granted !== 'boolean')
      throw new BadRequestException('granted true yoki false bo‘lsin');
    const version =
      input.textVersion === undefined || input.textVersion === null
        ? MARKETING_CONSENT_CURRENT_VERSION
        : String(input.textVersion);
    if (!Object.prototype.hasOwnProperty.call(MARKETING_CONSENT_TEXTS, version))
      throw new BadRequestException('textVersion noma’lum');
    const now = new Date();
    await this.db.transaction<unknown>((manager) =>
      input.granted
        ? grantMarketingConsent(manager, {
            phone,
            source: MarketingConsentSource.CABINET,
            textVersion: version,
            now,
          })
        : revokeMarketingConsent(manager, {
            phone,
            source: MarketingConsentSource.CABINET,
            now,
          }),
    );
    return this.adminGet({ phone });
  }

  async adminGet(input: {
    phone?: unknown;
  }): Promise<AdminMarketingConsentDto> {
    const phone = this.phone(input?.phone);
    const [consent, history] = await Promise.all([
      this.db.getRepository(MarketingConsent).findOneBy({ phoneE164: phone }),
      this.db.getRepository(MarketingConsentEvent).find({
        where: { phoneE164: phone },
        order: { createdAt: 'DESC', id: 'DESC' },
        take: 100,
      }),
    ]);
    return {
      phone,
      status: consent?.status ?? null,
      textVersion: consent?.textVersion ?? null,
      source: consent?.source ?? null,
      grantedAt: consent ? consent.grantedAt.toISOString() : null,
      revokedAt: consent?.revokedAt ? consent.revokedAt.toISOString() : null,
      history: history.map((event) => ({
        status: event.status,
        source: event.source,
        textVersion: event.textVersion,
        leadId: event.leadId,
        actorId: event.actorId,
        note: event.note,
        at: new Date(event.createdAt).toISOString(),
      })),
    };
  }

  /** Admin mijoz so‘rovi bilan (qo‘ng‘iroq, shikoyat) bekor qiladi; kim va izoh tarixda. */
  async adminRevoke(input: {
    phone?: unknown;
    note?: unknown;
    actorId?: unknown;
  }): Promise<AdminMarketingConsentDto> {
    const phone = this.phone(input?.phone);
    const actorId =
      input?.actorId === undefined || input?.actorId === null
        ? null
        : String(input.actorId);
    if (actorId !== null && !/^[1-9]\d{0,18}$/.test(actorId))
      throw new BadRequestException('actorId noto‘g‘ri');
    await this.db.transaction((manager) =>
      revokeMarketingConsent(manager, {
        phone,
        source: MarketingConsentSource.ADMIN,
        actorId,
        note: typeof input?.note === 'string' ? input.note : null,
        now: new Date(),
      }),
    );
    return this.adminGet({ phone });
  }

  private phone(raw: unknown): string {
    const phone = String(raw ?? '');
    if (!PHONE.test(phone))
      throw new BadRequestException({
        message: ["phone +998XXXXXXXXX formatida bo'lishi kerak"],
      });
    return phone;
  }

  /** Noto‘g‘ri imzo, sozlanmagan kalit va mavjud bo‘lmagan rozilik — bir xil 404 (taxmin qilib bo‘lmasin). */
  private async byToken(token: string): Promise<MarketingConsent> {
    const secret = this.secret();
    const id = secret
      ? verifyUnsubscribeToken(String(token ?? ''), secret)
      : null;
    const consent = id
      ? await this.db.getRepository(MarketingConsent).findOneBy({ id })
      : null;
    if (!consent) throw new NotFoundException(NOT_FOUND);
    return consent;
  }

  private secret(): string | null {
    const secret = (
      this.config.get<string>('MARKETING_UNSUBSCRIBE_SECRET') ?? ''
    ).trim();
    return secret.length >= UNSUBSCRIBE_SECRET_MIN_LENGTH ? secret : null;
  }

  /** `MARKETING_UNSUBSCRIBE_URL` (https) + kalit — havola; biri yo‘q bo‘lsa null. */
  private linkBuilder(): ((consentId: string) => string) | null {
    const secret = this.secret();
    const base = (this.config.get<string>('MARKETING_UNSUBSCRIBE_URL') ?? '')
      .trim()
      .replace(/\/+$/, '');
    if (!secret || !/^https:\/\/\S+$/.test(base)) return null;
    return (consentId) => `${base}/${unsubscribeToken(consentId, secret)}`;
  }
}
