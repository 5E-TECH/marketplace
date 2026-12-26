import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-60 (TZ 6.6 OMB-4, ega qarori 2026-12-23): yig‘ishda 14:00 chegarasi olib tashlandi. Eski qoida bilan 14:00 dan keyin
 * tasdiqlanib ertangi sana olgan OCHIQ vazifalar (`TO_PICK`, `PICKED`, `PACKED`) bugungi (Toshkent) ro‘yxatga ko‘chadi —
 * bu ularning tasdiqlangan kuni. Topshirilgan va bekor qilingan vazifalar, bugungi va kechikkanlar o‘zgarmaydi.
 * Takror ishga tushsa ham xavfsiz: ko‘chirilgan vazifa shartga boshqa tushmaydi.
 */
export class Be60PickDateToday1800000060000 implements MigrationInterface {
  name = 'Be60PickDateToday1800000060000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE "checkout"."fulfillment_task"
         SET "pick_date" = (now() AT TIME ZONE 'Asia/Tashkent')::date, "updated_at" = now()
       WHERE "status" IN ('TO_PICK', 'PICKED', 'PACKED')
         AND "pick_date" > (now() AT TIME ZONE 'Asia/Tashkent')::date
    `);
  }

  /** Eski sana saqlanmaydi va kerak emas: eski kod bugungi sanali vazifani ham ro‘yxatda ko‘rsatadi. */
  async down(): Promise<void> {}
}
