import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import * as ts from 'typescript';

/**
 * BE-73 TC3: repo bo‘ylab log chaqiruvlari tekshiruvi. Logger baribir niqoblaydi, lekin shaxsiy yoki maxfiy qiymatni
 * logga ataylab berish — xato: niqob ikkinchi to‘siq. Tekshiruv nom bo‘yicha: `phone`, `code`, `token` kabi
 * o‘zgaruvchi yoki maydon log argumentida to‘g‘ridan-to‘g‘ri turmasin (`maskPhone(phone)` — mumkin).
 */
const ROOT = join(__dirname, '../../../..');
const LEVELS = new Set(['log', 'error', 'warn', 'debug', 'verbose', 'fatal']);
const SENSITIVE =
  /phone|^tel$|otp|^code$|^kod$|token|password|secret|signature|authorization|cookie|api_?key|pinfl|jshshir|card(number|pan)|^(customer|client|full)name$|^(customer|delivery)?address(line)?$/i;
/** Qiymatni xavfsiz qiladigan chaqiruvlar — ichiga qaralmaydi. */
const MASKERS = /^(mask\w*|redact\w*)$/i;

/** `PHONE_NUMBER_ALERT_EVENT` kabi konstanta — nom, ma’lumot emas; `process.env.X_TOKEN` esa qiymatning o‘zi. */
const CONSTANT = /^[A-Z][A-Z0-9_]*$/;

/** Asoslangan istisnolar: fayl → nomlar. */
const ALLOWED: Record<string, string[]> = {
  // DevPlainText — dev/test SMS stubi (BE-06 TC4), prod’da niqoblanadi
  'apps/notification-service/src/otp-sms.controller.ts': ['code'],
};

/** Loggersiz `console`/`stdout`: migratsiya CLI (Nest’siz) va loggerning o‘zi. */
const RAW_OUTPUT_ALLOWED = [
  /^apps\/[\w-]+\/src\/migrate\.ts$/,
  /^libs\/common\/src\/database\/migrate-cli\.ts$/,
  /^libs\/common\/src\/logging\/app-logger\.ts$/,
];

/** PR #209 (BE-138) bu servisni o‘chiradi — ungacha `main.ts` ga tegilmaydi. */
const WITHOUT_APP_LOGGER = ['search-service'];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /(?<!\.spec|\.d)\.ts$/.test(entry.name) ? [path] : [];
  });
}

function isLogCall(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    LEVELS.has(node.expression.name.text) &&
    /(^|\.|\b)\w*logger$|^Logger$|^new Logger\(/i.test(
      node.expression.expression.getText(),
    )
  );
}

/** Log argumentidagi nomlar; niqoblovchi chaqiruv ichiga kirilmaydi, `?:` va `&&` da faqat natija qaraladi. */
function sensitiveNames(node: ts.Node, found: string[] = []): string[] {
  if (ts.isCallExpression(node)) {
    const callee = ts.isPropertyAccessExpression(node.expression)
      ? node.expression.name.text
      : node.expression.getText();
    if (MASKERS.test(callee)) return found;
  }
  if (ts.isConditionalExpression(node)) {
    sensitiveNames(node.whenTrue, found);
    return sensitiveNames(node.whenFalse, found);
  }
  if (ts.isPropertyAccessExpression(node)) {
    const name = node.name.text;
    if (
      SENSITIVE.test(name) &&
      (!CONSTANT.test(name) || node.expression.getText().endsWith('env'))
    )
      found.push(name);
    else sensitiveNames(node.expression, found);
    return found;
  }
  if (
    ts.isIdentifier(node) &&
    SENSITIVE.test(node.text) &&
    !CONSTANT.test(node.text)
  )
    found.push(node.text);
  ts.forEachChild(node, (child) => {
    sensitiveNames(child, found);
  });
  return found;
}

describe('repo bo‘ylab log chaqiruvlari (BE-73 TC3)', () => {
  const files = ['apps', 'libs'].flatMap((dir) => sources(join(ROOT, dir)));
  const problems: string[] = [];
  const rawOutput: string[] = [];
  let calls = 0;

  beforeAll(() => {
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      if (!/logger|Logger|console\.|\.std(out|err)/.test(text)) continue;
      const file = relative(ROOT, path);
      const source = ts.createSourceFile(
        path,
        text,
        ts.ScriptTarget.Latest,
        true,
      );
      const visit = (node: ts.Node): void => {
        const where = () =>
          `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
        if (isLogCall(node)) {
          calls += 1;
          const names = node.arguments
            .flatMap((argument) => sensitiveNames(argument))
            .filter((name) => !ALLOWED[file]?.includes(name));
          if (names.length) problems.push(`${where()} — ${names.join(', ')}`);
        }
        if (
          ts.isPropertyAccessExpression(node) &&
          /^(console|process\.std(out|err))$/.test(node.expression.getText()) &&
          !RAW_OUTPUT_ALLOWED.some((allowed) => allowed.test(file))
        )
          rawOutput.push(where());
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  });

  it('log chaqiruvlari topiladi (skaner jim ishdan chiqmagan)', () => {
    expect(calls).toBeGreaterThan(250);
  });

  it.each([
    ['logger.log(`${phone}`)', ['phone']],
    [
      'logger.warn(`x ${user.phoneE164}`, dto.accessToken)',
      ['phoneE164', 'accessToken'],
    ],
    ['logger.log(ok ? "a" : code)', ['code']],
    ['logger.log(process.env.JWT_SECRET)', ['JWT_SECRET']],
    ['logger.log(`${maskPhone(phone)} ${redactUrl(token)}`)', []],
    ['logger.log(phone ? "bor" : "yo‘q")', []],
    [
      'logger.log(`${PHONE_ALERT_EVENT} ${EVENTS.PHONE_ALERT} ${order.id}`)',
      [],
    ],
  ])('skaner: %s', (code, expected) => {
    const file = ts.createSourceFile(
      'x.ts',
      code,
      ts.ScriptTarget.Latest,
      true,
    );
    const call = (file.statements[0] as ts.ExpressionStatement).expression;
    expect(isLogCall(call)).toBe(true);
    expect(sensitiveNames(call).filter((name) => name !== 'logger')).toEqual(
      expected,
    );
  });

  it('telefon, kod, token yoki kalit log argumentida ochiq turmaydi', () => {
    expect(problems).toEqual([]);
  });

  it('console va stdout ga to‘g‘ridan-to‘g‘ri yozilmaydi (niqob va so‘rov ID sisiz qator bo‘lmasin)', () => {
    expect(rawOutput).toEqual([]);
  });

  it('har servis `main.ts` da `appLogger` ni o‘z nomi bilan o‘rnatadi', () => {
    const missing = readdirSync(join(ROOT, 'apps')).filter((app) => {
      const main = join(ROOT, 'apps', app, 'src/main.ts');
      return (
        !WITHOUT_APP_LOGGER.includes(app) &&
        existsSync(main) &&
        !readFileSync(main, 'utf8').includes(`logger: appLogger('${app}')`)
      );
    });
    expect(missing).toEqual([]);
  });
});
