import { createHash } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AffiliateCapiEvent } from '@app/common';
import { Stream, TiktokDelivery } from './entities';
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

/** TikTok Events API 2.0 (manbalar va ishonch darajasi — docs/BE-111-TIKTOK-EVENTS.md). */
export const TIKTOK_EVENTS_URL =
  'https://business-api.tiktok.com/open_api/v1.3/event/track/';

/**
 * Hodisa nomlari — TikTok standart hodisalari. Brauzer pikseli AYNAN shu nom bilan yuborishi shart: TikTok piksel ID,
 * hodisa nomi va event_id bir xil bo‘lsagina bitta hisoblaydi. `SubmitForm` va `CompletePayment` — ularning eski nomi.
 */
export const TIKTOK_EVENT_NAMES: Record<AffiliateCapiEvent, string> = {
  [AffiliateCapiEvent.LEAD]: 'Lead',
  [AffiliateCapiEvent.PURCHASE]: 'Purchase',
};

const CURRENCY = 'UZS';

/**
 * Qayta urinish foydasiz kodlar: 40001 — ruxsat yo‘q, 40002 — noto‘g‘ri maydon, 40104 — token yo‘q, 40105 — token
 * noto‘g‘ri yoki bekor qilingan. Qolgani (40100 va boshqa so‘rov chegaralari, 5xxxx, noma’lum kod, tarmoq) — qayta
 * urinish; 5 urinishdan keyin baribir FAILED.
 */
const PERMANENT_CODES = new Set([40001, 40002, 40104, 40105]);
export const isPermanentTiktokError = (code: number | undefined): boolean =>
  code !== undefined && PERMANENT_CODES.has(code);

/** Telefon: E.164, «+» BILAN (Meta dan farqi: u yerda faqat raqamlar), SHA-256 hex. */
export const hashTiktokPhone = (e164: string): string =>
  createHash('sha256')
    .update(`+${e164.replace(/\D/g, '')}`)
    .digest('hex');

export interface TiktokEventInput {
  event: AffiliateCapiEvent;
  leadId: string;
  orderId: string | null;
  productId: string;
  quantity: number;
  eventTime: Date;
  sourceUrl: string;
  ip: string | null;
  userAgent: string | null;
  ttclid: string | null;
  ttp: string | null;
  phoneE164: string | null;
  sendPhone: boolean;
  value: number | null;
}

/**
 * Bitta server hodisasi. event_id = lid ID — brauzer pikselidagi `event_id` bilan bir xil (TC4); Purchase da ham lid ID
 * (hodisa nomi boshqa — to‘qnashmaydi). Telefon xeshi faqat `sendPhone` bo‘lsa (EQ-10 yuridik tekshiruvi; sukut o‘chiq).
 */
export function buildTiktokEvent(
  input: TiktokEventInput,
): Record<string, unknown> {
  const user: Record<string, unknown> = {};
  if (input.ttclid) user.ttclid = input.ttclid;
  if (input.ttp) user.ttp = input.ttp;
  if (input.ip) user.ip = input.ip;
  if (input.userAgent) user.user_agent = input.userAgent;
  if (input.sendPhone && input.phoneE164)
    user.phone = [hashTiktokPhone(input.phoneE164)];
  return {
    event: TIKTOK_EVENT_NAMES[input.event],
    event_time: Math.floor(input.eventTime.getTime() / 1000),
    event_id: input.leadId,
    user,
    page: { url: input.sourceUrl },
    properties: {
      content_type: 'product',
      contents: [{ content_id: input.productId, quantity: input.quantity }],
      ...(input.event === AffiliateCapiEvent.PURCHASE
        ? {
            value: input.value,
            currency: CURRENCY,
            ...(input.orderId ? { order_id: input.orderId } : {}),
          }
        : {}),
    },
  };
}

/**
 * Jurnalga yoziladigan so‘rov: token yo‘q (u sarlavhada — bu yerga tushmaydi), mijoz IP si va telefon xeshi `***`.
 * Xesh kalitsiz SHA-256 — undan raqamni topib olish mumkin, shuning uchun jurnalda umuman saqlanmaydi (Meta jurnalidan
 * farqi [taklif]).
 */
