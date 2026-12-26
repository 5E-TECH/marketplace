import {
  ExecutionContext,
  ForbiddenException,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { Request } from 'express';
import { of, throwError } from 'rxjs';
import { inflateRawSync } from 'zlib';
import {
  ErrorCode,
  JwtUser,
  LedgerLineKind,
  Role,
  ROLES_KEY,
  RolesGuard,
  TURNOVER_TAX_RPC,
  TurnoverTaxQueryDto,
  TurnoverTaxReportDto,
  TurnoverYearStatus,
} from '@app/common';
import {
  AdminTurnoverTaxController,
  TURNOVER_EXPORT_ACTION,
  TURNOVER_TIMEOUT_MESSAGE,
} from './admin-turnover-tax.controller';

const report = (
  over: Partial<TurnoverTaxReportDto> = {},
): TurnoverTaxReportDto => ({
  month: '2026-02',
  closed: true,
  lines: [
    {
      lineKind: LedgerLineKind.PLATFORM_SERVICE,
      accrued: 10_500_000,
      reversed: -500_000,
      amount: 10_000_000,
    },
    {
      lineKind: LedgerLineKind.STORAGE_FEE,
      accrued: 0,
      reversed: 0,
      amount: 0,
    },
    {
      lineKind: LedgerLineKind.EARLY_PAYMENT_FEE,
      accrued: 0,
      reversed: 0,
      amount: 0,
    },
  ],
  base: 10_000_000,
  ratePercent: 4,
  tax: 400_000,
  excluded: {
    refusalFee: -40_000,
    callCenter: 1_200_000,
    operatorFee: 300_000,
  },
  lateEntries: { count: 0, amount: 0 },
  withholding: { payments: 3, gross: 2_350_050, tax: 23_501 },
  reconciliation: {
    tax: { report: 23_501, ledger: 23_501, diff: 0, ok: true },
    platform: { report: 9_960_000, ledger: 9_960_000, diff: 0, ok: true },
    failedOrders: 0,
    ok: true,
  },
  year: {
    year: '2026',
    months: [
      { month: '2026-01', base: 7_000_000, ratePercent: 4, tax: 280_000 },
      { month: '2026-02', base: 10_000_000, ratePercent: 4, tax: 400_000 },
    ],
    revenue: 17_000_000,
    limit: 5_000_000_000,
    warningPercent: 80,
    warningAmount: 4_000_000_000,
    usedPercent: 0.3,
    status: TurnoverYearStatus.OK,
    vatRequired: false,
    exceededMonth: null,
    alertedAt: null,
  },
  payerName: '=Elchi Market MChJ',
  payerTin: '312345678',
  ...over,
});

const rpc = (value: unknown) => ({ send: jest.fn(() => of(value)) });
const res = () => ({ setHeader: jest.fn() });
const fin: JwtUser = { sub: '5', role: Role.FINANCE } as JwtUser;
const api = { headers: { 'x-requested-with': 'XMLHttpRequest' } } as never;

async function bytes(file: StreamableFile): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of file.getStream()) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** Varaq kataklari: `A1` → qiymat (matn yoki son). */
function cells(zip: Buffer): Record<string, string | number> {
  const name = 'xl/worksheets/sheet1.xml';
  let p = zip.readUInt32LE(
    zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])) + 16,
  );
  for (;;) {
    const nameLen = zip.readUInt16LE(p + 28);
    if (zip.toString('utf8', p + 46, p + 46 + nameLen) === name) break;
    p += 46 + nameLen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  const local = zip.readUInt32LE(p + 42);
  const start = local + 30 + zip.readUInt16LE(local + 26);
  const xml = inflateRawSync(
    zip.subarray(start, start + zip.readUInt32LE(p + 20)),
  ).toString('utf8');
  const out: Record<string, string | number> = {};
  for (const m of xml.matchAll(
    /<c r="([A-Z]+\d+)"[^>]*>(?:<v>([^<]*)<\/v>|<is><t[^>]*>([^<]*)<\/t><\/is>)<\/c>/g,
  ))
    out[m[1]] = m[2] === undefined ? m[3] : Number(m[2]);
  return out;
}

