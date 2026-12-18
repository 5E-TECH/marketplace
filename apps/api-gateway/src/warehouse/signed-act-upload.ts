import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ClientProxy, RmqRecordBuilder } from '@nestjs/microservices';
import { FileInterceptor } from '@nestjs/platform-express';
import { Observable, of } from 'rxjs';
import {
  ErrorCode,
  PRIVATE_DOCUMENT_MAX_BYTES,
  privateDocumentTypeOf,
  sendRpc,
  StoredInboundDisputeFile,
  WHOLESALER_RETURN_RPC,
} from '@app/common';
import { disputeRpcDeadline } from '../wholesaler-cabinet/dispute-uploads';

/*
 * BE-57 (R13): imzolangan OT-akt skani — bitta fayl (`file`), PDF/JPG/PNG, 10 MB gacha. Tartib (e’tiroz fayllari kabi,
 * `dispute-uploads.ts`): multer → inventory `signed-check` (yozuvsiz) → shu yerdagi tekshiruv (bo‘sh, hajm, tur
 * baytlardan) → file-service (`private/wholesaler-return-acts/<akt>/<uuid>.<ext>`, navbatda diskka yozilmaydi) →
 * inventory `signed-attach`. Xatolar 400, o‘zbekcha, `details[file]` (frontend `message` ni ko‘rsatadi).
 */

/** Maydon nomi — frontend `uploadSignedWholesalerAct` (`form.append('file', …)`). */
export const SIGNED_ACT_UPLOAD_FIELD = 'file';

export const SIGNED_ACT_UPLOAD_MESSAGES = {
  REQUIRED: 'Imzolangan akt faylini tanlang (JPG, PNG yoki PDF)',
  EMPTY: 'Fayl bo‘sh',
  TOO_LARGE: 'Fayl 10 MB gacha bo‘lsin',
  TYPE: 'Fayl JPG, PNG yoki PDF bo‘lsin',
  /** Bittadan ko‘p fayl, boshqa maydon yoki matn maydoni. */
  SHAPE: 'Bitta fayl yuboring — `file` maydonida',
  MALFORMED: 'So‘rov shakli noto‘g‘ri — qayta yuboring',
} as const;
const M = SIGNED_ACT_UPLOAD_MESSAGES;

const BUSBOY_HEADER_ERROR =
  /^(Unsupported content type|Malformed content type|Missing Content-Type)/;

const MulterFile = FileInterceptor(SIGNED_ACT_UPLOAD_FIELD, {
  // busboy chegaraga teng faylni ham kesadi — aynan 10 MB o‘tsin (ortig‘ini `checkSignedActUpload` rad etadi)
  limits: {
    fileSize: PRIVATE_DOCUMENT_MAX_BYTES + 1,
    files: 1,
    fields: 0,
  },
});

/** Multipart o‘qish va uning xatolari o‘zbekcha 400 ga (handler va RPC xatolari o‘zgarmaydi). */
@Injectable()
export class SignedActUploadInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new MulterFile();

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      await this.multer.intercept(context, { handle: () => of(undefined) });
    } catch (error) {
      throw translateSignedActUploadError(error);
    }
    return next.handle();
  }
}

/** Multer/busboy xatosi: 10 MB — `FILE_TOO_LARGE`; ortiqcha fayl yoki maydon — `details[file]`; qolgani — umumiy 400. */
export function translateSignedActUploadError(error: unknown): unknown {
  if (error instanceof PayloadTooLargeException)
    return fileError(M.TOO_LARGE, ErrorCode.FILE_TOO_LARGE);
  const multerError =
    error instanceof Error &&
    (error as { name?: string }).name === 'MulterError';
  const busboyHeaderError =
    error instanceof Error &&
    !(error instanceof HttpException) &&
    BUSBOY_HEADER_ERROR.test(error.message);
  if (
    !(error instanceof BadRequestException) &&
    !multerError &&
    !busboyHeaderError
  )
    return error;
  if (
    /^(Too many (files|fields)|Unexpected field)/.test((error as Error).message)
  )
    return fileError(M.SHAPE, ErrorCode.VALIDATION_ERROR);
  return new BadRequestException(M.MALFORMED);
}

export interface SignedActUpload {
  fileName: string;
  buffer: Buffer;
}

/** Saqlashdan oldin: yo‘q yoki bo‘sh — `FILE_REQUIRED`, 10 MB dan katta — `FILE_TOO_LARGE`, tur baytlardan emas — `FILE_TYPE_INVALID`. */
export function checkSignedActUpload(
  file: Express.Multer.File | undefined,
): SignedActUpload {
  if (!file) throw fileError(M.REQUIRED, ErrorCode.FILE_REQUIRED);
  const buffer = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.alloc(0);
  if (!buffer.length) throw fileError(M.EMPTY, ErrorCode.FILE_REQUIRED);
  if (buffer.length > PRIVATE_DOCUMENT_MAX_BYTES)
    throw fileError(M.TOO_LARGE, ErrorCode.FILE_TOO_LARGE);
  if (!privateDocumentTypeOf(buffer.subarray(0, 16)))
    throw fileError(M.TYPE, ErrorCode.FILE_TYPE_INVALID);
  // multer nomni latin1 deb o‘qiydi — kirill va ʻ buzilmasin (file-service tozalaydi, kengaytmani turdan qo‘yadi)
  const fileName = Buffer.from(
    String(file.originalname ?? ''),
    'latin1',
  ).toString('utf8');
  return { fileName, buffer };
}

/** file-service ga (`persistent: false` — navbatda diskka yozilmaydi; `deadline` dan keyin saqlamaydi). */
export function storeSignedAct(
  files: ClientProxy,
  actId: string,
  upload: SignedActUpload,
): Promise<StoredInboundDisputeFile> {
  return sendRpc<StoredInboundDisputeFile>(
    files,
    { cmd: WHOLESALER_RETURN_RPC.STORE_FILE },
    new RmqRecordBuilder({
      actId,
      fileName: upload.fileName,
      base64: upload.buffer.toString('base64'),
      deadline: disputeRpcDeadline(),
    })
      .setOptions({ persistent: false })
      .build(),
  );
}

/** Aktga yozilmagan skan qolmasin (best-effort). */
export async function discardSignedAct(
  files: ClientProxy,
  objectKey: string,
): Promise<void> {
  await sendRpc(
    files,
    { cmd: WHOLESALER_RETURN_RPC.REMOVE_FILE },
    { objectKey },
  ).catch(() => undefined);
}

function fileError(message: string, errorCode: ErrorCode) {
  return new BadRequestException({
    message,
    errorCode,
    details: [{ field: SIGNED_ACT_UPLOAD_FIELD, error: message }],
  });
}
