import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { barcodeWidths, decodeCode128 } from '../test/code128-reader';
import { CODE128_PATTERNS, code128Encodable, encodeCode128 } from './code128';
import { renderSkuLabel } from './sku-label-pdf';

describe('BE-59 Code128 va SKU yorlig‘i', () => {
  it('jadval: har belgi 11 modul, STOP — 13', () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    CODE128_PATTERNS.slice(0, 106).forEach((pattern) =>
      expect(Array.from(pattern, Number).reduce((a, b) => a + b)).toBe(11),
    );
    expect(
      Array.from(CODE128_PATTERNS[106], Number).reduce((a, b) => a + b),
    ).toBe(13);
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
  });

  it('B to‘plami: nazorat belgisi va o‘qish (SKU)', () => {
    const encoded = encodeCode128('VITC-1000');
    // start B (104) + Σ(qiymat × o‘rin) mod 103 — qo‘lda hisob
    const values = Array.from('VITC-1000', (c) => c.charCodeAt(0) - 32);
    const check = values.reduce((acc, v, i) => acc + v * (i + 1), 104) % 103;
    expect(encoded.codes).toEqual([104, ...values, check, 106]);
    expect(decodeCode128(encoded.widths)).toBe('VITC-1000');
    expect(encoded.modules).toBe(11 * (9 + 3) + 2);
  });

  it('raqamlar (juft uzunlik) — C to‘plami, kaltaroq; toq — B', () => {
    const c = encodeCode128('47800123');
    expect(c.codes[0]).toBe(105);
    expect(decodeCode128(c.widths)).toBe('47800123');
    expect(encodeCode128('4780012345678').codes[0]).toBe(104);
    expect(decodeCode128(encodeCode128('4780012345678').widths)).toBe(
      '4780012345678',
    );
  });

  it('kirill, bo‘sh va juda uzun kod — Code128 ga sig‘maydi', () => {
    expect(code128Encodable('Витамин')).toBe(false);
    expect(code128Encodable('')).toBe(false);
    expect(code128Encodable('A'.repeat(49))).toBe(false);
    expect(() => encodeCode128('Витамин')).toThrow();
  });

  it('TC8: PDF 100×60 mm — Code128 (skanerda o‘qiladi), SKU, nom va yacheyka; nusxa — bet', async () => {
    const pdf = await renderSkuLabel(
      {
        scanCode: 'VITC-1000',
        sku: 'VITC-1000',
        productName: 'Витамин C — oʻzbekcha',
        variantName: null,
        cell: 'B-02',
      },
      { widthMm: 100, heightMm: 60, copies: 2 },
    );
    const inspected = inspectPdf(pdf);
    expect(inspected.pages).toHaveLength(2);
    expect(inspected.text).toContain('VITC-1000');
    expect(inspected.text).toContain('B-02');
    expect(inspected.text).toContain('YACHEYKA');
    expect(inspected.text).toContain('Витамин C — oʻzbekcha');
    expect(pdf.toString('latin1')).not.toContain('Helvetica');
    // MediaBox — 100×60 mm (pt)
    expect(pdf.toString('latin1')).toMatch(
      /\/MediaBox \[0 0 283\.46\d* 170\.07\d*\]/,
    );
    expect(decodeCode128(barcodeWidths(pdf))).toBe('VITC-1000');
  });

  it('boshqa o‘lcham (sozlamadan) — 58×40 mm', async () => {
    const pdf = await renderSkuLabel(
      {
        scanCode: '4780012345678',
        sku: 'SKU-1',
        productName: 'Mahsulot',
        variantName: 'Qizil',
        cell: null,
      },
      { widthMm: 58, heightMm: 40, copies: 1 },
    );
    expect(pdf.toString('latin1')).toMatch(
      /\/MediaBox \[0 0 164\.40\d* 113\.38\d*\]/,
    );
    expect(decodeCode128(barcodeWidths(pdf))).toBe('4780012345678');
    expect(inspectPdf(pdf).text).toContain('Mahsulot · Qizil');
  });
});
