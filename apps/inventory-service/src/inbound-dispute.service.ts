import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import {
  AdminShipmentDisputeDto,
  AdminShipmentDisputePageDto,
  INBOUND_DISPUTE_ANSWER_MAX,
  INBOUND_DISPUTE_ANSWER_ROLES,
  INBOUND_DISPUTE_FILE_KEY,
  INBOUND_DISPUTE_FILE_NAME_MAX,
  INBOUND_DISPUTE_FILES_MAX,
  INBOUND_DISPUTE_MESSAGES,
  INBOUND_DISPUTE_TEXT_MAX,
  InboundDisputeFileRecord,
  InboundDisputeFileSide,
  InboundDisputeStatus,
  inboundDisputeNumber,
  inboundDisputeUntil,
  InboundShipmentStatus,
  isLeadBigintId,
  PRIVATE_DOCUMENT_MAX_BYTES,
  PRIVATE_DOCUMENT_TYPES,
  Role,
  ShipmentDisputeDto,
  StoredInboundDisputeFile,
} from '@app/common';
import {
  DISPUTE_COLUMNS,
  DisputeRow,
  disputeDto,
  disputeFilesOf,
  loadShipmentDispute,
} from './inbound-dispute.queries';
import { shipmentNumber } from './inbound.service';
import {
  recordInboundDisputeAnswered,
  recordInboundDisputeOpened,
} from './inventory.helpers';

const M = INBOUND_DISPUTE_MESSAGES;
const ACT_STATUSES: readonly InboundShipmentStatus[] = [
  InboundShipmentStatus.RECEIVED,
  InboundShipmentStatus.DISCREPANCY,
];
const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

const fieldError = (field: string, error: string) =>
  new BadRequestException({ message: error, details: [{ field, error }] });

interface AdminDisputeRow extends DisputeRow {
  shipmentStatus: InboundShipmentStatus;
  receivedAt: Date | null;
}

/** Admin ro‘yxati va javob natijasi: e’tiroz + postavka holati va akt payti. */
const ADMIN_DISPUTE_SELECT = `SELECT ${DISPUTE_COLUMNS}, s.status AS "shipmentStatus",
  s.received_at AS "receivedAt"
  FROM inventory.inbound_dispute d
  JOIN inventory.inbound_shipment s ON s.id = d.shipment_id`;

/**
 * BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz. Tekshiruv tartibi — frontend mock bilan bir xil: postavka (o‘ziniki,
 * aks holda 404) → akt bor (`RECEIVED`/`DISCREPANCY`, 409) → takror yo‘q (409) → muddat (akt + 14 kun, 409 [taklif]) →
 * matn (400). Gateway fayllarni saqlashdan oldin `check` (yozuvsiz), keyin `create` — postavka qatori `FOR UPDATE`
 * ostida hammasi qaytadan (bir vaqtdagi ikki so‘rovdan biri o‘tadi; UNIQUE — ikkinchi qavat). Javob — admin yoki
 * superadmin, bitta va yakuniy; e’tiroz qatori qulflanadi. Akt o‘zgarmaydi (`actChanged` doim false). Takror
 * yetkazilgan `create`/`answer` (o‘sha fayl kalitlari bilan) — 409 o‘rniga o‘sha natija, qayta yozilmaydi.
 */
@Injectable()
export class InboundDisputeService {
  constructor(private readonly dataSource: DataSource) {}

  /** Fayllar saqlanishidan oldin: `create` bilan bir xil xatolar, hech narsa yozilmaydi. */
  async check(input: {
    shipmentId: string;
    wholesalerId: string;
    text: unknown;
  }): Promise<{ shipmentId: string }> {
    const shipmentId = shipmentIdOf(input?.shipmentId);
    const wholesalerId = wholesalerIdOf(input?.wholesalerId);
    await this.disputable(this.dataSource.manager, shipmentId, wholesalerId);
    disputeText(input?.text);
    return { shipmentId };
  }

