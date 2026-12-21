import { SetMetadata } from '@nestjs/common';
import { LegacyRole, Role } from '../enums';

export const ROLES_KEY = 'roles';

/**
 * Route'ni faqat berilgan rollar uchun ochadi. Masalan: @Roles(Role.ADMIN). `LegacyRole` — faqat EQ-19 kutayotgan
 * eski `POST /payments` uchun (hech kimda bunday rol yo‘q; BE-70).
 */
export const Roles = (...roles: Array<Role | LegacyRole>) =>
  SetMetadata(ROLES_KEY, roles);
