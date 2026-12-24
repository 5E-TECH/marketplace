import {
  BadGatewayException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import {
  CALL_RPC,
  CallErrorCode,
  CallRecordingSource,
  IgnoreAuthCookie,
  Public,
  RecordingMode,
  RmqClient,
  sendRpc,
} from '@app/common';
import { CallRecordingCopyService } from './call-recording-copy.service';
import {
  RecordingLinkService,
  RECORDINGS_PATH,
  RecordingTarget,
} from './recording-link';

/** Provayder sarlavhalarini kutish (audio oqimi cheklanmaydi). */
const PROVIDER_TIMEOUT_MS = 10_000;
const RANGE = /^bytes=\d*-\d*$/;

/**
 * BE-15 (TEL-6, TEL-7): yozuvni provayderdan oqim bilan uzatish; BE-52: nizoli yozuvning o‘z shifrlangan nusxasi
 * bo‘lsa — undan (provayder o‘chirgandan keyin ham). Faqat imzolangan vaqtli havola bilan; provayder manzili
 * va kaliti brauzerga chiqmaydi, yo‘l — sozlamadagi provayder va bazadagi yozuv kaliti (foydalanuvchi URL bermaydi).
 */
@ApiTags('calls')
@Controller(RECORDINGS_PATH)
export class CallRecordingsController {
  private readonly logger = new Logger(CallRecordingsController.name);

  constructor(
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    private readonly links: RecordingLinkService,
    private readonly config: ConfigService,
    private readonly copies: CallRecordingCopyService,
  ) {}

  @Public()
  @IgnoreAuthCookie()
  @Get(':token')
  @ApiOperation({
    summary: 'Qo‘ng‘iroq yozuvi (imzolangan havola, 10 daqiqa)',
    description:
      '`Range` qo‘llab-quvvatlanadi — pleyerda oldinga o‘tish uchun.',
  })
  @ApiProduces('audio/mpeg', 'audio/ogg', 'audio/wav')
  @ApiOkResponse({
    content: {
      'audio/mpeg': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiForbiddenResponse({
    description: 'Imzosiz, buzilgan yoki muddati o‘tgan havola',
  })
  async stream(
    @Param('token') token: string,
    @Headers('range') range: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const target = this.links.verify(token);
    if (!target)
      throw new ForbiddenException('Havola imzosiz yoki muddati o‘tgan');
    // BE-52: avval o‘z shifrlangan nusxasi (nizoli yozuv); muddati o‘tgan — 404
    const source = await sendRpc<CallRecordingSource>(
      this.lead,
      { cmd: CALL_RPC.RECORDING_SOURCE },
      { callId: target.callId },
    );
    if (source.copy)
      return this.serveCopy(
        target,
        await this.copies.load(target.callId, source.copy),
        source.copy.contentType,
        range,
        req,
        res,
      );
    const base = (this.config.get<string>('TELEPHONY_API_URL') ?? '')
      .trim()
      .replace(/\/+$/, '');
    if (!base)
      throw new ServiceUnavailableException({
        message: 'Telefoniya ulanmagan',
        errorCode: CallErrorCode.TELEPHONY_NOT_CONFIGURED,
      });
    const recordingRef = source.recordingRef!;
    const token_ = this.config.get<string>('TELEPHONY_API_TOKEN')?.trim();
    const abort = new AbortController();
    const onClose = () => abort.abort();
    req.on('close', onClose);
    const timer = setTimeout(() => abort.abort(), PROVIDER_TIMEOUT_MS);
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(
        `${base}/recordings/${encodeURIComponent(recordingRef)}`,
        {
          headers: {
            ...(token_ ? { authorization: `Bearer ${token_}` } : {}),
            ...(range && RANGE.test(range) ? { range } : {}),
            // siqilgan javobda content-length audio hajmiga teng bo‘lmaydi
            'accept-encoding': 'identity',
          },
          redirect: 'error',
          signal: abort.signal,
        },
      );
    } catch (error) {
      this.logger.warn(
        `Yozuv olinmadi (qo‘ng‘iroq ${target.callId}): ${(error as Error)?.message}`,
      );
      throw new BadGatewayException('Yozuv provayderdan olinmadi');
    } finally {
      clearTimeout(timer);
    }
    const type = (upstream.headers.get('content-type') ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (upstream.status === 404) {
      await upstream.body?.cancel();
      throw new NotFoundException({
        message:
          'Yozuv provayderda yo‘q (saqlash muddati tugagan bo‘lishi mumkin)',
        errorCode: CallErrorCode.RECORDING_NOT_READY,
      });
    }
    if (upstream.status === 416) {
      await upstream.body?.cancel();
      const total = upstream.headers.get('content-range');
      if (total) res.setHeader('Content-Range', total);
      res.status(416).end();
      return;
    }
    if (
      (upstream.status !== 200 && upstream.status !== 206) ||
      !upstream.body ||
      !type.startsWith('audio/')
    ) {
      await upstream.body?.cancel();
      this.logger.warn(
        `Yozuv javobi yaroqsiz (qo‘ng‘iroq ${target.callId}): HTTP ${upstream.status}, ${type}`,
      );
      throw new BadGatewayException('Yozuv provayderdan olinmadi');
    }
    res.status(upstream.status);
    for (const name of ['content-length', 'content-range', 'accept-ranges']) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    this.audioHeaders(res, target, type);
    if (req.method === 'HEAD') {
      await upstream.body.cancel();
      req.off('close', onClose);
      res.end();
      return;
    }
    this.auditPlay(target, range, req, 'PROVIDER');
    try {
      await pipeline(Readable.fromWeb(upstream.body as never), res);
    } catch (error) {
      // tinglovchi yopdi yoki provayder uzildi — javob allaqachon boshlangan
      this.logger.debug(`Yozuv oqimi uzildi: ${(error as Error)?.message}`);
      res.destroy();
    } finally {
      req.off('close', onClose);
    }
  }

  /** BE-52: o‘z nusxasidan (xotirada ochilgan) — `Range` bilan. */
  private serveCopy(
    target: RecordingTarget,
    audio: Buffer,
    contentType: string,
    range: string | undefined,
    req: Request,
    res: Response,
  ): void {
    const total = audio.length;
    let start = 0;
    let end = total - 1;
    let partial = false;
    const match =
      range && RANGE.test(range) ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
    if (match && (match[1] || match[2])) {
      if (match[1]) {
        start = Number(match[1]);
        end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
      } else {
        start = Math.max(0, total - Number(match[2]));
      }
      if (start >= total || start > end) {
        res.setHeader('Content-Range', `bytes */${total}`);
        res.status(416).end();
        return;
      }
      partial = true;
    }
    res.status(partial ? 206 : 200);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', String(end - start + 1));
    if (partial)
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    this.audioHeaders(res, target, contentType);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    this.auditPlay(target, range, req, 'OWN_COPY');
    res.end(audio.subarray(start, end + 1));
  }

  private audioHeaders(
    res: Response,
    target: RecordingTarget,
    type: string,
  ): void {
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // panel boshqa domenda: helmet sukuti (`same-origin`) `<audio>` ni to‘sadi; himoya — imzolangan havola
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader(
      'Content-Disposition',
      `${target.mode === RecordingMode.DOWNLOAD ? 'attachment' : 'inline'}; filename="qongiroq-${target.callId}${EXTENSION[type] ?? ''}"`,
    );
  }

  /** TEL-6: har ijro boshlanishi (pleyerda oldinga surish emas) — havola egasi nomidan. */
  private auditPlay(
    target: RecordingTarget,
    range: string | undefined,
    req: Request,
    source: 'PROVIDER' | 'OWN_COPY',
  ): void {
    if (range && RANGE.test(range) && !/^bytes=0-/.test(range)) return;
    void sendRpc(
      this.identity,
      { cmd: 'identity.audit.log' },
      {
        actorId: target.userId,
        action: 'call.recording.play',
        entityType: 'Call',
        entityId: target.callId,
        meta: { mode: target.mode, ip: req.ip ?? null, source },
      },
    ).catch((error: Error) =>
      this.logger.error(
        `Ijro auditga yozilmadi: qo‘ng‘iroq ${target.callId}, foydalanuvchi ${target.userId} — ${error?.message}`,
      ),
    );
  }
}

const EXTENSION: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
};
