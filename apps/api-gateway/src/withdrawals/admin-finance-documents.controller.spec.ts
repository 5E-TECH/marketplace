import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  FINANCE_BALANCE_MOVEMENT_RPC,
  OPERATOR_BONUS_RPC,
  OperatorBonusReportDto,
  OperatorBonusReportRowDto,
  Role,
  ROLES_KEY,
} from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import {
  AdminFinanceDocumentsController,
  OPERATOR_BONUS_EXPORT_ACTION,
  WITHDRAWAL_RECEIPT_ACTION,
} from './admin-finance-documents.controller';
import { bonusSom, operatorBonusPdf } from '../leads/operator-bonus-pdf';

const row = (
  o: Partial<OperatorBonusReportRowDto>,
): OperatorBonusReportRowDto => ({
  operatorId: null,
  operatorName: null,
  sales: 0,
  salesBonusEarned: 0,
  upsells: 0,
  upsellBonusEarned: 0,
  cancelledCount: 0,
  cancelled: 0,
  cancelledReturned: 0,
  cancelledFraud: 0,
  salesBonus: 0,
  upsellBonus: 0,
  total: 0,
  ...o,
});

/** BE-51 javobi: ikki operator, biri manfiy (bekor qilingan oyidan oshib ketgan). */
const REPORT: OperatorBonusReportDto = {
  month: '2026-12',
  from: '2026-12-01',
  to: '2026-12-31',
  closed: true,
  saleBonusSetting: 5000,
  upsellBonusSetting: 10000,
  items: [
    row({
      operatorId: '61',
      operatorName: 'Dilnoza Karimova',
      sales: 3,
      salesBonusEarned: 15000,
      upsells: 2,
      upsellBonusEarned: 20000,
      cancelledCount: 1,
      cancelled: 5000,
      cancelledReturned: 5000,
      salesBonus: 10000,
      upsellBonus: 20000,
      total: 30000,
    }),
    row({
      operatorId: '62',
      operatorName: 'Akmal Rasulov',
      cancelledCount: 2,
      cancelled: 10000,
      cancelledFraud: 10000,
      salesBonus: -10000,
      total: -10000,
    }),
  ],
  totals: row({
    sales: 3,
    salesBonusEarned: 15000,
    upsells: 2,
    upsellBonusEarned: 20000,
    cancelledCount: 3,
    cancelled: 15000,
    cancelledReturned: 5000,
    cancelledFraud: 10000,
    salesBonus: 0,
    upsellBonus: 20000,
    total: 20000,
  }),
} as OperatorBonusReportDto;

/**
 * BE-124: moliya hujjatlari — gateway. Rollar (FINANCE, SUPERADMIN; sotuvchi va boshqa rollar 403) —
 * `route-roles.spec.ts` da guard zanjiri bilan; bu yerda: vedomost jami = API jami (TC2), kvitansiya moliya RPC si,
 * audit avval (yozilmasa fayl yo‘q), CSRF (Authorization yoki X-Requested-With).
 */