  /**
   * E’tiroz va optovik fayllari (file-service saqlagan) bitta tranzaksiyada, outbox bilan. `deadline` — gateway shu
   * paytgacha kutadi: navbatda kechikkan buyruq yozilmaydi (503), gateway fayllarni o‘chiradi.
   *
   * Takror yetkazilgan buyruq (yozilgan, javob yo‘qolgan, o‘sha xabar qayta keldi): e’tiroz bor va kamida bitta fayl
   * bilan kelgan hamma kalit allaqachon shu e’tirozning optovik fayli — 409 o‘rniga o‘sha e’tiroz (yozuv va hodisa
   * yo‘q; muddat va `deadline` tekshirilmaydi). Aks holda gateway 409 ni rad deb fayllarni o‘chirardi — ular esa
   * yozilgan e’tirozniki.
   */
  async create(input: {
    shipmentId: string;
    wholesalerId: string;
    actorId: string;
    text: unknown;
    files?: unknown;
    deadline: number;
  }): Promise<ShipmentDisputeDto> {
    const shipmentId = shipmentIdOf(input?.shipmentId);
    const wholesalerId = wholesalerIdOf(input?.wholesalerId);
    const actorId = actorIdOf(input?.actorId);
    try {
      return await this.dataSource.transaction(async (manager) => {
        const replay = await this.disputable(
          manager,
          shipmentId,
          wholesalerId,
          true,
          input?.files,
        );
        if (replay) return (await loadShipmentDispute(manager, shipmentId))!;
        const text = disputeText(input?.text);
        const files = storedFiles(input?.files, shipmentId);
        onTime(input?.deadline);
        const [row] = (await manager.query(
          `INSERT INTO inventory.inbound_dispute (shipment_id, wholesaler_id, text, status, created_by)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id::text, created_at AS "createdAt"`,
          [shipmentId, wholesalerId, text, InboundDisputeStatus.OPEN, actorId],
        )) as Array<{ id: string; createdAt: Date }>;
        await insertFiles(
          manager,
          row.id,
          InboundDisputeFileSide.WHOLESALER,
          actorId,
          files,
        );
        await recordInboundDisputeOpened(manager, {
          disputeId: row.id,
          number: inboundDisputeNumber(row.id),
          shipmentId,
          shipmentNumber: shipmentNumber(shipmentId),
          wholesalerId,
          files: files.length,
          createdAt: new Date(row.createdAt).toISOString(),
        });
        const dispute = await loadShipmentDispute(manager, shipmentId);
        // yozish paytida kechikdi — gateway allaqachon voz kechgan bo‘lishi mumkin: hammasi qaytariladi
        onTime(input?.deadline);
        return dispute!;
      });
    } catch (error) {
      if (uniqueViolation(error, 'uq_inventory_inbound_dispute_shipment'))
        throw new ConflictException(M.DUPLICATE);
      if (uniqueViolation(error, 'uq_inventory_inbound_dispute_file_key'))
        throw fieldError('files', M.FILES_INVALID);
      throw error;
    }
  }

  /** Javob fayllari saqlanishidan oldin: `answer` bilan bir xil xatolar, yozuvsiz. */
  async answerCheck(input: {
    shipmentId: string;
    text: unknown;
  }): Promise<{ shipmentId: string; disputeId: string }> {
    const shipmentId = shipmentIdOf(input?.shipmentId);
    const dispute = await this.answerable(this.dataSource.manager, shipmentId);
    answerText(input?.text);
    return { shipmentId, disputeId: dispute.id };
  }

