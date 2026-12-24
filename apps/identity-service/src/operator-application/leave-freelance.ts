import { EntityManager } from 'typeorm';
import { OperatorApplicationStatus, OperatorEmployment } from '@app/common';
import { OperatorApplication } from '../entities/operator-application.entity';
import type { User } from '../entities/user.entity';
import { isFreelanceOperator } from './freelance-operator';

/** Rol almashdi yoki hisob o‘chirildi: ochiq (tekshiruvda, tasdiqlangan) ariza yopiladi, STIR bo‘shaydi. */
export async function closeOpenApplication(
  m: EntityManager,
  user: User,
  actorId: string,
  reason: string,
): Promise<void> {
  if (!isFreelanceOperator(user)) return;
  await m
    .createQueryBuilder()
    .update(OperatorApplication)
    .set({
      status: OperatorApplicationStatus.CLOSED,
      closedAt: () => 'clock_timestamp()',
      closedBy: String(actorId),
      reason,
    })
    .where('user_id = :userId AND status IN (:...open)', {
      userId: String(user.id),
      open: [
        OperatorApplicationStatus.PENDING,
        OperatorApplicationStatus.APPROVED,
      ],
    })
    .execute();
}

/**
 * BE-80: superadmin YaTT operator rolini almashtirmoqda — u shtatdagi oddiy foydalanuvchiga aylanadi, FREELANCE ga
 * qaytmaydi. O‘tgan payt `freelanceEndedAt` da: BE-81 eski buyurtmalarni shundan ajratadi. Tasdiqlanmagan bo‘lsa hisob
 * faollashadi: rolni superadmin o‘zi berdi, aks holda yangi rol bilan kira olmasdi. Foydalanuvchi qatori chaqiruvchida
 * qulflangan va keyin saqlanadi.
 */
export async function leaveFreelance(
  m: EntityManager,
  user: User,
  actorId: string,
): Promise<void> {
  if (!isFreelanceOperator(user)) return;
  await closeOpenApplication(m, user, actorId, 'Rol almashtirildi');
  user.employment = OperatorEmployment.STAFF;
  user.freelanceEndedAt = new Date();
  user.isActive = true;
}
