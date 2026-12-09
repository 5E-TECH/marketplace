import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import PDFDocument from 'pdfkit';
import {
  AwaitingDayDto,
  csvCell,
  PDF_FONT,
  registerPdfFonts,
  RemittanceDayDto,
  RemittanceExportFile,
  RemittanceExportFormat,
  RemittanceExportPart,
  RemittanceItemDto,
  RemittanceViewState,
  shortPersonName,
  tashkentDate,
  UserNameRow,
  UserNamesClient,
} from '@app/common';
import {
  boardSql,
  ItemRow,
  ReadQuery,
  readTimeoutError,
  RemittanceService,
  toItem,
  validDay,
} from './remittance.service';

/**
 * R7: faylga chiqadigan qatorlar (posilkalar + farqlar) chegarasi. PDF — o‘lchanmaguncha 1 000 [taklif]: pdfkit
 * matnni sinxron joylaydi, moliya servisi esa bitta jarayonda hamma RPC va ledger hodisalarini oladi.
 */
export const EXPORT_MAX_ROWS: Readonly<Record<RemittanceExportFormat, number>> =
  {
    [RemittanceExportFormat.CSV]: 10_000,
    [RemittanceExportFormat.PDF]: 1_000,
  };
/**
 * G5 (FE-19 review 2): eksportning o‘qish muddati (kun turi, kun jami, qatorlar; `remittances.read`). Taxtadagi
 * 8 s dan kichik — gateway 10 s ichida (`RPC_TIMEOUT_MS`) ism so‘rovi (≤ 1,5 s) va fayl yozishga vaqt qolsin.
 * O‘qish (6 s) + ism so‘rovi (1,5 s) = 7,5 s < `EXPORT_RENDER_DEADLINE_MS`: har qadam o‘z muddatida bo‘lsa, eksport
 * yozishdan oldingi tekshiruvda yiqilmaydi (FE-19 tekshiruvi; katta hajmda qatorlar o‘qishi < 0,1 s).
 */
export const EXPORT_READ_BUDGET_MS = 6_000;
/**
 * F3, G5: so‘rov boshidan shuncha ms o‘tgan bo‘lsa fayl yozish boshlanmaydi — 503 (o‘qish muddati xatosi). Gateway
 * 10 s da javob bermay qo‘yadi: undan keyin tayyorlangan faylni hech kim olmaydi, PDF semafori esa band turardi;
 * 2 s — fayl yozish uchun zaxira.
 */
export const EXPORT_RENDER_DEADLINE_MS = 8_000;
/**
 * G5: fayl yozilayotganda (har `YIELD_EVERY` qatorda va PDF ning har betiga pastki yozuvda) so‘rov boshidan shuncha
 * ms o‘tgan bo‘lsa — to‘xtatiladi, 503; PDF semafori `finally` da bo‘shaydi.
 */
export const EXPORT_RENDER_ABORT_MS = 9_500;
/** PDF semafori band (R7, F4): 409 — `sendRpc` 4xx xabarini o‘zgartirmay o‘tkazadi, frontend uni ko‘rsatadi. */
export const EXPORT_BUSY_MESSAGE =
  'Eksport band — boshqa PDF tayyorlanmoqda, birozdan so‘ng urinib ko‘ring';
/** Fayl yozishda hodisalar sikliga navbat berish oralig‘i (qator): uzun PDF boshqa RPC larni to‘xtatib qo‘ymasin. */
const YIELD_EVERY = 200;
const FORMATS = Object.values(RemittanceExportFormat) as string[];
const PARTS = Object.values(RemittanceExportPart) as string[];
const PARTS_MESSAGE = 'parts: items, totals yoki diffs (kamida bittasi)';
/** Izohdagi telefon raqamiga o‘xshash ketma-ketlik (R7): «+998 90 123 45 67» → «***». */
const PHONE_LIKE = /\+?\d[\d\s()-]{7,}\d/g;
const PDF_PRODUCT_MAX = 40;
/**
 * G5: PDF dagi izoh (belgi, «…» bilan). Izoh 1 000 belgigacha va qator ko‘chishlari bilan keladi — bir qatordan
 * PDF da yuzlab qator (1 000 farqda 10 000+ bet, ~1,3 GB) chiqmasin. CSV da izoh to‘liq qoladi.
 */
