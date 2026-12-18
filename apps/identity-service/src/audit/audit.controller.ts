import { BadRequestException, Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  ActivityLogQuery,
  ActivityLogService,
  AuditExportInput,
  REPORT_EXPORT_RPC,
  ReportCsvChunk,
  RpcHttpExceptionFilter,
} from '@app/common';
import { User } from '../entities/user.entity';
import {
  AUDIT_CSV_HEADER,
  AUDIT_EXPORT_CHUNK,
  auditCsvLine,
} from './audit-export';

/** Eksport so‘ralgan vaqt (gateway beradi) — noto‘g‘ri bo‘lsa 400, bazaga yetib bormaydi. */
function untilOf(value: unknown): Date {
  const until = new Date(String(value ?? ''));
  if (!Number.isFinite(until.getTime()))
    throw new BadRequestException('until vaqti noto‘g‘ri');
  return until;
}

/**
 * C1.31 — Admin audit sink. Gateway har admin write amalidan so'ng shu yerga
 * yozadi (actor+ip gatewayда ma'lum). Faqat qo'shiladi (immutable) — tahrir/
 * o'chirish patterni YO'Q.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AuditController {
  constructor(
    private readonly activityLog: ActivityLogService,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  @MessagePattern({ cmd: 'identity.audit.log' })
  log(
    @Payload()
    data: {
      actorId?: string | null;
      action: string;
      entityType?: string | null;
      entityId?: string | null;
      meta?: unknown;
    },
  ) {
    return this.activityLog.log({
      actorId: data?.actorId ?? null,
      action: String(data?.action ?? 'unknown'),
      entityType: data?.entityType ?? null,
      entityId: data?.entityId ?? null,
      meta: data?.meta ?? null,
    });
  }

  /** BE-27: har yozuvda `actorName` (FE-12: «Nodira K.»); tizim amali yoki o‘chirilgan foydalanuvchi — null. */
  @MessagePattern({ cmd: 'identity.audit.list' })
  async list(@Payload() data: { query?: ActivityLogQuery }) {
    const page = await this.activityLog.list(data?.query ?? {});
    const names = await this.actorNames(page.items.map((i) => i.actorId));
    return {
      ...page,
      items: page.items.map((item) => ({
        ...item,
        actorName: item.actorId
          ? (names.get(String(item.actorId)) ?? null)
          : null,
      })),
    };
  }

  /** BE-79 (TC1): eksportga tushadigan yozuvlar — ekran (`identity.audit.list`) filtri bilan, `until` gacha. */
  @MessagePattern({ cmd: REPORT_EXPORT_RPC.AUDIT_COUNT })
  async exportCount(
    @Payload() data: Pick<AuditExportInput, 'query' | 'until'>,
  ): Promise<{ rows: number }> {
    return {
      rows: await this.activityLog.exportCount(
        data?.query ?? {},
        untilOf(data?.until),
      ),
    };
  }

  /**
   * BE-79 (ADM-6): audit CSV bo‘lagi — ekran tartibida (yangisi tepada), birinchi bo‘lakda sarlavha. `Kim` — ekrandagi
   * `actorName` bilan bir xil; `meta` dagi telefonlar niqoblangan.
   */
  @MessagePattern({ cmd: REPORT_EXPORT_RPC.AUDIT_CHUNK })
  async exportChunk(
    @Payload() data: AuditExportInput,
  ): Promise<ReportCsvChunk> {
    const afterId = data?.afterId ? String(data.afterId) : null;
    const items = await this.activityLog.exportChunk(
      data?.query ?? {},
      untilOf(data?.until),
      afterId,
      AUDIT_EXPORT_CHUNK,
    );
    const names = await this.actorNames(items.map((i) => i.actorId));
    return {
      lines: [
        ...(afterId ? [] : [AUDIT_CSV_HEADER.join(';')]),
        ...items.map((item) =>
          auditCsvLine(
            item,
            item.actorId ? (names.get(String(item.actorId)) ?? null) : null,
          ),
        ),
      ],
      nextAfterId:
        items.length === AUDIT_EXPORT_CHUNK
          ? String(items[items.length - 1].id)
          : null,
    };
  }

  /** Amalni qilganlar ismi (jamoadan o‘chirilgani ham); bo‘sh ism — null. */
  private async actorNames(
    actorIds: Array<string | null>,
  ): Promise<Map<string, string | null>> {
    const ids = [...new Set(actorIds.filter((id) => !!id))] as string[];
    return new Map(
      (ids.length
        ? await this.users.find({
            where: { id: In(ids) },
            select: { id: true, name: true },
          })
        : []
      ).map((u) => [String(u.id), u.name?.trim() || null]),
    );
  }
}
