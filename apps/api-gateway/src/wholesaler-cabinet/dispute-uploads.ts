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
import {
  FilesInterceptor,
  MulterModuleOptions,
} from '@nestjs/platform-express';
import { Observable, of } from 'rxjs';
import {
  ErrorCode,
  INBOUND_DISPUTE_FILES_MAX,
  INBOUND_DISPUTE_RPC,
  PRIVATE_DOCUMENT_MAX_BYTES,
  privateDocumentTypeOf,
  RPC_TIMEOUT_MS,
  sendRpc,
  StoredInboundDisputeFile,
} from '@app/common';

/*
 * BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz va unga javob fayllari — optovik (`POST /wholesaler/shipments/{id}/
 * disputes`) va admin (javob) uchun umumiy. Tartib: multer (soni, hajmi, maydonlar) → RPC tekshiruv (postavka, holat,
 * matn — yozuvsiz) → shu yerdagi oldindan tekshiruv (bo‘sh, hajm, tur baytlardan) → file-service ga ketma-ket saqlash →
 * RPC yozuv. Yozuv rad etilsa (4xx, 503) saqlangan fayllar o‘chiriladi; javob kelmasa (500, 504) — qoladi (yozilgan
 * bo‘lishi mumkin), chaqiruvchi «noma’lum» auditini yozadi.
 *
 * Xatolar 400 (413 emas) va o‘zbekcha: frontend faqat `message` ni ko‘rsatadi (160 belgigacha), shuning uchun fayl
 * xatosida nom ham `message` da, `details[files]` da — o‘sha matn.
 */

/** Fayllar maydoni — frontend har faylni shu nom bilan qo‘shadi (`files[]` emas). */
export const DISPUTE_UPLOAD_FIELD = 'files';
/** Matn maydoni — eng ko‘p bayt (javob 2000 belgi × 4 bayt ham sig‘adi). */
export const DISPUTE_UPLOAD_FIELD_BYTES = 16 * 1024;
/** Matn maydonlari: `text` va bir nechta ortiqchasi — ular ValidationPipe da «should not exist» bo‘lsin. */
export const DISPUTE_UPLOAD_FIELDS_MAX = 4;
/**
 * RPC `deadline` (epoch ms) — gateway kutishidan (`RPC_TIMEOUT_MS`) shuncha oldin: xizmat shu paytdan keyin yozmaydi
 * (503), yozgani esa gateway voz kechishidan oldin javob bo‘lib yetib keladi.
 */
export const DISPUTE_RPC_MARGIN_MS = 2_000;

export const DISPUTE_UPLOAD_MESSAGES = {
  /** Soni ko‘p yoki fayl boshqa maydonda (`files` emas). */
  FILES: `Ko‘pi bilan ${INBOUND_DISPUTE_FILES_MAX} ta fayl: JPG, PNG yoki PDF`,
  TOO_LARGE: 'Har bir fayl 10 MB gacha',
  TEXT_TOO_LONG: 'Matn juda uzun',
  /** Boshqa multer/busboy xatosi: buzilgan multipart, maydon nomi, qismlar soni. */
  MALFORMED: 'So‘rov shakli noto‘g‘ri — qayta yuboring',
} as const;
const M = DISPUTE_UPLOAD_MESSAGES;

/** Xabardagi nom: shuncha belgidan uzuni qisqartiriladi (xabar 160 belgidan oshmasin). */
const NAME_IN_MESSAGE_MAX = 60;

/** So‘rovdagi fayl nomlari (busboy qismlarni ketma-ket o‘qiydi — 10 MB xatosi oxirgisiga tegishli). */
const uploadNames = new WeakMap<object, string[]>();

export const DISPUTE_UPLOAD_OPTIONS: MulterModuleOptions = {
  limits: {
    // busboy chegaraga teng faylni ham kesadi — aynan 10 MB o‘tsin (ortig‘ini oldindan tekshiruv rad etadi)
    fileSize: PRIVATE_DOCUMENT_MAX_BYTES + 1,
    files: INBOUND_DISPUTE_FILES_MAX,
    fieldSize: DISPUTE_UPLOAD_FIELD_BYTES,
    fields: DISPUTE_UPLOAD_FIELDS_MAX,
  },
  fileFilter: (
    req: object,
    file: { originalname: string },
    accept: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    const names = uploadNames.get(req) ?? [];
    names.push(file.originalname);
    uploadNames.set(req, names);
    accept(null, true);
  },
};