  /**
   * Javob — faqat ADMIN, SUPERADMIN; e’tiroz qatori qulflanadi, ikkinchi javob — 409. Takror yetkazilgan javob
   * (e’tiroz `ANSWERED`, kamida bitta fayl va hamma kalit allaqachon shu e’tirozning xodim fayli) — 409 o‘rniga o‘sha
   * natija, yozuv va hodisa yo‘q (`create` dagi kabi: gateway yozilgan fayllarni o‘chirmasin).
   */
  async answer(input: {
    shipmentId: string;
    actorId: string;
    actorRole: Role;
    text: unknown;
    files?: unknown;
    deadline: number;
  }): Promise<AdminShipmentDisputeDto> {
    const shipmentId = shipmentIdOf(input?.shipmentId);
    const actorId = actorIdOf(input?.actorId);
    const actorRole = input?.actorRole;
    if (!INBOUND_DISPUTE_ANSWER_ROLES.includes(actorRole))
      throw fieldError(
        'actorRole',
        'E’tirozga faqat admin yoki superadmin javob beradi',
      );
    try {
      return await this.dataSource.transaction(async (manager) => {
        const dispute = await this.answerable(
          manager,
          shipmentId,
          true,
          input?.files,
        );
        if (dispute.replay) return this.adminDispute(manager, dispute.id);
        const text = answerText(input?.text);
        const files = storedFiles(input?.files, shipmentId);
        onTime(input?.deadline);
        const [[updated]] = (await manager.query(
          `UPDATE inventory.inbound_dispute
              SET status = $2, answer_text = $3, answered_by = $4, answered_by_role = $5, answered_at = now(),
                  updated_at = now()
            WHERE id = $1 AND status = $6
           RETURNING answered_at AS "answeredAt", wholesaler_id::text AS "wholesalerId"`,
          [
            dispute.id,
            InboundDisputeStatus.ANSWERED,
            text,
            actorId,
            actorRole,
            InboundDisputeStatus.OPEN,
          ],
        )) as [Array<{ answeredAt: Date; wholesalerId: string }>, number];
        if (!updated) throw new ConflictException(M.ALREADY_ANSWERED);
        await insertFiles(
          manager,
          dispute.id,
          InboundDisputeFileSide.STAFF,
          actorId,
          files,
        );
        await recordInboundDisputeAnswered(manager, {
          disputeId: dispute.id,
          number: inboundDisputeNumber(dispute.id),
          shipmentId,
          shipmentNumber: shipmentNumber(shipmentId),
          wholesalerId: updated.wholesalerId,
          answeredAt: new Date(updated.answeredAt).toISOString(),
        });
        const result = await this.adminDispute(manager, dispute.id);
        onTime(input?.deadline);
        return result;
      });
    } catch (error) {
      if (uniqueViolation(error, 'uq_inventory_inbound_dispute_file_key'))
        throw fieldError('files', M.FILES_INVALID);
      throw error;
    }
  }

