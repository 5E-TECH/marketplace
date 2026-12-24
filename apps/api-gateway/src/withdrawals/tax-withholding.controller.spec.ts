import {
  ExecutionContext,
  ForbiddenException,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { of, throwError } from 'rxjs';
import { inflateRawSync } from 'zlib';
import {
  JwtUser,
  Role,
  ROLES_KEY,
  RolesGuard,
  sealPinfl,
  TAX_WITHHOLDING_RPC,
  TaxIncomeStatementQueryDto,
  TaxIncomeStatementResult,
  TaxWithholdingExportFormat,
  TaxWithholdingExportQueryDto,
  TaxWithholdingRegistryResult,
  WithdrawalOwnerType,
} from '@app/common';
import { columnName } from '../exports/xlsx';
import {
  AdminTaxWithholdingController,
  TAX_EXPORT_ACTION,
} from './admin-tax-withholding.controller';
import {
  AffiliateIncomeStatementController,
  TAX_STATEMENT_ACTION,
} from './affiliate-income-statement.controller';
import {
  PINFL_UNREADABLE,
  registryDto,
  registryTable,
} from './tax-withholding-report';

const KEY = 'k'.repeat(40);
const PINFL = '31234567890123';
const config = {
  get: (k: string) => (k === 'SELF_EMPLOYED_SECRET_KEY' ? KEY : undefined),
} as never;

const registry = (): TaxWithholdingRegistryResult => ({
  month: '2026-12',
  rows: [
    {
      ownerType: WithdrawalOwnerType.AFFILIATE,
      affiliateId: '42',
      applicationId: '7',
      fullName: 'Aliyev Vali',
      pinflSealed: sealPinfl(PINFL, KEY),
      pinflLast4: '0123',
      tin: null,
      payments: 2,
      gross: 1_500_000,
      tax: 15_000,
      net: 1_485_000,
      paidDates: ['2026-12-03', '2026-12-14'],
      withdrawalIds: ['15', '19'],
    },
    {
      ownerType: WithdrawalOwnerType.AFFILIATE,
      affiliateId: '43',
      applicationId: null,
      fullName: '=HYPERLINK("x")',
      pinflSealed: null,
      pinflLast4: null,
      tin: null,
      payments: 1,
      gross: 100_000,
      tax: 1_000,
      net: 99_000,
      paidDates: ['2026-12-20'],
      withdrawalIds: ['21'],
    },
    {
      ownerType: WithdrawalOwnerType.AFFILIATE,
      affiliateId: '44',
      applicationId: '9',
      fullName: 'Kalit Almashgan',
      pinflSealed: sealPinfl(PINFL, 'z'.repeat(40)),
      pinflLast4: '0123',
      tin: null,
      payments: 1,
      gross: 50_000,
      tax: 500,
      net: 49_500,
      paidDates: ['2026-12-21'],
      withdrawalIds: ['22'],
    },
  ],
  totals: {
    sellers: 3,
    operators: 0,
    payments: 4,
    gross: 1_650_000,
    tax: 16_500,
    net: 1_633_500,
    withoutPinfl: 1,
  },
  ledger: {
    taxEntriesSum: 16_500,
    taxEntries: 4,
    withdrawnSum: 1_650_000,
    diff: 0,
    ok: true,
    taxAccountBalance: 40_000,
    taxAccountEntriesSum: 40_000,
    taxAccountOk: true,
  },
  payerName: 'Elchi Market MChJ',
  payerTin: '312345678',
});

const finance = (value: unknown) => ({ send: jest.fn(() => of(value)) });
const identityOk = () => ({ send: jest.fn(() => of({ ok: true })) });
const res = () => ({ setHeader: jest.fn() }) as never;
const fin: JwtUser = { sub: '5', role: Role.FINANCE } as JwtUser;

async function bytes(file: StreamableFile): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of file.getStream()) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** ZIP dan bitta faylni o‘qish (markaziy katalogdan). */
function unzip(zip: Buffer, name: string): string {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = zip.readUInt32LE(end + 16);
  const count = zip.readUInt16LE(end + 10);
  for (let i = 0; i < count; i++) {
    const nameLen = zip.readUInt16LE(p + 28);
    const fileName = zip.toString('utf8', p + 46, p + 46 + nameLen);
    const size = zip.readUInt32LE(p + 20);
    const local = zip.readUInt32LE(p + 42);
    if (fileName === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26);
      return inflateRawSync(zip.subarray(start, start + size)).toString('utf8');
    }
    p += 46 + nameLen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  throw new Error(`${name} yo‘q`);
}

