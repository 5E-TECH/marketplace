import { Column, Entity } from 'typeorm';
import {
  BaseEntity,
  OperatorEmployment,
  Role,
  UserLanguage,
} from '@app/common';

/**
 * Platforma foydalanuvchisi: sotuvchi, optovik yoki xodim (BE-05, TZ 3-bo‘lim). Mijoz foydalanuvchi emas.
 * Elchi pochta user'idan ALOHIDA.
 */
@Entity('users')
export class User extends BaseEntity {
  @Column({ type: 'varchar', length: 20 })
  role: Role;

  @Column({ type: 'varchar', length: 255 })
  name: string;

  /** BE-06: sotuvchi profilidagi ism va familiya (FE-04); `name` — ikkalasidan. */
  @Column({ name: 'first_name', type: 'varchar', length: 100, nullable: true })
  firstName: string | null;

  @Column({ name: 'last_name', type: 'varchar', length: 100, nullable: true })
  lastName: string | null;

  @Column({ type: 'varchar', length: 20, unique: true })
  phone: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  email: string | null;

  @Column({ name: 'password_hash', type: 'varchar', length: 255 })
  passwordHash: string;

  @Column({ name: 'avatar_url', type: 'varchar', length: 500, nullable: true })
  avatarUrl: string | null;

  @Column({ name: 'is_active', type: 'boolean', default: false })
  isActive: boolean;

  /**
   * C1.29 — admin bloklagan (moderatsiya). `is_active`dan ALOHIDA: bloklangan
   * user login qila olmaydi (401). Pending seller (`is_active=false`) esa
   * bloklanmagan bo'lsa login qila oladi.
   */
  @Column({ name: 'is_blocked', type: 'boolean', default: false })
  isBlocked: boolean;

  /** Rol/parol/blok holati o‘zgarganda eski access tokenlarni bekor qiladi. */
  @Column({ name: 'auth_version', type: 'integer', default: 1 })
  authVersion: number;

  /** BE-26: 2FA (TOTP) ulangan vaqt; sir va tiklash kodlari alohida ustunlarda (faqat `TwoFactorService`). */
  @Column({ name: 'totp_enabled_at', type: 'timestamptz', nullable: true })
  totpEnabledAt: Date | null;

  /** BE-90 (OPR-10): profil tili — operator lid kartasidagi offer skripti shu tilda. */
  @Column({ type: 'varchar', length: 2, default: UserLanguage.UZ })
  language: UserLanguage;

  /**
   * BE-78 (DZ-11): telefon yoki planshetdan (masofadan) ishlash ruxsati, sukut — o‘chiq. Faqat operatorga tekshiriladi
   * (`REMOTE_GATED_ROLES`); o‘chirilsa `authVersion` oshadi — ochiq sessiyalar tugaydi.
   */
  @Column({ name: 'remote_allowed', type: 'boolean', default: false })
  remoteAllowed: boolean;

  /** BE-140: vaqtinchalik parol berilgan, egasi hali almashtirmagan (SMS o‘chiq rejimda boshqa yo‘llar yopiq). */
  @Column({ name: 'must_change_password', type: 'boolean', default: false })
  mustChangePassword: boolean;

  /**
   * BE-140: hozirgi parol SMS o‘chiq rejimda berilgan yoki almashtirilgan vaqt (sotuvchi, optovik). SMS qayta yoqilsa
   * shu parol ishlamaydi; o‘zi SMS kod bilan qo‘ygan paroliniki — NULL.
   */
  @Column({ name: 'sms_off_password_at', type: 'timestamptz', nullable: true })
  smsOffPasswordAt: Date | null;

  /** BE-140: hisobni superadmin ochgan vaqt (kim — auditda `user.account.open`); o‘zi ro‘yxatdan o‘tgan — NULL. */
  @Column({ name: 'account_opened_at', type: 'timestamptz', nullable: true })
  accountOpenedAt: Date | null;

  /**
   * BE-80: operator ish turi. FREELANCE (YaTT) — faqat OPERATOR_LEAD da; `isActive = false` bo‘lsa arizasi
   * tasdiqlanmagan. Boshqa rollarda ma’nosi yo‘q (STAFF).
   */
  @Column({
    type: 'varchar',
    length: 10,
    default: OperatorEmployment.STAFF,
  })
  employment: OperatorEmployment;

  /**
   * BE-80: FREELANCE dan STAFF ga o‘tgan payt (superadmin rolni almashtirgan); qaytish yo‘q. BE-81 buyurtma tasdiqlangan
   * paytdagi ish turini shundan biladi (docs/BE-80-YATT-OPERATOR.md).
   */
  @Column({ name: 'freelance_ended_at', type: 'timestamptz', nullable: true })
  freelanceEndedAt: Date | null;
}
