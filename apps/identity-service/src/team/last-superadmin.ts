import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Role } from '@app/common';
import { EntityManager } from 'typeorm';
import { User } from '../entities/user.entity';

/**
 * Oxirgi superadmin himoyasi (ega qarori 2026-12-24): superadminni chiqaradigan HAR yo‘l — rol almashtirish (ikki yo‘l),
 * blok, jamoadan o‘chirish, nofaol qilish — yozishdan oldin shuni chaqiradi. Amaldan keyin kamida bitta KIRA OLADIGAN
 * (faol, bloklanmagan, o‘chirilmagan) superadmin qoladi, aks holda 409 (docs/C6.1-ADMIN-TEAM.md).
 *
 * Qulf hamma yo‘l uchun bitta va tranzaksiya oxirigacha turadi: ikkinchi amal birinchisining natijasini ko‘radi.
 * Tartib: nishonning `users` qatori (FOR UPDATE) → shu qulf; undan keyin boshqa `users` qatori qulflanmaydi — deadlock
 * yo‘q. Nishon superadmin bo‘lmasa chaqirilmaydi: oddiy foydalanuvchini bloklash navbat kutmaydi.
 *
 * [taklif] `actorId` berilsa — chaqiruvchining o‘zi ham hali kira oladigan superadmin bo‘lishi shart (403): hozirgina
 * chiqarilgan superadmin parallel so‘rovi bilan boshqasini chiqarib yubormaydi.
 */
export async function assertSuperadminRemains(
  m: EntityManager,
  targetId: string,
  actorId?: string,
): Promise<void> {
  await m.query(
    `SELECT pg_advisory_xact_lock(hashtext('identity-last-superadmin'))`,
  );
  const active = await m.getRepository(User).find({
    where: {
      role: Role.SUPERADMIN,
      isActive: true,
      isBlocked: false,
      isDeleted: false,
    },
    select: { id: true },
  });
  const ids = active.map((user) => String(user.id));
  if (!ids.some((id) => id !== String(targetId)))
    throw new ConflictException(
      'Oxirgi SUPERADMINni pasaytirib, bloklab yoki o‘chirib bo‘lmaydi',
    );
  if (actorId !== undefined && !ids.includes(String(actorId)))
    throw new ForbiddenException('Faqat SUPERADMIN uchun');
}