describe('BE-63 soliq reestri — gateway', () => {
  describe('TC4: rollar', () => {
    const guard = new RolesGuard(new Reflector());
    const ctx = (cls: object, handler: object, role?: Role) =>
      ({
        getHandler: () => handler,
        getClass: () => cls,
        switchToHttp: () => ({
          getRequest: () => ({ user: role ? { role } : undefined }),
        }),
      }) as unknown as ExecutionContext;

    it('reestr va eksport — klass darajasida faqat FINANCE va SUPERADMIN', () => {
      expect(
        Reflect.getMetadata(ROLES_KEY, AdminTaxWithholdingController),
      ).toEqual([Role.FINANCE, Role.SUPERADMIN]);
    });

    it.each(Object.values(Role))('reestr/eksport: %s', (role) => {
      for (const h of ['registry', 'export'] as const) {
        const c = ctx(
          AdminTaxWithholdingController,
          AdminTaxWithholdingController.prototype[h],
          role,
        );
        if (role === Role.FINANCE || role === Role.SUPERADMIN)
          expect(guard.canActivate(c)).toBe(true);
        else
          expect(() => guard.canActivate(c)).toThrow(
            new ForbiddenException('Bu amal uchun ruxsat yetarli emas'),
          );
      }
    });

    it('ADMIN token → 403 (TC4)', () => {
      expect(() =>
        guard.canActivate(
          ctx(
            AdminTaxWithholdingController,
            AdminTaxWithholdingController.prototype.export,
            Role.ADMIN,
          ),
        ),
      ).toThrow(ForbiddenException);
    });

    it.each(Object.values(Role))('ma’lumotnoma: %s', (role) => {
      const c = ctx(
        AffiliateIncomeStatementController,
        AffiliateIncomeStatementController.prototype.statement,
        role,
      );
      if (role === Role.AFFILIATE) expect(guard.canActivate(c)).toBe(true);
      else expect(() => guard.canActivate(c)).toThrow(ForbiddenException);
    });
  });

  describe('so‘rov parametrlari', () => {
    it.each([
      [{ month: '2026-12' }, 0],
      [{ month: '2026-12', format: 'csv' }, 0],
      [{ month: '2026-12', format: 'xlsx' }, 0],
      [{ month: '2026-13' }, 1],
      [{}, 1],
      [{ month: '2026-12', format: 'pdf' }, 1],
    ])('%j → xatolar %i', async (q, n) => {
      const errors = await validate(
        plainToInstance(TaxWithholdingExportQueryDto, q),
      );
      expect(errors).toHaveLength(n);
    });
    it.each([
      [{}, 0],
      [{ year: '2026' }, 0],
      [{ year: '26' }, 1],
    ])('ma’lumotnoma %j → xatolar %i', async (q, n) => {
      expect(
        await validate(plainToInstance(TaxIncomeStatementQueryDto, q)),
      ).toHaveLength(n);
    });
  });

  describe('reestr (JSON)', () => {
    it('JShShIR faqat niqob — shifr va ochiq raqam javobda yo‘q; RPC oy bilan', async () => {
      const f = finance(registry());
      const c = new AdminTaxWithholdingController(
        f as never,
        identityOk() as never,
        config,
      );
      const dto = await c.registry({ month: '2026-12' });
      expect(f.send).toHaveBeenCalledWith(
        { cmd: TAX_WITHHOLDING_RPC.REGISTRY },
        { month: '2026-12' },
      );
      expect(dto.rows[0].pinflMasked).toBe('**********0123');
      expect(dto.rows[1].pinflMasked).toBeNull();
      const text = JSON.stringify(dto);
      expect(text).not.toContain(PINFL);
      expect(text).not.toContain('pinflSealed');
      expect(dto.ledger.ok).toBe(true);
    });
  });

  describe('eksport', () => {
    it('CSV: to‘liq JShShIR, sanalar, «Jami»; formula himoyasi; audit fayldan oldin', async () => {
      const identity = identityOk();
      const c = new AdminTaxWithholdingController(
        finance(registry()) as never,
        identity as never,
        config,
      );
      const r = res();
      const file = await c.export(
        { month: '2026-12', format: TaxWithholdingExportFormat.CSV },
        fin,
        '10.0.0.1',
        r,
      );
      const csv = (await bytes(file)).toString('utf8');
      const lines = csv
        .replace(/^\uFEFF/, '')
        .trimEnd()
        .split('\r\n');
      expect(lines[0]).toBe(
        '№;Sotuvchi ID;F.I.Sh.;JShShIR;To‘lovlar soni;To‘langan summa (so‘m);Ushlangan soliq 1% (so‘m);Kartaga o‘tkazilgan (so‘m);To‘lov sanalari;Kim;STIR (YaTT)',
      );
      expect(lines[1]).toBe(
        `1;42;Aliyev Vali;${PINFL};2;1500000;15000;1485000;03.12.2026, 14.12.2026;Sotuvchi;`,
      );
      expect(lines[2]).toBe(
        `2;43;"'=HYPERLINK(""x"")";;1;100000;1000;99000;20.12.2026;Sotuvchi;`,
      );
      expect(lines[3]).toContain(`;${PINFL_UNREADABLE};`);
      expect(lines[4]).toBe('Jami;;;;4;1650000;16500;1633500;;;');
      expect(file.getHeaders()).toMatchObject({
        type: 'text/csv; charset=utf-8',
        disposition: 'attachment; filename="soliq-reestri_2026-12.csv"',
      });
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: 'identity.audit.log' },
        expect.objectContaining({
          actorId: '5',
          action: TAX_EXPORT_ACTION,
          entityType: 'TaxWithholding',
          entityId: '2026-12',
          meta: expect.objectContaining({
            month: '2026-12',
            format: 'csv',
            rows: 3,
            tax: 16_500,
            pinflRevealed: 1,
            pinflUnreadable: 1,
            ledgerOk: true,
            ip: '10.0.0.1',
          }),
        }),
      );
      // auditda ochiq raqam yo‘q
      expect(JSON.stringify(identity.send.mock.calls)).not.toContain(PINFL);
    });

    it('BE-81: YaTT operator qatori — JShShIR o‘rniga STIR', () => {
      const data = registry();
      data.rows = [
        {
          ...data.rows[1],
          ownerType: WithdrawalOwnerType.OPERATOR,
          affiliateId: '71',
          fullName: 'Jasur Tursunov',
          tin: '305123456',
        },
      ];
      const table = registryTable(data, KEY);
      expect(table.rows[0].slice(1, 4)).toEqual(['71', 'Jasur Tursunov', '']);
      expect(table.rows[0].slice(-2)).toEqual(['YaTT operator', '305123456']);
      expect(registryDto(data).rows[0]).toMatchObject({
        ownerType: 'OPERATOR',
        tin: '305123456',
        pinflMasked: null,
      });
    });

    it('XLSX (default): to‘g‘ri ZIP, JShShIR matn, summalar son, «Jami» va ledger qatori', async () => {
      const c = new AdminTaxWithholdingController(
        finance(registry()) as never,
        identityOk() as never,
        config,
      );
      const file = await c.export({ month: '2026-12' }, fin, '1.1.1.1', res());
      const zip = await bytes(file);
      expect(zip.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 3, 4]));
      expect(file.getHeaders().disposition).toBe(
        'attachment; filename="soliq-reestri_2026-12.xlsx"',
      );
      expect(unzip(zip, '[Content_Types].xml')).toContain(
        'spreadsheetml.sheet.main+xml',
      );
      expect(unzip(zip, 'xl/workbook.xml')).toContain('name="Reestr 2026-12"');
      const sheet = unzip(zip, 'xl/worksheets/sheet1.xml');
      expect(sheet).toContain(
        `<c r="D7" t="inlineStr"><is><t xml:space="preserve">${PINFL}</t></is></c>`,
      );
      expect(sheet).toContain('<c r="G7"><v>15000</v></c>');
      expect(sheet).toContain('=HYPERLINK(&quot;x&quot;)');
      expect(sheet).toContain('reestr bilan teng');
      expect(sheet).toContain('<c r="G10" s="1"><v>16500</v></c>');
    });

    it('audit yozilmasa — 503, fayl berilmaydi', async () => {
      const c = new AdminTaxWithholdingController(
        finance(registry()) as never,
        { send: jest.fn(() => throwError(() => new Error('down'))) } as never,
        config,
      );
      const r = { setHeader: jest.fn() };
      await expect(
        c.export({ month: '2026-12' }, fin, '1.1.1.1', r as never),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(r.setHeader).not.toHaveBeenCalled();
    });

    it('JShShIR kaliti sozlanmagan — 503, moliyaga so‘rov ham yo‘q', async () => {
      const f = finance(registry());
      const c = new AdminTaxWithholdingController(
        f as never,
        identityOk() as never,
        { get: () => undefined } as never,
      );
      await expect(
        c.export({ month: '2026-12' }, fin, '1.1.1.1', res()),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(f.send).not.toHaveBeenCalled();
    });
  });

  describe('TC6: daromad ma’lumotnomasi', () => {
    const statement = (): TaxIncomeStatementResult => ({
      affiliateId: '42',
      year: '2026',
      fullName: 'Aliyev Vali',
      pinflSealed: sealPinfl(PINFL, KEY),
      pinflLast4: '0123',
      payerName: 'Elchi Market MChJ',
      payerTin: '312345678',
      months: [
        { month: '2026-12', payments: 1, gross: 1e6, tax: 1e4, net: 99e4 },
      ],
      totals: { payments: 1, gross: 1e6, tax: 1e4, net: 99e4 },
    });

    it('sotuvchi ID si faqat tokendan; PDF; audit (ochiq raqamsiz)', async () => {
      const f = finance(statement());
      const identity = identityOk();
      const c = new AffiliateIncomeStatementController(
        f as never,
        identity as never,
        config,
      );
      const file = await c.statement(
        { year: '2026' },
        { sub: '42', role: Role.AFFILIATE } as JwtUser,
        '1.1.1.1',
        res(),
      );
      expect(f.send).toHaveBeenCalledWith(
        { cmd: TAX_WITHHOLDING_RPC.STATEMENT },
        { affiliateId: '42', year: '2026' },
      );
      const pdf = await bytes(file);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(file.getHeaders()).toMatchObject({
        type: 'application/pdf',
        disposition: 'attachment; filename="daromad-malumotnomasi_2026.pdf"',
      });
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: 'identity.audit.log' },
        expect.objectContaining({
          actorId: '42',
          action: TAX_STATEMENT_ACTION,
          entityId: '42',
          meta: expect.objectContaining({ year: '2026', pinflRevealed: true }),
        }),
      );
      expect(JSON.stringify(identity.send.mock.calls)).not.toContain(PINFL);
    });

    it('to‘lovsiz yil va JShShIRsiz — baribir PDF', async () => {
      const c = new AffiliateIncomeStatementController(
        finance({
          ...statement(),
          pinflSealed: null,
          pinflLast4: null,
          fullName: null,
          months: [],
          totals: { payments: 0, gross: 0, tax: 0, net: 0 },
        }) as never,
        identityOk() as never,
        config,
      );
      const file = await c.statement(
        {},
        { sub: '42', role: Role.AFFILIATE } as JwtUser,
        '1.1.1.1',
        res(),
      );
      expect((await bytes(file)).subarray(0, 5).toString()).toBe('%PDF-');
    });
  });

  it('XLSX ustun nomlari', () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual([
      'A',
      'Z',
      'AA',
      'AB',
      'ZZ',
      'AAA',
    ]);
  });
});
