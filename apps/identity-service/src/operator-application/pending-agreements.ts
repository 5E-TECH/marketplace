import type { DataSource } from 'typeorm';
import { OPERATOR_DOCUMENTS, OperatorPendingAgreementDto } from '@app/common';

/** E’lon qilingan (matni bor) joriy versiyasi hali qabul qilinmagan operator hujjatlari. */
export async function pendingOperatorAgreements(
  db: Pick<DataSource, 'query'>,
  userId: string,
): Promise<OperatorPendingAgreementDto[]> {
  return (await db.query(
    `SELECT c.type, c.version FROM (
       SELECT DISTINCT ON (type) type, version, sections FROM identity.legal_document
        WHERE type = ANY($2) AND (effective_at IS NULL OR effective_at <= now())
        ORDER BY type, COALESCE(effective_at, created_at) DESC, id DESC) AS c
      WHERE jsonb_array_length(c.sections) > 0
        AND NOT EXISTS (SELECT 1 FROM identity.user_agreement a
                         WHERE a.user_id = $1 AND a.type = c.type AND a.version = c.version)`,
    [String(userId), OPERATOR_DOCUMENTS],
  )) as OperatorPendingAgreementDto[];
}
