import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import {
  BusinessException,
  emitWithin,
  ErrorCode,
  isLeadBigintId,
  OTP_TTL_SECONDS,
  publishOutboxEventSoon,
  recordOutboxEvent,
  returningRows,
  RmqClient,
  ShopStatus,
  WHOLESALER_CHANGE_HOURLY_CAP,
  WHOLESALER_CHANGE_MESSAGES as MSG,
  WHOLESALER_CHANGE_NOTE_MAX,
  WHOLESALER_CHANGE_REQUESTED_EVENT,
  WHOLESALER_CHANGE_REVIEWED_EVENT,
  WholesalerBankAbortResult,
  WholesalerBankChangeViewDto,
  WholesalerBankPreConfirmResult,
  WholesalerBankPrepareInput,
  WholesalerBankPrepareResult,
  WholesalerBankRequestRef,
  WholesalerChangeCancelInput,
  WholesalerChangeCancelReason,
  WholesalerChangeCancelResultDto,
  WholesalerChangeDecision,
  WholesalerChangeKind,
  WholesalerChangeRequestedEvent,
  WholesalerChangeReviewAudit,
  WholesalerChangeReviewedEvent,
  WholesalerChangeReviewInput,
  WholesalerChangeReviewResult,
  WholesalerChangeStatus,
  WholesalerDocumentKind,
  WholesalerLoginPhoneChangedInput,
  WholesalerLoginPhoneChangedResult,
  WholesalerRecord,
  WholesalerRequisitesChangeInput,
  WholesalerRequisitesChangeViewDto,
} from '@app/common';
import { WholesalerService } from '../wholesaler.service';
import {
  bankChangeView,
  CHANGE_REQUEST_COLUMNS,
  ChangeRequestRow,
  requisitesChangeView,
} from './wholesaler-change-request.views';

const { AWAITING_CODE, PENDING, APPROVED, REJECTED, CANCELLED } =
  WholesalerChangeStatus;
const { REQUISITES, BANK } = WholesalerChangeKind;

/** Darhol yuborish: navbat javob bermasa so‘rov shuncha kutadi, keyin hodisa outboxda qoladi (relay yuboradi). */
const EMIT_TIMEOUT_MS = 3_000;
/** Qisman UNIQUE indeks — tur bo‘yicha bitta ochiq so‘rov. */
const OPEN_INDEX = 'uq_catalog_wholesaler_change_open';
const LOGIN_PHONE = /^\+998\d{9}$/;

const fieldError = (field: string, error: string) =>
  new BadRequestException({ message: error, details: [{ field, error }] });
const notFound = () => new NotFoundException(MSG.NOT_FOUND);
const pendingExists = (message: string) =>
  new BusinessException(
    message,
    ErrorCode.CHANGE_REQUEST_PENDING,
    HttpStatus.CONFLICT,
  );
const closed = (message: string = MSG.CLOSED) =>
  new BusinessException(
    message,
    ErrorCode.CHANGE_REQUEST_CLOSED,
    HttpStatus.CONFLICT,
  );
const codeExpired = () =>
  new BusinessException(
    MSG.CODE_EXPIRED,
    ErrorCode.OTP_EXPIRED,
    HttpStatus.GONE,
  );

/** Optovik yozuvi (qulflangan) — tekshiruv va tasdiq uchun kerakli ustunlar. */
interface ShopRow {
  id: string;
  ownerUserId: string | null;
  status: ShopStatus;
  name: string;
  directorName: string | null;
  address: string | null;
  bankName: string | null;
  bankMfo: string | null;
  bankAccount: string | null;
}

const SHOP_COLUMNS = `id::text AS id, owner_user_id::text AS "ownerUserId", status, name,
  director_name AS "directorName", address, bank_name AS "bankName", bank_mfo AS "bankMfo",
  bank_account AS "bankAccount"`;

/** `base` — so‘rov `PENDING` bo‘lgandagi optovik qiymatlari. */
type Base = Record<string, string | null>;

interface LockedRequest {
  id: string;
  kind: WholesalerChangeKind;
  status: WholesalerChangeStatus;
  name: string | null;
  directorName: string | null;
  address: string | null;
  bankName: string | null;
  bankMfo: string | null;
  bankAccount: string | null;
  base: Base | null;
}

interface RequisitesInput {
  name: string;
  directorName: string;
  /** null — manzil o‘zgarmaydi. */
  address: string | null;
  documentId: string | null;
}

interface BankInput {
  bankName: string;
  bankMfo: string;
  bankAccount: string;
  documentId: string;
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? null) === (b ?? null);
const last4 = (account: string | null | undefined) =>
  account ? account.slice(-4) : null;

