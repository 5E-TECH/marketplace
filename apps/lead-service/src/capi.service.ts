import { createHash } from 'crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { AffiliateCapiEvent } from '@app/common';
import { CapiDelivery, Stream } from './entities';
import { DeliveryRequestLog } from './entities/delivery.entity';
import { POSTBACK_RULES } from './postback.service';
import {
  jsonResponse,
  ServerEventChannel,
  ServerEventContext,
  ServerEventDelivery,
  ServerEventOutcome,
  ServerEventRequest,
  ServerEventResponse,
} from './server-event-delivery';
import { TiktokEventsService } from './tiktok-events.service';

/**
 * Meta Conversions API qoidalari (BE-31). Yosh chegarasi va Lead dedup oynasi — `SERVER_EVENT_RULES`
 * (`server-event-delivery.ts`); qayta urinish postback bilan bir xil (5 urinish, 2^(n-1) daqiqa — BE-14).
 */
export const CAPI_RULES = {
  /** Graph API versiyasi sozlamada: `META_GRAPH_VERSION` (2026-11: v26.0 — oqish-meta.md). */
  defaultGraphVersion: 'v26.0',
  currency: 'UZS',
} as const;

/**
 * Qayta urinmaslik kerak bo‘lgan Graph xato kodlari (oqish-meta.md: error-handling): 190 — token, 102 — sessiya,
 * 100 — noto‘g‘ri parametr, 200–299 — ruxsat. Qolganlari (1, 2, 4, 17, 341, 368, 5xx, tarmoq) — qayta urinish.
 */
export function isPermanentGraphError(code: number | undefined): boolean {
  return (
    code === 190 ||
    code === 102 ||
    code === 100 ||
    (!!code && code >= 200 && code <= 299)
  );
}

/** Telefon: faqat raqamlar, mamlakat kodi bilan (+998901234567 → 998901234567), SHA-256 hex (Meta `ph`). */
export function hashPhone(e164: string): string {
  return createHash('sha256').update(e164.replace(/\D/g, '')).digest('hex');
}

/** `_fbc` cookie bo‘lmasa fbclid dan: fb.1.<birinchi ko‘rilgan vaqt, ms>.<fbclid> (Meta fbp-and-fbc). */
export function fbcFrom(
  fbc: string | null | undefined,
  fbclid: string | null | undefined,
  seenAt: Date,
): string | undefined {
  if (fbc) return fbc;
  return fbclid ? `fb.1.${seenAt.getTime()}.${fbclid}` : undefined;
}

export interface CapiEventInput {
  event: AffiliateCapiEvent;
  leadId: string;
  orderId: string | null;
  productId: string;
  quantity: number;
  eventTime: Date;
  sourceUrl: string;
  ip: string | null;
  userAgent: string | null;
  fbp: string | null;
  fbc: string | undefined;
  phoneE164: string | null;
  sendPhone: boolean;
  value: number | null;
}

/**
 * Bitta server hodisasi. event_id = lid ID: brauzer pikselidagi eventID bilan bir xil — Meta bitta hodisa
 * deb hisoblaydi (TC4). Purchase da ham lid ID (event_name boshqa — to‘qnashmaydi).
 * Telefon faqat `sendPhone` bo‘lsa (EQ-10 yuridik tekshiruvi — T01:473; sukut o‘chiq).
 */
export function buildCapiEvent(input: CapiEventInput): Record<string, unknown> {
  const userData: Record<string, unknown> = {};
  if (input.ip) userData.client_ip_address = input.ip;
  if (input.userAgent) userData.client_user_agent = input.userAgent;
  if (input.fbp) userData.fbp = input.fbp;
  if (input.fbc) userData.fbc = input.fbc;
  if (input.sendPhone && input.phoneE164)
    userData.ph = [hashPhone(input.phoneE164)];
  const purchase = input.event === AffiliateCapiEvent.PURCHASE;
  return {
    event_name: purchase ? 'Purchase' : 'Lead',
    event_time: Math.floor(input.eventTime.getTime() / 1000),
    event_id: input.leadId,
    action_source: 'website',
    event_source_url: input.sourceUrl,
    user_data: userData,
    custom_data: purchase
      ? {
          value: input.value,
          currency: CAPI_RULES.currency,
          content_type: 'product',
          content_ids: [input.productId],
          contents: [{ id: input.productId, quantity: input.quantity }],
          ...(input.orderId ? { order_id: input.orderId } : {}),
        }
      : { content_type: 'product', content_ids: [input.productId] },
  };
}

export type CapiResponse = ServerEventResponse;
export type CapiSender = (
  url: string,
  body: Record<string, unknown>,
) => Promise<CapiResponse>;

/** POST JSON; token so‘rov tanasida (URL da emas — loglarga tushmaydi). */
export const sendCapi: CapiSender = async (url, body) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(POSTBACK_RULES.timeoutMs),
  });
  return jsonResponse(res);
};

/**
 * Jurnalga yoziladigan so‘rov (FE-28 §2): `access_token` YO‘Q, telefon faqat xeshlangan (`ph`, sozlama yoqilganda),
 * mijoz IP si yashirilgan [taklif] — sotuvchi o‘z brauzer pikselida ham uni ko‘rmaydi.
 */
