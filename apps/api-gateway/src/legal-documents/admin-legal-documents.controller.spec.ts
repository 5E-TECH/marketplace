import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  CATALOG_DISPLAY_LOOKUP,
  CATALOG_WHOLESALER_PAYMENT_DETAILS,
  CommissionReportDto,
  ElchiActDto,
  EsfExportFormat,
  EsfRow,
  EsfRowKind,
  EsfSummary,
  LEGAL_DOCUMENTS_RPC,
  LegalProvisionalReason,
  Role,
  ROLES_KEY,
} from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { REPORT_PDF_MAX_ROWS } from '../exports/report-file';
import {
  AdminLegalDocumentsController,
  ESF_CHANGED_MESSAGE,
  ESF_JSON_MAX_ROWS,
  LEGAL_EXPORT_ACTION,
} from './admin-legal-documents.controller';
import { ESF_CSV_HEADER, ESF_DRAFT_FORMAT } from './esf-export';

const ACT = {
  month: '2026-12',
  from: '2026-12-01',
  to: '2026-12-31',
  closed: true,
  opening: 11000,
  accrued: 1030000,
  withheld: 1050000,
  cancelled: 2000,
  closing: -11000,
  creditTurnover: 1030000,
  debitTurnover: 1052000,
  entries: 5,
  lines: [
    {
      journalKind: 'ORDER_DELIVERED',
      lineKind: 'HIDDEN_DELIVERY',
      orders: 3,
      amount: 1030000,
    },
    {
      journalKind: 'ORDER_REVERSAL',
      lineKind: 'HIDDEN_DELIVERY',
      orders: 1,
      amount: -2000,
    },
  ],
  days: [
    { day: '2026-12-05', accrued: 1030000, withheld: 1050000, cancelled: 2000 },
  ],
  returnedKept: { orders: 1, amount: 11000 },
  deliveryRounding: 1000,
  ledger: { accountBalance: -11000, entriesSum: -11000, ok: true },
  payerName: 'Elchi Marketplace MChJ',
  payerTin: '305000000',
} as ElchiActDto;

const REPORT = {
  wholesaler: {
    id: '501',
    name: null,
    tin: null,
    contractNumber: null,
    contractDate: null,
  },
  from: '2027-01-01',
  to: '2027-01-31',
  deliveredFrom: '2026-12-28',
  deliveredTo: '2027-01-06',
  provisional: [LegalProvisionalReason.READY_ACTS],
  acts: [
    {
      id: '12',
      number: 'AS-000012',
      periodStart: '2027-01-04',
      periodEnd: '2027-01-10',
      status: 'PAID',
      items: 2,
      totalAmount: 280000,
      storageAmount: 0,
      earlyPaymentAmount: 0,
      debtDeducted: 0,
      payable: 280000,
      paidOn: '2027-01-12',
    },
    {
      id: '13',
      number: 'AS-000013',
      periodStart: '2027-01-11',
      periodEnd: '2027-01-17',
      status: 'READY',
      items: 1,
      totalAmount: 140000,
      storageAmount: 0,
      earlyPaymentAmount: 0,
      debtDeducted: null,
      payable: null,
      paidOn: null,
    },
  ],
  products: [
    {
      productId: '88',
      productName: null,
      quantity: 3,
      base: 420000,
      sale: 753000,
    },
  ],
  returns: [
    {
      actNumber: 'AS-000012',
      orderNumber: 'L-701',
      productId: '88',
      productName: null,
      quantity: 1,
      base: 140000,
      sale: 251000,
      returnedOn: '2027-01-13',
    },
  ],
  totals: {
    quantity: 3,
    base: 420000,
    sale: 753000,
    saleMinusBase: 333000,
    split: { affiliate: 195000, callCenter: 36000, elchi: 0, platform: 102000 },
    returnedQuantity: 1,
    returnedBase: 140000,
    returnedSale: 251000,
    readyReturnedBase: 0,
    readyReturnedSale: 0,
    netBase: 280000,
    netSale: 502000,
    storageAmount: 0,
    earlyPaymentAmount: 0,
    debtDeducted: 0,
    paid: 280000,
    awaitingPayment: 0,
    readyBase: 140000,
  },
  outstandingDebt: 140000,
  debtIncludesStorage: false,
  debtIncludesEarlyPayment: false,
  earlyPaymentsOpen: 0,
  notInAct: {
    holdItems: 1,
    holdAmount: 140000,
    availableItems: 0,
    availableAmount: 0,
  },
  ledger: { entriesSum: 420000, actsSum: 420000, ok: true },
  payerName: 'Elchi Marketplace MChJ',
  payerTin: '305000000',
} as CommissionReportDto;

