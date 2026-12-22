import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource, QueryFailedError } from 'typeorm';
import {
  csvCell,
  CreateOperatorShiftDto,
  LeadRuleSettingKey,
  OPERATOR_SHIFT_MAX_PERIOD_DAYS,
  OperatorShiftDayDto,
  OperatorShiftDto,
  OperatorShiftQueryDto,
  OperatorShiftReportDto,
  OperatorShiftSummaryDto,
  OperatorWorkState,
  UpdateOperatorShiftDto,
  UserNamesClient,
} from '@app/common';
import { OperatorShift } from './entities';
import { fromTashkent, tashkentDayStart, tashkentParts } from './lead-schedule';
import {
  leadRuleTimeline,
  LeadRuleSettingsService,
} from './lead-rule-settings.service';
import { calcShift, StateEvent } from './operator-shift-calc';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ID = /^[1-9]\d{0,18}$/;
const HOUR = 3_600_000;
/** Smena davomiyligi [taklif]: 1–16 soat (migratsiyadagi CHECK bilan bir xil yuqori chegara). */
const MIN_SHIFT_MS = HOUR;
const MAX_SHIFT_MS = 16 * HOUR;
const DAY_MS = 24 * HOUR;

/** Ruxsat doirasi: null — hammasi (ADMIN, SUPERADMIN); ro‘yxat — nazoratchi jamoasi yoki operatorning o‘zi. */
export type ShiftScope = readonly string[] | null;

/** Haqiqiy kalendar sanasi (`2026-02-30` emas). */
function checkDate(field: string, value: unknown): string {
  const text = String(value ?? '');
  if (DATE.test(text)) {
    const [y, m, d] = text.split('-').map(Number);
    const at = new Date(Date.UTC(y, m - 1, d));
    if (
      at.getUTCFullYear() === y &&
      at.getUTCMonth() === m - 1 &&
      at.getUTCDate() === d
    )
      return text;
  }
  throw new BadRequestException(`${field} YYYY-MM-DD sana bo‘lishi kerak`);
}

function checkTime(field: string, value: unknown): [number, number] {
  const match = TIME.exec(String(value ?? ''));
  if (!match)
    throw new BadRequestException(`${field} HH:mm vaqt bo‘lishi kerak`);
  return [Number(match[1]), Number(match[2])];
}

function checkId(field: string, value: unknown): string {
  const text = String(value ?? '');
  if (!ID.test(text))
    throw new BadRequestException(`${field} musbat butun son`);
  return text;
}

/** Hisobot/ro‘yxat davri: ikkala sana, `from ≤ to`, ko‘pi bilan 62 kun. */
export function checkPeriod(query: { from?: unknown; to?: unknown }): {
  from: string;
  to: string;
} {
  const from = checkDate('from', query?.from);
  const to = checkDate('to', query?.to);
  const days =
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS +
    1;
  if (days < 1) throw new BadRequestException('from to dan keyin bo‘lmasin');
  if (days > OPERATOR_SHIFT_MAX_PERIOD_DAYS)
    throw new BadRequestException(
      `Davr ${OPERATOR_SHIFT_MAX_PERIOD_DAYS} kundan oshmasin`,
    );
  return { from, to };
}

/** Smena lahzalari: tugash boshlanishdan kichik yoki teng — ertasi kuni (tungi smena). */
export function shiftTimes(
  date: string,
  start: string,
  end: string,
): { startsAt: Date; endsAt: Date } {
  const [y, m, d] = date.split('-').map(Number);
  const [sh, sm] = checkTime('start', start);
  const [eh, em] = checkTime('end', end);
  const startsAt = fromTashkent(y, m, d, sh, sm);
  const overnight = eh * 60 + em <= sh * 60 + sm;
  const endDay = new Date(Date.UTC(y, m - 1, d + (overnight ? 1 : 0)));
  const endsAt = fromTashkent(
    endDay.getUTCFullYear(),
    endDay.getUTCMonth() + 1,
    endDay.getUTCDate(),
    eh,
    em,
  );
  const length = endsAt.getTime() - startsAt.getTime();
  if (length < MIN_SHIFT_MS || length > MAX_SHIFT_MS)
    throw new BadRequestException('Smena davomiyligi 1–16 soat bo‘lishi kerak');
  return { startsAt, endsAt };
}

