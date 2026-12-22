import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

/** Operator statistikasidagi sifat qismi (BE-89, TEL-12). */
export interface OperatorQualityRating {
  /** Davrda yozilgan baholarning o‘rtacha umumiy balli (0–100, 2 xona); baho yo‘q — null. */
  qualityScore: number | null;
  qualityReviews: number;
}

/**
 * BE-89: qo‘ng‘iroq sifati balli operator reytingiga (`GET /operator/stats`, OPR-7) qo‘shiladi [taklif]: davrda
 * (baho yozilgan vaqt, Toshkent davri chegaralari chaqiruvchidan) yozilgan baholarning oddiy o‘rtachasi.
 */
@Injectable()
export class CallReviewRating {
  constructor(private readonly db: DataSource) {}

  async forOperator(
    operatorId: string,
    start: Date,
    end: Date,
  ): Promise<OperatorQualityRating> {
    const [row] = (await this.db.query(
      `SELECT count(*)::int AS reviews, round(avg(total), 2)::float8 AS average
         FROM lead.call_review
        WHERE operator_id = $1 AND created_at >= $2 AND created_at < $3`,
      [operatorId, start, end],
    )) as Array<{ reviews: number; average: number | null }>;
    return {
      qualityScore:
        row?.average === null || row?.average === undefined
          ? null
          : Number(row.average),
      qualityReviews: row?.reviews ?? 0,
    };
  }
}