export const PDF_COMMENT_MAX = 300;
/** G5: PDF dagi trek (Elchi, VARCHAR(64)) va yopgan xodim nomi (identity) — ular ham tashqi matn. */
const PDF_SHIPMENT_MAX = 64;
const PDF_STAFF_MAX = 60;

const ITEM_HEADER = [
  'Buyurtma',
  'Trek',
  'Mahsulot',
  'Yetkazish',
  'Yakunlangan',
  'Yig‘ilgan',
  'Tizim: Yig‘ilgan',
  'Elchi haqi',
  'Tizim: Elchi haqi',
  'Rad to‘lovi',
  'O‘tkazma (Elchi)',
  'Tizim hisobi',
  'Farq',
  'Sverka',
  'Kechikkan, kun',
  'O‘tkazma vaqti',
];
const PDF_ITEM_HEADER = [
  'Buyurtma',
  'Trek',
  'Mahsulot',
  'Yig‘ilgan',
  'Elchi haqi',
  'Rad',
  'O‘tkazma',
  'Tizim',
  'Farq',
  'Sverka',
];
const TOTALS_HEADER = [
  'Hisob',
  'Yig‘ilgan',
  'Elchi haqi',
  'Rad to‘lovi',
  'O‘tkazma',
];
const DIFF_HEADER = [
  'Buyurtma',
  'Trek',
  'Holat',
  'Sabab',
  'Elchi',
  'Tizim',
  'Farq',
  'Izoh',
  'Kim yopdi',
  'Qachon',
];

/** Eksport kuni: kunlar ro‘yxatidagi kun (o‘tkazma qatori bor), kutilayotgan kun yoki ma’lumotsiz kun. */
type ExportDay =
  | { kind: 'board'; day: RemittanceDayDto }
  | { kind: 'awaiting'; day: AwaitingDayDto }
  | { kind: 'none' };

type Money = number | null;

interface ExportData {
  day: string;
  at: Date;
  info: ExportDay;
  parts: Set<RemittanceExportPart>;
  rows: number;
  items: RemittanceItemDto[];
  diffs: RemittanceItemDto[];
  /** Farqni yopgan xodim: «Ism F.» yoki `#ID`. */
  staff: (id: string) => string;
}

/** Kun `YYYY-MM-DD` → `DD.MM.YYYY`. */
const dmy = (day: string) => day.split('-').reverse().join('.');

/** Toshkent vaqti `DD.MM.YYYY HH:MM`; bo‘sh — ''. */
function stamp(at: Date | string | null | undefined): string {
  if (!at) return '';
  const s = new Date(at).toLocaleString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  return `${dmy(s.slice(0, 10))} ${s.slice(11, 16)}`;
}

/** CSV son katagi: faqat xavfsiz butun son, xom ko‘rinishda (ASCII «-»); qolgani — bo‘sh. */
const num = (n: Money) =>
  n !== null && Number.isSafeInteger(n) ? String(n) : '';

/** PDF summa: mingliklar bo‘sh joy bilan (settlement akti kabi); yo‘q — «—». */
const fmt = (n: Money) =>
  n !== null && Number.isSafeInteger(n)
    ? n.toLocaleString('ru-RU').replace(/[\u00a0\u202f]/g, ' ')
    : '—';

/** Ishora almashtirish: 0 → 0 (−0 emas). */
const neg = (n: Money): Money => (n === null ? null : n === 0 ? 0 : -n);
const minus = (a: Money, b: Money): Money =>
  a === null || b === null ? null : a - b;

/** O‘tkazma (Elchi): rad etilganda — ushlangan rad to‘lovi manfiy, aks holda Elchi o‘tkazgani (FE `itemTransfer`). */
const transfer = (i: RemittanceItemDto): Money =>
  i.kind === 'REFUSED' ? neg(i.refusalFee) : i.marketPaidAmount;