const MulterFiles = FilesInterceptor(
  DISPUTE_UPLOAD_FIELD,
  INBOUND_DISPUTE_FILES_MAX,
  DISPUTE_UPLOAD_OPTIONS,
);

/**
 * Multipart o‘qish (`files` — 0…5, har biri 10 MB gacha) va uning xatolari o‘zbekcha 400 ga. Faqat multer qadami
 * tarjima qilinadi: handler, ValidationPipe va RPC xatolari o‘zgarmaydi. `@UploadedFiles()` — `req.files`.
 */
@Injectable()
export class DisputeUploadInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new MulterFiles();

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      await this.multer.intercept(context, { handle: () => of(undefined) });
    } catch (error) {
      const names = uploadNames.get(context.switchToHttp().getRequest());
      throw translateDisputeUploadError(error, names?.[names.length - 1]);
    }
    return next.handle();
  }
}

/**
 * Multer/busboy xatosi (Nest `transformException` dan keyin): 10 MB — `FILE_TOO_LARGE` (nomi bilan, agar ma’lum);
 * fayl ko‘p yoki boshqa maydonda — `details[files]`; `text` uzun — `details[text]`; qolgani (buzilgan multipart, maydon
 * nomi, qismlar soni) — umumiy 400. `lastName` — multer o‘qigan oxirgi fayl nomi (latin1 ko‘rinishida).
 */
/** busboy `Content-Type` sarlavhasini qabul qilmaganda tashlaydigan xatolar (mijoz xatosi — 400, 500 emas). */
const BUSBOY_HEADER_ERROR =
  /^(Unsupported content type|Malformed content type|Missing Content-Type)/;

export function translateDisputeUploadError(
  error: unknown,
  lastName?: string,
): unknown {
  if (error instanceof PayloadTooLargeException)
    return fileError(
      lastName === undefined
        ? M.TOO_LARGE
        : `${quotedName(lastName)} — 10 MB dan katta`,
      ErrorCode.FILE_TOO_LARGE,
    );
  const multerError =
    error instanceof Error &&
    (error as { name?: string }).name === 'MulterError';
  // busboy konstruktori (`multipart/mixed` kabi turlar) oddiy Error tashlaydi — Nest uni 400 ga aylantirmaydi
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
  const message = (error as Error).message;
  if (message === 'Field value too long - text')
    return new BadRequestException({
      message: M.TEXT_TOO_LONG,
      details: [{ field: 'text', error: M.TEXT_TOO_LONG }],
    });
  if (/^(Too many files|Unexpected field)/.test(message))
    return fileError(M.FILES, ErrorCode.VALIDATION_ERROR);
  return new BadRequestException(M.MALFORMED);
}

/** Saqlashga tayyor fayl: asl nom (UTF-8; file-service tozalaydi va kengaytmani turdan qo‘yadi) va tarkibi. */
export interface DisputeUpload {
  fileName: string;
  buffer: Buffer;
}

/**
 * Saqlashdan oldin, yuklangan tartibda (birinchi xato): bo‘sh — `FILE_REQUIRED`, 10 MB dan katta — `FILE_TOO_LARGE`, tur
 * bosh baytlardan PDF/JPEG/PNG emas (nom va brauzer MIME hisobga olinmaydi) — `FILE_TYPE_INVALID`. Hammasi 400, nom
 * xabarda. Shu tekshiruv tufayli tur xatosida file-service da egasiz fayl qolmaydi (u ham qayta tekshiradi).
 */
