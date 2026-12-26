import { Logger } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  CATALOG_DISPLAY_LOOKUP,
  IDENTITY_USER_NAMES,
  PLATFORM_METRICS_RPC,
  PlatformLeadMetricsRowDto,
  PlatformMetricsGroupBy,
  REPORT_EXPORT_ACTION,
  ReportExportFormat,
  Role,
  ROLES_KEY,
} from '@app/common';
import { AdminMetricsController } from '../metrics/admin-metrics.controller';
import { zeroOperatorRow } from '../metrics/platform-row';
import { AdminMetricsExportController } from './admin-metrics-export.controller';
import { REPORT_PDF_MAX_ROWS } from './report-file';

const admin = { sub: '7', role: Role.ADMIN } as never;
const api = { headers: { 'x-requested-with': 'XMLHttpRequest' } } as never;
const res = () => ({ setHeader: jest.fn() });

async function body(file: { getStream(): NodeJS.ReadableStream }) {
  const parts: Buffer[] = [];
  for await (const part of file.getStream()) parts.push(Buffer.from(part));
  return Buffer.concat(parts);
}
const csv = async (file: { getStream(): NodeJS.ReadableStream }) =>
  (await body(file))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .split('\r\n');

const funnelRow = (
  key: string,
  over: Partial<PlatformLeadMetricsRowDto> = {},
): PlatformLeadMetricsRowDto => ({
  key,
  clicks: 100,
  leads: 20,
  invalid: 2,
  duplicates: 1,
  validLeads: 17,
  noContact: 3,
  attempts: null,
  worked: null,
  confirmed: 8,
  delivered: 5,
  refused: 1,
  validLeadRate: 85,
  approveRate: 47,
  saleRate: 83,
  lostLeadRate: 18,
  firstCallMedianMinutes: 4,
  averageCheck: 249000,
  upsellRate: 25,
  affiliateIncome: 325000,
  epc: 3250,
  ...over,
});
const operatorRow = (key: string, over = {}) => ({
  ...zeroOperatorRow(key),
  attempts: 30,
  worked: 12,
  confirmed: 6,
  delivered: 4,
  refused: 1,
  approveRate: 50,
  saleRate: 80,
  firstCallMedianMinutes: 3,
  ...over,
});

