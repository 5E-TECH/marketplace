import {
  UserNamesClient,
  WholesalerReturnActDto,
  WholesalerReturnActStatus,
  WholesalerReturnLineDto,
  WholesalerReturnLineSource,
} from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { ClientProxy } from '@nestjs/microservices';
import { of, throwError } from 'rxjs';
import { wholesalerReturnActPdf } from './wholesaler-return-pdf';

/**
 * BE-57 (§5, R15): optovikka topshirish akti (OT-…) PDF — DejaVu (Helvetica yo‘q), imzo kutayotganda vakil va
 * ishonchnoma bo‘sh chiziq, topshirilganda yozilgani, e’tirozdagi NEL betlarni ko‘paytirmaydi, har betda «k / n bet»,
 * xodim topilmasa «—» (hech qachon `#ID`).
 */
describe('optovikka topshirish akti PDF (OT)', () => {
  const dejavu = [
    expect.stringMatching(/^[A-Z]{6}\+DejaVuSansCondensed$/),
    expect.stringMatching(/^[A-Z]{6}\+DejaVuSansCondensed-Bold$/),
  ];
  const catalog = (fail = false) =>
    ({
      send: jest.fn(() =>
        fail
          ? throwError(() => new Error('katalog javob bermadi'))
          : of({
              name: 'ООО «Ромашка Савдо»',
              tin: '301234567',
              contractNumber: 'K-12',
              contractDate: '2026-11-01',
            }),
      ),
    }) as unknown as ClientProxy;
  const names = (fail = false) =>
    new UserNamesClient({
      send: jest.fn(() =>
        fail
          ? throwError(() => new Error('identity yo‘q'))
          : of([
              { id: '61', name: 'Jasur Toshmatov', role: 'WAREHOUSE' },
              { id: '62', name: 'Gʻayrat Ergashev', role: 'SUPERADMIN' },
            ]),
      ),
    } as never);

  const line = (
    over: Partial<WholesalerReturnLineDto> = {},
  ): WholesalerReturnLineDto => ({
    id: 'RCV-12',
    source: WholesalerReturnLineSource.INBOUND,
    productName: 'Витамин С 1000 мг',
    sku: 'VIT-C-60',
    barcode: '4780000000017',
    lot: 'PS-000098 · P-2026-11',
    basis: 'PS-000098',
    basisAt: new Date('2026-11-25T05:30:00.000Z'),
    orderId: null,
    note: null,
    quantity: 3,
    pickupDate: null,
    variantId: '901',
    ...over,
  });
  const act = (
    over: Partial<WholesalerReturnActDto> = {},
  ): WholesalerReturnActDto => ({
    id: 'OT-000007',
    number: 'OT-000007',
    wholesalerId: '15',
    wholesalerName: 'Optovik #15',
    status: WholesalerReturnActStatus.AWAITING_SIGNATURE,
    createdAt: new Date('2026-12-18T05:30:00.000Z'),
    createdBy: null,
    createdById: '61',
    handedAt: null,
    handedBy: null,
    handedById: null,
    representative: null,
    proxyNo: null,
    objection: null,
    cancelledAt: null,
    totalQuantity: 9,
    defectQuantity: 4,
    lotReturnQuantity: 5,
    signedScan: null,
    lines: [
      line(),
      line({
        id: 'RET-5',
        source: WholesalerReturnLineSource.RETURN,
        productName: 'Choynak',
        sku: 'CH-01',
        barcode: 'CH-01',
        lot: null,
        basis: 'BA-001284',
        orderId: '1284',
        quantity: 1,
      }),
      line({
        id: 'RR-000004',
        source: WholesalerReturnLineSource.LOT_RETURN,
        productName: 'Termos',
        sku: 'TR-1',
        barcode: '4780000000024',
        lot: 'PS-000101',
        basis: 'RR-000004',
        quantity: 5,
        pickupDate: '2026-12-20',
      }),
    ],
    ...over,
  });
  const handed = (over: Partial<WholesalerReturnActDto> = {}) =>
    act({
      status: WholesalerReturnActStatus.HANDED,
      handedAt: new Date('2026-12-19T09:15:00.000Z'),
      handedById: '62',
      representative: 'Karimov Akmal',
      proxyNo: '17/12',
      objection: '1 ta qutining burchagi ezilgan',
      ...over,
    });
  const render = async (
    value: WholesalerReturnActDto,
    deps = { catalog: catalog(), names: names() },
  ) => {
    const file = await wholesalerReturnActPdf(value, deps);
    const pdf = Buffer.from(file.base64, 'base64');
    expect(pdf.toString('latin1')).not.toContain('Helvetica');
    return { file, ...inspectPdf(pdf) };
  };

  it('imzo kutilmoqda: DejaVu, rekvizitlar kirillda, jadval va sabablar, jami; vakil va ishonchnoma — bo‘sh chiziq', async () => {
    const { file, text, fonts, pages } = await render(act());

    expect(file).toMatchObject({
      fileName: 'optovikka-topshirish-akti_OT-000007.pdf',
      contentType: 'application/pdf',
    });
    expect(fonts).toHaveLength(2);
    expect(fonts).toEqual(expect.arrayContaining(dejavu));
    expect(pages).toHaveLength(1);
    expect(text).toContain('Tovarni optovikka topshirish akti No OT-000007');
    expect(text).toContain('Imzo kutilmoqda');
    expect(text).toContain(
      'Optovik (komitent): ООО «Ромашка Савдо», STIR 301234567',
    );
    expect(text).toContain('Komissioner (platforma): Elchi Marketplace');
    expect(text).toContain('Asos: komissiya shartnomasi № K-12, 01.11.2026');
    expect(text).toContain(
      'Tuzildi: 18.12.2026, 10:30 · Tuzdi: Jasur T., omborchi',
    );
    expect(text).toContain(
      'Ikki nusxada tuziladi — biri optovikka, biri omborga.',
    );
    expect(text).toContain(
      'No  Mahsulot | Shtrix-kod / SKU | Partiya | Asos | Sabab | Soni',
    );
    expect(text).toContain(
      '1.  Витамин С 1000 мг | 4780000000017 / VIT-C-60 | PS-000098 · P-2026-11 | PS-000098 | Brak (qabul) | 3',
    );
    // skan kodi SKU ning o‘zi — faqat SKU; qaytgan tovarda partiya yo‘q
    expect(text).toContain(
      '2.  Choynak | CH-01 | — | BA-001284 | Brak (qaytgan) | 1',
    );
    expect(text).toContain(
      '3.  Termos | 4780000000024 / TR-1 | PS-000101 | RR-000004 | Qaytarib olish | 5',
    );
    expect(text).toContain('Jami: 9 dona (brak 4, qaytarib olish 5)');
    expect(text).not.toContain('Vakil e’tirozi');
    expect(text).toContain(
      'Topshirdi — ombor: Jasur T., omborchi   ________________   Muhr o‘rni',
    );
    expect(text).toContain(
      'Qabul qildi — optovik vakili (F.I.Sh.): ________________',
    );
    expect(text).toContain(
      'Ishonchnoma №: ________________   Imzo: ________________',
    );
    expect(text).toContain('Optovikka topshirish akti OT-000007 · 1 / 1 bet');
    expect(text).toContain('Tuzildi 18.12.2026, 10:30 · Jasur T.');
  });

  it('topshirildi: sana, topshirgan xodim, vakil va ishonchnoma yozilgan, e’tiroz chiqadi', async () => {
    const { text } = await render(handed());
    expect(text).toContain('Topshirildi: 19.12.2026, 14:15');
    expect(text).not.toContain('Imzo kutilmoqda');
    expect(text).toContain(
      'Topshirdi — ombor: Gʻayrat E., superadmin   ________________   Muhr o‘rni',
    );
    expect(text).toContain(
      'Qabul qildi — optovik vakili (F.I.Sh.): Karimov Akmal',
    );
    expect(text).toContain('Ishonchnoma №: 17/12   Imzo: ________________');
    expect(text).toContain('Vakil e’tirozi: 1 ta qutining burchagi ezilgan');
    // tuzgan — pastki yozuvda o‘zgarmaydi
    expect(text).toContain('Tuzildi 18.12.2026, 10:30 · Jasur T.');

    // ishonchnomasiz topshirilgan — chiziq qoladi
    const noProxy = await render(handed({ proxyNo: null, objection: null }));
    expect(noProxy.text).toContain(
      'Ishonchnoma №: ________________   Imzo: ________________',
    );
    expect(noProxy.text).not.toContain('Vakil e’tirozi');
  });

  it('e’tirozdagi NEL (U+0085) va boshqaruv belgilari qator ko‘chirmaydi — bet soni o‘smaydi', async () => {
    const { text, pages } = await render(
      handed({
        objection: 'Ezilgan\u0085\u0007'.repeat(120),
        representative: 'Karimov\u0085Akmal‮',
      }),
    );
    expect(pages).toHaveLength(1);
    expect(text).toContain('Vakil e’tirozi: Ezilgan Ezilgan Ezilgan');
    expect(text).toContain(
      'Qabul qildi — optovik vakili (F.I.Sh.): Karimov Akmal',
    );
  });

  it('uzun akt bir necha betga — har betda «k / n bet», imzolar bo‘linmaydi', async () => {
    const lines = Array.from({ length: 120 }, (_, i) =>
      line({ id: `RCV-${i + 1}`, productName: `Mahsulot ${i + 1}` }),
    );
    const { text, pages } = await render(
      act({ lines, totalQuantity: 360, defectQuantity: 360 }),
    );
    expect(pages.length).toBeGreaterThan(1);
    for (let page = 1; page <= pages.length; page++)
      expect(text).toContain(
        `Optovikka topshirish akti OT-000007 · ${page} / ${pages.length} bet`,
      );
    expect(text).not.toContain('1 / 1 bet');
    // imzolar bloki — oxirgi betda birga
    const last = pages[pages.length - 1];
    expect(last).toContain('Topshirdi — ombor:');
    expect(last).toContain('Ishonchnoma №:');
  });

  it('identity va katalog javob bermasa — xodim «—» (`#ID` emas), optovik `Optovik #id`, PDF yiqilmaydi', async () => {
    const { text } = await render(handed(), {
      catalog: catalog(true),
      names: names(true),
    });
    expect(text).toContain('Tuzildi: 18.12.2026, 10:30 · Tuzdi: —');
    expect(text).toContain('Topshirdi — ombor: —   ________________');
    expect(text).toContain('Tuzildi 18.12.2026, 10:30 · —');
    expect(text).toContain('Optovik (komitent): Optovik #15, STIR —');
    expect(text).toContain('Asos: komissiya shartnomasi № —');
    expect(text).not.toMatch(/#6[12]\b/);

    // katalog bor, identity yo‘q — matnda hech qanday `#<raqam>` yo‘q
    const named = await render(handed(), {
      catalog: catalog(),
      names: names(true),
    });
    expect(named.text).not.toMatch(/#\d/);

    // mijozlarsiz (DI da yo‘q) ham chiqadi
    const bare = await render(act(), {} as never);
    expect(bare.text).toContain('Tuzdi: —');
  });
});