export function checkDisputeUploads(
  uploads: Express.Multer.File[] | undefined,
): DisputeUpload[] {
  const list = uploads ?? [];
  if (list.length > INBOUND_DISPUTE_FILES_MAX)
    throw fileError(M.FILES, ErrorCode.VALIDATION_ERROR);
  return list.map((file) => {
    const label = quotedName(file.originalname);
    const buffer = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.alloc(0);
    if (!buffer.length)
      throw fileError(`${label} — bo‘sh fayl`, ErrorCode.FILE_REQUIRED);
    if (buffer.length > PRIVATE_DOCUMENT_MAX_BYTES)
      throw fileError(`${label} — 10 MB dan katta`, ErrorCode.FILE_TOO_LARGE);
    if (!privateDocumentTypeOf(buffer.subarray(0, 16)))
      throw fileError(
        `${label} — JPG, PNG yoki PDF emas`,
        ErrorCode.FILE_TYPE_INVALID,
      );
    return { fileName: utf8Name(file.originalname), buffer };
  });
}

/** RPC `deadline` — hozirdan `RPC_TIMEOUT_MS − 2 s`. */
export const disputeRpcDeadline = (now = Date.now()) =>
  now + RPC_TIMEOUT_MS - DISPUTE_RPC_MARGIN_MS;

/**
 * file-service ga ketma-ket (`private/inbound-disputes/<postavka>/…`); navbatda diskka yozilmaydi. Biror fayl
 * saqlanmasa — oldingilari o‘chiriladi va xato o‘zgarmay qaytadi.
 */
export async function storeDisputeFiles(
  files: ClientProxy,
  shipmentId: string,
  uploads: DisputeUpload[],
): Promise<StoredInboundDisputeFile[]> {
  const stored: StoredInboundDisputeFile[] = [];
  try {
    for (const upload of uploads)
      stored.push(
        await sendRpc<StoredInboundDisputeFile>(
          files,
          { cmd: INBOUND_DISPUTE_RPC.STORE_FILE },
          new RmqRecordBuilder({
            shipmentId,
            fileName: upload.fileName,
            base64: upload.buffer.toString('base64'),
            deadline: disputeRpcDeadline(),
          })
            .setOptions({ persistent: false })
            .build(),
        ),
      );
  } catch (error) {
    await discardDisputeFiles(files, stored);
    throw error;
  }
  return stored;
}

/** E’tirozga yozilmagan fayllar qolmasin (best-effort, parallel). */
export async function discardDisputeFiles(
  files: ClientProxy,
  stored: StoredInboundDisputeFile[],
): Promise<void> {
  await Promise.allSettled(
    stored.map((file) =>
      sendRpc(
        files,
        { cmd: INBOUND_DISPUTE_RPC.REMOVE_FILE },
        { objectKey: file.objectKey },
      ),
    ),
  );
}

/**
 * Yozuv rad etilgani aniq: 4xx yoki 503 (xizmat `deadline` o‘tgach yozmadi) — fayllarni o‘chirish mumkin. 500, 504 va
 * boshqa xato — holat noma’lum (yozilgan bo‘lishi mumkin): fayllar qoladi.
 */
export function isRejected(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  const status = error.getStatus();
  return status < 500 || status === 503;
}

function fileError(message: string, errorCode: ErrorCode) {
  return new BadRequestException({
    message,
    errorCode,
    details: [{ field: 'files', error: message }],
  });
}

/** multer nomni latin1 deb o‘qiydi — kirill va ʻ buzilmasin. */
const utf8Name = (originalname: unknown) =>
  Buffer.from(String(originalname ?? ''), 'latin1').toString('utf8');

/**
 * Xabar uchun nom: yo‘lsiz, boshqaruv va yo‘nalish belgilarisiz (U+200E, U+200F, U+202A–U+202E, U+2066–U+2069),
 * 60 belgigacha; bo‘sh — «fayl».
 */
function quotedName(originalname: unknown): string {
  const name = Array.from(
    (utf8Name(originalname).split(/[\\/]/).pop() ?? '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
  const short =
    name.length > NAME_IN_MESSAGE_MAX
      ? `${name.slice(0, NAME_IN_MESSAGE_MAX - 1).join('')}…`
      : name.join('');
  return `«${short || 'fayl'}»`;
}
