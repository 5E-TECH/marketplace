import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  AcceptOperatorAgreementDto,
  ActivityLog,
  BusinessException,
  ErrorCode,
  isLeadBigintId,
  LegalDocumentType,
  MyOperatorApplicationDto,
  OPERATOR_APPLICATIONS_PER_DAY,
  OPERATOR_DOCUMENT_FOLDER,
  OPERATOR_DOCUMENT_KEY,
  OPERATOR_DOCUMENTS,
  OperatorApplicationState,
  OperatorApplicationStatus,
  OperatorDocumentFile,
  SubmitOperatorApplicationInput,
} from '@app/common';
import { AffiliateAuthService } from '../affiliate-auth/affiliate-auth.service';
import { OperatorApplication } from '../entities/operator-application.entity';
import { User } from '../entities/user.entity';
import { decidedAt } from './application-view';
import { isFreelanceOperator } from './freelance-operator';
import { pendingOperatorAgreements } from './pending-agreements';

const fieldError = (field: string, message: string, errorCode?: ErrorCode) =>
  new BadRequestException({
    message,
    ...(errorCode ? { errorCode } : {}),
    details: [{ field, error: message }],
  });

/**
 * BE-80: YaTT operator tomoni — arizasi, YaTT ma’lumotini (STIR, guvohnoma) yuborish va oferta yangi versiyasini qabul
 * qilish. Har yuborish — yangi qator: tekshiruvdagi eskisi `SUPERSEDED` bo‘ladi, shuning uchun admin ochib turgan eski
 * ariza tasdiqlanmaydi (409) va hujjat uning ko‘z oldida almashib qolmaydi.
 */