export function tiktokRequestLog(
  url: string,
  body: Record<string, unknown> & { data: Array<Record<string, unknown>> },
): DeliveryRequestLog {
  const data = body.data.map((event) => {
    const user = { ...(event.user as Record<string, unknown>) };
    if (user.ip) user.ip = '***';
    if (user.phone) user.phone = ['***'];
    return { ...event, user };
  });
  return {
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, data }, null, 2),
  };
}

export type TiktokSender = (
  url: string,
  body: Record<string, unknown>,
  token: string,
) => Promise<ServerEventResponse>;

/** POST JSON; token `Access-Token` sarlavhasida. Yo‘naltirishga ergashmaydi — token boshqa domenga ketmasin. */
export const sendTiktok: TiktokSender = async (url, body, token) =>
  jsonResponse(
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'access-token': token },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(POSTBACK_RULES.timeoutMs),
    }),
  );

/**
 * TikTok Events API (BE-111; TZ T7). Hodisalar Meta CAPI bilan bir joyda paydo bo‘ladi (`CapiService` navbatga qo‘yadi):
 * Lead — yangi lid, Purchase — buyurtma birinchi marta yetkazilganda. Sahifada TikTok piksel ID va tokeni bo‘lishi
 * kerak. Yuborish `LEAD_TIKTOK=on` bilan yoqiladi; navbat va jurnal — `tiktok_delivery`.
 */
@Injectable()
export class TiktokEventsService extends ServerEventDelivery {
  protected readonly logger = new Logger(TiktokEventsService.name);
  protected readonly entity = TiktokDelivery;
  protected readonly channel: ServerEventChannel = {
    flagEnv: 'LEAD_TIKTOK',
    tokenLabel: 'TikTok tokeni',
    pixelPattern: /^[A-Za-z0-9]{1,64}$/,
    tooOld: 'Hodisa 7 kundan eski — yuborilmadi',
  };
  sender: TiktokSender = sendTiktok;

  @Cron(CronExpression.EVERY_30_SECONDS, {
    name: 'lead-tiktok',
    waitForCompletion: true,
  })
  run(): Promise<void> {
    return this.runIfEnabled('TikTok');
  }

  protected credentials(stream: Stream) {
    return { pixelId: stream.tiktokPixelId, tokenEnc: stream.tiktokTokenEnc };
  }

  protected buildRequest(ctx: ServerEventContext): ServerEventRequest {
    const { lead, click } = ctx;
    const testCode = this.config.get<string>('LEAD_TIKTOK_TEST_EVENT_CODE');
    const body = {
      event_source: 'web',
      event_source_id: ctx.pixelId,
      ...(testCode ? { test_event_code: testCode } : {}),
      data: [
        buildTiktokEvent({
          event: ctx.event,
          leadId: lead.id,
          orderId: lead.orderId,
          productId: lead.productId,
          quantity: lead.quantity,
          eventTime: ctx.eventTime,
          sourceUrl: ctx.sourceUrl,
          ip: lead.ip,
          userAgent: lead.userAgent,
          ttclid: click?.ttclid ?? null,
          ttp: click?.ttp ?? null,
          phoneE164: lead.phoneE164,
          sendPhone: this.config.get<string>('LEAD_TIKTOK_SEND_PHONE') === 'on',
          value: ctx.value,
        }),
      ],
    };
    return {
      url: TIKTOK_EVENTS_URL,
      body,
      log: tiktokRequestLog(TIKTOK_EVENTS_URL, body),
    };
  }

  protected send(
    request: ServerEventRequest,
    token: string,
  ): Promise<ServerEventResponse> {
    return this.sender(request.url, request.body, token);
  }

  /** TikTok xatoni ham HTTP 200 bilan qaytaradi: natija tanadagi `code` da, muvaffaqiyat — faqat 0. */
  protected outcome(res: ServerEventResponse): ServerEventOutcome {
    const body = res.body as { code?: number; message?: string } | null;
    const code = body?.code;
    if (res.status >= 200 && res.status < 300 && code === 0)
      return { ok: true };
    return {
      ok: false,
      reason: code
        ? `${code}: ${body?.message || 'TikTok xatosi'}`
        : `HTTP ${res.status}`,
      permanent: isPermanentTiktokError(code),
    };
  }
}
