import { ConflictException } from '@nestjs/common';
import {
  ErrorCode,
  plainText,
  WHOLESALER_RETURN_SCAN_REPORT_MAX,
  wholesalerReturnScanErrorExtra,
  WholesalerReturnScanProblem,
} from '@app/common';

/*
 * BE-57 (§4.3 2-qadam): topshirishdagi skan tekshiruvi — HECH NARSA o‘zgarishidan oldin. Aktdagi son skan kodi bo‘yicha
 * yig‘iladi (bir xil kodli qatorlar — bitta kod), skanlar ham (kirishda normallashtirilgan va qo‘shilgan). Aktda yo‘q
 * kod — 409 `WRONG_ITEM` (BE-19 dagi «buyurtmadagi tovar emas» kabi); keyin har kod bo‘yicha son farqi — 409. Frontend
 * hujjati 400 degan, karta TC2 va frontend mocki — 409: ikkalasi ham 409 [taklif]. Xatoda `details[{field:'scans'}]` va
 * `extra` (kodlar va farqlar — gateway `handover-rejected` auditi uchun, R19).
 */

/** Aktdagi qatorning skan kodi va donasi. */
export interface ScanLine {
  scanCode: string;
  quantity: number;
}

const DETAILS_MAX = 20;
const SHOWN_CODES = 5;

/** Aktda yo‘q kodlar (skan tartibida) va son farqlari (akt qatorlari tartibida; skanerlanmagan kod — 0). */
export function scanProblemOf(
  lines: readonly ScanLine[],
  scans: ReadonlyMap<string, number>,
): WholesalerReturnScanProblem {
  const expected = new Map<string, number>();
  for (const line of lines)
    expected.set(
      line.scanCode,
      (expected.get(line.scanCode) ?? 0) + Number(line.quantity),
    );
  return {
    unknownCodes: [...scans.keys()].filter((code) => !expected.has(code)),
    mismatches: [...expected]
      .filter(([code, quantity]) => (scans.get(code) ?? 0) !== quantity)
      .map(([code, quantity]) => ({
        code,
        expected: quantity,
        scanned: scans.get(code) ?? 0,
      })),
  };
}

/** `A, B, C` yoki `A, B, C, D, E va yana 3 ta`. */
function listed(codes: string[]): string {
  const head = codes.slice(0, SHOWN_CODES).join(', ');
  return codes.length > SHOWN_CODES
    ? `${head} va yana ${codes.length - SHOWN_CODES} ta`
    : head;
}

/** Skanlar akt bilan aynan mos bo‘lmasa — 409 (aktda yo‘q kod avval, keyin son farqi). */
export function assertScansMatch(
  lines: readonly ScanLine[],
  scans: ReadonlyMap<string, number>,
): void {
  const problem = scanProblemOf(lines, scans);
  if (problem.unknownCodes.length) {
    // kirishdagi kod — xabar, audit va javobga faqat tozalangan ko‘rinishda
    const unknownCodes = problem.unknownCodes
      .slice(0, WHOLESALER_RETURN_SCAN_REPORT_MAX)
      .map((code) => plainText(code, 100));
    throw new ConflictException({
      message: `Aktda yo‘q tovar skanerlandi: ${listed(unknownCodes)}`,
      errorCode: ErrorCode.WRONG_ITEM,
      details: unknownCodes.slice(0, DETAILS_MAX).map((code) => ({
        field: 'scans',
        error: `Aktda yo‘q tovar skanerlandi: ${code}`,
      })),
      extra: wholesalerReturnScanErrorExtra({ ...problem, unknownCodes }),
    });
  }
  if (problem.mismatches.length) {
    const errors = problem.mismatches.map(
      (m) =>
        `Skanerlangan son aktdagi bilan mos emas: ${m.code} — aktda ${m.expected}, skanerlandi ${m.scanned}`,
    );
    throw new ConflictException({
      message:
        errors.length > 1
          ? `${errors[0]} (yana ${errors.length - 1} ta kod)`
          : errors[0],
      errorCode: ErrorCode.CONFLICT,
      details: errors
        .slice(0, DETAILS_MAX)
        .map((error) => ({ field: 'scans', error })),
      extra: wholesalerReturnScanErrorExtra(problem),
    });
  }
}
