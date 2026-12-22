// BE-130 TC1: koddagi har sir docs/BE-130-SIRLAR.md ro'yxatida, .env.production.example va
// validate-production-env.sh da bor — va teskarisi: ro'yxatda kodda yo'q nom qolmagan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const DOC = 'docs/BE-130-SIRLAR.md';

/** Nomi sirga o'xshaydigan env: kalit, parol, token yoki ichida paroli/tokeni bor manzil. */
const SECRET_NAME =
  /(^|_)(SECRET|TOKENS?|PASSWORD|PASSWD|PASS|PASSPHRASE|CREDENTIALS?|KEY|PRIVATE|SALT|PIN|DSN|LOGIN|APIKEY)(_|$)|WEBHOOK_URL$|DATABASE_URL$|IDENTITY_FILE$|^(REDIS|RABBITMQ|AMQP|MONGO|POSTGRES)_URL$/;
/**
 * Env nomi `config.get(this.configKey)` yoki yordamchi `value(config, 'X')` bilan o'qilsa ham topilsin: shunday
 * tugagan satr o'zgarmasga berilgan yoki funksiyaga uzatilgan. Massivdagi bo'lak (`['BOT_TOKEN', …]`) hisob emas.
 */
const SECRET_LITERAL =
  /(?:=\s*|\(\s*(?:[\w.]+,\s*)?)['"`]([A-Z][A-Z0-9_]*(?:_SECRET|_SECRET_KEY|_API_KEY|_ENCRYPTION_KEY|_ACCESS_KEY|_TOKEN|_WEBHOOK_URL))['"`]/g;

const NAME = '([A-Z][A-Z0-9_]*[A-Z0-9])';
const ACCESS = [
  new RegExp(
    `\\.get(?:OrThrow)?\\s*(?:<[^>()]*>)?\\(\\s*['"\`]${NAME}['"\`]`,
    'g',
  ),
  new RegExp(`\\benv\\.${NAME}`, 'g'), // process.env.X, env.X
  new RegExp(`\\benv\\[\\s*['"\`]${NAME}['"\`]`, 'g'),
  new RegExp(`^\\s+${NAME}: Joi\\b`, 'gm'),
];
const COMPOSE = [new RegExp(`\\$\\{${NAME}`, 'g')];
const ENV_FILE = [new RegExp(`^#?\\s?${NAME}=`, 'gm')];
const WORKFLOW = [new RegExp(`secrets\\.${NAME}`, 'g')];

/** Fayl yo'li → undagi env nomlari (`secrets.X` — nomidan qat'i nazar sir). */
export function envNames(path, source) {
  const found = new Set();
  const add = (patterns, keep = (name) => SECRET_NAME.test(name)) => {
    for (const pattern of patterns)
      for (const [, name] of source.matchAll(pattern))
        if (keep(name)) found.add(name);
  };
  if (path.startsWith('.github/')) add(WORKFLOW, () => true);
  else if (/\.env\.([a-z]+\.)?example$/.test(path))
    add(ENV_FILE); // restore.env.example ham
  else if (/\.ya?ml$/.test(path)) add(COMPOSE);
  // e2e ssenariysi: `${ADMIN_TOKEN}` — oldingi javobdan olingan qiymat, env — faqat `E2E_…`
  else if (path.startsWith('deploy/'))
    add(COMPOSE, (name) => name.startsWith('E2E_') && SECRET_NAME.test(name));
  else if (path.endsWith('.sh')) {
    // `$X`, `${X:-…}` — skriptda qiymat berilmagan bo'lsa muhitdan keladi (`X=${X:-…}` ham)
    const assigned = new RegExp(
      `^\\s*(?!${NAME}=\\$\\{\\1:?[-?])${NAME}=`,
      'gm',
    );
    const local = new Set(
      [...source.matchAll(assigned)].map((match) => match[2]),
    );
    add(
      [new RegExp(`\\$\\{?${NAME}`, 'g')],
      (name) => SECRET_NAME.test(name) && !local.has(name),
    );
  } else {
    add([...ACCESS, SECRET_LITERAL]);
    // const { X_SECRET, Y_TOKEN: y } = process.env
    for (const [, names] of source.matchAll(
      /\{([^{}]*)\}\s*=\s*process\.env\b/g,
    ))
      add(
        [new RegExp(`\\b${NAME}\\b`, 'g')],
        (name) => names.includes(name) && SECRET_NAME.test(name),
      );
    // `DB_PASSWORD_${suffix}` — sxema bo'yicha oila
    if (/`DB_PASSWORD_\$\{/.test(source)) found.add('DB_PASSWORD_<SXEMA>');
  }
  if (found.delete('DB_PASSWORD_CATALOG')) found.add('DB_PASSWORD_<SXEMA>');
  return found;
}

function scan() {
  const files = execFileSync('git', ['ls-files'], { cwd: root })
    .toString()
    .split('\n')
    .filter(
      (path) =>
        /^(apps|libs)\/.*\.ts$|^scripts\/.*\.(mjs|sh)$|^docs\/.*\.mjs$|^docker-compose.*\.yml$|^deploy\/|^\.github\/.*\.ya?ml$|^\.env\./.test(
          path,
        ) && !/\.spec\.ts$|^apps\/[^/]+\/test\/|^scripts\/tests\//.test(path),
    );
  const names = new Map();
  for (const path of files)
    for (const name of envNames(path, read(path)))
      names.set(name, [...(names.get(name) ?? []), path]);
  return names;
}

/** `### 1.x` bo'limi → jadvalining birinchi ustunidagi nomlar. */
function registry() {
  const sections = new Map();
  for (const part of read(DOC).split(/^### /m).slice(1)) {
    const id = /^(1\.\d+) /.exec(part)?.[1];
    if (!id) continue;
    const body = part.split(/^## /m)[0];
    sections.set(
      id,
      [...body.matchAll(/^\| `([^`]+)` \|/gm)].map(([, name]) => name),
    );
  }
  return sections;
}

const code = scan();
const doc = registry();
const section = (...ids) => ids.flatMap((id) => doc.get(id) ?? []);
const server = section('1.1', '1.2', '1.3', '1.4', '1.5', '1.6');
const tools = section('1.7', '1.8', '1.11', '1.12');
const notSecret = section('1.10');
const openPr = section('1.13');

test('BE-130 TC1: koddagi har sir ro‘yxatda (yoki sababi bilan «sir emas»)', () => {
  assert.ok(code.size > 50, `skaner ishlamadi: ${code.size} ta nom`);
  const listed = new Set([...server, ...tools, ...notSecret, ...openPr]);
  const missing = [...code]
    .filter(([name]) => !listed.has(name))
    .map(([name, paths]) => `${name} (${paths[0]})`);
  assert.deepEqual(missing, [], `${DOC} 1-bo‘limiga qo‘shing`);
});

test('BE-130 TC1: ro‘yxatda kodda yo‘q nom va takror qolmagan', () => {
  const names = [...server, ...tools, ...notSecret];
  // «sir emas» qatorlari zararsiz: ochiq PR dagisi oldindan yozilgan bo'lishi mumkin
  assert.deepEqual(
    [...server, ...tools].filter((name) => !code.has(name)),
    [],
  );
  assert.deepEqual(
    names.filter((name, i) => names.indexOf(name) !== i),
    [],
  );
});

test('BE-130 TC1: serverdagi har sir namuna env da va validatorda bor', () => {
  const example = envNames(
    '.env.production.example',
    read('.env.production.example'),
  );
  // izohda oila ko'rinishida: DB_PASSWORD_<SXEMA>
  if (read('.env.production.example').includes('DB_PASSWORD_<SXEMA>'))
    example.add('DB_PASSWORD_<SXEMA>');
  assert.deepEqual(
    server.filter((name) => !example.has(name)),
    [],
    '.env.production.example ga qo‘shing (kerak bo‘lsa izohda)',
  );
  // izohda tilga olingani hisob emas
  const validator = read('scripts/validate-production-env.sh').replace(
    /^\s*#.*$/gm,
    '',
  );
  // ochiq PR dagi env ham: merge bo'lgach validatorsiz qolmasin
  const pending = openPr.filter((name) => /^[A-Z_]+$/.test(name));
  assert.deepEqual(
    [...server, ...pending].filter(
      (name) =>
        !new RegExp(
          `\\b${name.replace('<SXEMA>', '')}${name.endsWith('>') ? '' : '\\b'}`,
        ).test(validator),
    ),
    [],
    'scripts/validate-production-env.sh: `required` yoki `optional_secrets` ga qo‘shing',
  );
});

test('BE-130: nusxaga kiradigan kalitlar hujjat va skriptda bir xil', () => {
  const [, keys] = /^keys='([^']+)'$/m.exec(read('scripts/keys-backup.sh'));
  assert.deepEqual(keys.split(' ').sort(), section('1.1').sort());
});

test('BE-130: shifrlangan har ustun hujjatda va keys-open-check.mjs da bor', () => {
  const check = [
    ...read('scripts/keys-open-check.mjs').matchAll(
      /'([a-z]+\.[a-z_]+)',\s*'([a-z_]+)'/g,
    ),
  ].map(([, table, column]) => `${table}.${column}`);
  const migrations = execFileSync(
    'git',
    ['ls-files', 'apps/*/src/migrations/*.ts'],
    {
      cwd: root,
    },
  )
    .toString()
    .split('\n')
    .filter((path) => path && !path.endsWith('.spec.ts'));
  const columns = new Set(
    migrations.flatMap((path) =>
      [
        ...read(path).matchAll(
          /"([a-z_]+_(?:enc|cipher|encrypted|sealed))"\s+(?:TEXT|VARCHAR)/g,
        ),
      ].map(([, column]) => column),
    ),
  );
  assert.ok(columns.size >= 6, [...columns].join());
  const documented = [...section('1.9'), ...openPr];
  for (const column of columns)
    for (const [where, list] of Object.entries({
      'keys-open-check.mjs': check,
      [DOC]: documented,
    }))
      assert.ok(
        list.some((name) => name.endsWith(`.${column}`)),
        `${column}: ${where} da yo‘q`,
      );
  assert.deepEqual(
    check.filter((name) => !documented.includes(name)),
    [],
  );
});

test('BE-130: skaner yangi sirni har ko‘rinishda topadi', () => {
  const cases = {
    'apps/x/src/a.ts': [
      `this.config.get<string>('FOO_SECRET')`,
      `config.getOrThrow<string>(\n  'FOO_SECRET',\n)`,
      `process.env.FOO_SECRET`,
      `process.env['FOO_SECRET']`,
      `const NAME_ENV = 'FOO_SECRET';`,
      `value(config, 'FOO_SECRET')`,
      `const { PORT, FOO_SECRET: secret } = process.env;`,
      `  FOO_SECRET: Joi.string(),`,
    ],
    'scripts/a.sh': [
      '[ -n "${FOO_SECRET:-}" ]',
      'curl -H "x: $FOO_SECRET"',
      'FOO_SECRET=${FOO_SECRET:-x}\necho "$FOO_SECRET"',
    ],
    'docker-compose.prod.yml': ['X: ${FOO_SECRET:-}'],
    '.env.example': ['# FOO_SECRET=', 'FOO_SECRET=x'],
    '.github/workflows/a.yml': ['${{ secrets.FOO_SECRET }}'],
  };
  for (const [path, sources] of Object.entries(cases))
    for (const source of sources)
      assert.deepEqual([...envNames(path, source)], ['FOO_SECRET'], source);
  assert.deepEqual(
    [...envNames('scripts/a.sh', 'API_KEY=$(cat x)\necho "$API_KEY"')],
    [],
    'skriptning o‘z o‘zgaruvchisi env emas',
  );
  for (const name of ['SMS_LOGIN', 'X_API_KEY_V2', 'NEW_DATABASE_URL'])
    assert.match(name, SECRET_NAME);
});
