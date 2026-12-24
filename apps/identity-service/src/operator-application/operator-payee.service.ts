import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  isLeadBigintId,
  OPERATOR_EMPLOYMENT_BATCH,
  OperatorEmployment,
  OperatorEmploymentAnswer,
  OperatorEmploymentQuery,
  OperatorPayee,
} from '@app/common';

/**
 * BE-81: moliya va lead-service uchun — operator lid tasdiqlangan paytda YaTT (FREELANCE) bo‘lganmi va pul kimga
 * to‘lanadi. Faqat o‘qish; o‘chirilgan hisob ham ko‘rinadi: ishlagan haqi yo‘qolmaydi.
 */
@Injectable()
export class OperatorPayeeService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * FREELANCE faqat ro‘yxatda beriladi va qaytib berilmaydi: hozir FREELANCE — o‘shanda ham shunday edi; tugagan bo‘lsa —
   * `freelance_ended_at` dan oldin tasdiqlaganlari YaTT niki (docs/BE-80-YATT-OPERATOR.md). Tasdiqni qaytarish, blok va
   * hisobni o‘chirish ish turini o‘zgartirmaydi.
   */
  async employmentAt(
    items: OperatorEmploymentQuery[],
  ): Promise<OperatorEmploymentAnswer[]> {
    if (!Array.isArray(items) || items.length > OPERATOR_EMPLOYMENT_BATCH)
      throw new BadRequestException(
        `items: ko‘pi bilan ${OPERATOR_EMPLOYMENT_BATCH} ta`,
      );
    if (
      !items.every(
        (i) => isLeadBigintId(String(i?.operatorId)) && Date.parse(i.at) > 0,
      )
    )
      throw new BadRequestException('operatorId yoki at noto‘g‘ri');
    if (!items.length) return [];
    return (await this.dataSource.query(
      `SELECT q.operator_id AS "operatorId", q.at,
              CASE WHEN u.id IS NULL THEN NULL
                   WHEN u.employment = 'FREELANCE' OR COALESCE(u.freelance_ended_at > q.at::timestamptz, false)
                     THEN '${OperatorEmployment.FREELANCE}'
                   ELSE '${OperatorEmployment.STAFF}' END AS employment
         FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS q(operator_id, at, n)
         LEFT JOIN identity.users u ON u.id = q.operator_id::bigint
        ORDER BY q.n`,
      [items.map((i) => String(i.operatorId)), items.map((i) => String(i.at))],
    )) as OperatorEmploymentAnswer[];
  }

  /**
   * Pul oluvchi: oxirgi TASDIQLANGAN arizadagi ism va STIR (keyin yuborilgan, hali tekshirilmagani emas). `active` —
   * operator hozir ishlaydi va kabinetdan o‘zi yechadi; aks holda qoldiqni moliya chiqaradi.
   */
  async payee(operatorId: string): Promise<OperatorPayee> {
    const id = String(operatorId ?? '');
    const [row] = isLeadBigintId(id)
      ? ((await this.dataSource.query(
          `SELECT u.id::text AS "operatorId",
                  (u.employment = 'FREELANCE' AND u.is_active AND NOT u.is_blocked AND NOT u.is_deleted) AS active,
                  a.first_name || ' ' || a.last_name AS "fullName", a.tin
             FROM identity.users u
             LEFT JOIN LATERAL (
               SELECT x.first_name, x.last_name, x.tin FROM identity.operator_application x
                WHERE x.user_id = u.id AND x.approved_at IS NOT NULL
                ORDER BY x.approved_at DESC, x.id DESC LIMIT 1
             ) a ON true
            WHERE u.id = $1`,
          [id],
        )) as OperatorPayee[])
      : [];
    if (!row) throw new NotFoundException('Operator topilmadi');
    return row;
  }
}