@Injectable()
export class OperatorApplicationService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly affiliateAuth: AffiliateAuthService,
  ) {}

  async mine(userId: string): Promise<MyOperatorApplicationDto> {
    const m = this.dataSource.manager;
    return this.state(m, (await this.freelancer(m, userId)).id);
  }

  private async state(
    m: EntityManager,
    userId: string,
  ): Promise<MyOperatorApplicationDto> {
    const last = await this.last(m, userId);
    return {
      status: (last?.status ?? 'NOT_SUBMITTED') as OperatorApplicationState,
      id: last ? String(last.id) : null,
      firstName: last?.firstName ?? null,
      lastName: last?.lastName ?? null,
      tin: last?.tin ?? null,
      documentName: last?.documentName ?? null,
      offerVersion: last?.offerVersion ?? null,
      submittedAt: last?.createdAt.toISOString() ?? null,
      decidedAt: last ? decidedAt(last) : null,
      reason: last?.reason ?? null,
      pendingAgreements: await pendingOperatorAgreements(m, userId),
    };
  }

  async submit(
    input: SubmitOperatorApplicationInput,
  ): Promise<MyOperatorApplicationDto> {
    const firstName = text(input?.dto?.firstName);
    const lastName = text(input?.dto?.lastName);
    const tin = text(input?.dto?.tin);
    if (!firstName || !lastName)
      throw fieldError(
        firstName ? 'lastName' : 'firstName',
        'Ism va familiya majburiy',
      );
    if (!/^\d{9}$/.test(tin))
      throw fieldError('tin', 'STIR 9 ta raqamdan iborat');
    return this.dataSource.transaction(async (m) => {
      const user = await this.freelancer(m, input.operatorId, true);
      const last = await this.last(m, user.id);
      if (last?.status === OperatorApplicationStatus.APPROVED)
        throw new BusinessException(
          'Arizangiz tasdiqlangan — qayta yuborish shart emas',
          ErrorCode.ALREADY_VERIFIED,
          HttpStatus.CONFLICT,
        );
      const applications = m.getRepository(OperatorApplication);
      await this.assertDailyLimit(m, user.id);
      if ((await pendingOperatorAgreements(m, user.id)).length)
        throw new BusinessException(
          'Avval operator ofertasi va rozilikning joriy versiyasini qabul qiling',
          ErrorCode.OFFER_NOT_ACCEPTED,
          HttpStatus.CONFLICT,
        );
      const document = this.document(user.id, input.document, last);
      if (last?.status === OperatorApplicationStatus.PENDING)
        await applications.update(
          { id: last.id },
          {
            status: OperatorApplicationStatus.SUPERSEDED,
            closedAt: () => 'clock_timestamp()',
            closedBy: user.id,
          },
        );
      const saved = await applications.save(
        applications.create({
          userId: user.id,
          status: OperatorApplicationStatus.PENDING,
          firstName,
          lastName,
          tin,
          documentKey: document.objectKey,
          documentName: document.fileName,
          documentType: document.contentType,
          documentSize: document.size,
          offerVersion: await this.acceptedOffer(m, user.id),
        }),
      );
      await m
        .getRepository(User)
        .update(
          { id: user.id },
          { firstName, lastName, name: `${firstName} ${lastName}` },
        );
      const logs = m.getRepository(ActivityLog);
      await logs.save(
        logs.create({
          actorId: user.id,
          action: 'operator.application.submit',
          entityType: 'User',
          entityId: user.id,
          meta: {
            applicationId: String(saved.id),
            replaces: last ? String(last.id) : null,
            newDocument: !!input.document,
            offerVersion: saved.offerVersion,
            ip: input.ip ?? null,
          },
        }),
      );
      // javob shu tranzaksiyada: yozilgandan keyingi xato (masalan, blok) 4xx bo‘lib, gateway faylni o‘chirib yubormasin
      return this.state(m, user.id);
    });
  }

  async acceptAgreement(
    userId: string,
    dto: AcceptOperatorAgreementDto,
    ip: string | null,
  ): Promise<MyOperatorApplicationDto> {
    const user = await this.freelancer(this.dataSource.manager, userId);
    if (!OPERATOR_DOCUMENTS.includes(dto?.type))
      throw new NotFoundException('Hujjat topilmadi');
    const current = await this.affiliateAuth.legalDocument(dto.type);
    if (!current.sections.length || current.version !== dto.version)
      throw new BusinessException(
        'Hujjatning joriy versiyasini qabul qiling',
        ErrorCode.OFFER_NOT_ACCEPTED,
        HttpStatus.BAD_REQUEST,
      );
    await this.dataSource.query(
      `INSERT INTO identity.user_agreement (user_id, type, version, ip) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, type, version) DO NOTHING`,
      [user.id, current.type, current.version, ip],
    );
    return this.mine(userId);
  }

  /** Operator o‘zi yuborgan oxirgi hujjat — havola shu arizaga beriladi. */
  async myDocument(userId: string): Promise<{ id: string }> {
    const user = await this.freelancer(this.dataSource.manager, userId);
    const last = await this.last(this.dataSource.manager, user.id);
    if (!last) throw new NotFoundException('Hujjat yuklanmagan');
    return { id: String(last.id) };
  }

  /** Saqlash kaliti — faqat gateway imzolangan havolani tekshirgandan keyin so‘raydi. */
  async file(id: string): Promise<OperatorDocumentFile> {
    const row = isLeadBigintId(String(id ?? ''))
      ? await this.dataSource
          .getRepository(OperatorApplication)
          .findOne({ where: { id: String(id) } })
      : null;
    if (!row) throw new NotFoundException('Hujjat topilmadi');
    return fileOf(row);
  }

  // ------------------------------------------------------------------

  private async freelancer(
    m: EntityManager,
    userId: string,
    lock = false,
  ): Promise<User> {
    const user = isLeadBigintId(String(userId ?? ''))
      ? await m.getRepository(User).findOne({
          where: { id: String(userId), isDeleted: false },
          ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
        })
      : null;
    if (!user || !isFreelanceOperator(user) || user.isBlocked)
      throw new ForbiddenException(
        'Ariza faqat o‘zi ro‘yxatdan o‘tgan (YaTT) operator uchun',
      );
    return user;
  }

  private last(
    m: EntityManager,
    userId: string,
  ): Promise<OperatorApplication | null> {
    return m
      .getRepository(OperatorApplication)
      .findOne({ where: { userId }, order: { id: 'DESC' } });
  }

  private async assertDailyLimit(m: EntityManager, userId: string) {
    const [{ count }] = (await m.query(
      `SELECT count(*)::int AS count FROM identity.operator_application
        WHERE user_id = $1 AND created_at > now() - interval '24 hours'`,
      [userId],
    )) as Array<{ count: number }>;
    if (count >= OPERATOR_APPLICATIONS_PER_DAY)
      throw new BusinessException(
        'Bir kunda juda ko‘p ariza yuborildi — ertaga qayta urining',
        ErrorCode.RATE_LIMITED,
        HttpStatus.TOO_MANY_REQUESTS,
      );
  }

  /** Yangi fayl yoki oldingi arizadagisi (faqat STIR yoki ismni tuzatayotgan operator qayta yuklamasin). */
  private document(
    userId: string,
    uploaded: OperatorDocumentFile | null,
    last: OperatorApplication | null,
  ): OperatorDocumentFile {
    if (!uploaded) {
      if (last) return fileOf(last);
      throw fieldError(
        'file',
        'YaTT guvohnomasini yuklang (PDF, JPG yoki PNG)',
        ErrorCode.FILE_REQUIRED,
      );
    }
    if (
      !OPERATOR_DOCUMENT_KEY.test(String(uploaded.objectKey)) ||
      !uploaded.objectKey.startsWith(`${OPERATOR_DOCUMENT_FOLDER}/${userId}/`)
    )
      throw new BadRequestException('Fayl kaliti noto‘g‘ri');
    return uploaded;
  }

  private async acceptedOffer(
    m: EntityManager,
    userId: string,
  ): Promise<string> {
    const [row] = (await m.query(
      `SELECT version FROM identity.user_agreement
        WHERE user_id = $1 AND type = $2 ORDER BY accepted_at DESC, id DESC LIMIT 1`,
      [userId, LegalDocumentType.OPERATOR_OFFER],
    )) as Array<{ version: string }>;
    if (!row)
      throw new BusinessException(
        'Avval operator ofertasini qabul qiling',
        ErrorCode.OFFER_NOT_ACCEPTED,
        HttpStatus.CONFLICT,
      );
    return row.version;
  }
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim().slice(0, 100) : '';

const fileOf = (row: OperatorApplication): OperatorDocumentFile => ({
  objectKey: row.documentKey,
  fileName: row.documentName,
  contentType: row.documentType,
  size: row.documentSize,
});