/** Tizim hisobi: rad etilganda — kutilgan rad to‘lovi manfiy (FE `itemExpected`). */
const expected = (i: RemittanceItemDto): Money =>
  i.kind === 'REFUSED' ? neg(i.expectedAmount) : i.expectedAmount;

function delivery(i: RemittanceItemDto): string {
  if (i.kind === 'REFUSED') return 'rad etildi';
  if (i.kind !== 'DELIVERED') return '';
  return i.deliveryMode === 'CENTER'
    ? 'markazgacha'
    : i.deliveryMode === 'DOOR'
      ? 'eshikkacha'
      : '';
}

/** Qator sverkasi FE tartibida (`itemSverka`): kechikkan > hal qilindi > mos > kutilmoqda > qisman > farq. */
function sverka(i: RemittanceItemDto): string {
  if (i.lateDays !== null) return 'Kechikkan';
  if (i.state === RemittanceViewState.RESOLVED) return 'Hal qilindi';
  if (i.state === RemittanceViewState.MATCHED) return 'Mos';
  if (i.state === RemittanceViewState.PENDING) return 'Kutilmoqda';
  return i.matchState === 'PARTIAL' ? 'Qisman o‘tkazildi' : 'Farq bor';
}

const isDiff = (i: RemittanceItemDto) =>
  i.state === RemittanceViewState.DIFF ||
  i.state === RemittanceViewState.RESOLVED;

function diffState(i: RemittanceItemDto): string {
  if (i.state === RemittanceViewState.RESOLVED) return 'Hal qilindi';
  return i.matchState === 'PARTIAL' ? 'Qisman o‘tkazildi' : 'Farq bor';
}

/** Farq sababi: qisman, rad to‘lovi, Elchi haqi, yig‘ilgan summa, aks holda o‘tkazma summasi. */
function reason(i: RemittanceItemDto): string {
  if (i.matchState === 'PARTIAL') return 'Qisman o‘tkazma';
  if (i.kind === 'REFUSED') return 'Rad to‘lovi';
  if (
    i.elchiFee !== null &&
    i.systemElchiFee !== null &&
    i.elchiFee !== i.systemElchiFee
  )
    return 'Elchi haqi';
  if (
    i.collectedFromCustomer !== null &&
    i.systemCollected !== null &&
    i.collectedFromCustomer !== i.systemCollected
  )
    return 'Yig‘ilgan summa';
  return 'O‘tkazma summasi';
}

/** Izoh — xodim matni: unda mijoz yoki kuryer telefoni bo‘lishi mumkin, fayl tizimdan tashqariga chiqadi (R7). */
const maskPhones = (text: string) => text.replace(PHONE_LIKE, '***');

/**
 * PDF matn katagi (G5): bo‘sh joylar va qator ko‘chishlari bitta bo‘sh joyga, `max` belgidan uzuni — «…» bilan
 * (jami `max`), surrogat juft buzilmaydi. Telefon yashirish (`maskPhones`) — bundan OLDIN: qisqartirish raqamni
 * ochib qo‘ymaydi.
 */
