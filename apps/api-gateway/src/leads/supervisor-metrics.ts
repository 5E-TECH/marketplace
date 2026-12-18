import { BadRequestException } from '@nestjs/common';
import {
  PlatformLeadMetricsDto,
  PlatformMetricsGroupBy,
  SupervisorLeadMetricsDto,
} from '@app/common';
import { platformRow, zeroOperatorRow } from '../metrics/platform-row';

// BE-55 (FE-22): nazoratchi ko‘rsatkichlari uchun sof funksiyalar — davr tekshiruvi, jamoasiz nol javob va lead
// javobini o‘z jamoasi operatorlariga moslash.

const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** lead-service `platform()` chegarasi bilan bir xil: bir so‘rovda ko‘pi bilan bir yil. */
const MAX_DAYS = 366;
const TOTAL = 'TOTAL';

const invalid = (field: string, error: string) =>
  new BadRequestException({ message: error, details: [{ field, error }] });

function validDay(value: string, field: string): void {
  const d = new Date(`${value}T00:00:00Z`);
  if (
    !DAY.test(String(value ?? '')) ||
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== value
  )
    throw invalid(field, `${field} YYYY-MM-DD sana`);
}

/**
 * Davr lead-service qoidasi bilan bir xil (from ≤ to, bir yilgacha) — jamoa yo‘q bo‘lsa lead so‘ralmaydi, shuning
 * uchun javob ikki holatda ham bir xil bo‘lishi uchun gatewayda ham tekshiriladi.
 */
export function checkSupervisorPeriod(from: string, to: string): void {
  validDay(from, 'from');
  validDay(to, 'to');
  if (from > to) throw invalid('from', 'from to dan katta bo‘lmasin');
  if (
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      DAY_MS >=
    MAX_DAYS
  )
    throw invalid('to', 'Davr bir yildan oshmasin');
}

/** Jamoa yoki operator yo‘q: lead so‘ralmaydi — kun kesimida har kunga nol qator, operator kesimida bo‘sh. */
export function zeroSupervisorLeads(
  from: string,
  to: string,
  groupBy: PlatformMetricsGroupBy,
): SupervisorLeadMetricsDto {
  const rows: SupervisorLeadMetricsDto['rows'] = [];
  if (groupBy === PlatformMetricsGroupBy.DAY)
    for (
      let t = Date.parse(`${from}T00:00:00Z`);
      t <= Date.parse(`${to}T00:00:00Z`);
      t += DAY_MS
    )
      rows.push({
        ...zeroOperatorRow(new Date(t).toISOString().slice(0, 10)),
        name: null,
      });
  return { rows, totals: zeroOperatorRow(TOTAL) };
}

/**
 * Lead javobini nazoratchi javobiga aylantiradi. Operator kesimida har qator kaliti jamoa operatorlaridan biri
 * bo‘lishi shart — aks holda `null` (chaqiruvchi 503 beradi: boshqa jamoa operatori hech qachon ko‘rinmaydi, AC3).
 */
export function supervisorLeads(
  result: PlatformLeadMetricsDto | null | undefined,
  groupBy: PlatformMetricsGroupBy,
  operators: Array<{ id: string; name: string }>,
): { leads: SupervisorLeadMetricsDto } | { foreign: string[] } {
  if (!Array.isArray(result?.rows) || !result?.totals)
    return { foreign: ['<javob>'] };
  const names = new Map(operators.map((o) => [String(o.id), o.name]));
  if (groupBy === PlatformMetricsGroupBy.OPERATOR) {
    const foreign = result.rows
      .map((row) => String(row.key))
      .filter((key) => !names.has(key));
    if (foreign.length) return { foreign };
  }
  return {
    leads: {
      rows: result.rows.map((row) => ({
        ...platformRow(row),
        name:
          groupBy === PlatformMetricsGroupBy.OPERATOR
            ? (names.get(String(row.key)) ?? null)
            : null,
      })),
      totals: platformRow(result.totals),
    },
  };
}
