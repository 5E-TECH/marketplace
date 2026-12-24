import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import {
  ActivityLog,
  BusinessException,
  DecideOperatorApplicationInput,
  ErrorCode,
  isLeadBigintId,
  OPERATOR_APPLICATION_LIST_STATUSES,
  OperatorApplicationDetailDto,
  OperatorApplicationDto,
  OperatorApplicationListQueryDto,
  OperatorApplicationPageDto,
  OperatorApplicationStatus,
  OperatorSameTinDto,
  Role,
} from '@app/common';
import { OperatorApplication } from '../entities/operator-application.entity';
import { User } from '../entities/user.entity';
import { decidedAt, iso } from './application-view';
import { isFreelanceOperator } from './freelance-operator';

const ADMIN_ROLES: readonly Role[] = [Role.ADMIN, Role.SUPERADMIN];
const TIN_UNIQUE = 'uq_identity_operator_application_tin';

interface Row {
  id: string;
  operatorId: string;
  firstName: string;
  lastName: string;
  phone: string;
  tin: string;
  status: OperatorApplicationStatus;
  createdAt: Date;
  approvedAt: Date | null;
  closedAt: Date | null;
  decidedById: string | null;
  decidedByName: string | null;
  reason: string | null;
}

const COLUMNS = `
  a.id::text AS id, a.user_id::text AS "operatorId", a.first_name AS "firstName", a.last_name AS "lastName",
  u.phone, a.tin, a.status, a.created_at AS "createdAt", a.approved_at AS "approvedAt", a.closed_at AS "closedAt",
  COALESCE(a.closed_by, a.approved_by)::text AS "decidedById", d.name AS "decidedByName", a.reason`;
const JOINS = `
  JOIN identity.users u ON u.id = a.user_id
  LEFT JOIN identity.users d ON d.id = COALESCE(a.closed_by, a.approved_by)`;
/** Har operatorning oxirgi arizasi (o‘chirilgan hisobsiz). */
const LATEST = `
  SELECT DISTINCT ON (a.user_id) a.* FROM identity.operator_application a
    JOIN identity.users x ON x.id = a.user_id AND x.is_deleted = false
   ORDER BY a.user_id, a.id DESC`;

/**
 * BE-80: admin tomoni — YaTT operator arizalari, tasdiq, rad va tasdiqni qaytarib olish. Har qaror foydalanuvchi qatori
 * qulfi ostida: parallel ikki qarordan biri o‘tadi, ikkinchisi 409 `APPLICATION_CLOSED`. `users.is_active` va audit
 * qaror bilan bitta tranzaksiyada.
 */
@Injectable()
export class OperatorReviewService {
  constructor(private readonly dataSource: DataSource) {}

