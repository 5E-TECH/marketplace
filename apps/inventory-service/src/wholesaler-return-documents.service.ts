import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { DataSource } from 'typeorm';
import {
  isLeadBigintId,
  PRIVATE_DOCUMENT_MAX_BYTES,
  PRIVATE_DOCUMENT_TYPES,
  RmqClient,
  UserNamesClient,
  WHOLESALER_RETURN_ACT_FILE_KEY,
  WHOLESALER_RETURN_SIGNED_FILE_NAME_MAX,
  WHOLESALER_RETURN_SIGNED_MESSAGES,
  WholesalerReturnActDto,
  wholesalerReturnActNumber,
  WholesalerReturnActPdfInput,
  WholesalerReturnActStatus,
  WholesalerReturnSignedAttachInput,
  WholesalerReturnSignedCheckResult,
} from '@app/common';
import { PdfFile } from './inbound.service';
import {
  ACT_NOT_FOUND,
  actIdOf,
  actorIdOf,
  fieldError,
} from './wholesaler-return.input';
import { wholesalerReturnActPdf } from './wholesaler-return-pdf';
import { loadActView } from './wholesaler-return.view';

const M = WHOLESALER_RETURN_SIGNED_MESSAGES;
const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

/** Imzoli skan uchun akt holati (qulf ostida yoki oddiy o‘qish). */
interface SignableRow {
  status: WholesalerReturnActStatus;
  signedObjectKey: string | null;
}

/** Saqlangan skan — tekshirilgan. */
interface SignedFile {
  objectKey: string;
  fileName: string;
  contentType: string;
  size: number;
}

/**
 * BE-57 (§4.5, §4.7, §5, R13, R15): OT-akt hujjatlari — PDF (ombor va optovik kabineti) va imzoli skan. Skan oqimi
 * (gateway): `signed-check` (yozuvsiz) → file-service yopiq saqlash → `signed-attach` (qulf ostida hammasi qaytadan).
 * Skan o‘zgarmas: bir marta yuklanadi (R13) [taklif].
 */
@Injectable()
export class WholesalerReturnDocumentsService {
  constructor(
    private readonly dataSource: DataSource,
    @Optional()
    @Inject(RmqClient.CATALOG)
    private readonly catalog?: ClientProxy,
    @Optional() private readonly names?: UserNamesClient,
  ) {}

  /**
   * Akt PDF (TC5, TC8). `wholesalerId` berilsa (optovik kabineti) — akt shu optovikniki bo‘lsin; boshqaniki, bekor
   * qilingan yoki yo‘q — 404 «Akt topilmadi» (borligi oshkor bo‘lmaydi). Ombor — bekor qilinmagan har akt. Imzo
   * kutayotgan va topshirilgan — ikkalasi ham. Katalog va identity — tranzaksiyasiz.
   */
  async actPdf(
    input: Partial<WholesalerReturnActPdfInput> | undefined,
  ): Promise<PdfFile> {
    const id = actIdOf(input?.id);
    const owner =
      input?.wholesalerId === undefined || input?.wholesalerId === null
        ? null
        : String(input.wholesalerId);
    if (owner !== null && !isLeadBigintId(owner))
      throw new NotFoundException(ACT_NOT_FOUND);
    const act = await loadActView(this.dataSource.manager, id);
    if (
      !act ||
      act.status === WholesalerReturnActStatus.CANCELLED ||
      (owner !== null && act.wholesalerId !== owner)
    )
      throw new NotFoundException(ACT_NOT_FOUND);
    return wholesalerReturnActPdf(act, {
      catalog: this.catalog,
      names: this.names,
    });
  }

  /**
   * Skan saqlanishidan oldin (yozuvsiz): akt bor (404), topshirilgan (409 «Akt hali topshirilmagan») va skani hali
   * yo‘q (409 «Imzolangan akt allaqachon yuklangan»). Javob — fayl kaliti uchun akt ID si.
   */
  async signedCheck(
    input: { id?: unknown } | undefined,
  ): Promise<WholesalerReturnSignedCheckResult> {
    const id = actIdOf(input?.id);
    const [act] = (await this.dataSource.query(
      `SELECT status, signed_object_key AS "signedObjectKey"
         FROM inventory.wholesaler_return_act WHERE id = $1`,
      [id],
    )) as SignableRow[];
    assertSignable(act);
    return { actId: id, number: wholesalerReturnActNumber(id) };
  }

