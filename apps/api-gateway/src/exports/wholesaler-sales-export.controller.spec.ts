import { ArgumentMetadata, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { of, throwError } from 'rxjs';
import {
  CATALOG_DISPLAY_LOOKUP,
  REPORT_EXPORT_ACTION,
  REPORT_EXPORT_RPC,
  Role,
  ROLES_KEY,
  WHOLESALER_CABINET_RPC,
  WholesalerSaleRow,
  WholesalerSalesExportRequestDto,
} from '@app/common';
import { ExportLinkService } from './export-link.service';
import {
  WholesalerSalesExportController,
  wholesalerSaleLine,
} from './wholesaler-sales-export.controller';

const exportsService = () =>
  new ExportLinkService(new ConfigService({ JWT_SECRET: 'test-secret' }));
/** Foydalanuvchi → optovik (catalog `owner_user_id`): 7 → 15, 8 → 16. */
const OWNERS: Record<string, string> = { '7': '15', '8': '16' };
const userOf = (sub: string) => ({ sub, role: Role.WHOLESALER }) as never;

async function lines(file: { getStream(): NodeJS.ReadableStream }) {
  const parts: Buffer[] = [];
  for await (const part of file.getStream()) parts.push(Buffer.from(part));
  return Buffer.concat(parts)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .split('\r\n');
}

const sale = (over: Partial<WholesalerSaleRow> = {}): WholesalerSaleRow => ({
  entryId: '900',
  orderNumber: 'L-1001',
  deliveredAt: '2027-01-10T07:30:00.000Z',
  productId: '42',
  quantity: 2,
  amount: 280000,
  state: 'HOLD',
  reversedAt: null,
  paidAt: null,
  netted: false,
  ...over,
});

/** BE-79 (OPT-5): optovik sotuv CSV — faqat o‘z ma’lumoti (TC2), eksport auditda (TC3). */
describe('WholesalerSalesExportController (BE-79)', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  function setup(
    opts: { identity?: jest.Mock; rows?: WholesalerSaleRow[][] } = {},
  ) {
    const owners = { ...OWNERS };
    const catalog = jest.fn(
      (pattern: { cmd: string }, data: { ownerUserId?: string }) => {
        if (pattern.cmd === WHOLESALER_CABINET_RPC.ME)
          return owners[String(data.ownerUserId)]
            ? of({ id: owners[String(data.ownerUserId)], status: 'ACTIVE' })
            : throwError(() => ({ status: 404, message: 'yo‘q' }));
        if (pattern.cmd === CATALOG_DISPLAY_LOOKUP)
          return of({
            shops: [],
            products: [{ id: '42', name: 'Simsiz quloqchin' }],
            variants: [],
          });
        return of(null);
      },
    );
    const pages = opts.rows ?? [[sale()]];
    const finance = jest.fn(
      (
        pattern: { cmd: string },
        data: { afterId?: string | null; wholesalerId?: string },
      ) => {
        if (pattern.cmd === REPORT_EXPORT_RPC.WHOLESALER_SALES_COUNT)
          return of({ rows: pages.flat().length });
        const index = data.afterId ? Number(data.afterId) : 0;
        return of({
          rows: pages[index] ?? [],
          nextAfterId: index + 1 < pages.length ? String(index + 1) : null,
        });
      },
    );
    const identity = opts.identity ?? jest.fn(() => of({ id: '1' }));
    const ctrl = new WholesalerSalesExportController(
      { send: catalog } as never,
      { send: finance } as never,
      { send: identity } as never,
      exportsService(),
    );
    return { ctrl, catalog, finance, identity, owners };
  }

  it('faqat WHOLESALER roli', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, WholesalerSalesExportController),
    ).toEqual([Role.WHOLESALER]);
  });

  it('TC2: optovik ID si foydalanuvchidan — so‘rovda optovik ID si bo‘lsa 400', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const meta: ArgumentMetadata = {
      type: 'body',
      metatype: WholesalerSalesExportRequestDto,
    };
    await expect(
      pipe.transform(
        { from: '2027-01-01', to: '2027-01-31', wholesalerId: '16' },
        meta,
      ),
    ).rejects.toBeDefined();

    const { ctrl, catalog, finance } = setup();
    const accepted = await ctrl.export(
      { from: '2027-01-01', to: '2027-01-31' } as never,
      userOf('7'),
      '10.0.0.5',
    );
    expect(catalog).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.ME },
      { ownerUserId: '7' },
    );
    expect(finance).toHaveBeenCalledWith(
      { cmd: REPORT_EXPORT_RPC.WHOLESALER_SALES_COUNT },
      {
        wholesalerId: '15',
        from: '2027-01-01',
        to: '2027-01-31',
        until: expect.any(String),
      },
    );
    expect(accepted).toMatchObject({
      rows: 1,
      file: `/api/v1/wholesaler/sales/exports/${accepted.id}`,
    });
  });

  it('TC2: boshqa optovik chiptasi bilan yuklab bo‘lmaydi — 404; optovik o‘zgarsa ham 404', async () => {
    const { ctrl, finance, owners } = setup();
    const accepted = await ctrl.export(
      { from: '2027-01-01', to: '2027-01-31' } as never,
      userOf('7'),
      '',
    );
    await expect(
      ctrl.exportFile(accepted.id, userOf('8')),
    ).rejects.toMatchObject({ status: 404 });
    // chipta shu foydalanuvchiniki, lekin u endi boshqa optovik egasi
    owners['7'] = '16';
    await expect(
      ctrl.exportFile(accepted.id, userOf('7')),
    ).rejects.toMatchObject({ status: 404 });
    expect(finance).not.toHaveBeenCalledWith(
      { cmd: REPORT_EXPORT_RPC.WHOLESALER_SALES_CHUNK },
      expect.anything(),
    );
  });

  it('fayl: o‘z optovigi qatorlari, bo‘laklab; mahsulot nomi, holat', async () => {
    const { ctrl, finance } = setup({
      rows: [
        [sale(), sale({ entryId: '899', state: 'AVAILABLE' })],
        [
          sale({ entryId: '897', state: 'AVAILABLE', netted: true }),
          sale({
            entryId: '898',
            state: 'REVERSED',
            reversedAt: '2027-01-20T10:00:00.000Z',
          }),
        ],
      ],
    });
    const accepted = await ctrl.export(
      { from: '2027-01-01', to: '2027-01-31' } as never,
      userOf('7'),
      '',
    );
    const out = await lines(await ctrl.exportFile(accepted.id, userOf('7')));
    expect(out[0]).toBe(
      'Buyurtma;Yetkazilgan (Toshkent);Mahsulot ID si;Mahsulot;Dona;Bir dona, so‘m;Summa, so‘m;Holat;Qaytarilgan (Toshkent);To‘langan (Toshkent)',
    );
    expect(out[1]).toBe(
      'L-1001;2027-01-10 12:30;42;Simsiz quloqchin;2;140000;280000;Ushlab turilgan (Elchi puli kutilmoqda);;',
    );
    expect(out[2]).toContain(';To‘lanadigan;');
    expect(out[3]).toContain(';Aktda hisoblangan (o‘tkazmasiz);'); // BE-120
    expect(out[4]).toContain(';Qaytarilgan;2027-01-20 15:00;');
    expect(out).toHaveLength(6);
    for (const [pattern, data] of finance.mock.calls)
      expect([pattern, data.wholesalerId]).toEqual([pattern, '15']);
  });

  it('TC3: eksport auditga yoziladi (optovik, davr, qatorlar soni, IP); audit yozilmasa — 503', async () => {
    const { ctrl, identity } = setup();
    await ctrl.export(
      { from: '2027-01-01', to: '2027-01-31' } as never,
      userOf('7'),
      '10.0.0.5',
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '7',
        action: REPORT_EXPORT_ACTION.WHOLESALER_SALES,
        entityType: 'Wholesaler',
        entityId: '15',
        meta: {
          from: '2027-01-01',
          to: '2027-01-31',
          rows: 1,
          ip: '10.0.0.5',
        },
      },
    );
    const down = setup({
      identity: jest.fn(() => throwError(() => new Error('yo‘q'))),
    });
    await expect(
      down.ctrl.export(
        { from: '2027-01-01', to: '2027-01-31' } as never,
        userOf('7'),
        '',
      ),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('davr noto‘g‘ri — 400; optovik yozuvi yo‘q — 403', async () => {
    const { ctrl } = setup();
    await expect(
      ctrl.export(
        { from: '2027-02-01', to: '2027-01-01' } as never,
        userOf('7'),
        '',
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      ctrl.export(
        { from: '2027-01-01', to: '2027-01-31' } as never,
        userOf('99'),
        '',
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('qator: to‘langan holat va kasr bir dona narxi; matn formula bo‘lib ochilmaydi', () => {
    expect(
      wholesalerSaleLine(
        sale({
          state: 'AVAILABLE',
          paidAt: '2027-01-25T05:00:00.000Z',
          quantity: 3,
          amount: 100000,
        }),
        '=HYPERLINK("x")',
      ),
    ).toBe(
      'L-1001;2027-01-10 12:30;42;"\'=HYPERLINK(""x"")";3;33333;100000;To‘langan;;2027-01-25 10:00',
    );
  });
});