  async list(
    query: OperatorApplicationListQueryDto,
  ): Promise<OperatorApplicationPageDto> {
    const page = Math.max(1, Math.trunc(Number(query?.page ?? 1)) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Math.trunc(Number(query?.limit ?? 20)) || 20),
    );
    const statuses =
      query?.status && OPERATOR_APPLICATION_LIST_STATUSES.includes(query.status)
        ? [query.status]
        : [...OPERATOR_APPLICATION_LIST_STATUSES];
    const search = String(query?.search ?? '').trim();
    const params: unknown[] = [statuses];
    let where = 'a.status = ANY($1)';
    if (search) {
      params.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`);
      where += ` AND (a.first_name || ' ' || a.last_name ILIKE $2 OR u.phone LIKE $2 OR a.tin LIKE $2)`;
    }
    const [{ total }] = (await this.dataSource.query(
      `WITH latest AS (${LATEST}) SELECT count(*)::int AS total FROM latest a ${JOINS} WHERE ${where}`,
      params,
    )) as Array<{ total: number }>;
    const rows = (await this.dataSource.query(
      `WITH latest AS (${LATEST})
       SELECT ${COLUMNS} FROM latest a ${JOINS} WHERE ${where}
        ORDER BY a.status = 'PENDING' DESC,
                 CASE WHEN a.status = 'PENDING' THEN a.created_at END ASC,
                 COALESCE(a.closed_at, a.approved_at) DESC, a.id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit],
    )) as Row[];
    const counts = (await this.dataSource.query(
      `WITH latest AS (${LATEST}) SELECT status, count(*)::int AS count FROM latest GROUP BY status`,
    )) as Array<{ status: OperatorApplicationStatus; count: number }>;
    const countOf = (status: OperatorApplicationStatus) =>
      counts.find((row) => row.status === status)?.count ?? 0;
    return {
      items: rows.map(view),
      counts: {
        PENDING: countOf(OperatorApplicationStatus.PENDING),
        APPROVED: countOf(OperatorApplicationStatus.APPROVED),
        REJECTED: countOf(OperatorApplicationStatus.REJECTED),
        REVOKED: countOf(OperatorApplicationStatus.REVOKED),
      },
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async get(id: string): Promise<OperatorApplicationDetailDto> {
    const row = await this.find(this.dataSource.manager, id);
    const user = await this.dataSource
      .getRepository(User)
      .findOneByOrFail({ id: row.userId });
    const all = (await this.dataSource.query(
      `SELECT ${COLUMNS} FROM identity.operator_application a ${JOINS}
        WHERE a.user_id = $1 ORDER BY a.id DESC`,
      [row.userId],
    )) as Row[];
    const sameTin = (await this.dataSource.query(
      `SELECT a.id::text AS "applicationId", a.user_id::text AS "operatorId",
              a.first_name || ' ' || a.last_name AS name, a.status
         FROM identity.operator_application a
         JOIN identity.users u ON u.id = a.user_id AND u.is_deleted = false
        WHERE a.tin = $1 AND a.user_id <> $2 AND a.status IN ('PENDING', 'APPROVED')
        ORDER BY a.id`,
      [row.tin, row.userId],
    )) as OperatorSameTinDto[];
    return {
      ...view(all.find((item) => item.id === String(row.id))!),
      offerVersion: row.offerVersion,
      documentName: row.documentName,
      documentType: row.documentType,
      documentSize: row.documentSize,
      approvedAt: iso(row.approvedAt),
      closedAt: iso(row.closedAt),
      isBlocked: user.isBlocked,
      sameTin,
      history: all.filter((item) => item.id !== String(row.id)).map(view),
    };
  }

  /** Guvohnoma ochilishi AVVAL auditga yoziladi — yozilmasa havola berilmaydi. */
  async document(
    id: string,
    actorId: string,
    ip: string | null,
  ): Promise<{ id: string }> {
    const m = this.dataSource.manager;
    await this.assertAdmin(m, actorId);
    const row = await this.find(m, id);
    await this.audit(m, 'operator.application.document', actorId, row, { ip });
    return { id: String(row.id) };
  }

  approve(
    input: DecideOperatorApplicationInput,
  ): Promise<OperatorApplicationDetailDto> {
    return this.decide(input, async (m, row) => {
      this.assertPending(row);
      const taken = await m.getRepository(OperatorApplication).findOne({
        where: { tin: row.tin, status: OperatorApplicationStatus.APPROVED },
      });
      if (taken) throw tinTaken();
      await m.getRepository(OperatorApplication).update(
        { id: row.id },
        {
          status: OperatorApplicationStatus.APPROVED,
          approvedAt: () => 'clock_timestamp()',
          approvedBy: String(input.actorId),
        },
      );
      await m
        .getRepository(User)
        .update({ id: row.userId }, { isActive: true });
      await this.audit(m, 'operator.application.approve', input.actorId, row, {
        ip: input.ip ?? null,
      });
    }).catch((error: unknown) => {
      // bitta STIR bilan ikki operator parallel tasdiqlansa — qisman UNIQUE to‘xtatadi
      const driver = (error as QueryFailedError)?.driverError as
        { constraint?: string } | undefined;
      if (
        error instanceof QueryFailedError &&
        driver?.constraint === TIN_UNIQUE
      )
        throw tinTaken();
      throw error;
    });
  }

  reject(
    input: DecideOperatorApplicationInput,
  ): Promise<OperatorApplicationDetailDto> {
    const reason = reasonOf(input);
    return this.decide(input, async (m, row) => {
      this.assertPending(row);
      await this.close(
        m,
        row,
        OperatorApplicationStatus.REJECTED,
        input.actorId,
        reason,
      );
      await this.audit(m, 'operator.application.reject', input.actorId, row, {
        reason,
        ip: input.ip ?? null,
      });
    });
  }

  /**
   * Tasdiqni qaytarib olish: operator keyingi so‘rovidayoq 403 oladi (`is_active = false`), sessiyasi yopilmaydi —
   * sababni ko‘radi va qayta yuboradi. Bronlarni gateway lead-service orqali navbatga qaytaradi. Allaqachon qaytarilgan
   * ariza — yozuvsiz muvaffaqiyat: bron qaytarish yiqilgan bo‘lsa admin takrorlay oladi. Operator keyin yangi ariza bilan
   * tasdiqlangan bo‘lsa — 409: eski sahifadagi tugma uning hozirgi bronlarini olib qo‘ymasin.
   */
  revoke(
    input: DecideOperatorApplicationInput,
  ): Promise<OperatorApplicationDetailDto> {
    const reason = reasonOf(input);
    return this.decide(input, async (m, row, user) => {
      if (row.status === OperatorApplicationStatus.REVOKED) {
        if (user.isActive)
          throw closed('Operator yangi ariza bilan tasdiqlangan — uni oching');
        return;
      }
      if (row.status !== OperatorApplicationStatus.APPROVED)
        throw closed('Bu ariza tasdiqlangan emas');
      await this.close(
        m,
        row,
        OperatorApplicationStatus.REVOKED,
        input.actorId,
        reason,
      );
      await m
        .getRepository(User)
        .update({ id: row.userId }, { isActive: false });
      await this.audit(m, 'operator.application.revoke', input.actorId, row, {
        reason,
        ip: input.ip ?? null,
      });
    });
  }

  // ------------------------------------------------------------------

  /** Tartib hamma joyda bir xil: avval foydalanuvchi qatori qulfi, keyin ariza (yuborish va rol almashtirish kabi). */
  private async decide(
    input: DecideOperatorApplicationInput,
    change: (
      m: EntityManager,
      row: OperatorApplication,
      user: User,
    ) => Promise<void>,
  ): Promise<OperatorApplicationDetailDto> {
    await this.dataSource.transaction(async (m) => {
      await this.assertAdmin(m, input?.actorId);
      const { userId } = await this.find(m, input.id);
      const user = await m.getRepository(User).findOne({
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user || user.isDeleted)
        throw new NotFoundException('Operator topilmadi');
      if (!isFreelanceOperator(user))
        throw closed('Foydalanuvchi endi YaTT operator emas');
      // qulfdan keyin qayta o‘qiladi: shu orada boshqa admin qaror qilgan yoki operator qayta yuborgan bo‘lishi mumkin
      await change(m, await this.find(m, input.id), user);
    });
    return this.get(input.id);
  }

  private async find(
    m: EntityManager,
    id: string,
  ): Promise<OperatorApplication> {
    const row = isLeadBigintId(String(id ?? ''))
      ? await m
          .getRepository(OperatorApplication)
          .findOne({ where: { id: String(id) } })
      : null;
    if (!row) throw new NotFoundException('Ariza topilmadi');
    return row;
  }

  private assertPending(row: OperatorApplication): void {
    if (row.status === OperatorApplicationStatus.PENDING) return;
    throw closed(
      row.status === OperatorApplicationStatus.SUPERSEDED
        ? 'Operator arizani qayta yubordi — yangisini oching'
        : 'Ariza allaqachon ko‘rib chiqilgan',
    );
  }

  private close(
    m: EntityManager,
    row: OperatorApplication,
    status: OperatorApplicationStatus,
    actorId: string,
    reason: string,
  ) {
    return m.getRepository(OperatorApplication).update(
      { id: row.id },
      {
        status,
        closedAt: () => 'clock_timestamp()',
        closedBy: String(actorId),
        reason,
      },
    );
  }

  /** Gateway ham tekshiradi; bu yerda — tokendagi rol eskirgan bo‘lsa ham. */
  private async assertAdmin(m: EntityManager, actorId: string): Promise<void> {
    const actor = isLeadBigintId(String(actorId ?? ''))
      ? await m.getRepository(User).findOne({
          where: {
            id: String(actorId),
            isActive: true,
            isBlocked: false,
            isDeleted: false,
          },
          select: { id: true, role: true },
        })
      : null;
    if (!actor || !ADMIN_ROLES.includes(actor.role))
      throw new ForbiddenException('Faqat ADMIN yoki SUPERADMIN uchun');
  }

  private audit(
    m: EntityManager,
    action: string,
    actorId: string,
    row: OperatorApplication,
    meta: Record<string, unknown>,
  ) {
    const logs = m.getRepository(ActivityLog);
    return logs.save(
      logs.create({
        actorId: String(actorId),
        action,
        entityType: 'User',
        entityId: String(row.userId),
        meta: { applicationId: String(row.id), ...meta },
      }),
    );
  }
}

const closed = (message: string) =>
  new BusinessException(
    message,
    ErrorCode.APPLICATION_CLOSED,
    HttpStatus.CONFLICT,
  );

const tinTaken = () =>
  new BusinessException(
    'Shu STIR bilan boshqa operator allaqachon tasdiqlangan',
    ErrorCode.TIN_TAKEN,
    HttpStatus.CONFLICT,
  );

function reasonOf(input: DecideOperatorApplicationInput): string {
  const reason =
    typeof input?.reason === 'string' ? input.reason.trim().slice(0, 500) : '';
  if (reason.length < 3)
    throw new BadRequestException({
      message: 'Sabab majburiy',
      details: [{ field: 'reason', error: 'Sabab majburiy' }],
    });
  return reason;
}

const view = (row: Row): OperatorApplicationDto => ({
  id: row.id,
  operatorId: row.operatorId,
  firstName: row.firstName,
  lastName: row.lastName,
  phone: row.phone,
  tin: row.tin,
  status: row.status,
  submittedAt: new Date(row.createdAt).toISOString(),
  decidedAt: decidedAt(row),
  decidedBy: row.decidedById
    ? { id: row.decidedById, name: row.decidedByName }
    : null,
  reason: row.reason,
});