  /** Admin ro‘yxati: holat va optovik bo‘yicha; filtrsiz — ochiqlari tepada, keyin yangisi. Ismlar — gateway da. */
  async list(input: {
    status?: string | null;
    wholesalerId?: string | null;
    page?: number;
    limit?: number;
  }): Promise<AdminShipmentDisputePageDto> {
    const status = input?.status ?? null;
    if (
      status !== null &&
      !Object.values<string>(InboundDisputeStatus).includes(status)
    )
      throw fieldError(
        'status',
        `status — ${Object.values(InboundDisputeStatus).join(', ')} dan biri`,
      );
    const wholesalerId =
      input?.wholesalerId === undefined || input?.wholesalerId === null
        ? null
        : String(input.wholesalerId);
    if (wholesalerId !== null && !isLeadBigintId(wholesalerId))
      throw fieldError(
        'wholesalerId',
        'wholesalerId musbat son bo‘lishi kerak',
      );
    const page = Number(input?.page ?? 1);
    if (!Number.isSafeInteger(page) || page < 1)
      throw fieldError('page', 'page — musbat butun son');
    const limit = Number(input?.limit ?? 20);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw fieldError('limit', 'limit — 1 dan 100 gacha butun son');

    const where = `($1::text IS NULL OR d.status = $1::text)
       AND ($2::bigint IS NULL OR d.wholesaler_id = $2::bigint)`;
    const [{ total }] = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS total FROM inventory.inbound_dispute d WHERE ${where}`,
      [status, wholesalerId],
    )) as Array<{ total: number }>;
    const rows = (await this.dataSource.query(
      `${ADMIN_DISPUTE_SELECT}
        WHERE ${where}
        ORDER BY (d.status = '${InboundDisputeStatus.OPEN}') DESC, d.id DESC
        LIMIT $3 OFFSET $4`,
      [status, wholesalerId, limit, (page - 1) * limit],
    )) as AdminDisputeRow[];
    return {
      items: await this.adminDisputes(this.dataSource.manager, rows),
      total: Number(total),
      page,
      limit,
    };
  }

  /**
   * E’tiroz fayli (ikkala tomon). `shipmentId`, `wholesalerId` berilsa — mos kelishi shart (boshqa postavka yoki
   * optovikniki — 404, borligi oshkor qilinmaydi). Imzolangan havola faqat `fileId` bilan chaqiradi.
   */
  async file(input: {
    fileId: string;
    shipmentId?: string;
    wholesalerId?: string;
  }): Promise<InboundDisputeFileRecord> {
    const notFound = () => new NotFoundException(M.FILE_NOT_FOUND);
    const fileId = String(input?.fileId ?? '');
    if (!isLeadBigintId(fileId)) throw notFound();
    const scope = (value: unknown): string | null => {
      if (value === undefined) return null;
      const id = String(value ?? '');
      // kalit bor, lekin noto‘g‘ri — cheklovsiz o‘qishga aylanmasin
      if (!isLeadBigintId(id)) throw notFound();
      return id;
    };
    const shipmentId = scope(input?.shipmentId);
    const wholesalerId = scope(input?.wholesalerId);
    const [row] = (await this.dataSource.query(
      `SELECT f.id::text, f.dispute_id::text AS "disputeId", d.shipment_id::text AS "shipmentId",
              d.wholesaler_id::text AS "wholesalerId", f.side, f.object_key AS "objectKey",
              f.file_name AS "fileName", f.content_type AS "contentType", f.size
         FROM inventory.inbound_dispute_file f
         JOIN inventory.inbound_dispute d ON d.id = f.dispute_id
        WHERE f.id = $1
          AND ($2::bigint IS NULL OR d.shipment_id = $2::bigint)
          AND ($3::bigint IS NULL OR d.wholesaler_id = $3::bigint)`,
      [fileId, shipmentId, wholesalerId],
    )) as InboundDisputeFileRecord[];
    if (!row) throw notFound();
    return { ...row, size: Number(row.size) };
  }

  /**
   * Postavka o‘ziniki, akt bor, e’tiroz yo‘q, muddat o‘tmagan. `lock` — `create` da qator qulflanadi. `files` —
   * `create` ga kelgan fayllar: e’tiroz bor va bu takror yetkazilgan buyruq bo‘lsa — `true` (409 emas; takror bosqichida,
   * muddatdan oldin — muddat keyin o‘tgan bo‘lsa ham). Qolgan hamma holatda — `false`.
   */
  private async disputable(
    manager: EntityManager,
    shipmentId: string,
    wholesalerId: string,
    lock = false,
    files?: unknown,
  ): Promise<boolean> {
    const [shipment] = (await manager.query(
      `SELECT status, wholesaler_id::text AS "wholesalerId", received_at AS "receivedAt"
         FROM inventory.inbound_shipment WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [shipmentId],
    )) as Array<{
      status: InboundShipmentStatus;
      wholesalerId: string;
      receivedAt: Date | null;
    }>;
    if (!shipment || shipment.wholesalerId !== wholesalerId)
      throw new NotFoundException(M.SHIPMENT_NOT_FOUND);
    if (!ACT_STATUSES.includes(shipment.status))
      throw new ConflictException(M.NOT_RECEIVED);
    const [existing] = (await manager.query(
      'SELECT id::text FROM inventory.inbound_dispute WHERE shipment_id = $1',
      [shipmentId],
    )) as Array<{ id: string }>;
    if (existing) {
      if (
        await replayed(
          manager,
          existing.id,
          InboundDisputeFileSide.WHOLESALER,
          files,
        )
      )
        return true;
      throw new ConflictException(M.DUPLICATE);
    }
    const until = inboundDisputeUntil(shipment.receivedAt);
    if (!until || Date.now() >= until.getTime())
      throw new ConflictException(M.WINDOW_PASSED);
    return false;
  }

  /**
   * Postavka bor, e’tiroz bor va hali javobsiz. `lock` — `answer` da e’tiroz qatori qulflanadi. `files` — `answer` ga
   * kelgan fayllar: e’tiroz javobli va bu takror yetkazilgan javob bo‘lsa — `replay: true` (409 emas).
   */
  private async answerable(
    manager: EntityManager,
    shipmentId: string,
    lock = false,
    files?: unknown,
  ): Promise<{ id: string; replay: boolean }> {
    const [shipment] = (await manager.query(
      'SELECT id FROM inventory.inbound_shipment WHERE id = $1',
      [shipmentId],
    )) as Array<{ id: string }>;
    if (!shipment) throw new NotFoundException(M.SHIPMENT_NOT_FOUND);
    const [dispute] = (await manager.query(
      `SELECT id::text, status FROM inventory.inbound_dispute WHERE shipment_id = $1${lock ? ' FOR UPDATE' : ''}`,
      [shipmentId],
    )) as Array<{ id: string; status: InboundDisputeStatus }>;
    if (!dispute) throw new NotFoundException(M.DISPUTE_NOT_FOUND);
    if (dispute.status !== InboundDisputeStatus.OPEN) {
      if (
        dispute.status === InboundDisputeStatus.ANSWERED &&
        (await replayed(
          manager,
          dispute.id,
          InboundDisputeFileSide.STAFF,
          files,
        ))
      )
        return { id: dispute.id, replay: true };
      throw new ConflictException(M.ALREADY_ANSWERED);
    }
    return { id: dispute.id, replay: false };
  }

  /** Bitta e’tirozning admin ko‘rinishi (javob natijasi). */
  private async adminDispute(
    manager: EntityManager,
    disputeId: string,
  ): Promise<AdminShipmentDisputeDto> {
    const [result] = await this.adminDisputes(
      manager,
      (await manager.query(`${ADMIN_DISPUTE_SELECT} WHERE d.id = $1`, [
        disputeId,
      ])) as AdminDisputeRow[],
    );
    return result;
  }

  /** Admin ko‘rinishi: fayllar va postavka qatorlari yig‘indisi (e’lon, kelgan, brak) — sahifaga ikki so‘rov. */
  private async adminDisputes(
    manager: EntityManager,
    rows: AdminDisputeRow[],
  ): Promise<AdminShipmentDisputeDto[]> {
    if (!rows.length) return [];
    const files = await disputeFilesOf(
      manager,
      rows.map((row) => row.id),
    );
    const sums = new Map(
      (
        (await manager.query(
          `SELECT shipment_id::text AS "shipmentId", COALESCE(SUM(declared_qty), 0)::int AS "declaredQty",
                  COALESCE(SUM(received_qty), 0)::int AS "receivedQty",
                  COALESCE(SUM(defective_qty), 0)::int AS "defectiveQty"
             FROM inventory.inbound_shipment_item
            WHERE shipment_id = ANY($1::bigint[])
            GROUP BY shipment_id`,
          [[...new Set(rows.map((row) => row.shipmentId))]],
        )) as Array<{
          shipmentId: string;
          declaredQty: number;
          receivedQty: number;
          defectiveQty: number;
        }>
      ).map((sum) => [sum.shipmentId, sum]),
    );
    return rows.map((row) => {
      const sum = sums.get(row.shipmentId);
      return {
        ...disputeDto(row, files.get(row.id) ?? []),
        shipmentId: row.shipmentId,
        shipmentNumber: shipmentNumber(row.shipmentId),
        shipmentStatus: row.shipmentStatus,
        wholesalerId: row.wholesalerId,
        wholesalerName: null,
        actAt: row.receivedAt,
        declaredQty: Number(sum?.declaredQty ?? 0),
        receivedQty: Number(sum?.receivedQty ?? 0),
        defectiveQty: Number(sum?.defectiveQty ?? 0),
      };
    });
  }
}