const row = (over: Partial<EsfRow> = {}): EsfRow => ({
  kind: EsfRowKind.SALE,
  actNumber: 'AS-000012',
  actPeriodStart: '2027-01-04',
  actPeriodEnd: '2027-01-10',
  wholesalerId: '501',
  orderNumber: 'L-701',
  deliveredOn: '2026-12-28',
  returnedOn: null,
  productId: '88',
  quantity: 1,
  base: 140000,
  sale: 251000,
  split: { affiliate: 65000, callCenter: 12000, elchi: 0, platform: 34000 },
  ...over,
});
const RETURN = row({
  kind: EsfRowKind.RETURN,
  returnedOn: '2027-01-13',
  quantity: -1,
  base: -140000,
  sale: -251000,
  split: { affiliate: -65000, callCenter: -12000, elchi: 0, platform: -34000 },
});

const SUMMARY: EsfSummary = {
  from: '2027-01-01',
  to: '2027-01-31',
  wholesalerId: null,
  provisional: [],
  totals: { rows: 3, base: 140000, sale: 251000 },
  sales: { rows: 2, base: 280000, sale: 502000 },
  returns: { rows: 1, base: -140000, sale: -251000 },
  ready: { acts: 0, items: 0, amount: 0 },
  wholesalerIds: ['501'],
  payerName: 'Elchi Marketplace MChJ',
  payerTin: '305000000',
};

