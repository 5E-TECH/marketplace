import { BadRequestException, ValidationPipe } from '@nestjs/common';
// `index` orqali — ishlab chiqarishdagi yuklanish tartibi (aylana `require` bo‘lsa, enum `undefined` bo‘lib qolardi)
import {
  AdminLotReturnRequestRejectDto,
  AdminLotReturnRequestScheduleDto,
  isCalendarDay,
  LOT_RETURN_REQUEST_RPC,
  lotReturnRequestNumber,
  normaliseScanCode,
  parseWholesalerReturnActRef,
  parseWholesalerReturnLineId,
  WHOLESALER_RETURN_ACT_FILE_FOLDER,
  WHOLESALER_RETURN_ACT_FILE_KEY,
  WHOLESALER_RETURN_RPC,
  WholesalerReturnActCancelDto,
  WholesalerReturnActCreateDto,
  WholesalerReturnActHandoverDto,
  wholesalerReturnActFileName,
  wholesalerReturnActNumber,
  WholesalerReturnBoardDto,
  wholesalerReturnLineId,
  WholesalerReturnLineSource,
  WHOLESALER_RETURN_SCAN_REPORT_MAX,
  WholesalerReturnScanCheck,
  wholesalerReturnScanErrorExtra,
  wholesalerReturnScanProblemOf,
  WholesalerReturnUpcomingDto,
  errorExtraOf,
} from '../index';

