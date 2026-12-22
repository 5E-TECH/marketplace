import { CODE128_PATTERNS } from '../src/code128';

/**
 * Mustaqil Code128 o‘quvchi (skaner o‘rnida): kengliklar ketma-ketligidan belgilarni topadi, nazorat belgisini
 * tekshiradi va matnni tiklaydi (B — ASCII, C — raqam juftlari).
 */
export function decodeCode128(widths: number[]): string {
  const symbols: number[] = [];
  for (let i = 0; i < widths.length;) {
    const size = widths.length - i === 7 ? 7 : 6;
    const pattern = widths.slice(i, i + size).join('');
    const value = CODE128_PATTERNS.indexOf(pattern);
    if (value < 0) throw new Error(`noma’lum belgi: ${pattern}`);
    symbols.push(value);
    i += size;
  }
  const [start, ...rest] = symbols;
  const stop = rest.pop();
  const check = rest.pop()!;
  if (stop !== 106) throw new Error('STOP yo‘q');
  const sum = rest.reduce(
    (acc, value, index) => acc + value * (index + 1),
    start,
  );
  if (sum % 103 !== check) throw new Error('nazorat belgisi noto‘g‘ri');
  if (start === 105)
    return rest.map((value) => String(value).padStart(2, '0')).join('');
  if (start === 104)
    return rest.map((value) => String.fromCharCode(value + 32)).join('');
  throw new Error(`start ${start} qo‘llanmaydi`);
}

/** PDF sahifa oqimidan chiziqlar (`x y w h re`) — chapdan o‘ngga kengliklar (modul) ketma-ketligi. */
export function barcodeWidths(pdf: Buffer): number[] {
  const text = pdf.toString('latin1');
  const rects = [...text.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re\n/g)]
    .map((m) => ({ x: +m[1], y: +m[2], w: +m[3], h: +m[4] }))
    // ramka (eni sahifa bo‘yi) emas — shtrix chiziqlar: balandligi bir xil, eni kichik
    .filter((r) => r.w < 20);
  const first = rects.findIndex((r) => r.h === rects[0].h);
  const same = rects.slice(first).filter((r) => r.h === rects[first].h);
  // faqat birinchi bet (keyingi nusxa — x yana chapdan boshlanadi)
  const end = same.findIndex((bar, i) => i > 0 && bar.x < same[i - 1].x);
  const bars = end < 0 ? same : same.slice(0, end);
  const module = Math.min(...bars.map((bar) => bar.w));
  const widths: number[] = [];
  bars.forEach((bar, index) => {
    if (index > 0) {
      const prev = bars[index - 1];
      widths.push(Math.round((bar.x - (prev.x + prev.w)) / module));
    }
    widths.push(Math.round(bar.w / module));
  });
  return widths;
}
