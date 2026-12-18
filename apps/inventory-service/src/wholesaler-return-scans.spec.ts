import { ConflictException } from '@nestjs/common';
import {
  ErrorCode,
  WholesalerReturnScanCheck,
  wholesalerReturnScanProblemOf,
} from '@app/common';
import { assertScansMatch, scanProblemOf } from './wholesaler-return-scans';

/** BE-57 (§4.3 2-qadam): skan tekshiruvi — kod bo‘yicha yig‘indi, aktda yo‘q kod va son farqi (409). */
describe('optovikka topshirish — skan tekshiruvi', () => {
  const lines = [
    { scanCode: 'SKU-22', quantity: 3 },
    { scanCode: '4780000000011', quantity: 1 },
    { scanCode: '4780000000011', quantity: 2 },
  ];
  const scans = (entries: Array<[string, number]>) => new Map(entries);
  const errorOf = (fn: () => void) => {
    try {
      fn();
    } catch (error) {
      return error as ConflictException;
    }
    throw new Error('xato kutilgan edi');
  };

  it('bir xil kodli qatorlar bitta kod; mos skanlar — xatosiz', () => {
    const ok = scans([
      ['4780000000011', 3],
      ['SKU-22', 3],
    ]);
    expect(scanProblemOf(lines, ok)).toEqual({
      unknownCodes: [],
      mismatches: [],
    });
    expect(() => assertScansMatch(lines, ok)).not.toThrow();
  });

  it('aktda yo‘q kodlar — 409 WRONG_ITEM: xabarda 5 tagacha (qolgani soni), details 20 tagacha, kod tozalanadi', () => {
    const unknown = Array.from({ length: 25 }, (_, i) => `X${i}`);
    const error = errorOf(() =>
      assertScansMatch(
        lines,
        scans([
          ['SKU-22', 3],
          ['A\u0007B', 1],
          ...unknown.map((code): [string, number] => [code, 1]),
        ]),
      ),
    );
    expect(error).toBeInstanceOf(ConflictException);
    const response = error.getResponse() as Record<string, unknown>;
    expect(response.message).toBe(
      'Aktda yo‘q tovar skanerlandi: A B, X0, X1, X2, X3 va yana 21 ta',
    );
    expect(response.errorCode).toBe(ErrorCode.WRONG_ITEM);
    expect(response.details).toHaveLength(20);
    expect(wholesalerReturnScanProblemOf(response.extra)).toEqual({
      unknownCodes: ['A B', ...unknown],
      mismatches: [{ code: '4780000000011', expected: 3, scanned: 0 }],
    });
    expect((response.extra as Record<string, unknown>).scanCheck).toBe(
      WholesalerReturnScanCheck.UNKNOWN_CODE,
    );
  });

  it('son farqi — 409: akt tartibida, skanerlanmagan kod 0; bir nechtasi bo‘lsa xabarda birinchisi va soni', () => {
    const error = errorOf(() =>
      assertScansMatch(lines, scans([['4780000000011', 4]])),
    );
    const response = error.getResponse() as Record<string, unknown>;
    expect(response.message).toBe(
      'Skanerlangan son aktdagi bilan mos emas: SKU-22 — aktda 3, skanerlandi 0 (yana 1 ta kod)',
    );
    expect(response.errorCode).toBe(ErrorCode.CONFLICT);
    expect(response.details).toEqual([
      {
        field: 'scans',
        error:
          'Skanerlangan son aktdagi bilan mos emas: SKU-22 — aktda 3, skanerlandi 0',
      },
      {
        field: 'scans',
        error:
          'Skanerlangan son aktdagi bilan mos emas: 4780000000011 — aktda 3, skanerlandi 4',
      },
    ]);
    expect(wholesalerReturnScanProblemOf(response.extra)).toEqual({
      unknownCodes: [],
      mismatches: [
        { code: 'SKU-22', expected: 3, scanned: 0 },
        { code: '4780000000011', expected: 3, scanned: 4 },
      ],
    });
  });
});