export function capiRequestLog(
  url: string,
  body: Record<string, unknown>,
): DeliveryRequestLog {
  const { access_token: _token, ...rest } = body;
  void _token;
  const data = Array.isArray(rest.data)
    ? (rest.data as Array<Record<string, unknown>>).map((event) => {
        const userData = event.user_data as Record<string, unknown> | undefined;
        return userData?.client_ip_address
          ? { ...event, user_data: { ...userData, client_ip_address: '***' } }
          : event;
      })
    : rest.data;
  return {
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...rest, data }, null, 2),
  };
}

const GRAPH_CHANNEL: ServerEventChannel = {
  flagEnv: 'LEAD_CAPI',
  tokenLabel: 'CAPI tokeni',
  pixelPattern: /^\d{1,32}$/,
  tooOld: 'Hodisa 7 kundan eski — Meta qabul qilmaydi',
};

/**
 * Meta Conversions API (BE-31; SOT-5). Lead — yangi lid (postback LEAD bilan bir joyda), Purchase — buyurtma
 * birinchi marta yetkazilganda (BE-28 `order.status.changed` iste’molchisi). Sahifada piksel ID va CAPI tokeni bo‘lishi
 * kerak. Yuborish `LEAD_CAPI=on` bilan yoqiladi; navbat va jurnal — `capi_delivery` (`server-event-delivery.ts`).
 *
 * BE-111: `enqueueLead` va `enqueuePurchase` shu hodisani TikTok navbatiga ham qo‘yadi — chaqiruv joylari va shartlari
 * (tekshiruvdagi ariza, qayta ochilgan spam, birinchi yetkazilish) ikkala tarmoqda doim bir xil qoladi.
 */
@Injectable()
export class CapiService extends ServerEventDelivery {
  protected readonly logger = new Logger(CapiService.name);
  protected readonly channel = GRAPH_CHANNEL;
  protected readonly entity = CapiDelivery;
  sender: CapiSender = sendCapi;

  constructor(
    db: DataSource,
    config: ConfigService,
    @Optional() private readonly tiktok?: TiktokEventsService,
  ) {
    super(db, config);
  }

  override async enqueueLead(
    ...args: Parameters<ServerEventDelivery['enqueueLead']>
  ): Promise<void> {
    await super.enqueueLead(...args);
    await this.tiktok?.enqueueLead(...args);
  }

  override async enqueuePurchase(
    ...args: Parameters<ServerEventDelivery['enqueuePurchase']>
  ): Promise<void> {
    await super.enqueuePurchase(...args);
    await this.tiktok?.enqueuePurchase(...args);
  }

  @Cron(CronExpression.EVERY_30_SECONDS, {
    name: 'lead-capi',
    waitForCompletion: true,
  })
  run(): Promise<void> {
    return this.runIfEnabled('CAPI');
  }

  protected credentials(stream: Stream) {
    return { pixelId: stream.metaPixelId, tokenEnc: stream.capiTokenEnc };
  }

  protected buildRequest(ctx: ServerEventContext): ServerEventRequest {
    const { lead, click } = ctx;
    const body: Record<string, unknown> = {
      data: [
        buildCapiEvent({
          event: ctx.event,
          leadId: lead.id,
          orderId: lead.orderId,
          productId: lead.productId,
          quantity: lead.quantity,
          eventTime: ctx.eventTime,
          sourceUrl: ctx.sourceUrl,
          ip: lead.ip,
          userAgent: lead.userAgent,
          fbp: click?.fbp ?? null,
          fbc: fbcFrom(
            click?.fbc,
            lead.fbclid ?? click?.fbclid,
            click?.createdAt ?? lead.createdAt,
          ),
          phoneE164: lead.phoneE164,
          sendPhone: this.config.get<string>('LEAD_CAPI_SEND_PHONE') === 'on',
          value: ctx.value,
        }),
      ],
      access_token: ctx.token,
    };
    const testCode = this.config.get<string>('LEAD_CAPI_TEST_EVENT_CODE');
    if (testCode) body.test_event_code = testCode;
    const version =
      this.config.get<string>('META_GRAPH_VERSION') ||
      CAPI_RULES.defaultGraphVersion;
    const url = `https://graph.facebook.com/${version}/${ctx.pixelId}/events`;
    return { url, body, log: capiRequestLog(url, body) };
  }

  protected send(request: ServerEventRequest): Promise<CapiResponse> {
    return this.sender(request.url, request.body);
  }

  protected outcome(res: CapiResponse): ServerEventOutcome {
    const body = res.body as {
      events_received?: number;
      error?: { code?: number; message?: string };
    } | null;
    if (
      res.status >= 200 &&
      res.status < 300 &&
      (body?.events_received ?? 0) >= 1
    )
      return { ok: true };
    const error = body?.error;
    return {
      ok: false,
      reason: error
        ? `${error.code ?? res.status}: ${error.message ?? 'Meta xatosi'}`
        : `HTTP ${res.status}`,
      permanent: !!error && isPermanentGraphError(error.code),
    };
  }
}