describe('BE-124 AdminFinanceDocumentsController', () => {
  const receiptFile = {
    fileName: 'kvitansiya_77.pdf',
    contentType: 'application/pdf',
    base64: Buffer.from('%PDF-1.3 test').toString('base64'),
    withdrawalId: '77',
    affiliateId: '42',
    amount: 60000,
    taxAmount: 600,
    netAmount: 59400,
  };
  let lead: { send: jest.Mock };
  let finance: { send: jest.Mock };
  let identity: { send: jest.Mock };
  let controller: AdminFinanceDocumentsController;
  const user = { sub: '6', role: Role.FINANCE } as never;
  const res = () => ({ setHeader: jest.fn() });
  const req = (
    headers: Record<string, string> = { authorization: 'Bearer x' },
  ) => ({ headers }) as never;

  beforeEach(() => {
    lead = { send: jest.fn(() => of(REPORT)) };
    finance = { send: jest.fn(() => of(receiptFile)) };
    identity = { send: jest.fn(() => of({ id: '1' })) };
    controller = new AdminFinanceDocumentsController(
      lead as never,
      finance as never,
      identity as never,
    );
  });

  it('faqat FINANCE va SUPERADMIN (ADMIN, AFFILIATE — yo‘q)', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminFinanceDocumentsController),
    ).toEqual([Role.FINANCE, Role.SUPERADMIN]);
  });

  it('TC2: vedomost PDF — qatorlar va «Jami» BE-51 hisobotidan (jami = API jami), DejaVu, audit', async () => {
    const r = res();
    const file = await controller.bonusPdf(
      { month: '2026-12' },
      user,
      '10.0.0.1',
      req(),
      r as never,
    );
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: OPERATOR_BONUS_RPC.REPORT },
      { query: { month: '2026-12' } },
    );
    const headers = file.getHeaders();
    expect(headers.type).toBe('application/pdf');
    expect(headers.disposition).toBe(
      'attachment; filename="operator-bonus_2026-12.pdf"',
    );
    expect(r.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    const chunks: Buffer[] = [];
    for await (const c of file.getStream()) chunks.push(c as Buffer);
    const { text, fonts } = inspectPdf(Buffer.concat(chunks));
    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts.every((f) => f.includes('DejaVuSansCondensed'))).toBe(true);
    for (const part of [
      'OPERATORLAR BONUS VEDOMOSTI',
      'Dilnoza Karimova (ID 61)',
      'Akmal Rasulov (ID 62)',
      '30 000 so‘m',
      '−10 000 so‘m',
      'Jami',
      // jami qatori — API `totals.total`, qayta hisoblanmagan
      bonusSom(REPORT.totals.total),
      '−15 000 so‘m',
    ])
      expect(text).toContain(part);
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        actorId: '6',
        action: OPERATOR_BONUS_EXPORT_ACTION,
        entityType: 'OperatorBonusReport',
        entityId: '2026-12',
        meta: expect.objectContaining({
          month: '2026-12',
          format: 'pdf',
          operators: 2,
          total: 20000,
          ip: '10.0.0.1',
        }),
      }),
    );
  });

  it('vedomost: audit yozilmasa — 503, cookie bilan sarlavhasiz — 403', async () => {
    identity.send.mockReturnValue(throwError(() => new Error('down')));
    await expect(
      controller.bonusPdf(
        { month: '2026-12' },
        user,
        '',
        req(),
        res() as never,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      controller.bonusPdf(
        { month: '2026-12' },
        user,
        '',
        req({}),
        res() as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(
      await controller
        .bonusPdf(
          { month: '2026-12' },
          user,
          '',
          req({ 'x-requested-with': 'XMLHttpRequest' }),
          res() as never,
        )
        .catch((e: unknown) => e),
    ).toBeInstanceOf(ServiceUnavailableException);
  });

  it('bo‘sh oy — vedomost chiqadi («bonus yozilmagan», jami 0)', async () => {
    const pdf = await operatorBonusPdf(
      { ...REPORT, items: [], totals: row({}) },
      '22.12.2026 10:00',
    );
    const { text } = inspectPdf(pdf);
    expect(text).toContain('2026-12 da bonus yozilmagan.');
    expect(text).toContain('0 so‘m');
  });

  it('ko‘p operator — sahifalarga bo‘linadi, sarlavha har sahifada', async () => {
    const items = Array.from({ length: 60 }, (_, i) =>
      row({ operatorId: String(100 + i), operatorName: `Operator ${i}` }),
    );
    const { pages } = inspectPdf(
      await operatorBonusPdf({ ...REPORT, items }, '22.12.2026 10:00'),
    );
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(page).toContain('Imzo');
    expect(pages.join('\n')).toContain('Operator 59 (ID 159)');
  });

  it('TC1: kvitansiya — moliya RPC si (sotuvchi filtrisiz), audit summa va soliq bilan, PDF', async () => {
    const r = res();
    const file = await controller.receipt(
      '77',
      user,
      '10.0.0.2',
      req(),
      r as never,
    );
    expect(finance.send).toHaveBeenCalledWith(
      { cmd: FINANCE_BALANCE_MOVEMENT_RPC.ADMIN_RECEIPT },
      { id: '77' },
    );
    expect(file.getHeaders()).toMatchObject({
      type: 'application/pdf',
      disposition: 'attachment; filename="kvitansiya_77.pdf"',
    });
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: WITHDRAWAL_RECEIPT_ACTION,
        entityType: 'WithdrawalRequest',
        entityId: '77',
        meta: expect.objectContaining({
          affiliateId: '42',
          amount: 60000,
          taxAmount: 600,
          netAmount: 59400,
          ip: '10.0.0.2',
        }),
      }),
    );
  });

  it('kvitansiya: topilmasa — 404 va audit yozilmaydi; audit yozilmasa — 503; sarlavhasiz — 403', async () => {
    finance.send.mockReturnValueOnce(
      throwError(() => new NotFoundException('Kvitansiya topilmadi')),
    );
    await expect(
      controller.receipt('78', user, '', req(), res() as never),
    ).rejects.toMatchObject({ status: 404 });
    expect(identity.send).not.toHaveBeenCalled();

    identity.send.mockReturnValue(throwError(() => new Error('down')));
    await expect(
      controller.receipt('77', user, '', req(), res() as never),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    finance.send.mockClear();
    await expect(
      controller.receipt('77', user, '', req({}), res() as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(finance.send).not.toHaveBeenCalled();
  });
});
