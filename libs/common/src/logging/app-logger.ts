import { inspect } from 'util';
import { ConsoleLogger, Logger, LogLevel } from '@nestjs/common';
import { RequestContext } from '../context/request-context';
import { describeError, redactText, redactValue } from './redact';

export type LogFormat = 'json' | 'text';

export interface AppLoggerOptions {
  /** Berilmasa — `LOG_FORMAT`, u ham bo‘lmasa: prod’da `json`, boshqa muhitda `text`. */
  format?: LogFormat;
  /** Berilmasa — `LOG_LEVEL`, u ham bo‘lmasa: prod’da `info`, boshqa muhitda `trace`. */
  level?: string;
}

/** Nest darajalari jiddiylik tartibida va jurnaldagi nomi (Loki/Grafana taniydigan umumiy nomlar). */
const LEVELS: ReadonlyArray<readonly [LogLevel, string]> = [
  ['verbose', 'trace'],
  ['debug', 'debug'],
  ['log', 'info'],
  ['warn', 'warn'],
  ['error', 'error'],
  ['fatal', 'fatal'],
];
/**
 * Nest RMQ klienti konteksti: ulanish hamma so‘rovga umumiy, lekin birinchi so‘rov ichida ochiladi — «ulandi»,
 * «uzildi» loglari o‘sha so‘rovning ID sini olib yurmasin.
 */
const SHARED_CONNECTION = 'ClientProxy';

const requestIdFor = (context: string): string | undefined =>
  context === SHARED_CONNECTION ? undefined : RequestContext.requestId();

const LEVEL_NAME = Object.fromEntries(LEVELS) as Record<LogLevel, string>;

/**
 * Docker `json-file` 16 KB dan uzun qatorni bo‘laklaydi — bo‘lak yaroqli JSON emas va markaziy qidiruvda yo‘qoladi.
 * Shuning uchun matn va stack belgi bo‘yicha, sig‘masa (kirill — 2 bayt, `\n` — 2 belgi) yana ikki baravar kesiladi.
 */
const MAX_LINE_BYTES = 16_000;
const MAX_MESSAGE = 4_000;
const MAX_STACK = 6_000;

/**
 * BE-73: hamma servis loggeri. Har qator — bitta JSON obyekt (prod): vaqt, daraja, servis, so‘rov ID si, kontekst va
 * matn; telefon, kod, token va kalitlar niqoblangan (`redact.ts`). Dev’da — Nest’ning odatdagi rangli matni, niqob va
 * so‘rov ID si bilan. `new Logger(X)` chaqiruvlari o‘zgarmaydi — Nest ularni shu loggerga yo‘naltiradi.
 */
export class AppLogger extends ConsoleLogger {
  private readonly json: boolean;

  constructor(
    private readonly service: string,
    options: AppLoggerOptions = {},
  ) {
    const production = process.env.NODE_ENV === 'production';
    const format =
      options.format ??
      logFormat(process.env.LOG_FORMAT) ??
      (production ? 'json' : 'text');
    super({
      logLevels:
        levelsFrom(options.level ?? process.env.LOG_LEVEL) ??
        levelsFrom(production ? 'info' : 'trace'),
      // Prefiks — servis nomi: lokal hamma servis bitta terminalda ishlaydi
      prefix: service,
      ...(format === 'json' ? { json: true, colors: false } : {}),
    });
    this.json = format === 'json';
  }

  protected printMessages(
    messages: unknown[],
    context = '',
    logLevel: LogLevel = 'log',
    writeStreamType?: 'stdout' | 'stderr',
    errorStack?: unknown,
  ): void {
    if (this.json) {
      for (const message of messages) {
        const line = orFallback(
          () => this.jsonLine(message, context, logLevel, errorStack),
          (reason) => this.jsonLine(reason, context, logLevel, undefined),
        );
        process[writeStreamType ?? 'stdout'].write(`${line}\n`);
      }
      return;
    }
    super.printMessages(
      messages.map((message) =>
        orFallback(
          () => textMessage(message),
          (reason) => reason,
        ),
      ),
      context,
      logLevel,
      writeStreamType,
      errorStack,
    );
  }

  /** Matn rejimi: `[kontekst] [so‘rov ID]`. */
  protected formatContext(context: string): string {
    const requestId = requestIdFor(context);
    return `${super.formatContext(context)}${requestId ? `[${requestId}] ` : ''}`;
  }

  protected printStackTrace(stack: string): void {
    super.printStackTrace(stack && redactText(String(stack)));
  }