function shipmentIdOf(value: unknown): string {
  const id = String(value ?? '');
  if (!isLeadBigintId(id))
    throw new BadRequestException('Postavka ID si noto‘g‘ri');
  return id;
}

function wholesalerIdOf(value: unknown): string {
  const id = String(value ?? '');
  if (!isLeadBigintId(id))
    throw fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
  return id;
}

function actorIdOf(value: unknown): string {
  const id = String(value ?? '');
  if (!isLeadBigintId(id))
    throw fieldError('actorId', 'Foydalanuvchi ID si noto‘g‘ri');
  return id;
}

/**
 * Qator oxiri `\n` ga keltiriladi: brauzer multipart matn maydonidagi har `\n` ni `\r\n` qilib yuboradi — aks holda
 * 1000 belgili matn N ta qator bilan 1000 + N bo‘lib, chegaradan o‘tmay qoladi; yolg‘iz `\r` ham `\n`. Keyin NUL olib
 * tashlanadi (PostgreSQL qabul qilmaydi), bo‘shliqlar qirqiladi; saqlanadigani — shu matn. Matn emas — bo‘sh kabi.
 */
function textOf(
  value: unknown,
  max: number,
  required: string,
  tooLong: string,
): string {
  const text =
    typeof value === 'string'
      ? value
          .replace(/\r\n?/g, '\n')
          // eslint-disable-next-line no-control-regex
          .replace(/\u0000/g, '')
          .trim()
      : '';
  if (!text) throw fieldError('text', required);
  if (text.length > max) throw fieldError('text', tooLong);
  return text;
}

const disputeText = (value: unknown) =>
  textOf(value, INBOUND_DISPUTE_TEXT_MAX, M.TEXT_REQUIRED, M.TEXT_TOO_LONG);

const answerText = (value: unknown) =>
  textOf(
    value,
    INBOUND_DISPUTE_ANSWER_MAX,
    M.ANSWER_REQUIRED,
    M.ANSWER_TOO_LONG,
  );