const hhmm = (at: Date) => {
  const p = tashkentParts(at);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

const isUniqueViolation = (error: unknown) =>
  error instanceof QueryFailedError &&
  (error as QueryFailedError & { driverError?: { code?: string } }).driverError
    ?.code === '23505';

const DUPLICATE = 'Bu operatorga shu kunga smena allaqachon bor';

/**
 * BE-88 (TZ OPR-9): smena jadvali (CRUD) va ish vaqti hisoboti. Rol va doira gateway da aniqlanadi (`scope`), bu yerda
 * ham tekshiriladi: doiradan tashqari operator — 403.
 */
@Injectable()
export class OperatorShiftService {
  constructor(
    private readonly db: DataSource,
    @Optional() private readonly names?: UserNamesClient,
    @Optional() private readonly rules?: LeadRuleSettingsService,
  ) {}

  private allow(scope: ShiftScope, operatorId: string): void {
    if (scope && !scope.includes(String(operatorId)))
      throw new ForbiddenException('Bu operator smenasi sizga ochiq emas');
  }

  /** Doira va ixtiyoriy `operatorId` dan so‘raladigan operatorlar (null — hammasi). */
  private operatorsOf(scope: ShiftScope, operatorId?: string): string[] | null {
    if (operatorId) {
      const id = checkId('operatorId', operatorId);
      this.allow(scope, id);
      return [id];
    }
    return scope ? [...scope] : null;
  }

  private async shifts(
    period: { from: string; to: string },
    operators: string[] | null,
  ): Promise<OperatorShift[]> {
    const qb = this.db
      .getRepository(OperatorShift)
      .createQueryBuilder('s')
      .where('s.shift_date BETWEEN :from AND :to', period)
      .orderBy('s.shift_date', 'ASC')
      .addOrderBy('s.starts_at', 'ASC')
      .addOrderBy('s.id', 'ASC');
    if (operators)
      qb.andWhere('s.operator_id IN (:...operators)', { operators });
    return qb.getMany();
  }

  private async namer(ids: string[]): Promise<(id: string) => string | null> {
    if (!this.names) return () => null;
    const rows = await this.names.lookup(ids);
    return (id) => rows.get(String(id))?.name ?? null;
  }

  private view(
    row: OperatorShift,
    name: (id: string) => string | null,
  ): OperatorShiftDto {
    return {
      id: String(row.id),
      operatorId: String(row.operatorId),
      operatorName: name(String(row.operatorId)),
      date: row.shiftDate,
      start: hhmm(row.startsAt),
      end: hhmm(row.endsAt),
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      comment: row.comment,
      createdBy: row.createdBy ? `user:${row.createdBy}` : null,
      updatedBy: row.updatedBy ? `user:${row.updatedBy}` : null,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async list(
    query: OperatorShiftQueryDto,
    scope: ShiftScope,
  ): Promise<OperatorShiftDto[]> {
    const period = checkPeriod(query);
    const operators = this.operatorsOf(scope, query?.operatorId);
    if (operators && !operators.length) return [];
    const rows = await this.shifts(period, operators);
    const name = await this.namer(rows.map((r) => r.operatorId));
    return rows.map((row) => this.view(row, name));
  }

  async create(
    actorId: string,
    input: CreateOperatorShiftDto,
    scope: ShiftScope,
  ): Promise<OperatorShiftDto> {
    const operatorId = checkId('operatorId', input?.operatorId);
    this.allow(scope, operatorId);
    const date = checkDate('date', input?.date);
    const { startsAt, endsAt } = shiftTimes(date, input?.start, input?.end);
    const repo = this.db.getRepository(OperatorShift);
    try {
      const row = await repo.save(
        repo.create({
          operatorId,
          shiftDate: date,
          startsAt,
          endsAt,
          comment: input?.comment?.trim() || null,
          createdBy: actorId || null,
          updatedBy: actorId || null,
        }),
      );
      return this.view(row, await this.namer([operatorId]));
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(DUPLICATE);
      throw error;
    }
  }

  private async find(id: unknown, scope: ShiftScope): Promise<OperatorShift> {
    const row = ID.test(String(id ?? ''))
      ? await this.db
          .getRepository(OperatorShift)
          .findOne({ where: { id: String(id) } })
      : null;
    if (!row) throw new NotFoundException('Smena topilmadi');
    this.allow(scope, row.operatorId);
    return row;
  }

  async update(
    actorId: string,
    id: string,
    input: UpdateOperatorShiftDto,
    scope: ShiftScope,
  ): Promise<OperatorShiftDto> {
    const row = await this.find(id, scope);
    const date =
      input?.date !== undefined ? checkDate('date', input.date) : row.shiftDate;
    const start = input?.start ?? hhmm(row.startsAt);
    const end = input?.end ?? hhmm(row.endsAt);
    const { startsAt, endsAt } = shiftTimes(date, start, end);
    row.shiftDate = date;
    row.startsAt = startsAt;
    row.endsAt = endsAt;
    if (input?.comment !== undefined)
      row.comment = input.comment?.trim() || null;
    row.updatedBy = actorId || null;
    try {
      const saved = await this.db.getRepository(OperatorShift).save(row);
      return this.view(saved, await this.namer([row.operatorId]));
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(DUPLICATE);
      throw error;
    }
  }

  async remove(
    id: string,
    scope: ShiftScope,
  ): Promise<{ id: string; deleted: true }> {
    const row = await this.find(id, scope);
    await this.db.getRepository(OperatorShift).delete({ id: row.id });
    return { id: String(row.id), deleted: true };
  }

  /** Operatorlar holati jurnali: oynadagi yozuvlar va oynadan oldingi oxirgisi (oyna boshidagi holat). */
  private async events(
    operators: string[],
    from: Date,
    to: Date,
  ): Promise<Map<string, StateEvent[]>> {
    const rows: Array<{
      operatorId: string;
      state: OperatorWorkState;
      changedAt: Date;
    }> = await this.db.query(
      `(SELECT operator_id::text AS "operatorId", state, changed_at AS "changedAt", id
            FROM lead.operator_state_log
           WHERE operator_id = ANY($1::bigint[]) AND changed_at >= $2 AND changed_at < $3)
         UNION ALL
         (SELECT DISTINCT ON (operator_id) operator_id::text, state, changed_at, id
            FROM lead.operator_state_log
           WHERE operator_id = ANY($1::bigint[]) AND changed_at < $2
           ORDER BY operator_id, changed_at DESC, id DESC)
         ORDER BY "changedAt", id`,
      [operators, from, to],
    );
    const result = new Map<string, StateEvent[]>();
    for (const row of rows) {
      const list = result.get(row.operatorId) ?? [];
      list.push({ state: row.state, at: new Date(row.changedAt) });
      result.set(row.operatorId, list);
    }
    return result;
  }

  async report(
    query: OperatorShiftQueryDto,
    scope: ShiftScope,
    now = new Date(),
  ): Promise<OperatorShiftReportDto> {
    const period = checkPeriod(query);
    const operators = this.operatorsOf(scope, query?.operatorId);
    const timeline = await leadRuleTimeline(this.rules);
    const K = LeadRuleSettingKey.LATE_THRESHOLD_MINUTES;
    const base = { ...period, lateThresholdMinutes: timeline.valueAt(K, now) };
    if (operators && !operators.length) return { ...base, operators: [] };

    const rows = await this.shifts(period, operators);
    if (!rows.length) return { ...base, operators: [] };
    const ids = [...new Set(rows.map((r) => String(r.operatorId)))];
    const windowFrom = tashkentDayStart(period.from);
    const windowTo = new Date(Math.max(...rows.map((r) => r.endsAt.getTime())));
    const [events, name] = await Promise.all([
      this.events(ids, windowFrom, windowTo),
      this.namer(ids),
    ]);

    const byOperator = new Map<string, OperatorShiftSummaryDto>();
    for (const row of rows) {
      const operatorId = String(row.operatorId);
      const threshold = timeline.valueAt(K, row.startsAt);
      const calc = calcShift(
        {
          dayStart: tashkentDayStart(row.shiftDate),
          startsAt: row.startsAt,
          endsAt: row.endsAt,
        },
        events.get(operatorId) ?? [],
        threshold,
        now,
      );
      const day: OperatorShiftDayDto = {
        ...this.view(row, name),
        ...calc,
        arrivedAt: calc.arrivedAt?.toISOString() ?? null,
        lateThresholdMinutes: threshold,
      };
      const summary: OperatorShiftSummaryDto = byOperator.get(operatorId) ?? {
        operatorId,
        operatorName: name(operatorId),
        shifts: 0,
        lateCount: 0,
        lateMinutes: 0,
        absentCount: 0,
        breakCount: 0,
        breakMinutes: 0,
        onlineMinutes: 0,
        items: [],
      };
      summary.shifts += 1;
      summary.lateCount += day.late ? 1 : 0;
      summary.lateMinutes += day.lateMinutes;
      summary.absentCount += day.absent ? 1 : 0;
      summary.breakCount += day.breakCount;
      summary.breakMinutes += day.breakMinutes;
      summary.onlineMinutes += day.onlineMinutes;
      summary.items.push(day);
      byOperator.set(operatorId, summary);
    }
    return {
      ...base,
      operators: [...byOperator.values()].sort(
        (a, b) => Number(a.operatorId) - Number(b.operatorId),
      ),
    };
  }

  async csv(query: OperatorShiftQueryDto, scope: ShiftScope, now = new Date()) {
    return operatorShiftCsv(await this.report(query, scope, now));
  }
}

const STATUS_LABEL: Record<string, string> = {
  PLANNED: 'Rejada',
  ACTIVE: 'Davom etmoqda',
  FINISHED: 'Tugagan',
};

const localTime = (iso: string | null) => (iso ? hhmm(new Date(iso)) : '');

/** CSV (UTF-8 BOM, «;») — har smena bir qator, har operator oxirida «Jami» (BE-51 hisobotidagi kabi). */
export function operatorShiftCsv(r: OperatorShiftReportDto): {
  fileName: string;
  content: string;
} {
  const header = [
    'Operator ID',
    'Operator',
    'Sana',
    'Smena boshi',
    'Smena oxiri',
    'Holat',
    'Kelish',
    'Chegara, daq',
    'Kechikish, daq',
    'Kelmadi',
    'Tanaffuslar',
    'Tanaffus, daq',
    'Ishda, daq',
  ];
  const lines: string[] = [header.join(';')];
  for (const op of r.operators) {
    for (const x of op.items)
      lines.push(
        [
          csvCell(op.operatorId),
          csvCell(op.operatorName ?? ''),
          csvCell(x.date),
          csvCell(x.start),
          csvCell(x.end),
          csvCell(STATUS_LABEL[x.status] ?? x.status),
          csvCell(localTime(x.arrivedAt)),
          x.lateThresholdMinutes,
          x.lateMinutes,
          x.absent ? 'ha' : '',
          x.breakCount,
          x.breakMinutes,
          x.onlineMinutes,
        ].join(';'),
      );
    lines.push(
      [
        csvCell(op.operatorId),
        'Jami',
        csvCell(`${op.shifts} smena`),
        '',
        '',
        '',
        '',
        '',
        op.lateMinutes,
        op.absentCount,
        op.breakCount,
        op.breakMinutes,
        op.onlineMinutes,
      ].join(';'),
    );
  }
  return {
    fileName: `operator-shifts_${r.from}_${r.to}.csv`,
    content: '\ufeff' + lines.join('\r\n') + '\r\n',
  };
}
