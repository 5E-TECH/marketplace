import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-81: YaTT operatorga BE-45/BE-51 bonuslari yozilmaydi — haqini moliya har buyurtma uchun yozadi. Yangi bonus ish turi
 * identity dan aniqlanguncha `employment_checked = false` bo‘lib turadi va hisobga kirmaydi; YaTT niki o‘chiriladi. Mavjud
 * va eski lead-service yozgan bonuslar — tekshirilgan (sukut).
 */
export class Be81BonusEmployment1800000140081 implements MigrationInterface {
  name = 'Be81BonusEmployment1800000140081';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "lead"."operator_bonus" ADD COLUMN "employment_checked" BOOLEAN NOT NULL DEFAULT true`,
    );
    await q.query(`
      CREATE INDEX "idx_lead_operator_bonus_unchecked" ON "lead"."operator_bonus" ("id")
        WHERE NOT "employment_checked"
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // aniqlanmaganlar shtatdagi operatorniki bo‘lib qoladi (BE-51 qoidasi)
    await q.query(`DROP INDEX "lead"."idx_lead_operator_bonus_unchecked"`);
    await q.query(
      `ALTER TABLE "lead"."operator_bonus" DROP COLUMN "employment_checked"`,
    );
  }
}
