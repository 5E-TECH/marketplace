import { spawnSync } from 'child_process';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { RequestContext } from '../context/request-context';
import { AppLogger, DevPlainText } from './app-logger';

const PHONE = '+998901234567';

describe('AppLogger (BE-73)', () => {
  const lines: string[] = [];
  const env = { ...process.env };

  beforeEach(() => {
    lines.length = 0;
    for (const stream of [process.stdout, process.stderr])
      jest.spyOn(stream, 'write').mockImplementation((chunk) => {
        lines.push(String(chunk));
        return true;
      });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    Logger.overrideLogger(['log', 'warn', 'error', 'debug', 'verbose']);
    process.env = { ...env };
  });

  /** Kod loglarni odatdagidek `new Logger(X)` bilan yozadi — Nest ularni o‘rnatilgan loggerga yo‘naltiradi. */
  const use = (logger: AppLogger) => {
    Logger.overrideLogger(logger);
    return new Logger('LeadService');
  };
  const json = () => lines.map((line) => JSON.parse(line));

  it('JSON: har qator bitta obyekt — vaqt, daraja, servis, so‘rov ID si, kontekst, niqoblangan matn', () => {
    const logger = use(new AppLogger('lead-service', { format: 'json' }));
    RequestContext.run({ requestId: 'req-1' }, () =>
      logger.log(`Lid ${PHONE}\nikkinchi qator`),
    );
    logger.warn('cron');
    expect(lines).toHaveLength(2);
    expect(json()[0]).toEqual({
      time: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
      level: 'info',
      service: 'lead-service',
      requestId: 'req-1',
      context: 'LeadService',
      msg: 'Lid ****4567\nikkinchi qator',
    });
    // so‘rovdan tashqari (cron) — ID siz
    expect(json()[1]).toEqual(
      expect.not.objectContaining({ requestId: expect.anything() }),
    );
  });

  it('umumiy RMQ ulanishi loglari so‘rov ID sini olmaydi (ulanish birinchi so‘rov ichida ochiladi)', () => {
    Logger.overrideLogger(new AppLogger('x', { format: 'json' }));
    RequestContext.run({ requestId: 'birinchi' }, () =>
      new Logger(ClientProxy.name).error('Disconnected from RMQ.'),
    );
    expect(json()[0]).not.toHaveProperty('requestId');
  });

  it('xato: matn va stack niqoblangan; Error obyekti berilsa parametrlar chiqmaydi', () => {
    const logger = use(new AppLogger('x', { format: 'json' }));
    logger.error(`xato ${PHONE}`, `Error: ${PHONE}\n    at a (b.ts:1:2)`);
    logger.error(
      Object.assign(new Error('insert'), {
        parameters: [PHONE, 'Aziza'],
        code: '23505',
      }),
    );
    const [first, second] = json();
    expect(first).toMatchObject({ level: 'error', msg: 'xato ****4567' });
    expect(first.stack).toContain('Error: ****4567');
    expect(second).toMatchObject({
      msg: 'Error: insert',
      data: { code: '23505' },
    });
    expect(second.stack).toContain('app-logger.spec');
    expect(lines.join('')).not.toMatch(/998901234567|Aziza/);
  });

  it('obyekt — `data` da niqoblangan; uzun matn kesiladi (Docker 16 KB dan uzun qatorni bo‘laklaydi)', () => {
    const logger = use(new AppLogger('x', { format: 'json' }));
    logger.log({ phone: PHONE, leadId: '7' });
    logger.error('ш'.repeat(50_000), 'ш'.repeat(50_000));
    logger.log({ big: 'x'.repeat(50_000) });
    expect(json()[0]).toMatchObject({
      msg: '',
      data: { phone: '****4567', leadId: '7' },
    });
    logger.error('\u0001'.repeat(9_000), '\n'.repeat(9_000)); // JSON da 6 va 2 baravar uzayadi
    expect(lines).toHaveLength(4);
    for (const line of lines)
      expect(Buffer.byteLength(line)).toBeLessThan(16 * 1024);
    expect(json()[1]).toMatchObject({
      msg: expect.stringMatching(/ш… \[kesildi\]$/),
      stack: expect.stringMatching(/ш… \[kesildi\]$/),
    });
  });

  it('matn rejimi (dev): Nest ko‘rinishi, so‘rov ID si va niqob bilan', () => {
    const logger = use(new AppLogger('lead-service', { format: 'text' }));
    RequestContext.run({ requestId: 'req-2' }, () => {
      logger.log(`Lid ${PHONE}`);
      logger.error(`xato ${PHONE}`, `Error: x\n    at ${PHONE} (b.ts:1:2)`);
      logger.warn({ phone: PHONE });
    });
    const text = lines.join('');
    expect(text).toContain('[lead-service]');
    expect(text).toContain('[req-2] ');
    expect(text).toContain('Lid ****4567');
    expect(text).not.toContain('998901234567');
  });

  it('yaroqsiz xabar logger’ni yiqitmaydi: qator baribir yoziladi, so‘rov davom etadi', () => {
    const broken = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error(`o‘qilmadi ${PHONE}`);
        },
      },
    );
    for (const format of ['json', 'text'] as const) {
      const logger = use(new AppLogger('x', { format }));
      logger.error(broken);
      logger.error(
        Object.assign(new Error('x'), { message: { phone: PHONE } as never }),
      );
      logger.log(new Map([[{ a: 1 }, 1]]));
    }
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain('Log xabari o‘qilmadi');
    expect(lines[1]).toContain('****4567');
    expect(lines.join('')).not.toContain('998901234567');
  });

  it('LOG_FORMAT va LOG_LEVEL; berilmasa prod — json va info', () => {
    process.env.NODE_ENV = 'production';
    const prod = use(new AppLogger('x'));
    prod.debug('ko‘rinmaydi');
    prod.log('ko‘rinadi');
    expect(json().map((l) => l.msg)).toEqual(['ko‘rinadi']);

    lines.length = 0;
    process.env.LOG_LEVEL = 'ERROR'; // katta-kichik harf farqsiz
    const quiet = use(new AppLogger('x'));
    quiet.warn('yo‘q');
    quiet.error('bor');
    expect(json().map((l) => l.msg)).toEqual(['bor']);

    lines.length = 0;
    process.env.LOG_LEVEL = 'nomaʼlum';
    process.env.LOG_FORMAT = 'text';
    use(new AppLogger('x')).log('matn');
    expect(() => JSON.parse(lines[0])).toThrow();
  });

  it('DevPlainText: kod faqat prod bo‘lmagan muhitda ko‘rinadi', () => {
    const logger = use(new AppLogger('x', { format: 'json' }));
    logger.warn(new DevPlainText('kod 305918'));
    process.env.NODE_ENV = 'production';
    logger.warn(new DevPlainText('kod 305918'));
    expect(json().map((l) => l.msg)).toEqual(['kod 305918', 'kod ******']);
  });

  it('kutilmagan xato (uncaught, unhandled) ham niqoblangan JSON; jarayon 1 kodi bilan tugaydi', () => {
    const run = (code: string) =>
      spawnSync(
        process.execPath,
        [
          '-r',
          'ts-node/register/transpile-only',
          '-e',
          `require(${JSON.stringify(join(__dirname, 'app-logger.ts'))}).appLogger('probe');
           const e = Object.assign(new Error('raqam ${PHONE}'), { parameters: ['Aziza'] });
           ${code}`,
        ],
        {
          encoding: 'utf8',
          env: {
            ...env,
            NODE_ENV: 'production',
            LOG_LEVEL: '',
            LOG_FORMAT: '',
          },
        },
      );
    // `message` obyekt bo‘lsa ham (kutubxona xatosi) chiqish kodi 1 va asl sabab yo‘qolmaydi
    const odd = run(`e.message = { sabab: 'x' }; throw e;`);
    expect(odd.status).toBe(1);
    expect(odd.stdout + odd.stderr).toContain('sabab');
    for (const code of [
      'setTimeout(() => { throw e; });',
      'Promise.reject(e);',
    ]) {
      const result = run(code);
      const output = result.stdout + result.stderr;
      expect(result.status).toBe(1);
      expect(output).not.toMatch(/998901234567|Aziza/);
      expect(JSON.parse(output.trim())).toMatchObject({
        level: 'fatal',
        service: 'probe',
        msg: 'Error: raqam ****4567',
      });
    }
  }, 60_000);
});