/**
 * file-service saqlagan fayllar (ichki ma’lumot, foydalanuvchi emas): 0…5, kalit shu postavka papkasida va kengaytmasi
 * turga mos, tur PDF/JPEG/PNG, hajm 1 bayt … 10 MB, nom 1…160 belgi, boshqaruv belgisiz, takrorsiz. Aks holda — 400.
 */
function storedFiles(
  value: unknown,
  shipmentId: string,
): StoredInboundDisputeFile[] {
  const invalid = () => fieldError('files', M.FILES_INVALID);
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > INBOUND_DISPUTE_FILES_MAX)
    throw invalid();
  const keys = new Set<string>();
  return value.map((item: unknown): StoredInboundDisputeFile => {
    const file = (item ?? {}) as Record<string, unknown>;
    const objectKey = typeof file.objectKey === 'string' ? file.objectKey : '';
    const contentType = String(file.contentType ?? '');
    const size = file.size;
    const fileName =
      typeof file.fileName === 'string' ? file.fileName.trim() : '';
    const match = INBOUND_DISPUTE_FILE_KEY.exec(objectKey);
    if (
      !match ||
      match[1] !== shipmentId ||
      keys.has(objectKey) ||
      !(PRIVATE_DOCUMENT_TYPES as readonly string[]).includes(contentType) ||
      !objectKey.endsWith(`.${EXTENSIONS[contentType]}`) ||
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > PRIVATE_DOCUMENT_MAX_BYTES ||
      !fileName ||
      fileName.length > INBOUND_DISPUTE_FILE_NAME_MAX ||
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f]/.test(fileName)
    )
      throw invalid();
    keys.add(objectKey);
    return {
      objectKey,
      fileName,
      contentType: contentType as StoredInboundDisputeFile['contentType'],
      size,
    };
  });
}

/**
 * Takror yetkazilgan buyruqmi: kamida bitta fayl va kelgan hamma kalit allaqachon shu e’tirozning shu tomonidagi fayli.
 * Kalitlar har yuklashda yangi (UUID): bir vaqtdagi boshqa so‘rov (boshqa kalitlar) yoki qisman mos kelgani takror
 * emas — 409 qoladi, gateway o‘z fayllarini o‘chiradi. Faylsiz takror ham 409 (gateway o‘chiradigan narsa yo‘q).
 */
async function replayed(
  manager: EntityManager,
  disputeId: string,
  side: InboundDisputeFileSide,
  files: unknown,
): Promise<boolean> {
  const keys = objectKeysOf(files);
  if (!keys.length) return false;
  const [{ found }] = (await manager.query(
    `SELECT count(*)::int AS found FROM inventory.inbound_dispute_file
      WHERE dispute_id = $1 AND side = $2 AND object_key = ANY($3::text[])`,
    [disputeId, side, keys],
  )) as Array<{ found: number }>;
  return Number(found) === keys.length;
}

/** Kelgan fayllar kalitlari (takrorsiz); massiv emas, bo‘sh yoki kalitsiz element bor — bo‘sh (takror emas). */
function objectKeysOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) return [];
  const keys = new Set<string>();
  for (const item of value) {
    const key = (item as { objectKey?: unknown } | null)?.objectKey;
    if (typeof key !== 'string' || !key) return [];
    keys.add(key);
  }
  return [...keys];
}

async function insertFiles(
  manager: EntityManager,
  disputeId: string,
  side: InboundDisputeFileSide,
  actorId: string,
  files: StoredInboundDisputeFile[],
): Promise<void> {
  // yuklangan tartib — ID tartibi (kartada shu tartibda)
  for (const file of files)
    await manager.query(
      `INSERT INTO inventory.inbound_dispute_file
              (dispute_id, side, object_key, file_name, content_type, size, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        disputeId,
        side,
        file.objectKey,
        file.fileName,
        file.contentType,
        file.size,
        actorId,
      ],
    );
}

/** Gateway shu paytgacha kutadi (epoch ms); o‘tgan yoki yo‘q — 503 (gateway fayllarni o‘chiradi). */
function onTime(deadline: unknown): void {
  if (!(Date.now() < Number(deadline)))
    throw new ServiceUnavailableException(M.LATE);
}

function uniqueViolation(error: unknown, constraint: string): boolean {
  const driver =
    error instanceof QueryFailedError
      ? (error.driverError as { code?: string; constraint?: string })
      : null;
  return driver?.code === '23505' && driver.constraint === constraint;
}
