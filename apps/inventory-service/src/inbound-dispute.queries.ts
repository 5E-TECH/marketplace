import { EntityManager } from 'typeorm';
import {
  InboundDisputeAttachmentDto,
  InboundDisputeFileSide,
  InboundDisputeStatus,
  inboundDisputeNumber,
  PrivateDocumentContentType,
  Role,
  ShipmentDisputeDto,
} from '@app/common';

/*
 * BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz o‘qish so‘rovlari — `InboundService.get` (karta) va
 * `InboundDisputeService` uchun umumiy. `inbound.service` dan import yo‘q (u shu faylni import qiladi — aylana bo‘lmasin).
 */

/** `inbound_dispute` qatori (xom: ismlarsiz, ID lar bilan). */
export interface DisputeRow {
  id: string;
  shipmentId: string;
  wholesalerId: string;
  status: InboundDisputeStatus;
  text: string;
  createdBy: string;
  createdAt: Date;
  answerText: string | null;
  answeredBy: string | null;
  answeredByRole: Role | null;
  answeredAt: Date | null;
}

export interface DisputeFileRow {
  id: string;
  disputeId: string;
  side: InboundDisputeFileSide;
  fileName: string;
  contentType: PrivateDocumentContentType;
  size: number;
}

export const DISPUTE_COLUMNS = `d.id::text, d.shipment_id::text AS "shipmentId", d.wholesaler_id::text AS "wholesalerId",
  d.status, d.text, d.created_by::text AS "createdBy", d.created_at AS "createdAt", d.answer_text AS "answerText",
  d.answered_by::text AS "answeredBy", d.answered_by_role AS "answeredByRole", d.answered_at AS "answeredAt"`;

/** Fayllar e’tiroz bo‘yicha, yuklangan tartibda (ID). */
export async function disputeFilesOf(
  manager: EntityManager,
  disputeIds: string[],
): Promise<Map<string, DisputeFileRow[]>> {
  const result = new Map<string, DisputeFileRow[]>();
  if (!disputeIds.length) return result;
  const rows = (await manager.query(
    `SELECT id::text, dispute_id::text AS "disputeId", side, file_name AS "fileName",
            content_type AS "contentType", size
       FROM inventory.inbound_dispute_file
      WHERE dispute_id = ANY($1::bigint[])
      ORDER BY id`,
    [disputeIds],
  )) as DisputeFileRow[];
  for (const row of rows) {
    const list = result.get(row.disputeId) ?? [];
    list.push(row);
    result.set(row.disputeId, list);
  }
  return result;
}

/**
 * Xom ko‘rinish: `createdBy` — optovik foydalanuvchisi, javob muallifi — `{id: xodim, name: null, role}`. Optovik
 * kabinetida gateway ID larni yashiradi (qisqa ism), xodimlar panelida to‘liq ism qo‘shadi.
 */
export function disputeDto(
  row: DisputeRow,
  files: DisputeFileRow[],
): ShipmentDisputeDto {
  const attachments = (
    side: InboundDisputeFileSide,
  ): InboundDisputeAttachmentDto[] =>
    files
      .filter((file) => file.side === side)
      .map((file) => ({
        id: file.id,
        name: file.fileName,
        contentType: file.contentType,
        size: Number(file.size),
      }));
  return {
    id: row.id,
    number: inboundDisputeNumber(row.id),
    status: row.status,
    text: row.text,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    createdByName: null,
    attachments: attachments(InboundDisputeFileSide.WHOLESALER),
    // CHECK: `ANSWERED` da javob maydonlari to‘liq
    answer:
      row.status === InboundDisputeStatus.ANSWERED && row.answerText !== null
        ? {
            text: row.answerText,
            at: row.answeredAt!,
            author: {
              id: row.answeredBy,
              name: null,
              role: row.answeredByRole,
            },
            attachments: attachments(InboundDisputeFileSide.STAFF),
            // akt tuzatish oqimi yo‘q [taklif]
            actChanged: false,
          }
        : null,
  };
}

/** Postavka kartasidagi e’tiroz (bitta aktga bittadan ko‘p emas); yo‘q — null. */
export async function loadShipmentDispute(
  manager: EntityManager,
  shipmentId: string,
): Promise<ShipmentDisputeDto | null> {
  const [row] = (await manager.query(
    `SELECT ${DISPUTE_COLUMNS} FROM inventory.inbound_dispute d WHERE d.shipment_id = $1`,
    [shipmentId],
  )) as DisputeRow[];
  if (!row) return null;
  return disputeDto(
    row,
    (await disputeFilesOf(manager, [row.id])).get(row.id) ?? [],
  );
}
