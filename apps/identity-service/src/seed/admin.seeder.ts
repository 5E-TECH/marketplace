import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { isStagingEnv, Role } from '@app/common';
import { User } from '../entities/user.entity';

/**
 * Boshlang'ich SUPERADMIN seed — FAQAT SEED_ADMIN_PHONE + SEED_ADMIN_PASSWORD
 * env berilgan bo'lsa. Aks holda o'tkazib yuboriladi (hardcoded parol yo'q).
 *
 * Faqat BIRINCHI superadminni yaratadi (2026-12-24): bazada superadmin bo‘lsa hech narsa qilmaydi, mavjud
 * foydalanuvchining roli va holatiga hech qachon tegmaydi. Aks holda env da qolib ketgan qatorlar har ishga tushishda
 * eski raqamda yangi superadmin ochardi yoki shu raqamdagi odamni superadmin qilardi.
 *
 * «Bor» [taklif] — superadmin rolidagi istalgan hisob, bloklangan, nofaol va o‘chirilgani ham: superadminlarni
 * bloklash eski seed paroliga yo‘l ochmasin. Qulflanib qolganda — docs/BE-40-ISHGA-TUSHIRISH.md, 7-bo‘lim.
 */
@Injectable()
export class AdminSeeder implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdminSeeder.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap() {
    const phone = this.config.get<string>('SEED_ADMIN_PHONE');
    const password = this.config.get<string>('SEED_ADMIN_PASSWORD');
    if (!phone || !password) return;

    const result = await this.users.manager.transaction((m) =>
      this.createFirst(m, phone, password),
    );
    // BE-73: raqam ham, parol ham logga yozilmaydi (ular env da)
    if (result === 'created') this.logger.log('SUPERADMIN seed qilindi');
    if (result === 'phone-taken')
      this.logger.error(
        'SUPERADMIN yaratilmadi: SEED_ADMIN_PHONE raqami band, mavjud foydalanuvchi superadmin qilinmaydi. ' +
          'Hech kimda yo‘q raqam bering (docs/BE-40-ISHGA-TUSHIRISH.md, 7-bo‘lim)',
      );
    // stagingda qatorlar doim kerak: seed.mjs va qa01-chain.mjs shu hisob bilan kiradi (BE-129)
    if (
      result === 'exists' &&
      !isStagingEnv({ APP_ENV: this.config.get('APP_ENV') })
    )
      this.logger.warn(
        'Superadmin bor, SEED_ADMIN_PHONE va SEED_ADMIN_PASSWORD endi kerak emas — env fayldan ikkala qatorni ' +
          'butunlay o‘chiring (bo‘sh qoldirmang)',
      );
  }

  private async createFirst(
    m: EntityManager,
    phone: string,
    password: string,
  ): Promise<'created' | 'exists' | 'phone-taken'> {
    // birga ishga tushgan nusxalar navbat bilan tekshiradi — ikkita superadmin yaratilmaydi
    await m.query(
      `SELECT pg_advisory_xact_lock(hashtext('identity-admin-seed'))`,
    );
    if (await m.existsBy(User, { role: Role.SUPERADMIN })) return 'exists';
    const { raw } = await m
      .createQueryBuilder()
      .insert()
      .into(User)
      .values({
        name: 'Superadmin',
        phone,
        email: null,
        passwordHash: await bcrypt.hash(password, 10),
        role: Role.SUPERADMIN,
        isActive: true,
      })
      .orIgnore() // raqam band
      .returning('id')
      .updateEntity(false)
      .execute();
    return (raw as unknown[]).length ? 'created' : 'phone-taken';
  }
}