/** BE-125: yuridik hujjatlar — gateway. Rollar guard zanjiri bilan `route-roles.spec.ts` da. */
describe('BE-125 AdminLegalDocumentsController', () => {
  let answers: Record<string, unknown>;
  let catalogDown: boolean;
  let finance: { send: jest.Mock };
  let catalog: { send: jest.Mock };
  let identity: { send: jest.Mock };
  let controller: AdminLegalDocumentsController;
  const user = { sub: '6', role: Role.FINANCE } as never;
  const res = () => ({ setHeader: jest.fn() }) as never;
  const req = (
    headers: Record<string, string> = { authorization: 'Bearer x' },
  ) => ({ headers }) as never;
  const period = { from: '2027-01-01', to: '2027-01-31' };
  const read = async (file: StreamableFile): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    for await (const c of file.getStream()) chunks.push(Buffer.from(c));
    return Buffer.concat(chunks);
  };
  const audited = () =>
    identity.send.mock.calls.map(
      ([, entry]) => entry as { action: string; meta: Record<string, unknown> },
    );

  beforeEach(() => {
    catalogDown = false;
    answers = {
      [LEGAL_DOCUMENTS_RPC.ELCHI_ACT]: ACT,
      [LEGAL_DOCUMENTS_RPC.COMMISSION_REPORT]: REPORT,
      [LEGAL_DOCUMENTS_RPC.ESF_SUMMARY]: SUMMARY,
    };
    finance = {
      send: jest.fn(({ cmd }: { cmd: string }, data: { after?: string }) => {
        if (cmd === LEGAL_DOCUMENTS_RPC.ESF_CHUNK)
          return of(
            data.after
              ? { rows: [RETURN], nextAfter: null }
              : {
                  rows: [row(), row({ orderNumber: 'L-702' })],
                  nextAfter: 'RETURN:0',
                },
          );
        return of(answers[cmd]);
      }),
    };
    catalog = {
      send: jest.fn(
        (
          { cmd }: { cmd: string },
          data: { ids?: string[]; productIds?: string[]; shopIds?: string[] },
        ) => {
          if (catalogDown) return throwError(() => new Error('down'));
          if (cmd === CATALOG_WHOLESALER_PAYMENT_DETAILS)
            return of(
              (data.ids ?? [])
                .filter((id) => id === '501')
                .map((id) => ({
                  id,
                  name: '=Optovik; MChJ',
                  tin: '301234567',
                  bankName: 'Ipoteka bank',
                  bankAccount: '20208000900123456789',
                  bankMfo: '00450',
                  contractNumber: 'K-12',
                  contractDate: '2026-12-01',
                })),
            );
          expect(cmd).toBe(CATALOG_DISPLAY_LOOKUP);
          return of({
            shops: (data.shopIds ?? [])
              .filter((id) => id === '777')
              .map((id) => ({ id, name: 'O‘chirilgan optovik' })),
            products: (data.productIds ?? []).map((id) => ({
              id,
              name: `Simsiz quloqchin ${id}`,
            })),
            variants: [],
          });
        },
      ),
    };
    identity = { send: jest.fn(() => of({ id: '1' })) };
    controller = new AdminLegalDocumentsController(
      finance as never,
      catalog as never,
      identity as never,
    );
  });

  it('faqat FINANCE va SUPERADMIN', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminLegalDocumentsController),
    ).toEqual([Role.FINANCE, Role.SUPERADMIN]);
  });

  describe('Elchi akti', () => {
    it('JSON — moliya javobining o‘zi, auditsiz', async () => {
      expect(await controller.elchiAct({ month: '2026-12' })).toBe(ACT);
      expect(identity.send).not.toHaveBeenCalled();
    });

    it('PDF: raqamlar javobdan, qarz tomoni so‘z bilan, vaqtinchalik shakl; audit', async () => {
      const file = await controller.elchiActPdf(
        { month: '2026-12' },
        user,
        '10.0.0.1',
        req(),
        res(),
      );
      expect(file.getHeaders().disposition).toBe(
        'attachment; filename="elchi-akt_2026-12.pdf"',
      );
      const { text, fonts } = inspectPdf(await read(file));
      expect(fonts.every((f) => f.includes('DejaVuSansCondensed'))).toBe(true);
      for (const part of [
        'ELCHI BILAN OYLIK AKT-SVERKA',
        'VAQTINCHALIK SHAKL',
        'oy yopilgan',
        'Elchi Marketplace MChJ, STIR 305000000',
        '11 000 so‘m — platforma Elchi’ga qarzdor',
        '11 000 so‘m — Elchi ortiqcha ushlagan',
        'kredit 1 030 000 so‘m, debet 1 052 000 so‘m',
        'qaytarish bilan bekor',
        '−2 000',
        '−22 000', // oy ichidagi o‘zgarish = closing − opening
      ])
        expect(text).toContain(part);
      expect(text).not.toContain('LEDGER FARQI');
      expect(audited()).toEqual([
        expect.objectContaining({
          action: LEGAL_EXPORT_ACTION.ELCHI_ACT,
          meta: expect.objectContaining({
            month: '2026-12',
            creditTurnover: 1030000,
            debitTurnover: 1052000,
            ledgerOk: true,
            ip: '10.0.0.1',
          }),
        }),
      ]);
    });

    it('oy tugamagan va ledger farqi — PDF da ogohlantirish', async () => {
      answers[LEGAL_DOCUMENTS_RPC.ELCHI_ACT] = {
        ...ACT,
        closed: false,
        ledger: { accountBalance: -10999, entriesSum: -11000, ok: false },
      };
      const file = await controller.elchiActPdf(
        { month: '2026-12' },
        user,
        '',
        req(),
        res(),
      );
      const { text } = inspectPdf(await read(file));
      expect(text).toContain('Oy hali tugamagan');
      expect(text).toContain('LEDGER FARQI');
    });
  });

  describe('Komissioner hisoboti', () => {
    it('JSON: nom va rekvizit katalogdan, bank hisobi chiqmaydi', async () => {
      const r = await controller.commissionReport({
        ...period,
        wholesalerId: '501',
      });
      expect(r.wholesaler).toEqual({
        id: '501',
        name: '=Optovik; MChJ',
        tin: '301234567',
        contractNumber: 'K-12',
        contractDate: '2026-12-01',
      });
      expect(r.products[0].productName).toBe('Simsiz quloqchin 88');
      expect(r.returns[0].productName).toBe('Simsiz quloqchin 88');
      expect(r.totals).toEqual(REPORT.totals);
      expect(JSON.stringify(r)).not.toMatch(/20208000900123456789|Ipoteka/);
    });

    it('katalog jim — summalar baribir chiqadi, nomlar null', async () => {
      catalogDown = true;
      const r = await controller.commissionReport({
        ...period,
        wholesalerId: '501',
      });
      expect(r.wholesaler.name).toBeNull();
      expect(r.totals).toEqual(REPORT.totals);
    });

    it('noma’lum optovik va ledgerda izi yo‘q — 404; o‘chirilgan optovik — nomi bilan', async () => {
      const empty = {
        ...REPORT,
        acts: [],
        products: [],
        returns: [],
        notInAct: {
          holdItems: 0,
          holdAmount: 0,
          availableItems: 0,
          availableAmount: 0,
        },
      };
      answers[LEGAL_DOCUMENTS_RPC.COMMISSION_REPORT] = empty;
      await expect(
        controller.commissionReport({ ...period, wholesalerId: '999' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      const deleted = await controller.commissionReport({
        ...period,
        wholesalerId: '777',
      });
      expect(deleted.wholesaler).toMatchObject({
        name: 'O‘chirilgan optovik',
        tin: null,
      });
    });

    it('PDF: aktlar, qaytarish, yakun; sotuv narxi yo‘q; READY qarzi «—»; audit', async () => {
      const file = await controller.commissionReportPdf(
        { ...period, wholesalerId: '501' },
        user,
        '',
        req(),
        res(),
      );
      expect(file.getHeaders().disposition).toBe(
        'attachment; filename="komissioner-hisoboti_501_2027-01-01_2027-01-31.pdf"',
      );
      const { text } = inspectPdf(await read(file));
      for (const part of [
        'KOMISSIONER HISOBOTI',
        'Yakuniy emas: bank fayli olinmagan akt bor',
        'AS-000012',
        'AS-000013',
        'Muzlatilmagan',
        'Simsiz quloqchin 88',
        '420 000 so‘m',
        'L-701',
        '280 000 so‘m',
        'komissiya shartnomasi № K-12, 01.12.2026',
        '1 ta qator, 140 000 so‘m',
        '(ID 501), STIR 301234567',
      ])
        expect(text).toContain(part);
      // BE-118: pullik saqlash bo‘lmagan hisobot shakli avvalgidek
      expect(text).toContain('Oldingi qaytarishlar qarzi ushlandi');
      expect(text).not.toContain('Saqlash');
      // sotuv narxi va farq optovikka ochilmaydi
      for (const hidden of ['753 000', '333 000', '251 000', '502 000'])
        expect(text).not.toContain(hidden);
      expect(audited()[0]).toMatchObject({
        action: LEGAL_EXPORT_ACTION.COMMISSION_REPORT,
        entityId: '501',
        meta: {
          base: 420000,
          provisional: [LegalProvisionalReason.READY_ACTS],
          ledgerOk: true,
        },
      });
    });

    it('BE-118: saqlash xizmati — aktlar jadvalida ustun, yakunda qator; o‘tkaziladigani shu bilan mos', async () => {
      answers[LEGAL_DOCUMENTS_RPC.COMMISSION_REPORT] = {
        ...REPORT,
        acts: [
          {
            ...REPORT.acts[0],
            storageAmount: 35000,
            debtDeducted: 5000,
            payable: 240000,
          },
        ],
        totals: {
          ...REPORT.totals,
          storageAmount: 35000,
          debtDeducted: 5000,
          paid: 240000,
        },
        debtIncludesStorage: true,
      };
      const file = await controller.commissionReportPdf(
        { ...period, wholesalerId: '501' },
        user,
        '',
        req(),
        res(),
      );
      const { text } = inspectPdf(await read(file));
      for (const part of [
        'Saqlash xizmati (90 kundan beri sotilmagan tovar)',
        '35 000 so‘m',
        '240 000 so‘m',
        'Oldingi aktlardan qolgan qarz ushlandi',
        'Komitentning ushlanmagan qarzi — qaytarish va saqlash (hozir)',
      ])
        expect(text).toContain(part);
      expect(text).not.toContain('Erta');
    });

    it('BE-120: erta to‘lov — aktlar jadvalida ustun, yakunda qator; saqlash bilan birga ham sig‘adi', async () => {
      const act = {
        ...REPORT.acts[0],
        storageAmount: 35000,
        earlyPaymentAmount: 200000,
        debtDeducted: 5000,
        payable: 40000,
      };
      for (const storageAmount of [35000, 0]) {
        answers[LEGAL_DOCUMENTS_RPC.COMMISSION_REPORT] = {
          ...REPORT,
          acts: [{ ...act, storageAmount }],
          totals: {
            ...REPORT.totals,
            storageAmount,
            earlyPaymentAmount: 200000,
            debtDeducted: 5000,
            paid: 40000,
          },
          debtIncludesStorage: storageAmount > 0,
          debtIncludesEarlyPayment: true,
          earlyPaymentsOpen: 70000,
        };
        const file = await controller.commissionReportPdf(
          { ...period, wholesalerId: '501' },
          user,
          '',
          req(),
          res(),
        );
        const { text } = inspectPdf(await read(file));
        for (const part of [
          'Erta to‘lov',
          'Aktlardan ayirilgan erta to‘lovlar',
          '200 000 so‘m',
          'Erta to‘langan, aktda hali ayirilmagan (hozir)',
          '70 000 so‘m',
          'Oldingi aktlardan qolgan qarz ushlandi',
          storageAmount
            ? 'qaytarish, saqlash va erta to‘lov (hozir)'
            : 'qaytarish va erta to‘lov (hozir)',
        ])
          expect(text).toContain(part);
      }
    });

    it('PDF imzolanadi: katalog jim bo‘lsa komitentsiz chiqmaydi — 503, audit yo‘q', async () => {
      catalogDown = true;
      await expect(
        controller.commissionReportPdf(
          { ...period, wholesalerId: '501' },
          user,
          '',
          req(),
          res(),
        ),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(identity.send).not.toHaveBeenCalled();
    });

    it('«Jami» yangi sahifaga tushsa ham ustun sarlavhasi bilan', async () => {
      for (let n = 20; n <= 45; n++) {
        answers[LEGAL_DOCUMENTS_RPC.COMMISSION_REPORT] = {
          ...REPORT,
          returns: [],
          products: Array.from({ length: n }, () => REPORT.products[0]),
        };
        const file = await controller.commissionReportPdf(
          { ...period, wholesalerId: '501' },
          user,
          '',
          req(),
          res(),
        );
        const { pages } = inspectPdf(await read(file));
        for (const page of pages.slice(1))
          if (page.includes('\nJami') || page.startsWith('Jami'))
            expect(page).toContain('Summa, so‘m');
      }
    });

    it('ko‘p tovar — sahifalarga bo‘linadi, sarlavha har sahifada; chegaradan oshsa 400', async () => {
      const products = (n: number) =>
        Array.from({ length: n }, (_, i) => ({
          ...REPORT.products[0],
          productId: String(i + 1),
        }));
      answers[LEGAL_DOCUMENTS_RPC.COMMISSION_REPORT] = {
        ...REPORT,
        products: products(120),
      };
      const file = await controller.commissionReportPdf(
        { ...period, wholesalerId: '501' },
        user,
        '',
        req(),
        res(),
      );
      const { pages, text } = inspectPdf(await read(file));
      expect(pages.length).toBeGreaterThan(2);
      expect(pages[1]).toContain('Tovar');
      expect(text).toContain('Simsiz quloqchin 120');
      answers[LEGAL_DOCUMENTS_RPC.COMMISSION_REPORT] = {
        ...REPORT,
        products: products(REPORT_PDF_MAX_ROWS),
      };
      await expect(
        controller.commissionReportPdf(
          { ...period, wholesalerId: '501' },
          user,
          '',
          req(),
          res(),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('ESF ma’lumoti', () => {
    const esf = (query: Record<string, unknown> = {}) =>
      controller.esfExport({ ...period, ...query }, user, '', req(), res());

    it('CSV: sarlavha, sotuv va manfiy qaytarish, formula himoyasi; audit fayldan oldin', async () => {
      const file = await esf();
      expect(file.getHeaders()).toMatchObject({
        type: 'text/csv; charset=utf-8',
        disposition:
          'attachment; filename="esf-malumot_2027-01-01_2027-01-31.csv"',
      });
      const text = (await read(file)).toString('utf8');
      const lines = text.replace('\uFEFF', '').trimEnd().split('\r\n');
      expect(lines).toHaveLength(4);
      expect(lines[0]).toBe(ESF_CSV_HEADER);
      expect(lines[1]).toBe(
        `Sotuv;AS-000012;2027-01-04;2027-01-10;L-701;2026-12-28;;501;"'=Optovik; MChJ";301234567;K-12;2026-12-01;88;` +
          'Simsiz quloqchin 88;1;140000;251000;111000;65000;12000;0;34000',
      );
      expect(lines[3]).toContain(
        '-1;-140000;-251000;-111000;-65000;-12000;0;-34000',
      );
      expect(lines[0].split(';')).toHaveLength(22);
      expect(audited()).toEqual([
        expect.objectContaining({
          action: LEGAL_EXPORT_ACTION.ESF,
          meta: expect.objectContaining({
            rows: 3,
            base: 140000,
            returns: 1,
            requisitesMissing: 0,
            format: 'csv',
          }),
        }),
      ]);
    });

    it('JSON: jami, rekvizit, qatorlar; yakuniy bo‘lmasa fayl nomida ko‘rinadi', async () => {
      answers[LEGAL_DOCUMENTS_RPC.ESF_SUMMARY] = {
        ...SUMMARY,
        provisional: [LegalProvisionalReason.READY_ACTS],
        ready: { acts: 1, items: 2, amount: 280000 },
        wholesalerIds: ['501', '777'],
      };
      const file = await esf({ format: EsfExportFormat.JSON });
      expect(file.getHeaders().disposition).toBe(
        'attachment; filename="esf-malumot_2027-01-01_2027-01-31_yakuniy-emas.json"',
      );
      const body = JSON.parse((await read(file)).toString('utf8'));
      expect(body).toMatchObject({
        format: ESF_DRAFT_FORMAT,
        currency: 'UZS',
        commissioner: { name: 'Elchi Marketplace MChJ', tin: '305000000' },
        requisitesMissing: ['777'],
        totals: SUMMARY.totals,
        notFrozenActs: { acts: 1, items: 2, amount: 280000 },
      });
      expect(body.rows).toHaveLength(3);
      expect(body.rows[0]).toMatchObject({
        productName: 'Simsiz quloqchin 88',
        saleMinusBase: 111000,
      });
      expect(JSON.stringify(body)).not.toContain('20208000900123456789');
    });

    it('MOL-1: qatorlar jami summary dan farq qilsa — JSON 503 (auditsiz), CSV oqimi uziladi', async () => {
      answers[LEGAL_DOCUMENTS_RPC.ESF_SUMMARY] = {
        ...SUMMARY,
        totals: { ...SUMMARY.totals, base: 140001 },
      };
      await expect(esf({ format: EsfExportFormat.JSON })).rejects.toThrow(
        ESF_CHANGED_MESSAGE,
      );
      expect(identity.send).not.toHaveBeenCalled();
      const file = await esf();
      await expect(read(file)).rejects.toThrow(ESF_CHANGED_MESSAGE);
    });

    it('optovik filtri: fayl nomida ID; noma’lum optovik — 404 (bo‘sh «yakuniy» fayl emas), sotuvi yo‘q optovik — bo‘sh fayl', async () => {
      const empty = { rows: 0, base: 0, sale: 0 };
      const none = {
        ...SUMMARY,
        totals: empty,
        sales: empty,
        returns: empty,
        wholesalerIds: [],
      };
      finance.send.mockImplementation(({ cmd }: { cmd: string }) =>
        cmd === LEGAL_DOCUMENTS_RPC.ESF_CHUNK
          ? of({ rows: [], nextAfter: null })
          : of(answers[cmd]),
      );
      answers[LEGAL_DOCUMENTS_RPC.ESF_SUMMARY] = {
        ...none,
        wholesalerId: '999',
      };
      await expect(esf({ wholesalerId: '999' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(identity.send).not.toHaveBeenCalled();
      answers[LEGAL_DOCUMENTS_RPC.ESF_SUMMARY] = {
        ...none,
        wholesalerId: '501',
      };
      const file = await esf({ wholesalerId: '501' });
      expect(file.getHeaders().disposition).toBe(
        'attachment; filename="esf-malumot_2027-01-01_2027-01-31_optovik-501.csv"',
      );
      expect((await read(file)).toString('utf8')).toBe(
        `\uFEFF${ESF_CSV_HEADER}\r\n`,
      );
    });

    it('JSON qator chegarasi — 400; katalog jim — 503, audit yo‘q', async () => {
      answers[LEGAL_DOCUMENTS_RPC.ESF_SUMMARY] = {
        ...SUMMARY,
        totals: { ...SUMMARY.totals, rows: ESF_JSON_MAX_ROWS + 1 },
      };
      await expect(
        esf({ format: EsfExportFormat.JSON }),
      ).rejects.toBeInstanceOf(BadRequestException);
      answers[LEGAL_DOCUMENTS_RPC.ESF_SUMMARY] = SUMMARY;
      catalogDown = true;
      await expect(esf()).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(identity.send).not.toHaveBeenCalled();
    });
  });

  it('fayllar: audit yozilmasa — 503; cookie bilan sarlavhasiz — 403', async () => {
    const files = (r: never) => [
      () => controller.elchiActPdf({ month: '2026-12' }, user, '', r, res()),
      () =>
        controller.commissionReportPdf(
          { ...period, wholesalerId: '501' },
          user,
          '',
          r,
          res(),
        ),
      () => controller.esfExport({ ...period }, user, '', r, res()),
      () =>
        controller.esfExport(
          { ...period, format: EsfExportFormat.JSON },
          user,
          '',
          r,
          res(),
        ),
    ];
    for (const file of files(req({ cookie: 'a=b' })))
      await expect(file()).rejects.toBeInstanceOf(ForbiddenException);
    expect(finance.send).not.toHaveBeenCalled();
    identity.send.mockReturnValue(throwError(() => new Error('down')));
    for (const file of files(req()))
      await expect(file()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
