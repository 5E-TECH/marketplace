import { Column, Entity, Index } from 'typeorm';
import {
  AffiliateStreamStatus,
  BaseEntity,
  StreamDistributionMode,
  StreamTemplate,
} from '@app/common';

/** Sotuvchi sahifasi (oqim): bitta sotuvchi, bitta mahsulot, unikal kod (T3, SOT-3). */
@Entity('stream')
@Index('uq_lead_stream_code', ['code'], { unique: true })
@Index('idx_lead_stream_affiliate', ['affiliateId'])
export class Stream extends BaseEntity {
  @Column({ type: 'varchar', length: 32 })
  code: string;

  /** Sahifa yaratilganda bog‘lanadi, keyin o‘zgarmaydi (SOT-3). */
  @Column({ name: 'affiliate_id', type: 'bigint' })
  affiliateId: string;

  @Column({ name: 'product_id', type: 'bigint' })
  productId: string;

  /** So‘m; tasdiqlangan narxdan +10% gacha (NRX-4), tekshiruv BE-11 da. */
  @Column({ name: 'sale_price', type: 'bigint' })
  salePrice: string;

  @Column({
    type: 'varchar',
    length: 10,
    default: AffiliateStreamStatus.ACTIVE,
  })
  status: AffiliateStreamStatus;

  @Column({ type: 'varchar', length: 10, default: StreamTemplate.STANDART })
  template: StreamTemplate;

  @Column({ type: 'varchar', length: 255, nullable: true })
  sub1: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  sub2: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  sub3: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  sub4: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  sub5: string | null;

  @Column({
    name: 'meta_pixel_id',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  metaPixelId: string | null;

  @Column({
    name: 'tiktok_pixel_id',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  tiktokPixelId: string | null;

  @Column({ name: 'postback_url', type: 'text', nullable: true })
  postbackUrl: string | null;

  /** AES-GCM bilan shifrlangan; javobda qaytmaydi (BE-11). */
  @Column({ name: 'postback_secret_enc', type: 'text', nullable: true })
  postbackSecretEnc: string | null;

  /** AES-GCM bilan shifrlangan; javobda qaytmaydi (BE-11). */
  @Column({ name: 'capi_token_enc', type: 'text', nullable: true })
  capiTokenEnc: string | null;

  /** Postback siri saqlangan vaqt (FE-28 §7); sir o‘chirilsa bo‘sh. */
  @Column({
    name: 'postback_secret_set_at',
    type: 'timestamptz',
    nullable: true,
  })
  postbackSecretSetAt: Date | null;

  /** CAPI tokeni saqlangan vaqt (FE-28 §7); token o‘chirilsa bo‘sh. */
  @Column({ name: 'capi_token_set_at', type: 'timestamptz', nullable: true })
  capiTokenSetAt: Date | null;

  /** BE-111: TikTok Events API tokeni, AES-GCM bilan shifrlangan; javobda qaytmaydi. */
  @Column({ name: 'tiktok_token_enc', type: 'text', nullable: true })
  tiktokTokenEnc: string | null;

  /** TikTok tokeni saqlangan vaqt; token o‘chirilsa bo‘sh. */
  @Column({ name: 'tiktok_token_set_at', type: 'timestamptz', nullable: true })
  tiktokTokenSetAt: Date | null;

  /** Firibgarlik markazi sahifani to‘xtatgan vaqt (BE-35). Sotuvchi bloki olinganda bunday sahifa qayta ochilmaydi. */
  @Column({ name: 'fraud_stopped_at', type: 'timestamptz', nullable: true })
  fraudStoppedAt: Date | null;

  /** Admin sahifani sabab bilan to‘xtatgan vaqt (BE-55). Belgi bor sahifa blok olinganda qayta ochilmaydi. */
  @Column({ name: 'admin_stopped_at', type: 'timestamptz', nullable: true })
  adminStoppedAt: Date | null;

  @Column({ name: 'admin_stopped_by', type: 'bigint', nullable: true })
  adminStoppedBy: string | null;

  @Column({ name: 'admin_stop_reason', type: 'text', nullable: true })
  adminStopReason: string | null;

  /** BE-82 (16-qoida): lidni kim qo‘ng‘iroq qiladi — sukut ALL (hamma operator). */
  @Column({
    name: 'distribution_mode',
    type: 'varchar',
    length: 10,
    default: StreamDistributionMode.ALL,
  })
  distributionMode: StreamDistributionMode;
}
