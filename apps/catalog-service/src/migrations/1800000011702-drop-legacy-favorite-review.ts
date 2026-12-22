import { MigrationInterface, QueryRunner } from 'typeorm';
import { CreateFavorites1723300000000 } from './1723300000000-create-favorites';
import { AddGuestFavorites1724500800000 } from './1724500800000-add-guest-favorites';
import { CreateReviews1724846400000 } from './1724846400000-create-reviews';

/**
 * BE-70: eski xaridor sevimlilari va sharhlari — `favorite.*`, `review.*` RPC larini hech kim chaqirmaydi (gateway
 * yo‘llari BE-29 da o‘chgan, mijoz foydalanuvchi emas). `product.rating` ustuni qoladi (DTO larda bor, sukut 0).
 * PROD: yurgizishdan oldin zaxira — ma’lumot o‘chadi. Down — jadvallar bo‘sh holda avvalgi migratsiyalar bilan.
 */
export class DropLegacyFavoriteReview1800000011702 implements MigrationInterface {
  name = 'DropLegacyFavoriteReview1800000011702';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "catalog"."review"`);
    await q.query(`DROP TABLE IF EXISTS "catalog"."favorite"`);
  }

  async down(q: QueryRunner): Promise<void> {
    await new CreateFavorites1723300000000().up(q);
    await new AddGuestFavorites1724500800000().up(q);
    await new CreateReviews1724846400000().up(q);
  }
}