/**
 * BE-25 13-tur (FE-23 §10, FE-25 §8): optovik kabinetidan rekvizit va bank hisobini o‘zgartirish so‘rovi. Qiymat
 * `catalog.shop` ga faqat admin tasdig‘ida yoziladi — bitta tranzaksiyada (to‘lovlar tasdiqlanguncha eski hisobga,
 * finance rekvizitni jonli o‘qiydi). Bank so‘rovi SMS kod bilan (kodni identity beradi va tekshiradi; bu yerda —
 * `AWAITING_CODE` → `PENDING`). Hamma yozuv tranzaksiyalarida qulf tartibi bir xil: avval optovik qatori
 * (`WholesalerService.update` ham shuni qulflaydi), keyin so‘rov — o‘zaro kutib qolish (deadlock) bo‘lmaydi.
 *
 * Xabarlar (admin va optovikka) — BE-68: so‘rov bilan bitta tranzaksiyada `catalog.outbox_event` ga, commitdan keyin
 * darhol yuboriladi; navbat javob bermasa so‘rov baribir o‘tadi va relay keyin yuboradi.
 */
@Injectable()
export class WholesalerChangeRequestService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly wholesalers: WholesalerService,
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
  ) {}

  // ------------------------------------------------------------------ rekvizitlar

  /**
   * Tekshiruv tartibi frontend mock bilan bir xil: maydonlar (nom, rahbar, STIR, manzil, hujjat ko‘rinishi) → faol
   * optovik (qulf ostida) → asos hujjat (o‘z KYC hujjati) → hech narsa o‘zgarmagan va hujjatsiz (400) → ochiq so‘rov
   * (409) → soatlik chegara (429). Bir xil qiymat + hujjat — so‘rov bo‘ladi (frontend qoidasi). Oldingi rad etilgan
   * rekvizit so‘rovi yopiladi (kabinetda yangisi ko‘rinadi).
   */
  async createRequisites(
    input: WholesalerRequisitesChangeInput,
  ): Promise<WholesalerRequisitesChangeViewDto> {
    const owner = ownerOf(input?.ownerUserId);
    const dto = requisitesInput(input?.dto);
    const { view, outboxId } = await this.write(async (m) => {
      const shop = await this.lockOwnShop(m, owner);
      requireActive(shop);
      const document = dto.documentId
        ? await this.ownDocument(
            m,
            shop.id,
            dto.documentId,
            MSG.REQUISITES_DOCUMENT,
          )
        : null;
      if (
        !document &&
        dto.name === shop.name.trim() &&
        dto.directorName === (shop.directorName ?? '').trim() &&
        (dto.address === null || dto.address === (shop.address ?? '').trim())
      )
        throw new BadRequestException(MSG.UNCHANGED);
      await this.requireNotPending(
        m,
        shop.id,
        REQUISITES,
        MSG.REQUISITES_PENDING,
      );
      await this.requireUnderCap(m, shop.id, REQUISITES);
      const [created] = (await m.query(
        `INSERT INTO catalog.wholesaler_change_request
           (shop_id, kind, status, name, director_name, address, document_id, base, requested_by, requested_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, now())
         RETURNING id::text`,
        [
          shop.id,
          REQUISITES,
          PENDING,
          dto.name,
          dto.directorName,
          dto.address,
          dto.documentId,
          JSON.stringify(requisitesBase(shop)),
          owner,
        ],
      )) as Array<{ id: string }>;
      await this.dismissRejected(m, shop.id, REQUISITES);
      const row = await this.requestRow(m, created.id);
      return {
        view: requisitesChangeView(row),
        outboxId: await this.record(
          m,
          WHOLESALER_CHANGE_REQUESTED_EVENT,
          requestedEvent(row, shop),
        ),
      };
    }, MSG.REQUISITES_PENDING);
    await this.publishNow(outboxId);
    return view;
  }

  // ------------------------------------------------------------------ bank hisobi

  /**
   * 1-qadam (kod yuborilishidan oldin — 400/409 SMS sarflamaydi): maydonlar → faol optovik → hozirgi hisob bilan bir
   * xil (400) → bank xati (o‘z KYC hujjati, 400) → tekshiruvdagi so‘rov (409) → soatlik chegara (429). Kod kutayotgan
   * eski so‘rov almashtiriladi (`SUPERSEDED`): frontend «qayta yuborish» va «orqaga → davom» da yana POST qiladi.
   * Kod muddati — OTP bilan bir xil (5 daqiqa), faqat ma’lumot uchun: muddatni identity tekshiradi.
   */
  async prepareBank(
    input: WholesalerBankPrepareInput,
  ): Promise<WholesalerBankPrepareResult> {
    const owner = ownerOf(input?.ownerUserId);
    const dto = bankInput(input?.dto);
    return this.write(async (m) => {
      const shop = await this.lockOwnShop(m, owner);
      requireActive(shop);
      if (dto.bankAccount === shop.bankAccount)
        throw fieldError('bankAccount', MSG.SAME_ACCOUNT);
      await this.ownDocument(m, shop.id, dto.documentId, MSG.BANK_DOCUMENT);
      await this.requireNotPending(m, shop.id, BANK, MSG.BANK_PENDING);
      await this.requireUnderCap(m, shop.id, BANK);
      await m.query(
        `UPDATE catalog.wholesaler_change_request
            SET status = $3, cancelled_at = now(), cancel_reason = $4, updated_at = now()
          WHERE shop_id = $1 AND kind = $2 AND status = $5`,
        [
          shop.id,
          BANK,
          CANCELLED,
          WholesalerChangeCancelReason.SUPERSEDED,
          AWAITING_CODE,
        ],
      );
      const [created] = (await m.query(
        `INSERT INTO catalog.wholesaler_change_request
           (shop_id, kind, status, bank_name, bank_mfo, bank_account, document_id, code_expires_at, requested_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(secs => $8::int), $9)
         RETURNING id::text`,
        [
          shop.id,
          BANK,
          AWAITING_CODE,
          dto.bankName,
          dto.bankMfo,
          dto.bankAccount,
          dto.documentId,
          OTP_TTL_SECONDS,
          owner,
        ],
      )) as Array<{ id: string }>;
      return { requestId: created.id };
    }, MSG.BANK_PENDING);
  }

  /** Kod yuborilmadi (identity xatosi yoki vaqt tugadi) — kod kutayotgan so‘rov bekor; boshqa holatda hech narsa. */
  async abortBank(
    input: WholesalerBankRequestRef,
  ): Promise<WholesalerBankAbortResult> {
    const owner = String(input?.ownerUserId ?? '');
    const id = String(input?.requestId ?? '');
    if (!isLeadBigintId(owner) || !isLeadBigintId(id))
      return { aborted: false };
    return this.dataSource.transaction(async (m) => {
      const shop = await this.lockOwnShop(m, owner, false);
      if (!shop) return { aborted: false };
      const rows = returningRows<{ id: string }>(
        await m.query(
          `UPDATE catalog.wholesaler_change_request
              SET status = $4, cancelled_at = now(), cancel_reason = $5, updated_at = now()
            WHERE id = $1 AND shop_id = $2 AND kind = $3 AND status = $6
            RETURNING id::text`,
          [
            id,
            shop.id,
            BANK,
            CANCELLED,
            WholesalerChangeCancelReason.OTP_NOT_SENT,
            AWAITING_CODE,
          ],
        ),
      );
      return { aborted: rows.length > 0 };
    });
  }

  /**
   * Kod tekshirilishidan oldin (faqat o‘qiydi): begona, noma’lum yoki noto‘g‘ri ID — 404 (kod sarflanmaydi); bekor
   * qilingan (yangisi so‘ralgan, SMS ketmagan, optovik qaytarib olgan) — 410; ko‘rib chiqilgan — 409; allaqachon
   * `PENDING` — ko‘rinishi (javob yetmay qolgandagi takror). Kod muddatini identity tekshiradi (bu yerdagi vaqt
   * kod berilishidan oldin yozilgan — oxirgi soniyada noto‘g‘ri 410 bermasin).
   */
  async preConfirmBank(
    input: WholesalerBankRequestRef,
  ): Promise<WholesalerBankPreConfirmResult> {
    const owner = ownerOf(input?.ownerUserId);
    const id = requestIdOf(input?.requestId);
    const [row] = (await this.dataSource.query(
      `SELECT ${CHANGE_REQUEST_COLUMNS}
         FROM catalog.wholesaler_change_request r
         JOIN catalog.shop s ON s.id = r.shop_id
         LEFT JOIN catalog.wholesaler_document d ON d.id = r.document_id
        WHERE r.id = $1 AND r.kind = $2 AND s.owner_user_id = $3 AND s.is_deleted = FALSE`,
      [id, BANK, owner],
    )) as ChangeRequestRow[];
    if (!row) throw notFound();
    if (row.status === AWAITING_CODE) return { state: AWAITING_CODE };
    if (row.status === PENDING)
      return { state: PENDING, view: bankChangeView(row) };
    if (row.status === CANCELLED) throw codeExpired();
    throw closed();
  }

  /**
   * Kod to‘g‘ri (identity tekshirdi): `AWAITING_CODE` → `PENDING` — admin tekshiruviga; optovikning joriy bank
   * qiymatlari `base` ga yoziladi. Allaqachon `PENDING` — o‘sha ko‘rinish (poygada ham). Bekor qilingan — 410 (yangi
   * kod so‘ralsin), ko‘rib chiqilgan — 409. Faol bo‘lmagan optovik — 403 (holat qulf ostida qayta o‘qiladi).
   */
  async confirmBank(
    input: WholesalerBankRequestRef,
  ): Promise<WholesalerBankChangeViewDto> {
    const owner = ownerOf(input?.ownerUserId);
    const id = requestIdOf(input?.requestId);
    const { view, outboxId } = await this.write(async (m) => {
      const shop = await this.lockOwnShop(m, owner);
      const request = await this.lockRequest(m, id, shop.id, BANK);
      if (request.status === PENDING)
        return {
          view: bankChangeView(await this.requestRow(m, id)),
          outboxId: null,
        };
      if (request.status === CANCELLED) throw codeExpired();
      if (request.status !== AWAITING_CODE) throw closed();
      requireActive(shop);
      await m.query(
        `UPDATE catalog.wholesaler_change_request
            SET status = $2, requested_at = now(), base = $3::jsonb, updated_at = now()
          WHERE id = $1`,
        [id, PENDING, JSON.stringify(bankBase(shop))],
      );
      await this.dismissRejected(m, shop.id, BANK);
      const row = await this.requestRow(m, id);
      return {
        view: bankChangeView(row),
        outboxId: await this.record(
          m,
          WHOLESALER_CHANGE_REQUESTED_EVENT,
          requestedEvent(row, shop),
        ),
      };
    }, MSG.BANK_PENDING);
    await this.publishNow(outboxId);
    return view;
  }

  // ------------------------------------------------------------------ qaytarib olish

  /**
   * Optovik: kod kutayotgan yoki tekshiruvdagi so‘rov — `CANCELLED` (`USER`); rad etilgani — kabinetdan yopiladi
   * (holati `REJECTED` qoladi). Takror — o‘sha javob. Tasdiqlangan — 409. Begona, noma’lum, boshqa tur yoki noto‘g‘ri
   * ID — 404 (boshqa optovik so‘rovi borligi bilinmaydi). Har qanday holatdagi optovik (to‘xtatilgan ham) qila oladi.
   */
  async cancel(
    input: WholesalerChangeCancelInput,
  ): Promise<WholesalerChangeCancelResultDto> {
    const owner = ownerOf(input?.ownerUserId);
    const kind = kindOf(input?.kind);
    const id = requestIdOf(input?.requestId);
    return this.write(async (m) => {
      const shop = await this.lockOwnShop(m, owner);
      const request = await this.lockRequest(m, id, shop.id, kind);
      if (request.status === AWAITING_CODE || request.status === PENDING) {
        await m.query(
          `UPDATE catalog.wholesaler_change_request
              SET status = $2, cancelled_at = now(), cancel_reason = $3, updated_at = now()
            WHERE id = $1`,
          [id, CANCELLED, WholesalerChangeCancelReason.USER],
        );
        return { id, status: CANCELLED };
      }
      if (request.status === REJECTED) {
        await m.query(
          `UPDATE catalog.wholesaler_change_request
              SET dismissed_at = now(), updated_at = now()
            WHERE id = $1 AND dismissed_at IS NULL`,
          [id],
        );
        return { id, status: REJECTED };
      }
      if (request.status === CANCELLED) return { id, status: CANCELLED };
      throw closed(MSG.APPROVED_CANCEL);
    }, MSG.REQUISITES_PENDING);
  }

  // ------------------------------------------------------------------ admin qarori

  /**
   * Admin (ADMIN, SUPERADMIN): tasdiq yoki rad, izoh ixtiyoriy (radda optovikka ko‘rinadi). Optovik qatori, keyin
   * so‘rov qulflanadi; tasdiqda qiymat `catalog.shop` ga, so‘rov holati, qaror vaqti va izoh — bitta tranzaksiyada.
   * So‘rovdan keyin optovik qiymati o‘zgargan bo‘lsa (admin PATCH qilgan) — 409, tuzatish jimgina ustidan
   * yozilmaydi [taklif]. Rekvizitda manzil null — o‘zgarmaydi; slug va STIR hech qachon o‘zgarmaydi. Javob — admin
   * yozuvi (so‘rov endi ochiq emas) va audit ma’lumoti (to‘liq hisob raqamisiz).
   */
  async review(
    input: WholesalerChangeReviewInput,
  ): Promise<WholesalerChangeReviewResult<WholesalerRecord>> {
    const decision = input?.decision;
    if (
      decision !== WholesalerChangeDecision.APPROVE &&
      decision !== WholesalerChangeDecision.REJECT
    )
      throw fieldError('decision', 'decision — APPROVE yoki REJECT');
    const rawNote = input?.note;
    if (rawNote != null && typeof rawNote !== 'string')
      throw fieldError('note', 'Izoh matn bo‘lishi kerak');
    const note = rawNote?.trim() || null;
    if (note && note.length > WHOLESALER_CHANGE_NOTE_MAX)
      throw fieldError(
        'note',
        `Izoh ${WHOLESALER_CHANGE_NOTE_MAX} belgidan oshmasin`,
      );
    const wholesalerId = String(input?.wholesalerId ?? '');
    if (!isLeadBigintId(wholesalerId))
      throw new NotFoundException('Optovik topilmadi');
    const kind = kindOf(input?.kind);
    const id = requestIdOf(input?.requestId);
    const actorId = isLeadBigintId(String(input?.actorId ?? ''))
      ? String(input.actorId)
      : null;

    const { audit, outboxId } = await this.write(async (m) => {
      const [shop] = (await m.query(
        `SELECT ${SHOP_COLUMNS} FROM catalog.shop WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`,
        [wholesalerId],
      )) as ShopRow[];
      if (!shop) throw new NotFoundException('Optovik topilmadi');
      const request = await this.lockRequest(m, id, shop.id, kind);
      if (request.status !== PENDING) throw closed();
      const approve = decision === WholesalerChangeDecision.APPROVE;
      if (approve) {
        if (!baseMatches(request, shop))
          throw new BusinessException(
            MSG.STALE,
            ErrorCode.CHANGE_REQUEST_STALE,
            HttpStatus.CONFLICT,
          );
        if (kind === BANK)
          await m.query(
            `UPDATE catalog.shop
                SET bank_name = $2, bank_mfo = $3, bank_account = $4, updated_at = now()
              WHERE id = $1`,
            [shop.id, request.bankName, request.bankMfo, request.bankAccount],
          );
        else
          await m.query(
            `UPDATE catalog.shop
                SET name = $2, director_name = $3, address = COALESCE($4, address), updated_at = now()
              WHERE id = $1`,
            [shop.id, request.name, request.directorName, request.address],
          );
      }
      const [decided] = returningRows<{ decidedAt: Date }>(
        await m.query(
          `UPDATE catalog.wholesaler_change_request
              SET status = $2, decided_by = $3, decided_at = now(), note = $4, updated_at = now()
            WHERE id = $1
            RETURNING decided_at AS "decidedAt"`,
          [id, approve ? APPROVED : REJECTED, actorId, note],
        ),
      );
      const audit: WholesalerChangeReviewAudit = {
        requestId: id,
        kind,
        decision,
        note,
        fields: kind === REQUISITES ? changedFields(request) : [],
        fromLast4: kind === BANK ? last4(request.base?.bankAccount) : null,
        toLast4: kind === BANK ? last4(request.bankAccount) : null,
        mfo: kind === BANK ? request.bankMfo : null,
      };
      const event: WholesalerChangeReviewedEvent = {
        requestId: id,
        wholesalerId: shop.id,
        ownerUserId: shop.ownerUserId,
        kind,
        decision,
        note,
        bankAccountLast4:
          approve && kind === BANK ? last4(request.bankAccount) : null,
        decidedAt: new Date(decided.decidedAt).toISOString(),
      };
      return {
        audit,
        outboxId: await this.record(m, WHOLESALER_CHANGE_REVIEWED_EVENT, event),
      };
    }, MSG.CLOSED);
    await this.publishNow(outboxId);
    return { wholesaler: await this.wholesalers.get(wholesalerId), audit };
  }

  // ------------------------------------------------------------------ kirish raqami (identity dan keyin)

  /**
   * Kirish raqami almashgach (gateway, best-effort) [taklif]: `catalog.shop.phone` faqat eski kirish raqamiga teng
   * bo‘lsa yangisiga o‘zgaradi — o‘zi ro‘yxatdan o‘tganda shu raqam ko‘chirilgan; admin alohida yozgan aloqa
   * raqamiga tegilmaydi.
   */
  async loginPhoneChanged(
    input: WholesalerLoginPhoneChangedInput,
  ): Promise<WholesalerLoginPhoneChangedResult> {
    const owner = String(input?.ownerUserId ?? '');
    const oldPhone = String(input?.oldPhone ?? '');
    const newPhone = String(input?.newPhone ?? '');
    if (!isLeadBigintId(owner))
      throw fieldError('ownerUserId', 'ownerUserId noto‘g‘ri');
    if (!LOGIN_PHONE.test(oldPhone))
      throw fieldError('oldPhone', 'oldPhone +998XXXXXXXXX bo‘lishi kerak');
    if (!LOGIN_PHONE.test(newPhone))
      throw fieldError('newPhone', 'newPhone +998XXXXXXXXX bo‘lishi kerak');
    if (oldPhone === newPhone) return { updated: false };
    const rows = returningRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE catalog.shop SET phone = $3, updated_at = now()
          WHERE owner_user_id = $1 AND is_deleted = FALSE AND phone = $2
          RETURNING id::text`,
        [owner, oldPhone, newPhone],
      ),
    );
    return { updated: rows.length > 0 };
  }

  // ------------------------------------------------------------------ yordamchilar

  /** Tranzaksiya; qisman UNIQUE indeks poygasi (qulf ostida bo‘lmasligi kerak) — 409. */
  private async write<T>(
    work: (m: EntityManager) => Promise<T>,
    pendingMessage: string,
  ): Promise<T> {
    try {
      return await this.dataSource.transaction(work);
    } catch (error) {
      const driver = (error as QueryFailedError).driverError as
        { code?: string; constraint?: string } | undefined;
      if (
        error instanceof QueryFailedError &&
        driver?.code === '23505' &&
        driver.constraint === OPEN_INDEX
      )
        throw pendingExists(pendingMessage);
      throw error;
    }
  }

  private async lockOwnShop(m: EntityManager, owner: string): Promise<ShopRow>;
  private async lockOwnShop(
    m: EntityManager,
    owner: string,
    strict: false,
  ): Promise<ShopRow | null>;
  private async lockOwnShop(
    m: EntityManager,
    owner: string,
    strict = true,
  ): Promise<ShopRow | null> {
    const [shop] = (await m.query(
      `SELECT ${SHOP_COLUMNS} FROM catalog.shop
        WHERE owner_user_id = $1 AND is_deleted = FALSE FOR UPDATE`,
      [owner],
    )) as ShopRow[];
    if (!shop && strict)
      throw new NotFoundException(
        'Optovik yozuvi yo‘q — ro‘yxatni yakunlang (rekvizitlar)',
      );
    return shop ?? null;
  }

  /** So‘rov qatori (qulf bilan) — shu optovik va turdagi; aks holda 404. */
  private async lockRequest(
    m: EntityManager,
    id: string,
    shopId: string,
    kind: WholesalerChangeKind,
  ): Promise<LockedRequest> {
    const [request] = (await m.query(
      `SELECT id::text AS id, kind, status, name, director_name AS "directorName", address,
              bank_name AS "bankName", bank_mfo AS "bankMfo", bank_account AS "bankAccount", base
         FROM catalog.wholesaler_change_request
        WHERE id = $1 AND shop_id = $2 AND kind = $3
          FOR UPDATE`,
      [id, shopId, kind],
    )) as LockedRequest[];
    if (!request) throw notFound();
    return request;
  }

  private async requestRow(
    m: EntityManager,
    id: string,
  ): Promise<ChangeRequestRow> {
    const [row] = (await m.query(
      `SELECT ${CHANGE_REQUEST_COLUMNS}
         FROM catalog.wholesaler_change_request r
         LEFT JOIN catalog.wholesaler_document d ON d.id = r.document_id
        WHERE r.id = $1`,
      [id],
    )) as ChangeRequestRow[];
    return row;
  }

  /** Hujjat — shu optovikning KYC yopiq hujjati (sertifikat yoki boshqa optovikniki — 400 `details[documentId]`). */
  private async ownDocument(
    m: EntityManager,
    shopId: string,
    documentId: string,
    message: string,
  ): Promise<{ id: string; fileName: string }> {
    const [document] = (await m.query(
      `SELECT id::text AS id, file_name AS "fileName" FROM catalog.wholesaler_document
        WHERE id = $1 AND shop_id = $2 AND kind = $3`,
      [documentId, shopId, WholesalerDocumentKind.KYC],
    )) as Array<{ id: string; fileName: string }>;
    if (!document) throw fieldError('documentId', message);
    return document;
  }

  private async requireNotPending(
    m: EntityManager,
    shopId: string,
    kind: WholesalerChangeKind,
    message: string,
  ): Promise<void> {
    const [open] = (await m.query(
      `SELECT 1 FROM catalog.wholesaler_change_request
        WHERE shop_id = $1 AND kind = $2 AND status = $3 LIMIT 1`,
      [shopId, kind, PENDING],
    )) as unknown[];
    if (open) throw pendingExists(message);
  }

  /** Soatiga tur bo‘yicha `WHOLESALER_CHANGE_HOURLY_CAP` ta so‘rov (har qanday holatdagi qator). */
  private async requireUnderCap(
    m: EntityManager,
    shopId: string,
    kind: WholesalerChangeKind,
  ): Promise<void> {
    const [{ count }] = (await m.query(
      `SELECT COUNT(*)::int AS count FROM catalog.wholesaler_change_request
        WHERE shop_id = $1 AND kind = $2 AND created_at > now() - interval '1 hour'`,
      [shopId, kind],
    )) as Array<{ count: number }>;
    if (Number(count) >= WHOLESALER_CHANGE_HOURLY_CAP)
      throw new BusinessException(
        MSG.RATE_LIMITED,
        ErrorCode.RATE_LIMITED,
        HttpStatus.TOO_MANY_REQUESTS,
      );
  }

  /** Yangi `PENDING` so‘rov — shu turdagi eski rad etilganlar kabinetdan yopiladi. */
  private async dismissRejected(
    m: EntityManager,
    shopId: string,
    kind: WholesalerChangeKind,
  ): Promise<void> {
    await m.query(
      `UPDATE catalog.wholesaler_change_request
          SET dismissed_at = now(), updated_at = now()
        WHERE shop_id = $1 AND kind = $2 AND status = $3 AND dismissed_at IS NULL`,
      [shopId, kind, REJECTED],
    );
  }

  /**
   * BE-68: xabar hodisasi so‘rov bilan bitta tranzaksiyada outboxga (rollback — hodisa ham yo‘q). `eventId` — so‘rov va
   * bosqich (`wholesaler-change:<id>:requested|reviewed`): bir so‘rov bir marta tekshiruvga tushadi va bir marta hal
   * qilinadi.
   */
  private async record(
    m: EntityManager,
    eventType:
      | typeof WHOLESALER_CHANGE_REQUESTED_EVENT
      | typeof WHOLESALER_CHANGE_REVIEWED_EVENT,
    event: WholesalerChangeRequestedEvent | WholesalerChangeReviewedEvent,
  ): Promise<string> {
    const step =
      eventType === WHOLESALER_CHANGE_REQUESTED_EVENT
        ? 'requested'
        : 'reviewed';
    const { id } = await recordOutboxEvent(m, 'catalog', {
      aggregateType: 'wholesaler_change_request',
      aggregateId: event.requestId,
      eventType,
      payload: {
        ...event,
        eventId: `wholesaler-change:${event.requestId}:${step}`,
      },
    });
    return id;
  }

  /** Commitdan keyin darhol (relay 10 s ni kutmasin); navbat javob bermasa — log, relay keyin yuboradi. */
  private publishNow(outboxId: string | null): Promise<void> {
    return publishOutboxEventSoon(this.dataSource, 'catalog', outboxId, (e) =>
      emitWithin(this.notifications, e.eventType, e.payload, EMIT_TIMEOUT_MS),
    );
  }
}

function ownerOf(value: unknown): string {
  const owner = String(value ?? '');
  if (!isLeadBigintId(owner))
    throw new ForbiddenException('Optovik aniqlanmadi');
  return owner;
}

/** So‘rov ID si frontend uchun shaffof — noto‘g‘ri ko‘rinish (BIGINT dan katta ham) — «topilmadi», 500 emas. */
function requestIdOf(value: unknown): string {
  const id = typeof value === 'string' ? value : '';
  if (!isLeadBigintId(id)) throw notFound();
  return id;
}

function kindOf(value: unknown): WholesalerChangeKind {
  if (value === REQUISITES || value === BANK) return value;
  throw notFound();
}

/** Faol optovik — qulf ostida qayta o‘qiladi (gateway tekshiruvidan keyin admin to‘xtatgan bo‘lishi mumkin). */
function requireActive(shop: ShopRow): void {
  if (shop.status !== ShopStatus.ACTIVE)
    throw new ForbiddenException(
      `Optovik holati ${shop.status} — admin tasdig‘idan keyin`,
    );
}

const text = (value: unknown) =>
  typeof value === 'string' ? value.trim() : '';

/** Gateway DTO tekshiradi; bu yerda — boshqa chaqiruvchidan himoya (xato — 400 `details` bilan). */
function requisitesInput(raw: unknown): RequisitesInput {
  const dto = (raw ?? {}) as Record<string, unknown>;
  const name = text(dto.name);
  if (!name) throw fieldError('name', MSG.NAME_REQUIRED);
  if (name.length > 255) throw fieldError('name', MSG.NAME_LONG);
  const directorName = text(dto.directorName);
  if (!directorName) throw fieldError('directorName', MSG.DIRECTOR_REQUIRED);
  if (directorName.length > 255)
    throw fieldError('directorName', MSG.DIRECTOR_LONG);
  if (dto.tin !== undefined && dto.tin !== null && dto.tin !== '')
    throw fieldError('tin', MSG.TIN);
  if (dto.address != null && typeof dto.address !== 'string')
    throw fieldError('address', MSG.ADDRESS_TEXT);
  const address = text(dto.address) || null;
  if (address && address.length > 1000)
    throw fieldError('address', MSG.ADDRESS_LONG);
  const documentId =
    dto.documentId == null || dto.documentId === ''
      ? null
      : String(dto.documentId);
  if (documentId !== null && !isLeadBigintId(documentId))
    throw fieldError('documentId', MSG.REQUISITES_DOCUMENT);
  return { name, directorName, address, documentId };
}

function bankInput(raw: unknown): BankInput {
  const dto = (raw ?? {}) as Record<string, unknown>;
  const bankName = text(dto.bankName);
  if (!bankName) throw fieldError('bankName', MSG.BANK_NAME_REQUIRED);
  if (bankName.length > 255) throw fieldError('bankName', MSG.BANK_NAME_LONG);
  const bankMfo = typeof dto.bankMfo === 'string' ? dto.bankMfo : '';
  if (!/^\d{5}$/.test(bankMfo)) throw fieldError('bankMfo', MSG.BANK_MFO);
  const bankAccount =
    typeof dto.bankAccount === 'string' ? dto.bankAccount : '';
  if (!/^\d{20}$/.test(bankAccount))
    throw fieldError('bankAccount', MSG.BANK_ACCOUNT);
  if (dto.documentId == null || dto.documentId === '')
    throw fieldError('documentId', MSG.BANK_DOCUMENT_MISSING);
  const documentId = String(dto.documentId);
  if (!isLeadBigintId(documentId))
    throw fieldError('documentId', MSG.BANK_DOCUMENT);
  return { bankName, bankMfo, bankAccount, documentId };
}

const requisitesBase = (shop: ShopRow): Base => ({
  name: shop.name,
  directorName: shop.directorName,
  address: shop.address,
});

const bankBase = (shop: ShopRow): Base => ({
  bankName: shop.bankName,
  bankMfo: shop.bankMfo,
  bankAccount: shop.bankAccount,
});

/**
 * Tasdiqda yoziladigan maydonlar so‘rov `PENDING` bo‘lgandagidek turibdimi. Rekvizitda manzil so‘ralmagan bo‘lsa
 * (null) — u yozilmaydi, shuning uchun admin uni keyin o‘zgartirgani tasdiqqa to‘sqinlik qilmaydi.
 */
function baseMatches(request: LockedRequest, shop: ShopRow): boolean {
  const base = request.base ?? {};
  if (request.kind === BANK)
    return (
      same(base.bankName, shop.bankName) &&
      same(base.bankMfo, shop.bankMfo) &&
      same(base.bankAccount, shop.bankAccount)
    );
  return (
    same(base.name, shop.name) &&
    same(base.directorName, shop.directorName) &&
    (request.address === null || same(base.address, shop.address))
  );
}

/** Rekvizit so‘rovida `base` dan farq qiladigan maydonlar (audit). */
function changedFields(request: LockedRequest): string[] {
  const base = request.base ?? {};
  const fields: string[] = [];
  if (!same(request.name, base.name)) fields.push('name');
  if (!same(request.directorName, base.directorName))
    fields.push('directorName');
  if (request.address !== null && !same(request.address, base.address))
    fields.push('address');
  return fields;
}

function requestedEvent(
  row: ChangeRequestRow,
  shop: ShopRow,
): WholesalerChangeRequestedEvent {
  return {
    requestId: row.id,
    wholesalerId: shop.id,
    wholesalerName: shop.name,
    kind: row.kind,
    requestedAt: new Date(row.requestedAt ?? Date.now()).toISOString(),
  };
}
