import { productLabel } from './product-label';

describe('productLabel — posilka tavsifi (FE-19: birinchi tovar « +N»)', () => {
  it('bo‘sh, null yoki faqat bo‘shliq nom — null', () => {
    expect(productLabel('', 1)).toBeNull();
    expect(productLabel('   ', 3)).toBeNull();
    expect(productLabel(null, 2)).toBeNull();
    expect(productLabel(undefined, 1)).toBeNull();
  });

  it('bitta qator — faqat nom (chetdagi bo‘shliqsiz)', () => {
    expect(productLabel('  Simsiz quloqchin ', 1)).toBe('Simsiz quloqchin');
  });

  it('ko‘p qator — « +N», N qolgan qatorlar soni', () => {
    expect(productLabel('Simsiz quloqchin', 2)).toBe('Simsiz quloqchin +1');
    expect(productLabel('Simsiz quloqchin', 3)).toBe('Simsiz quloqchin +2');
  });

  it('qatorlar soni 0, noto‘g‘ri yoki satr (SQL COUNT) bo‘lsa ham buzilmaydi', () => {
    expect(productLabel('Choynak', 0)).toBe('Choynak');
    expect(productLabel('Choynak', Number.NaN)).toBe('Choynak');
    expect(productLabel('Choynak', '3' as never)).toBe('Choynak +2');
  });

  it('uzun nom 255 belgigacha qisqaradi, « +N» bilan ham VARCHAR(300) ga sig‘adi', () => {
    const long = 'a'.repeat(400);
    expect(productLabel(long, 1)).toBe('a'.repeat(255));
    const label = productLabel(long, 1000)!;
    expect(label).toBe(`${'a'.repeat(255)} +999`);
    expect(label.length).toBeLessThanOrEqual(300);
  });
});