/** Birinchi ustuni `label` bo‘lgan qator: B–E. */
function row(c: Record<string, string | number>, label: string) {
  const ref = Object.keys(c).find((k) => k.startsWith('A') && c[k] === label);
  if (!ref) throw new Error(`qator yo‘q: ${label}`);
  return ['B', 'C', 'D', 'E'].map((col) => c[`${col}${ref.slice(1)}`]);
}

describe('BE-104 aylanma solig‘i — gateway', () => {
  const make = (finance: unknown, identity: unknown = rpc({ ok: true })) =>
    new AdminTurnoverTaxController(finance as never, identity as never);
  const download = async (value: TurnoverTaxReportDto) =>
    cells(
      await bytes(
        await make(rpc(value)).export(
          { month: value.month },
          fin,
          '1.1.1.1',
          api,
          res() as never,
        ),
      ),
    );

  it.each(Object.values(Role))(
    'ruxsat (%s): faqat FINANCE va SUPERADMIN',
    (role) => {
      expect(
        Reflect.getMetadata(ROLES_KEY, AdminTurnoverTaxController),
      ).toEqual([Role.FINANCE, Role.SUPERADMIN]);
      const guard = new RolesGuard(new Reflector());
      for (const h of ['report', 'export'] as const) {
        const ctx = {
          getHandler: () => AdminTurnoverTaxController.prototype[h],
          getClass: () => AdminTurnoverTaxController,
          switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
        } as unknown as ExecutionContext;
        if (role === Role.FINANCE || role === Role.SUPERADMIN)
          expect(guard.canActivate(ctx)).toBe(true);
        else expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
      }
    },
  );

  it.each([
    [{ month: '2026-12' }, 0],
    [{ month: '2026-13' }, 1],
    [{ month: '2026-1' }, 1],
    [{}, 1],
  ])('parametr %j → xatolar %i', async (q, n) => {
    expect(
      await validate(plainToInstance(TurnoverTaxQueryDto, q)),
    ).toHaveLength(n);
  });

  it('JSON — moliya javobining o‘zi; muddat tugasa — 503 tushunarli matn bilan', async () => {
    const finance = rpc(report());
    await expect(make(finance).report({ month: '2026-02' })).resolves.toEqual(
      report(),
    );
    expect(finance.send).toHaveBeenCalledWith(
      { cmd: TURNOVER_TAX_RPC.REPORT },
      { month: '2026-02' },
    );
    const slow = {
      send: () =>
        throwError(() => ({
          statusCode: 503,
          message: 'x',
          errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
        })),
    };
    await expect(make(slow).report({ month: '2026-02' })).rejects.toThrow(
      TURNOVER_TIMEOUT_MESSAGE,
    );
  });

  it('TC3 (qisman): XLSX — baza, 4%, ushlangan 1% alohida, solishtiruv, yillik jadval; summalar son', async () => {
    const c = await download(report());
    expect(c.A1).toBe('Aylanma solig‘i hisoboti — Fevral 2026');
    expect(c.A2).toBe('Soliq to‘lovchi: =Elchi Market MChJ, STIR 312345678');
    expect(c.A4).toContain('VAQTINCHALIK SHAKL');
    expect(row(c, 'Ko‘rsatkich')).toEqual([
      'Hisoblangan (so‘m)',
      'Qaytarilgan (so‘m)',
      'Jami (so‘m)',
      'Izoh',
    ]);
    expect(row(c, 'Platforma xizmati').slice(0, 3)).toEqual([
      10_500_000, -500_000, 10_000_000,
    ]);
    // BE-118: saqlash xizmati alohida qator, kodi emas — nomi bilan
    expect(row(c, 'Saqlash xizmati (optoviklardan)')[2]).toBe(0);
    expect(row(c, 'Erta to‘lov foizi (optoviklardan)')[2]).toBe(0); // BE-120
    expect(row(c, 'Soliq bazasi (platforma ulushi)')[2]).toBe(10_000_000);
    expect(row(c, 'Aylanma solig‘i 4%')[2]).toBe(400_000);
    expect(row(c, 'Ushlangan soliq 1% (TAX hisobi)').slice(0, 3)).toEqual([
      3, 2_350_050, 23_501,
    ]);
    expect(row(c, 'TAX — ushlangan 1%')).toEqual([23_501, 23_501, 0, 'mos']);
    expect(row(c, 'PLATFORM_SERVICE — soliq bazasi va rad to‘lovi')).toEqual([
      9_960_000,
      9_960_000,
      0,
      'mos',
    ]);
    expect(row(c, 'Yanvar 2026').slice(0, 3)).toEqual([
      7_000_000, 280_000, 7_000_000,
    ]);
    expect(row(c, 'Fevral 2026').slice(0, 3)).toEqual([
      10_000_000, 400_000, 17_000_000,
    ]);
    expect(row(c, 'QQS chegarasi')[2]).toBe(5_000_000_000);
    expect(row(c, 'Ogohlantirish chegarasidan past')).toBeDefined();
    const text = Object.values(c).join('\n');
    expect(text).not.toContain('OY TUGAMAGAN');
    expect(text).not.toContain('BAZA TO‘LIQ EMAS');
    expect(text).not.toContain('Oy tugagandan keyin');
  });

  it('XLSX ogohlantirishlari: tugamagan oy, kech yozilgan qatorlar, ledger farqi, manfiy baza, chegaradan oshgan', async () => {
    const base = report();
    const c = await download(
      report({
        closed: false,
        base: -5,
        tax: 0,
        lateEntries: { count: 2, amount: 900 },
        reconciliation: {
          tax: { report: 0, ledger: 7, diff: 7, ok: false },
          platform: { report: 1, ledger: 1, diff: 0, ok: false },
          failedOrders: 3,
          ok: false,
        },
        year: {
          ...base.year,
          status: TurnoverYearStatus.EXCEEDED,
          vatRequired: true,
          exceededMonth: '2026-01',
        },
      }),
    );
    const text = Object.values(c).join('\n');
    expect(text).toContain('OY TUGAMAGAN');
    expect(text).toContain(
      'BAZA TO‘LIQ EMAS: ledgerga yozilmay qolgan buyurtmalar — 3 ta',
    );
    expect(text).toContain('Oy tugagandan keyin yozilgan qatorlar: 2 ta, 900');
    expect(row(c, 'TAX — ushlangan 1%')[3]).toBe('FARQ 7 so‘m');
    expect(
      row(c, 'PLATFORM_SERVICE — soliq bazasi va rad to‘lovi')[3],
    ).toContain('MOS EMAS');
    expect(row(c, 'Aylanma solig‘i 4%')).toEqual([
      undefined,
      undefined,
      0,
      'Baza manfiy (qaytarish ko‘p) — soliq 0',
    ]);
    expect(row(c, 'CHEGARADAN OSHDI — QQS kerak')[3]).toContain(
      'Oshgan oy: Yanvar 2026. QQS hisobi bu faylda yo‘q',
    );
  });

  it('har yuklash auditda; fayl nomi va keshlanmaslik', async () => {
    const identity = rpc({ ok: true });
    const r = res();
    const file = await make(rpc(report()), identity).export(
      { month: '2026-02' },
      fin,
      '10.0.0.1',
      api,
      r as never,
    );
    expect(file.getHeaders().disposition).toBe(
      'attachment; filename="aylanma-soligi_2026-02.xlsx"',
    );
    expect(r.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '5',
        action: TURNOVER_EXPORT_ACTION,
        entityType: 'TurnoverTax',
        entityId: '2026-02',
        meta: {
          month: '2026-02',
          format: 'xlsx',
          closed: true,
          base: 10_000_000,
          ratePercent: 4,
          tax: 400_000,
          withheldTax: 23_501,
          yearRevenue: 17_000_000,
          vatRequired: false,
          ledgerOk: true,
          role: Role.FINANCE,
          ip: '10.0.0.1',
        },
      },
    );
  });

  it('audit yozilmasa — 503, fayl berilmaydi; boshqa saytdan (cookie bilan) — 403, moliyaga so‘rov ham yo‘q', async () => {
    const r = res();
    await expect(
      make(rpc(report()), {
        send: () => throwError(() => new Error('down')),
      }).export({ month: '2026-02' }, fin, '1.1.1.1', api, r as never),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(r.setHeader).not.toHaveBeenCalled();

    const finance = rpc(report());
    await expect(
      make(finance).export(
        { month: '2026-02' },
        fin,
        '1.1.1.1',
        { headers: { cookie: 'a=b' } } as Request,
        res() as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(finance.send).not.toHaveBeenCalled();
  });
});