/** BE-79 (ADM-5, OPR-7): rahbariyat paneli va operatorlar KPI fayli — ekran bilan bir funksiya, faqat admin, auditda. */
describe('AdminMetricsExportController (BE-79)', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  const dayLeads = {
    rows: [
      funnelRow('2026-12-01'),
      funnelRow('2026-12-02', { clicks: 0, epc: null }),
    ],
    totals: funnelRow('TOTAL', { clicks: 100 }),
  };
  const dayFinance = {
    rows: [
      {
        key: '2026-12-01',
        contributionPerSale: 12500.5,
        platformShare: 62500,
        reconciliationDiff: -3000,
        withdrawalMedianHours: 20,
      },
    ],
    totals: {
      key: 'TOTAL',
      contributionPerSale: 12500.5,
      platformShare: 62500,
      reconciliationDiff: -3000,
      withdrawalMedianHours: 20,
    },
  };

  function setup(
    opts: {
      leads?: unknown;
      operatorStats?: (id: string) => unknown;
      identity?: jest.Mock;
    } = {},
  ) {
    const lead = jest.fn(
      (pattern: { cmd: string }, data: { operatorId?: string }) =>
        pattern.cmd === PLATFORM_METRICS_RPC.LEADS
          ? of(opts.leads ?? dayLeads)
          : of(opts.operatorStats?.(String(data.operatorId)) ?? {}),
    );
    const finance = jest.fn(() => of(dayFinance));
    const identity =
      opts.identity ??
      jest.fn((pattern: { cmd: string }, data: { ids?: string[] }) =>
        pattern.cmd === IDENTITY_USER_NAMES
          ? of(
              (data.ids ?? []).map((id) => ({
                id,
                name: `Ism ${id}`,
                role: 'OPERATOR_LEAD',
              })),
            )
          : of({ id: '1' }),
      );
    const catalog = jest.fn(() =>
      of({
        shops: [],
        products: [{ id: '501', name: 'Quloqchin; qora' }],
        variants: [],
      }),
    );
    const ctrl = new AdminMetricsExportController(
      { send: lead } as never,
      { send: finance } as never,
      { send: identity } as never,
      { send: catalog } as never,
    );
    return { ctrl, lead, finance, identity, catalog };
  }

  it('T8: faqat ADMIN va SUPERADMIN', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminMetricsExportController),
    ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
  });

  it('qiymatlar ekrandagi bilan bir xil: `GET /admin/metrics` ning RPC lari va javobi', async () => {
    const { ctrl, lead, finance } = setup();
    const out = await ctrl.export(
      { from: '2026-12-01', to: '2026-12-02' } as never,
      admin,
      '10.0.0.1',
      api,
      res() as never,
    );
    const screen = setup();
    const shown = await new AdminMetricsController(
      { send: screen.lead } as never,
      { send: screen.finance } as never,
    ).metrics({ from: '2026-12-01', to: '2026-12-02' } as never);
    // ekran va fayl bir xil so‘rov bilan
    expect(lead.mock.calls[0]).toEqual(screen.lead.mock.calls[0]);
    expect(finance.mock.calls[0]).toEqual(screen.finance.mock.calls[0]);

    const lines = await csv(out);
    expect(lines[0].split(';')).toEqual([
      'Kun',
      'Kliklar',
      'Lidlar',
      'Yaroqsiz',
      'Dublikat',
      'Yaroqli lidlar',
      'Aloqa bo‘lmadi',
      'Tasdiqlangan',
      'Sotuv (mijoz oldi)',
      'Rad etilgan',
      'Yaroqli lid, %',
      'Tasdiq, %',
      'Sotilish, %',
      'Yo‘qotilgan lid, %',
      'Birinchi qo‘ng‘iroq (median), daq',
      'O‘rtacha chek, so‘m',
      'Upsell, %',
      'Sotuvchi daromadi, so‘m',
      'EPC, so‘m',
      'Hissa bitta sotuvdan, so‘m',
      'Platforma ulushi, so‘m',
      'Sverka farqi, so‘m',
      'Pul yechish (median), soat',
    ]);
    const r = shown.leads.rows[0];
    expect(lines[1]).toBe(
      [
        '2026-12-01',
        r.clicks,
        r.leads,
        r.invalid,
        r.duplicates,
        r.validLeads,
        r.noContact,
        r.confirmed,
        r.delivered,
        r.refused,
        r.validLeadRate,
        r.approveRate,
        r.saleRate,
        r.lostLeadRate,
        r.firstCallMedianMinutes,
        r.averageCheck,
        r.upsellRate,
        r.affiliateIncome,
        r.epc,
        '12500,5',
        62500,
        -3000,
        20,
      ].join(';'),
    );
    // moliyasi yo‘q kun va null ko‘rsatkich — bo‘sh katak; oxirida jami
    expect(lines[2].endsWith(';;;;')).toBe(true);
    expect(lines[3].startsWith('Jami;100;')).toBe(true);
    expect(lines).toHaveLength(5); // sarlavha + 2 kun + jami + oxirgi CRLF
  });

  it('TC3: eksport auditga yoziladi; fayl keshlanmaydi', async () => {
    const { ctrl, identity } = setup();
    const response = res();
    await ctrl.export(
      {
        from: '2026-12-01',
        to: '2026-12-02',
        format: ReportExportFormat.CSV,
      } as never,
      admin,
      '10.0.0.1',
      api,
      response as never,
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '7',
        action: REPORT_EXPORT_ACTION.METRICS,
        entityType: 'PlatformMetrics',
        entityId: null,
        meta: {
          from: '2026-12-01',
          to: '2026-12-02',
          groupBy: PlatformMetricsGroupBy.DAY,
          format: 'csv',
          rows: 2,
          ip: '10.0.0.1',
        },
      },
    );
    expect(response.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
  });

  it('audit yozilmasa — 503; API mijozi bo‘lmasa (cookie bilan GET) — 403', async () => {
    const identity = jest.fn(() => throwError(() => new Error('yo‘q')));
    const { ctrl } = setup({ identity });
    await expect(
      ctrl.export(
        { from: '2026-12-01', to: '2026-12-02' } as never,
        admin,
        '',
        api,
        res() as never,
      ),
    ).rejects.toMatchObject({ status: 503 });
    await expect(
      setup().ctrl.export(
        { from: '2026-12-01', to: '2026-12-02' } as never,
        admin,
        '',
        { headers: {} } as never,
        res() as never,
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('offer kesimi: mahsulot nomi (catalog) bilan; nom topilmasa — #ID', async () => {
    const { ctrl, catalog } = setup({
      leads: {
        rows: [funnelRow('501'), funnelRow('502')],
        totals: funnelRow('TOTAL'),
      },
    });
    const lines = await csv(
      await ctrl.export(
        {
          from: '2026-12-01',
          to: '2026-12-02',
          groupBy: PlatformMetricsGroupBy.OFFER,
        } as never,
        admin,
        '',
        api,
        res() as never,
      ),
    );
    expect(catalog).toHaveBeenCalledWith(
      { cmd: CATALOG_DISPLAY_LOOKUP },
      { productIds: ['501', '502'] },
    );
    expect(lines[0].startsWith('Mahsulot ID si;Mahsulot;Kliklar;')).toBe(true);
    expect(lines[1].startsWith('501;"Quloqchin; qora";100;')).toBe(true);
    expect(lines[2].startsWith('502;#502;')).toBe(true);
    expect(lines[0]).not.toContain('Hissa');
  });

  it('PDF: hujjat tuziladi; qatorlar chegaradan ko‘p — 400 (CSV tanlanadi), audit yozilmaydi', async () => {
    const { ctrl } = setup();
    const pdf = await body(
      await ctrl.export(
        {
          from: '2026-12-01',
          to: '2026-12-02',
          format: ReportExportFormat.PDF,
        } as never,
        admin,
        '',
        api,
        res() as never,
      ),
    );
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');

    const many = Array.from({ length: REPORT_PDF_MAX_ROWS + 1 }, (_, i) =>
      funnelRow(String(i + 1)),
    );
    const big = setup({ leads: { rows: many, totals: funnelRow('TOTAL') } });
    await expect(
      big.ctrl.export(
        {
          from: '2026-12-01',
          to: '2026-12-02',
          groupBy: PlatformMetricsGroupBy.AFFILIATE,
          format: ReportExportFormat.PDF,
        } as never,
        admin,
        '',
        api,
        res() as never,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(big.identity).not.toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.anything(),
    );
  });

  it('OPR-7: operatorlar KPI — operator kesimi qatorlari + upsell (operator ekrani RPC si), jami', async () => {
    const stats: Record<string, unknown> = {
      '31': { upsellRate: 25, upsellBonus: 20000, upsellBonusCount: 2 },
      '32': { upsellRate: null, upsellBonus: -10000, upsellBonusCount: -1 },
    };
    const { ctrl, lead, finance, identity } = setup({
      leads: {
        rows: [operatorRow('31'), operatorRow('32', { approveRate: null })],
        totals: operatorRow('TOTAL', { attempts: 60 }),
      },
      operatorStats: (id) => stats[id],
    });
    const lines = await csv(
      await ctrl.operators(
        { from: '2026-12-01', to: '2026-12-07' } as never,
        admin,
        '10.0.0.1',
        api,
        res() as never,
      ),
    );
    expect(lead).toHaveBeenCalledWith(
      { cmd: PLATFORM_METRICS_RPC.LEADS },
      {
        from: '2026-12-01',
        to: '2026-12-07',
        groupBy: PlatformMetricsGroupBy.OPERATOR,
      },
    );
    expect(finance).not.toHaveBeenCalled();
    for (const operatorId of ['31', '32'])
      expect(lead).toHaveBeenCalledWith(
        { cmd: 'lead.stats.operator' },
        { operatorId, query: { from: '2026-12-01', to: '2026-12-07' } },
      );
    expect(lines[0]).toBe(
      'Operator ID si;Operator;Urinishlar;Ishlagan yaroqli lidlar;Tasdiqlangan;Sotuv (mijoz oldi);Rad etilgan;Tasdiq, %;Sotilish, %;Birinchi qo‘ng‘iroq (median), daq;Upsell, %;Upsell bonusi, so‘m;Upsell bonusi, dona',
    );
    expect(lines[1]).toBe('31;Ism 31;30;12;6;4;1;50;80;3;25;20000;2');
    expect(lines[2]).toBe('32;Ism 32;30;12;6;4;1;;80;3;;-10000;-1');
    expect(lines[3]).toBe('Jami;;60;12;6;4;1;50;80;3;;10000;1');
    expect(identity).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: REPORT_EXPORT_ACTION.OPERATOR_KPI,
        meta: {
          from: '2026-12-01',
          to: '2026-12-07',
          format: 'csv',
          rows: 2,
          ip: '10.0.0.1',
        },
      }),
    );
  });

  it('OPR-7: biror operator statistikasi olinmasa — fayl yo‘q (chala fayl berilmaydi), audit yozilmaydi', async () => {
    const { ctrl, identity } = setup({
      leads: { rows: [operatorRow('31')], totals: operatorRow('TOTAL') },
      operatorStats: () => {
        throw new Error('lead yo‘q');
      },
    });
    await expect(
      ctrl.operators(
        { from: '2026-12-01', to: '2026-12-07' } as never,
        admin,
        '',
        api,
        res() as never,
      ),
    ).rejects.toBeDefined();
    expect(identity).not.toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.anything(),
    );
  });
});