export function pdfText(text: string, max: number): string {
  // `\s` U+0085 (NEL) ni qamramaydi, pdfkit esa uni (va boshqa C0/C1 boshqaruv belgilarini) qator ko‘chishi deb
  // biladi — FE-19 tekshiruvi: NEL li izoh PDF ni minglab betga yoyardi. Hammasi bitta probel.
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat
    .slice(0, max - 1)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd()}…`;
}

/** Kun holati FE tartibida (`dayChip`): kechikkan > farq bor > qisman > kutilmoqda > hal qilindi > mos. */
function dayState(info: ExportDay): string {
  if (info.kind === 'none') return 'Ma’lumot yo‘q';
  if (info.kind === 'awaiting')
    return info.day.missed ? 'O‘tkazma kelmadi' : 'Kutilmoqda';
  const d = info.day;
  if (d.lateCount > 0) return 'Kechikkan';
  if (d.diffCount > 0) return 'Farq bor';
  if (d.partialCount > 0) return 'Qisman o‘tkazildi';
  if (d.pendingCount > 0 || d.state === RemittanceViewState.PENDING)
    return 'Kutilmoqda';
  if (d.resolvedCount > 0 || d.state === RemittanceViewState.RESOLVED)
    return 'Hal qilindi';
  return 'Mos';
}

/** Fayl boshi: [nom, qiymat] yoki bitta izoh qatori. */
function preamble(data: ExportData): Array<[string, string?]> {
  const { info } = data;
  const lines: Array<[string, string?]> = [
    ['Kunlik sverka', dmy(data.day)],
    ['Holat', dayState(info)],
  ];
  if (info.kind === 'board') {
    const d = info.day;
    // Holat bitta so‘z (kechikkan birinchi) — boshqa holatlar yashirinmasin.
    lines.push([
      'Holatlar',
      `mos ${d.matchedCount}, farq bor ${d.diffCount}, qisman ${d.partialCount}, kutilmoqda ${d.pendingCount}, hal qilindi ${d.resolvedCount}, kechikkan ${d.lateCount}`,
    ]);
  }
  lines.push(
    [
      'Elchi o‘tkazmasi',
      stamp(info.kind === 'board' ? info.day.transferAt : null),
    ],
    ['Posilkalar', String(data.rows)],
    ['Tayyorlandi', stamp(data.at)],
  );
  if (info.kind === 'awaiting')
    lines.push([
      'Kutilayotgan kun: Elchi o‘tkazmasi hali kelmagan, summalar — tizim hisobi',
    ]);
  lines.push(
    ['O‘tkazma — buyurtmaning oxirgi (jami) holati, kunlik kassa emas'],
    [
      'Faylda mijoz ismi va telefoni ustuni yo‘q; izohlardagi telefon raqamlari yashirilgan',
    ],
  );
  return lines;
}

/**
 * Kun jami — Yig‘ilgan, Elchi haqi, Rad to‘lovi, O‘tkazma ustunlari. O‘tkazma (va ma’lumotsiz) kuni (F1): tizim —
 * Elchi o‘tkazmasidagi posilkalar bo‘yicha, o‘tkazmaga kirmaganlar alohida qatorda (ikkalasi qo‘shilsa — kunning
 * butun tizim hisobi), Elchi va farq (Elchi − o‘tkazmadagi tizim) — bir xil qatorlar bo‘yicha. Kutilayotgan kun —
 * faqat tizim hisobi.
 */
function totals(info: ExportDay): Array<[string, Money[]]> {
  if (info.kind === 'awaiting') {
    const d = info.day;
    return [
      [
        'Tizim hisobi',
        [d.collected, d.elchiFee, d.refusalFee, d.expectedTotal],
      ],
      ['Elchi hisobi', [null, null, null, null]],
      ['Farq (Elchi − tizim)', [null, null, null, null]],
    ];
  }
  const d = info.kind === 'board' ? info.day : null;
  const system: Money[] = d
    ? [
        d.systemCollected,
        d.systemElchiFee,
        d.systemRefusalFee,
        d.systemTotal - d.notIncludedExpected,
      ]
    : [0, 0, 0, 0];
  // Kunga faqat yetkazilgan U qatorlar qo‘shiladi (R1) — rad to‘lovi 0.
  const notIncluded: Money[] = d
    ? [d.notIncludedCollected, d.notIncludedElchiFee, 0, d.notIncludedExpected]
    : [0, 0, 0, 0];
  const elchi: Money[] = d
    ? [d.collected, d.elchiFee, d.refusalFee, d.elchiTotal]
    : [0, 0, 0, 0];
  return [
    ['Tizim hisobi (o‘tkazmadagi)', system],
    [`O‘tkazmaga kirmagan (${d?.notIncludedCount ?? 0} ta)`, notIncluded],
    ['Elchi hisobi', elchi],
    ['Farq (Elchi − tizim)', elchi.map((e, k) => minus(e, system[k]))],
  ];
}

/**
 * Hodisalar sikliga navbat: har `YIELD_EVERY` qatorda bir marta; navbatdan keyin muddat tekshiriladi (`overdue`,
 * G5 — muddat o‘tgan bo‘lsa xato tashlaydi).
 */
function pacer(overdue: () => void): () => Promise<void> {
  let n = 0;
  return async () => {
    if (++n % YIELD_EVERY === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      overdue();
    }
  };
}

/**
 * Har betga pastki yozuv (hujjat yopilishidan oldin; `bufferPages: true`). Pastki hoshiyaga yoziladi — yangi bet
 * qo‘shilmaydi (inventory `pdf-text.ts` dagi `pageFooters` kabi). Sinxron sikl — har betda muddat tekshiriladi
 * (`overdue`, G5).
 */
function pageFooters(
  doc: PDFKit.PDFDocument,
  line: (page: number, count: number) => string,
  overdue: () => void,
): void {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    overdue();
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    doc
      .fontSize(8)
      .text(
        line(i - range.start + 1, range.count),
        left,
        doc.page.height - bottom + 6,
        { width, lineBreak: false },
      );
    doc.page.margins.bottom = bottom;
  }
}

function parseFormat(value: unknown): RemittanceExportFormat {
  const format = String(value ?? '');
  if (!FORMATS.includes(format))
    throw new BadRequestException('format: csv yoki pdf');
  return format as RemittanceExportFormat;
}

function parseParts(value: unknown): Set<RemittanceExportPart> {
  const list = (
    Array.isArray(value) ? value : value === undefined ? [] : [value]
  )
    .flatMap((v) => String(v ?? '').split(','))
    .map((v) => v.trim())
    .filter(Boolean);
  if (!list.length || list.some((p) => !PARTS.includes(p)))
    throw new BadRequestException(PARTS_MESSAGE);
  return new Set(list as RemittanceExportPart[]);
}

/**
 * FE-19 §6 (BE-25 14-tur): kun eksporti — CSV (UTF-8 BOM, «;», CRLF) yoki PDF (A4 albom). Qatorlar — taxta shu kun
 * ko‘rsatgani: o‘tkazma kuni — `items(day)` qatorlari (o‘tkazmaga kirmagan yetkazilganlar ham), kutilayotgan kun —
 * kutilayotgan posilkalar, boshqa kun — qatorsiz («Ma’lumot yo‘q»). Kun turi, kun jami (`daysIn`/`awaitingIn`) va
 * qatorlar — bitta o‘qishda (`remittances.read`: bitta snapshot, bitta muddat, F3) va bitta «bugun» bilan (R5).
 * 404 hech qachon yo‘q (frontend 404 ni «endpoint yo‘q» deb tushunadi); kelajak kun — 400.
 * Mijoz ismi va telefoni yo‘q; izohdagi telefon raqamlari yashiriladi, farqni yopgan xodim — «Ism F.» (R7).
 */
@Injectable()
export class RemittanceExportService {
  /** Bir jarayonda bir vaqtda bitta PDF (provider — yagona nusxa): qolgani 409 (R7, F4). */
  private pdfBusy = false;

  constructor(
    private readonly remittances: RemittanceService,
    private readonly names: UserNamesClient,
  ) {}

  /** Qator chegarasi (testlarda almashtiriladi). */
  protected maxRows(format: RemittanceExportFormat): number {
    return EXPORT_MAX_ROWS[format];
  }

  /**
   * So‘rov muddati soati (monoton ms; testlarda almashtiriladi) — `EXPORT_RENDER_DEADLINE_MS` (F3) va
   * `EXPORT_RENDER_ABORT_MS` (G5) shundan.
   */
  protected clockMs(): number {
    return performance.now();
  }

  async export(input: {
    day?: unknown;
    format?: unknown;
    parts?: unknown;
  }): Promise<RemittanceExportFile> {
    const started = this.clockMs();
    const day = validDay(input?.day, 'day');
    // Bitta soat o‘qishi (R5): «bugun», kun jami, qatorlarning kechikishi va «Tayyorlandi» — hammasi shundan.
    const at = this.remittances.now();
    const today = tashkentDate(at);
    if (day > today)
      throw new BadRequestException('day: kelajakdagi kun bo‘lmaydi');
    const format = parseFormat(input?.format);
    const parts = parseParts(input?.parts);
    const pdf = format === RemittanceExportFormat.PDF;
    // Semafor birinchi `await` dan oldin olinadi — parallel so‘rov uni albatta ko‘radi; bo‘shatish — faqat `finally`
    // da (xato, muddat tugashi — hamma yo‘lda).
    if (pdf) {
      if (this.pdfBusy) throw new ConflictException(EXPORT_BUSY_MESSAGE);
      this.pdfBusy = true;
    }
    try {
      const data = await this.collect(day, today, at, format, parts);
      // Fayl yozishga vaqt qolmagan (o‘qish + ism so‘rovi uzoq davom etdi) — yozilmaydi: gateway undan oldin
      // javob bermay qo‘yardi (G5: 2 s zaxira).
      if (this.clockMs() - started > EXPORT_RENDER_DEADLINE_MS)
        throw readTimeoutError();
      // G5: yozish paytida ham — muddat o‘tsa to‘xtatiladi (503), semafor `finally` da bo‘shaydi.
      const overdue = () => {
        if (this.clockMs() - started > EXPORT_RENDER_ABORT_MS)
          throw readTimeoutError();
      };
      const file = pdf
        ? await this.pdf(data, overdue)
        : Buffer.from(await this.csv(data, overdue), 'utf8');
      return {
        fileName: `sverka_${day}.${format}`,
        contentType: pdf ? 'application/pdf' : 'text/csv; charset=utf-8',
        base64: file.toString('base64'),
        rows: data.rows,
      };
    } finally {
      if (pdf) this.pdfBusy = false;
    }
  }

  private async collect(
    day: string,
    today: string,
    at: Date,
    format: RemittanceExportFormat,
    parts: Set<RemittanceExportPart>,
  ): Promise<ExportData> {
    const wantItems = parts.has(RemittanceExportPart.ITEMS);
    const wantDiffs = parts.has(RemittanceExportPart.DIFFS);
    const max = this.maxRows(format);
    const tooBig = () =>
      new BadRequestException(
        `Eksport juda katta: ${format.toUpperCase()} faylga ko‘pi bilan ${fmt(max)} qator (posilkalar va farqlar)${
          format === RemittanceExportFormat.PDF ? ' — CSV ni tanlang' : ''
        }`,
      );
    // F3: kun turi, kun jami va qatorlar — bitta o‘qishda (bitta snapshot, bitta muddat): oraliqda kelgan o‘tkazma
    // kun turini o‘zgartirib, jami va qatorlarni bir-biriga zid qilolmaydi. G5: muddat — `EXPORT_READ_BUDGET_MS`.
    const { info, fetched } = await this.remittances.read<{
      info: ExportDay;
      fetched: RemittanceItemDto[];
    }>(
      async (q) => {
        const info = await this.dayOf(q, day, today);
        if (info.kind === 'none' || !(wantItems || wantDiffs))
          return { info, fetched: [] };
        if (wantItems && info.day.orders > max) throw tooBig();
        // COUNT + o‘qish o‘rniga `LIMIT max+1` (R7); faqat farqlar so‘ralsa — faqat farqli qatorlar o‘qiladi.
        const fetched = await this.rowsOf(q, info.kind, day, today, {
          diffsOnly: !wantItems,
          limit: max + 1,
        });
        return { info, fetched };
      },
      { budgetMs: EXPORT_READ_BUDGET_MS },
    );
    const rows = info.kind === 'none' ? 0 : info.day.orders;
    let items: RemittanceItemDto[] = [];
    let diffs: RemittanceItemDto[] = [];
    if (info.kind !== 'none' && (wantItems || wantDiffs)) {
      if (fetched.length > max) throw tooBig();
      const diffRows = wantItems ? fetched.filter(isDiff) : fetched;
      if (
        (wantItems ? fetched.length : 0) + (wantDiffs ? diffRows.length : 0) >
        max
      )
        throw tooBig();
      items = wantItems ? fetched : [];
      diffs = wantDiffs ? diffRows : [];
    }
    // Ism ko‘rinish ma’lumoti: identity javob bermasa (1,5 s) — `#ID`, eksport yiqilmaydi.
    const ids = diffs
      .map((d) => d.resolution?.by)
      .filter((id): id is string => !!id);
    const names: Map<string, UserNameRow> = ids.length
      ? await this.names.lookup(ids)
      : new Map();
    const staff = (id: string) => {
      const name = names.get(String(id))?.name?.trim();
      return name ? shortPersonName(name) : `#${id}`;
    };
    return { day, at, info, parts, rows, items, diffs, staff };
  }

  /**
   * Kun turi va kun jami — taxtadagi bilan bir xil manbadan (`daysIn`, `awaitingIn`), bitta «bugun» bilan va
   * berilgan o‘qishda (`q` — eksportning yagona snapshoti).
   */
  private async dayOf(
    q: ReadQuery,
    day: string,
    today: string,
  ): Promise<ExportDay> {
    const range = { from: day, to: day };
    const [board] = await this.remittances.daysIn(q, range, today);
    if (board) return { kind: 'board', day: board };
    const [awaiting] = await this.remittances.awaitingIn(q, range, today);
    if (awaiting) return { kind: 'awaiting', day: awaiting };
    return { kind: 'none' };
  }

  /**
   * Kun qatorlari taxta tartibida: o‘tkazma kuni — `items` kabi (ochiq farq, o‘tkazmaga kirmaganlar, yangisi);
   * kutilayotgan kun — `awaiting/items` kabi (yakunlangan vaqti bo‘yicha). O‘qish — kun turi aniqlangan o‘sha
   * snapshotda va so‘rovning umumiy muddati ichida (`q`, F3).
   */
  private async rowsOf(
    q: ReadQuery,
    kind: 'board' | 'awaiting',
    day: string,
    today: string,
    o: { diffsOnly: boolean; limit: number },
  ): Promise<RemittanceItemDto[]> {
    const board =
      kind === 'board'
        ? boardSql({ today: '$3', unpaid: 'board' })
        : boardSql({ today: '$3', remitted: false, unpaid: 'awaiting' });
    const order =
      kind === 'board'
        ? `(view_state = 'DIFF') DESC, (src = 'U') DESC, sort_id DESC`
        : `finished_at ASC, sort_id ASC`;
    const rows = await q<ItemRow[]>(
      `SELECT * FROM (${board}) v
        WHERE ${o.diffsOnly ? `view_state IN ('DIFF','RESOLVED')` : 'true'}
        ORDER BY ${order} LIMIT ${o.limit}`,
      [day, day, today],
    );
    return rows.map(toItem);
  }

  private async csv(data: ExportData, overdue: () => void): Promise<string> {
    const lines: string[] = [];
    const pause = pacer(overdue);
    const section = (title: string, header: string[]) =>
      lines.push('', csvCell(title), header.map(csvCell).join(';'));
    for (const [key, value] of preamble(data))
      lines.push(
        value === undefined
          ? csvCell(key)
          : `${csvCell(key)};${csvCell(value)}`,
      );
    if (data.parts.has(RemittanceExportPart.ITEMS)) {
      section('Posilkalar', ITEM_HEADER);
      for (const i of data.items) {
        lines.push(
          [
            csvCell(i.orderNumber ?? i.orderId),
            csvCell(i.shipmentId ?? ''),
            csvCell(i.productName ?? ''),
            delivery(i),
            stamp(i.finishedAt),
            num(i.collectedFromCustomer),
            num(i.systemCollected),
            num(i.elchiFee),
            num(i.systemElchiFee),
            num(i.refusalFee),
            num(transfer(i)),
            num(expected(i)),
            num(i.diff),
            sverka(i),
            num(i.lateDays),
            stamp(i.receivedAt),
          ].join(';'),
        );
        await pause();
      }
    }
    if (data.parts.has(RemittanceExportPart.TOTALS)) {
      section('Kun jami, so‘m', TOTALS_HEADER);
      for (const [label, values] of totals(data.info))
        lines.push([csvCell(label), ...values.map(num)].join(';'));
    }
    if (data.parts.has(RemittanceExportPart.DIFFS)) {
      section('Farqlar va izohlar', DIFF_HEADER);
      for (const i of data.diffs) {
        lines.push(
          [
            csvCell(i.orderNumber ?? i.orderId),
            csvCell(i.shipmentId ?? ''),
            diffState(i),
            reason(i),
            num(transfer(i)),
            num(expected(i)),
            num(i.diff),
            csvCell(i.resolution ? maskPhones(i.resolution.comment) : ''),
            csvCell(i.resolution?.by ? data.staff(i.resolution.by) : ''),
            stamp(i.resolution?.at),
          ].join(';'),
        );
        await pause();
      }
    }
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }

  private async pdf(data: ExportData, overdue: () => void): Promise<Buffer> {
    const doc = registerPdfFonts(
      new PDFDocument({
        size: 'A4',
        layout: 'landscape',
        margin: 36,
        bufferPages: true,
      }),
    );
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    const pause = pacer(overdue);
    const line = (cells: string[]) => doc.text(cells.join(' | '));
    const section = (title: string, header: string[]) => {
      doc.moveDown().font(PDF_FONT.bold).fontSize(10).text(title);
      doc.fontSize(9);
      line(header);
      doc.font(PDF_FONT.regular);
    };
    const nothing = () => doc.text('Ma’lumot yo‘q');

    doc
      .font(PDF_FONT.bold)
      .fontSize(14)
      .text(`Kunlik sverka — ${dmy(data.day)}`);
    doc.font(PDF_FONT.regular).fontSize(9).moveDown(0.5);
    for (const [key, value] of preamble(data))
      doc.text(value === undefined ? key : `${key}: ${value || '—'}`);

    if (data.parts.has(RemittanceExportPart.ITEMS)) {
      section('Posilkalar', PDF_ITEM_HEADER);
      if (!data.items.length) nothing();
      for (const i of data.items) {
        line([
          i.orderNumber ?? i.orderId,
          pdfText(i.shipmentId ?? '', PDF_SHIPMENT_MAX) || '—',
          pdfText(i.productName ?? '', PDF_PRODUCT_MAX) || '—',
          fmt(i.collectedFromCustomer),
          fmt(i.elchiFee),
          fmt(i.refusalFee),
          fmt(transfer(i)),
          fmt(expected(i)),
          fmt(i.diff),
          i.lateDays !== null ? `Kechikkan, ${i.lateDays} kun` : sverka(i),
        ]);
        await pause();
      }
    }
    if (data.parts.has(RemittanceExportPart.TOTALS)) {
      section('Kun jami, so‘m', TOTALS_HEADER);
      for (const [label, values] of totals(data.info))
        line([label, ...values.map(fmt)]);
    }
    if (data.parts.has(RemittanceExportPart.DIFFS)) {
      section('Farqlar va izohlar', DIFF_HEADER.slice(0, 7));
      if (!data.diffs.length) nothing();
      for (const i of data.diffs) {
        line([
          i.orderNumber ?? i.orderId,
          pdfText(i.shipmentId ?? '', PDF_SHIPMENT_MAX) || '—',
          diffState(i),
          reason(i),
          fmt(transfer(i)),
          fmt(expected(i)),
          fmt(i.diff),
        ]);
        // G5: izoh bir qatorga yig‘iladi va qisqartiriladi (telefon yashirilgandan keyin); CSV da — to‘liq.
        if (i.resolution)
          doc.text(
            `Izoh: ${pdfText(maskPhones(i.resolution.comment), PDF_COMMENT_MAX)} — ${
              (i.resolution.by &&
                pdfText(data.staff(i.resolution.by), PDF_STAFF_MAX)) ||
              '—'
            }, ${stamp(i.resolution.at)}`,
            { indent: 12 },
          );
        await pause();
      }
    }
    pageFooters(
      doc,
      (page, count) =>
        `Kunlik sverka ${dmy(data.day)} · sahifa ${page}/${count}`,
      overdue,
    );
    doc.end();
    return done;
  }
}
