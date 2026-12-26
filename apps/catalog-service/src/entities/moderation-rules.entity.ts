import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import {
  BaseEntity,
  ModerationCheckCode,
  ModerationCheckScope,
  ModerationRulePlace,
} from '@app/common';

/**
 * BE-64 (ADM-1, EQ-10): taqiqlangan tovar turi — nom, sabab, manba hujjati. Toifaga bog‘lansa, shu toifa va ichki
 * toifalardagi mahsulot moderatsiyada belgi bilan chiqadi. O‘chirish yumshoq (`is_deleted`, kim va qachon).
 */
@Entity('banned_item')
export class BannedItem extends BaseEntity {
  @Column({ type: 'varchar', length: 255 })
  name: string;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'source_document', type: 'varchar', length: 500 })
  sourceDocument: string;

  /** BE-25 (FE-45): «Nimalar kiradi». */
  @Column({ type: 'varchar', length: 500, nullable: true })
  scope: string | null;

  @Column({ name: 'category_id', type: 'bigint', nullable: true })
  categoryId: string | null;

  @Column({ name: 'created_by', type: 'bigint', nullable: true })
  createdById: string | null;

  @Column({ name: 'updated_by', type: 'bigint', nullable: true })
  updatedById: string | null;

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  @Column({ name: 'deleted_by', type: 'bigint', nullable: true })
  deletedById: string | null;
}

/**
 * BE-64 (TZ 8 «Reklama va BAD», EQ-10): mahsulot tasdig‘idagi tekshiruv bandi. `code` — tizim bandi (o‘chirilmaydi,
 * doirasi o‘zgarmaydi); admin qo‘shgani — null.
 */
@Entity('moderation_check_item')
export class ModerationCheckItem extends BaseEntity {
  @Column({ type: 'varchar', length: 40, nullable: true })
  code: ModerationCheckCode | null;

  @Column({ type: 'varchar', length: 255 })
  title: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'varchar', length: 10 })
  scope: ModerationCheckScope;

  @Column({ name: 'sort_order', type: 'integer', default: 0 })
  sortOrder: number;

  /** BE-25 (FE-45): qayerda tekshiriladi; mahsulot tasdig‘ida faqat `PRODUCT` li bandlar majburiy. */
  @Column({
    type: 'varchar',
    length: 10,
    array: true,
    default: () => "'{PRODUCT}'",
  })
  places: ModerationRulePlace[];

  @Column({ name: 'created_by', type: 'bigint', nullable: true })
  createdById: string | null;

  @Column({ name: 'updated_by', type: 'bigint', nullable: true })
  updatedById: string | null;

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  @Column({ name: 'deleted_by', type: 'bigint', nullable: true })
  deletedById: string | null;
}

/** Belgilangan band (tasdiq paytidagi matni bilan — keyin band tahrirlansa ham yozuv o‘zgarmaydi). */
export interface CheckedItemSnapshot {
  id: string;
  code: ModerationCheckCode | null;
  title: string;
  scope: ModerationCheckScope;
}

/** BE-64: mahsulot tasdig‘ida o‘tilgan tekshiruv ro‘yxati (faqat qo‘shiladi). */
@Entity('product_moderation_check')
@Index('idx_catalog_product_moderation_check_product', ['productId'])
export class ProductModerationCheck {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ name: 'product_id', type: 'bigint' })
  productId: string;

  @Column({ name: 'actor_id', type: 'bigint', nullable: true })
  actorId: string | null;

  /** Mahsulot BAD edimi (o‘z belgisi yoki toifasi) — qaysi bandlar majburiy bo‘lgani. */
  @Column({ name: 'is_bad', type: 'boolean' })
  isBad: boolean;

  @Column({ type: 'jsonb' })
  items: CheckedItemSnapshot[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
