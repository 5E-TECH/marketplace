import { plainText, toPlainText, toPlainTextOrNull } from '../index';

/** BE-57 (R12): erkin matn — saqlash va PDF uchun bitta tozalash qoidasi. */
describe('plainText', () => {
  it('bo‘shliq, qator ko‘chishi va C0/C1 (NEL ham) — bitta probel; boshi va oxiri qirqiladi', () => {
    expect(plainText('  qisqa\n\tizoh  ')).toBe('qisqa izoh');
    expect(plainText('a\u0085b\u2028c\u000bd\u001ce\u009ff\u0000g')).toBe(
      'a b c d e f g',
    );
    expect(plainText('\r\n\u0085 \u00a0')).toBe('');
  });

  it('yo‘nalish (bidi) belgilari olib tashlanadi — so‘z bo‘linmaydi', () => {
    expect(
      plainText('Ali\u202eyev \u200eVali\u200f \u2066x\u2069 \u202a\u202c'),
    ).toBe('Aliyev Vali x');
  });

  it('max: «…» bilan jami max belgi; surrogat juft buzilmaydi; qisqasi o‘z holicha', () => {
    expect(plainText('a'.repeat(10), 10)).toBe('a'.repeat(10));
    expect(plainText('a'.repeat(11), 10)).toBe(`${'a'.repeat(9)}…`);
    expect(plainText(`${'a'.repeat(298)}\u{1F600}b`, 300)).toBe(
      `${'a'.repeat(298)}…`,
    );
    expect(plainText(`ab   ${'c'.repeat(5)}`, 4)).toBe('ab…');
    expect(plainText('abc', 1)).toBe('…');
    expect(plainText('abc', 0)).toBe('');
  });

  it('@Transform yordamchilari: matn tozalanadi, bo‘sh — "" yoki null, matn emas — o‘zi', () => {
    expect(toPlainText({ value: ' \u0085 Ali ' })).toBe('Ali');
    expect(toPlainText({ value: '  ' })).toBe('');
    expect(toPlainText({ value: 42 })).toBe(42);
    expect(toPlainTextOrNull({ value: ' x\ny ' })).toBe('x y');
    expect(toPlainTextOrNull({ value: '\u200e \t' })).toBeNull();
    expect(toPlainTextOrNull({ value: undefined })).toBeUndefined();
    expect(toPlainTextOrNull({ value: null })).toBeNull();
  });
});