  /**
   * Saqlangan skanni aktga yozish: kirish (400 details[file]) → akt `FOR UPDATE` → `signed-check` qoidalari qaytadan →
   * `deadline` (o‘tgan bo‘lsa 503 — navbatda kechikkan buyruq yozilmaydi, gateway faylni o‘chiradi) → yozish. Takror
   * yetkazilgan buyruq (o‘sha kalit allaqachon shu aktda) — 409 o‘rniga o‘sha akt: aks holda gateway rad deb yozilgan
   * faylni o‘chirardi.
   */
  async signedAttach(
    input: Partial<Record<keyof WholesalerReturnSignedAttachInput, unknown>>,
  ): Promise<WholesalerReturnActDto> {
    const id = actIdOf(input?.id);
    const actorId = actorIdOf(input?.actorId);
    const file = signedFileOf(input, id);
    return this.dataSource.transaction(async (manager) => {
      const [act] = (await manager.query(
        `SELECT status, signed_object_key AS "signedObjectKey"
           FROM inventory.wholesaler_return_act WHERE id = $1 FOR UPDATE`,
        [id],
      )) as SignableRow[];
      if (act && act.signedObjectKey === file.objectKey)
        return (await loadActView(manager, id))!;
      assertSignable(act);
      if (!(Date.now() < Number(input?.deadline)))
        throw new ServiceUnavailableException(M.LATE);
      await manager.query(
        `UPDATE inventory.wholesaler_return_act
            SET signed_object_key = $2, signed_file_name = $3, signed_content_type = $4, signed_size = $5,
                signed_by = $6, signed_at = now(), updated_at = now()
          WHERE id = $1`,
        [
          id,
          file.objectKey,
          file.fileName,
          file.contentType,
          file.size,
          actorId,
        ],
      );
      return (await loadActView(manager, id))!;
    });
  }
}

function assertSignable(act: SignableRow | undefined): void {
  if (!act) throw new NotFoundException(ACT_NOT_FOUND);
  if (act.status !== WholesalerReturnActStatus.HANDED)
    throw new ConflictException(M.NOT_HANDED);
  if (act.signedObjectKey) throw new ConflictException(M.ALREADY_SIGNED);
}

/**
 * file-service saqlagan skan: kalit yopiq papkada va shu aktniki (`WHOLESALER_RETURN_ACT_FILE_KEY`, 1-guruh — akt ID
 * si), turi pdf/jpg/png va kengaytmasi mos, hajmi 1…10 MB, nomi bo‘sh emas, ≤ 255 va boshqaruv belgilarisiz. Aks
 * holda — 400 details[file].
 */
function signedFileOf(
  input: Partial<Record<keyof WholesalerReturnSignedAttachInput, unknown>>,
  actId: string,
): SignedFile {
  const objectKey = typeof input?.objectKey === 'string' ? input.objectKey : '';
  const contentType = String(input?.contentType ?? '');
  const size = input?.size;
  const fileName =
    typeof input?.fileName === 'string' ? input.fileName.trim() : '';
  const match = WHOLESALER_RETURN_ACT_FILE_KEY.exec(objectKey);
  if (
    !match ||
    match[1] !== actId ||
    !(PRIVATE_DOCUMENT_TYPES as readonly string[]).includes(contentType) ||
    !objectKey.endsWith(`.${EXTENSIONS[contentType]}`) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > PRIVATE_DOCUMENT_MAX_BYTES ||
    !fileName ||
    fileName.length > WHOLESALER_RETURN_SIGNED_FILE_NAME_MAX ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f-\u009f]/.test(fileName)
  )
    throw fieldError('file', M.FILE_INVALID);
  return { objectKey, fileName, contentType, size };
}