/** BE-57: optovikka topshirish akti — raqamlar, parserlar va gateway ValidationPipe (main.ts) shartnomasi. */
describe('optovikka topshirish (OT) — umumiy shartnomalar', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const check = <T>(metatype: new () => T, value: Record<string, unknown>) =>
    pipe.transform(value, { type: 'body', metatype }) as Promise<T>;
  const messagesOf = async <T>(
    metatype: new () => T,
    value: Record<string, unknown>,
  ): Promise<string[]> => {
    const error = (await check(metatype, value).catch(
      (e: unknown) => e,
    )) as BadRequestException;
    expect(error).toBeInstanceOf(BadRequestException);
    return (error.getResponse() as { message: string[] }).message;
  };

  it('RPC nomlari (R17)', () => {
    expect(WHOLESALER_RETURN_RPC).toEqual({
      BOARD: 'inventory.wholesaler-return.board',
      ACT_CREATE: 'inventory.wholesaler-return.act-create',
      ACT_HANDOVER: 'inventory.wholesaler-return.act-handover',
      ACT_CANCEL: 'inventory.wholesaler-return.act-cancel',
      ACT_PDF: 'inventory.wholesaler-return.act-pdf',
      SIGNED_CHECK: 'inventory.wholesaler-return.signed-check',
      SIGNED_ATTACH: 'inventory.wholesaler-return.signed-attach',
      STORE_FILE: 'file.wholesaler-return-act.store',
      REMOVE_FILE: 'file.wholesaler-return-act.remove',
    });
    expect(LOT_RETURN_REQUEST_RPC.SCHEDULE).toBe(
      'inventory.admin.lot-return-request-schedule',
    );
    expect(LOT_RETURN_REQUEST_RPC.REJECT).toBe(
      'inventory.admin.lot-return-request-reject',
    );
  });

  it('akt raqami OT-000001; yo‘ldagi qiymat: OT-…, ot-…, OT-0001, raqam — ID; boshqasi null', () => {
    expect(wholesalerReturnActNumber('1')).toBe('OT-000001');
    expect(wholesalerReturnActNumber('1234567')).toBe('OT-1234567');
    for (const [raw, id] of [
      ['OT-000001', '1'],
      ['ot-1', '1'],
      ['OT-0001', '1'],
      ['42', '42'],
      [' OT-000042 ', '42'],
      ['OT-9223372036854775807', '9223372036854775807'],
    ])
      expect(parseWholesalerReturnActRef(raw)).toBe(id);
    for (const raw of [
      'OT-0',
      'OT-',
      'BA-000001',
      'OT-1.pdf',
      'OT--1',
      'OT-9223372036854775808',
      '99999999999999999999',
      '',
      null,
      undefined,
      {},
    ])
      expect(parseWholesalerReturnActRef(raw)).toBeNull();
  });

  it('PDF fayl nomi va imzoli skan kaliti: yopiq papka, akt ID si (1-guruh), uuid va pdf|jpg|png', () => {
    expect(wholesalerReturnActFileName('OT-000001')).toBe(
      'optovikka-topshirish-akti_OT-000001.pdf',
    );
    const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const key = `${WHOLESALER_RETURN_ACT_FILE_FOLDER}/12/${uuid}.pdf`;
    expect(WHOLESALER_RETURN_ACT_FILE_KEY.exec(key)?.[1]).toBe('12');
    for (const bad of [
      `${WHOLESALER_RETURN_ACT_FILE_FOLDER}/0/${uuid}.pdf`,
      `${WHOLESALER_RETURN_ACT_FILE_FOLDER}/12/${uuid}.gif`,
      `${WHOLESALER_RETURN_ACT_FILE_FOLDER}/12/../${uuid}.pdf`,
      `private/inbound-disputes/12/${uuid}.pdf`,
      `public/wholesaler-return-acts/12/${uuid}.pdf`,
    ])
      expect(WHOLESALER_RETURN_ACT_FILE_KEY.test(bad)).toBe(false);
  });

  it('qator ID si: RCV-, RET-, RR- (RR — so‘rov raqami bilan bir xil); parser katta-kichik harf va nol farqsiz', () => {
    expect(
      wholesalerReturnLineId(WholesalerReturnLineSource.INBOUND, '12'),
    ).toBe('RCV-12');
    expect(wholesalerReturnLineId(WholesalerReturnLineSource.RETURN, '5')).toBe(
      'RET-5',
    );
    expect(
      wholesalerReturnLineId(WholesalerReturnLineSource.LOT_RETURN, '7'),
    ).toBe(lotReturnRequestNumber('7'));
    expect(parseWholesalerReturnLineId('RCV-12')).toEqual({
      source: WholesalerReturnLineSource.INBOUND,
      sourceId: '12',
    });
    expect(parseWholesalerReturnLineId('ret-05')).toEqual({
      source: WholesalerReturnLineSource.RETURN,
      sourceId: '5',
    });
    for (const raw of ['RR-000007', 'RR-7', 'rr-0007'])
      expect(parseWholesalerReturnLineId(raw)).toEqual({
        source: WholesalerReturnLineSource.LOT_RETURN,
        sourceId: '7',
      });
    for (const raw of [
      'RCV-0',
      'RCV-',
      'RCV12',
      'BA-000001',
      'OT-000001',
      'RET-1x',
      'RR-99999999999999999999',
      7,
      null,
    ])
      expect(parseWholesalerReturnLineId(raw)).toBeNull();
  });

  it('skan kodi: bo‘shliqlarsiz va katta harf (frontend handoverRules.normalize)', () => {
    expect(normaliseScanCode(' 478 0012\t345678 ')).toBe('4780012345678');
    expect(normaliseScanCode('vit-60')).toBe('VIT-60');
    expect(normaliseScanCode(undefined)).toBe('');
  });

  it('akt tuzish: lineIds 1…200 takrorsiz matn, quantities — lineId va 1…1 000 000; ortiqcha maydon — 400', async () => {
    await expect(
      check(WholesalerReturnActCreateDto, {
        wholesalerId: '15',
        lineIds: ['RCV-12', 'RR-000007'],
        quantities: [{ lineId: 'RCV-12', quantity: 2 }],
      }),
    ).resolves.toMatchObject({ wholesalerId: '15' });
    expect(
      await messagesOf(WholesalerReturnActCreateDto, {
        wholesalerId: '0',
        lineIds: [],
      }),
    ).toEqual([
      'wholesalerId musbat son bo‘lishi kerak',
      'lineIds — kamida bitta qator',
    ]);
    expect(
      (
        await messagesOf(WholesalerReturnActCreateDto, {
          wholesalerId: '15',
          lineIds: ['RCV-1', 'RCV-1', 'x'.repeat(33)],
        })
      ).sort(),
    ).toEqual([
      'lineIds — har biri 32 belgigacha',
      'lineIds — qatorlar takrorlanmasin',
    ]);
    expect(
      await messagesOf(WholesalerReturnActCreateDto, {
        wholesalerId: '15',
        lineIds: Array.from({ length: 201 }, (_, i) => `RCV-${i + 1}`),
      }),
    ).toEqual(['lineIds — 200 tagacha']);
    expect(
      await messagesOf(WholesalerReturnActCreateDto, {
        wholesalerId: '15',
        lineIds: ['RCV-1'],
        quantities: [{ lineId: 'RCV-1', quantity: 0 }],
        extra: 1,
      }),
    ).toEqual([
      'property extra should not exist',
      'quantities.0.quantity — kamida 1',
    ]);
  });

  it('topshirish: matn tozalanadi (NEL, bidi), bo‘sh vakil — 400; ixtiyoriylar bo‘sh — null; skanlar 1…1000', async () => {
    const dto = await check(WholesalerReturnActHandoverDto, {
      representative: '  Karimov\u0085 Akmal\u202e ',
      proxyNo: ' \t ',
      objection: ' 1 ta\nquti ',
      scans: [{ barcode: '4780012345678', quantity: 3 }],
    });
    expect(dto).toMatchObject({
      representative: 'Karimov Akmal',
      proxyNo: null,
      objection: '1 ta quti',
    });
    expect(
      await messagesOf(WholesalerReturnActHandoverDto, {
        representative: ' \u0085\u200e ',
        scans: [],
      }),
    ).toEqual([
      'representative — vakil F.I.Sh. ni yozing',
      'scans — kamida bitta skan',
    ]);
    expect(
      await messagesOf(WholesalerReturnActHandoverDto, {
        representative: 'A',
        proxyNo: 'x'.repeat(61),
        scans: [{ barcode: '', quantity: 100_001 }],
      }),
    ).toEqual([
      'proxyNo — 60 belgigacha',
      'scans.0.barcode — bo‘sh',
      'scans.0.quantity — juda katta',
    ]);
    await expect(
      check(WholesalerReturnActCancelDto, { reason: '\u0085 ' }),
    ).resolves.toMatchObject({ reason: null });
  });

  it('admin: kun — haqiqiy kalendar kuni; rad etish sababi tozalangandan keyin 3…500 (TC4)', async () => {
    expect(isCalendarDay('2028-02-29')).toBe(true);
    for (const day of ['2027-02-29', '2026-13-01', '2026-1-01', 42])
      expect(isCalendarDay(day)).toBe(false);
    await expect(
      check(AdminLotReturnRequestScheduleDto, { pickupDate: '2026-12-20' }),
    ).resolves.toMatchObject({ pickupDate: '2026-12-20' });
    expect(
      await messagesOf(AdminLotReturnRequestScheduleDto, {
        pickupDate: '2026-02-30',
        comment: 'x',
      }),
    ).toEqual([
      'property comment should not exist',
      'pickupDate — bunday kun yo‘q',
    ]);
    for (const reason of [undefined, '', '  ', 'ab', ' a\u0085\u202e ']) {
      const messages = await messagesOf(AdminLotReturnRequestRejectDto, {
        reason,
      });
      expect(messages).toContain(
        'reason — rad etish sababini yozing (kamida 3 belgi)',
      );
      expect(messages.every((m) => m.startsWith('reason — '))).toBe(true);
    }
    await expect(
      check(AdminLotReturnRequestRejectDto, { reason: '  Hujjat\nyo‘q ' }),
    ).resolves.toMatchObject({ reason: 'Hujjat yo‘q' });
    expect(
      await messagesOf(AdminLotReturnRequestRejectDto, {
        reason: 'x'.repeat(501),
      }),
    ).toEqual(['reason — 500 belgigacha']);
  });

  it('skan xatosi (R19): extra — oddiy qiymatlar (RPC filtri o‘tkazadi), ro‘yxatlar JSON satr; o‘qish — qaytadan ro‘yxat, buzug‘i tashlanadi', () => {
    const problem = {
      unknownCodes: ['XYZ1', 'ABC'],
      mismatches: [{ code: 'SKU-1', expected: 2, scanned: 1 }],
    };
    const extra = wholesalerReturnScanErrorExtra(problem);
    expect(extra).toEqual({
      scanCheck: WholesalerReturnScanCheck.UNKNOWN_CODE,
      unknownCodes: '["XYZ1","ABC"]',
      mismatches: '[{"code":"SKU-1","expected":2,"scanned":1}]',
    });
    // RpcHttpExceptionFilter / sendRpc / AllExceptionsFilter faqat oddiy qiymatlarni o‘tkazadi — hammasi o‘tadi
    expect(errorExtraOf(extra)).toEqual(extra);
    expect(wholesalerReturnScanProblemOf(errorExtraOf(extra))).toEqual(problem);
    expect(
      wholesalerReturnScanErrorExtra({ ...problem, unknownCodes: [] })
        .scanCheck,
    ).toBe(WholesalerReturnScanCheck.QUANTITY_MISMATCH);

    const many = wholesalerReturnScanErrorExtra({
      unknownCodes: Array.from({ length: 80 }, (_, i) => `C${i}`),
      mismatches: [],
    });
    expect(wholesalerReturnScanProblemOf(many)!.unknownCodes).toHaveLength(
      WHOLESALER_RETURN_SCAN_REPORT_MAX,
    );
    for (const other of [
      null,
      'x',
      {},
      { scanCheck: 'BOSHQA', unknownCodes: '["A"]' },
    ])
      expect(wholesalerReturnScanProblemOf(other)).toBeNull();
    expect(
      wholesalerReturnScanProblemOf({
        scanCheck: WholesalerReturnScanCheck.QUANTITY_MISMATCH,
        unknownCodes: '{buzuq',
        mismatches:
          '[{"code":"A","expected":1,"scanned":-1},{"code":"B","expected":1,"scanned":2,"x":1},7]',
      }),
    ).toEqual({
      unknownCodes: [],
      mismatches: [{ code: 'B', expected: 1, scanned: 2 }],
    });
  });

  it('Swagger: ichki sinflar nomli (OpenAPI da alohida sxema)', () => {
    const props = Reflect.getMetadata(
      'swagger/apiModelProperties',
      WholesalerReturnBoardDto.prototype,
      'upcoming',
    ) as { type: unknown; isArray: boolean };
    expect(props).toMatchObject({
      type: WholesalerReturnUpcomingDto,
      isArray: true,
    });
  });
});