  private jsonLine(
    message: unknown,
    context: string,
    logLevel: LogLevel,
    errorStack: unknown,
  ): string {
    const requestId = requestIdFor(context);
    const { msg, stack, data } = jsonMessage(message);
    const trace = stack ?? (errorStack ? redactText(String(errorStack)) : '');
    const head = {
      time: new Date().toISOString(),
      level: LEVEL_NAME[logLevel],
      service: this.service,
      ...(requestId ? { requestId } : {}),
      ...(context ? { context: cut(redactText(context), 200) } : {}),
    };
    for (let shrink = 1; ; shrink *= 2) {
      const line = JSON.stringify({
        ...head,
        msg: cut(msg, MAX_MESSAGE / shrink),
        ...(trace ? { stack: cut(trace, MAX_STACK / shrink) } : {}),
        ...(data === undefined || shrink > 1 ? {} : { data }),
      });
      if (shrink >= 16 || Buffer.byteLength(line) <= MAX_LINE_BYTES)
        return line;
    }
  }
}

/**
 * Log yozish ishni yiqitmasin: xabar o‘qilmasa (getter xato tashlaydi, buzilgan obyekt) — o‘rniga shu haqda qator.
 * Xato matni ataylab qo‘shilmaydi: unda xabarning niqoblanmagan qismi bo‘lishi mumkin.
 */
function orFallback<T>(build: () => T, fallback: (reason: string) => T): T {
  try {
    return build();
  } catch {
    return fallback('Log xabari o‘qilmadi (yaroqsiz obyekt)');
  }
}

function jsonMessage(message: unknown): {
  msg: string;
  stack?: string;
  data?: unknown;
} {
  const value = resolveLazy(message);
  if (value instanceof DevPlainText) return { msg: value.visible() };
  if (value instanceof Error) {
    const { name, message: text, stack, details } = describeError(value);
    return { msg: `${name}: ${text}`, stack, data: details };
  }
  if (value !== null && typeof value === 'object') {
    const data = redactValue(value);
    const text = JSON.stringify(data) ?? '';
    // Katta obyekt — matn sifatida (kesiladi)
    return text.length > MAX_MESSAGE ? { msg: text } : { msg: '', data };
  }
  return { msg: redactText(String(value)) };
}

function textMessage(message: unknown): unknown {
  const value = resolveLazy(message);
  if (value instanceof DevPlainText) return value.visible();
  if (value instanceof Error) {
    const { name, message: text, stack, details } = describeError(value);
    const extra = details ? ` ${JSON.stringify(details)}` : '';
    return `${stack ?? `${name}: ${text}`}${extra}`;
  }
  return typeof value === 'string' ? redactText(value) : redactValue(value);
}

/** Nest xabar o‘rniga funksiya (kechiktirilgan matn) yoki sinf ham qabul qiladi. */
function resolveLazy(message: unknown): unknown {
  if (typeof message !== 'function') return message;
  return /^class\s/.test(Function.prototype.toString.call(message))
    ? message.name
    : (message as () => unknown)();
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}… [kesildi]` : text;
}

function logFormat(value: string | undefined): LogFormat | undefined {
  const format = value?.trim().toLowerCase();
  return format === 'json' || format === 'text' ? format : undefined;
}

/** `info` → info va undan jiddiylari; Nest nomi (`log`, `verbose`) ham. Noma’lum qiymat — undefined (sukut ishlaydi). */
function levelsFrom(value: string | undefined): LogLevel[] | undefined {
  const wanted = value?.trim().toLowerCase();
  const from = LEVELS.findIndex(
    ([level, name]) => wanted === level || wanted === name,
  );
  return from < 0 ? undefined : LEVELS.slice(from).map(([level]) => level);
}

/**
 * Dev va test uchun niqobsiz matn — yagona ruxsat etilgan istisno: SMS provayderi sozlanmaganda kod faqat logda
 * ko‘rinadi (BE-06 TC4), usiz lokal muhitda kirib bo‘lmaydi. Prod’da (`NODE_ENV=production`) baribir niqoblanadi.
 */
export class DevPlainText {
  constructor(private readonly text: string) {}

  visible(): string {
    return process.env.NODE_ENV === 'production'
      ? redactText(this.text)
      : this.text;
  }

  toString(): string {
    return this.visible();
  }

  [inspect.custom](): string {
    return this.visible();
  }
}

/**
 * Servis loggeri — `main.ts` da `NestFactory.create(Module, { logger: appLogger('lead-service') })`.
 *
 * Darhol o‘rnatiladi (Nest o‘zi yaratilishidan oldingi loglar ham niqoblansin) va kutilmagan xatoni ham ushlaydi:
 * Node uni niqobsiz, butun obyekti bilan (TypeORM xatosida so‘rov parametrlari — telefon, ism) stderr ga yozardi.
 * Jarayon avvalgidek 1 kodi bilan tugaydi.
 */
export function appLogger(service: string): AppLogger {
  const logger = new AppLogger(service);
  Logger.overrideLogger(logger);
  process.on('uncaughtException', (error: unknown) => {
    try {
      logger.fatal(error, 'Process');
    } finally {
      process.exit(1);
    }
  });
  return logger;
}
