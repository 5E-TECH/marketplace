// BE-76 TC1: health-monitor.mjs dagi har ogohlantirish nomi docs/runbooks/NAVBATCHI.md da bor (va teskarisi —
// qo'llanmada kodda yo'q nom qolmagan). Nomlar koddan AST bilan olinadi: yangi `notify` yoki `condition` chaqiruvi
// tushunilmasa ham test yiqiladi — ogohlantirish jim o'tib ketmaydi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const GUIDE_PATH = 'docs/runbooks/NAVBATCHI.md';

/** Kodda yuboriladigan ogohlantirish nomlari (`notify`), faqat logdagi `status` lar va kuzatiladigan navbatlar. */
export function monitorNames(source) {
  const file = ts.createSourceFile(
    'health-monitor.mjs',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const alerts = new Set();
  const logs = new Set();
  let queues = [];

  const at = (node) =>
    `health-monitor.mjs:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const walk = (node, visit) => {
    visit(node);
    ts.forEachChild(node, (child) => walk(child, visit));
  };
  const enclosingFunction = (node) => {
    let parent = node.parent;
    while (parent && !ts.isFunctionLike(parent)) parent = parent.parent;
    return parent?.name?.getText();
  };

  /** Shu joydan ko'rinadigan `const` qiymati (eng yaqin blok); parametr, `let` yoki topilmasa — null. */
  const constant = (node) => {
    for (let scope = node.parent; scope; scope = scope.parent) {
      if (
        ts.isFunctionLike(scope) &&
        scope.parameters.some((p) => p.name.getText() === node.text)
      )
        return null;
      if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        const { declarations, flags } = statement.declarationList;
        const found = declarations.find((d) => d.name.getText() === node.text);
        if (found)
          return flags & ts.NodeFlags.Const
            ? (found.initializer ?? null)
            : null;
      }
    }
    return null;
  };
  /** Ifodaning mumkin bo'lgan matn qiymatlari; aniqlab bo'lmasa — null. */
  const values = (node) => {
    if (!node) return null;
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isParenthesizedExpression(node)) return values(node.expression);
    if (ts.isConditionalExpression(node)) {
      const [yes, no] = [values(node.whenTrue), values(node.whenFalse)];
      return yes && no && [...yes, ...no];
    }
    return ts.isIdentifier(node) ? values(constant(node)) : null;
  };

  walk(file, (node) => {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText() === 'status' &&
      enclosingFunction(node) !== 'notify'
    )
      for (const name of values(node.initializer) ?? []) logs.add(name);
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText() === 'requiredQueues' &&
      ts.isArrayLiteralExpression(node.initializer)
    )
      queues = node.initializer.elements.flatMap((e) => values(e) ?? []);
    if (!ts.isIdentifier(node)) return;

    // Kanalga yo'l bitta — `notify`. Boshqa joyda webhook manziliga murojaat (yozuv o'zi va «berilganmi»
    // tekshiruvidan tashqari) — bu test ko'rmaydigan ogohlantirish.
    if (node.text === 'webhookUrl') {
      const known =
        ts.isVariableDeclaration(node.parent) ||
        ts.isPrefixUnaryExpression(node.parent) ||
        enclosingFunction(node) === 'notify';
      assert.ok(known, `${at(node)}: webhookUrl faqat notify() ichida`);
    }
    if (node.text !== 'notify' && node.text !== 'condition') return;
    if (ts.isFunctionDeclaration(node.parent)) return;
    const call = node.parent;
    assert.ok(
      ts.isCallExpression(call) && call.expression === node,
      `${at(node)}: ${node.text} boshqa nom bilan ishlatilgan — ogohlantirish nomi ko‘rinmaydi`,
    );
    // `condition` ichidagi notify — nom `condition(...)` chaqiruvidan olinadi
    if (node.text === 'notify' && enclosingFunction(node) === 'condition')
      return;
    const names = values(call.arguments[0]);
    assert.ok(names, `${at(node)}: ${node.text}() nomi aniqlanmadi`);
    for (const name of names)
      if (node.text === 'notify') alerts.add(name);
      else alerts.add(`${name}_firing`).add(`${name}_resolved`);
  });
  return { alerts: [...alerts].sort(), logs: [...logs].sort(), queues };
}

/** `### ` sarlavhasidagi nom → bo'lim matni. */
function sections(guide) {
  const found = new Map();
  for (const part of guide.split(/^(?=#{2,3} )/m)) {
    const name = /^### `([a-z0-9_]+)`\s*$/m.exec(part.split('\n', 1)[0])?.[1];
    if (name) found.set(name, part);
  }
  return found;
}

const code = monitorNames(read('scripts/health-monitor.mjs'));

/** BE-74: monitordan tashqari skriptlar o'sha kanalga yuboradigan nomlar. */
const scriptAlerts = (() => {
  const all = (path, pattern) =>
    [...read(`scripts/${path}`).matchAll(pattern)].map((m) => m[1]);
  const conditions = [
    ...all('uptime-check.mjs', /\bid: '(\w+)'/g).map((id) => `uptime_${id}`),
    ...all('ops-host-check.sh', /^condition (\w+) /gm),
    // BE-112
    ...all('wal-archive.sh', /^\s+condition (\w+) "/gm),
  ];
  const single = [
    ...all('uptime-report.mjs', /'(uptime_report\w*)'/g),
    ...all('db-backup.sh', /ops-alert\.sh" (\w+) /g),
    ...all('db-restore-test.sh', /ops-alert\.sh" (\w+) /g),
    // BE-75
    ...all('minio-backup.sh', /\balert (\w+) "/g),
    ...all('restore-drill.sh', /\balert (\w+) "/g),
    // BE-112
    ...all('wal-archive.sh', /\balert (\w+) "/g),
    ...all('wal-check.sh', /ops-alert\.sh" (\w+) "/g),
  ];
  return [
    ...conditions.flatMap((name) => [`${name}_firing`, `${name}_resolved`]),
    ...single,
  ];
})();
const guide = read(GUIDE_PATH);

test('BE-76 TC1: monitordagi har ogohlantirish qo‘llanmada — ma’nosi, birinchi qadamlar, kim', () => {
  // ajratgich ishlayotganining isboti: ma'lum nomlar topilgan
  for (const known of ['firing', 'dlq_firing', 'elchi_errors_firing'])
    assert.ok(code.alerts.includes(known), `koddan topilmadi: ${known}`);

  const bySection = sections(guide);
  for (const name of code.alerts) {
    assert.ok(
      guide.includes(`\`${name}\``),
      `${GUIDE_PATH} da yo‘q ogohlantirish: ${name}`,
    );
    if (!name.endsWith('firing')) continue;
    const section = bySection.get(name);
    assert.ok(section, `${GUIDE_PATH} da bo‘lim yo‘q: ### \`${name}\``);
    for (const part of ['**Ma’nosi:**', '**Birinchi qadamlar:**', '**Kim:**'])
      assert.ok(section.includes(part), `${name}: «${part}» yo‘q`);
  }
});

test('BE-76 TC1: qo‘llanmada kodda yo‘q (eskirgan) ogohlantirish nomi yo‘q', () => {
  const mentioned = new Set(
    [...guide.matchAll(/`([a-z0-9_]*(?:firing|resolved))`/g)].map((m) => m[1]),
  );
  const known = [...code.alerts, ...scriptAlerts].filter((name) =>
    /(?:firing|resolved)$/.test(name),
  );
  assert.deepEqual([...mentioned].sort(), known.sort());
});

test('BE-74: uptime, zaxira va disk skriptlari yuboradigan har nom qo‘llanmada', () => {
  // ajratgich har skriptdan nom topganining isboti
  for (const known of [
    'uptime_lead_firing',
    'uptime_landing_resolved',
    'disk_firing',
    'backup_stale_firing',
    'uptime_report_below_target',
    'backup_failed',
    'restore_test_failed',
    'minio_backup_stale_firing',
    'minio_backup_firing',
    'minio_backup_resolved',
    'restore_drill_firing',
    'restore_drill_passed',
    'wal_archive_firing',
    'wal_archive_failed',
    'wal_gap_resolved',
    'wal_base_firing',
    'wal_stale_firing',
    'wal_stale_resolved',
  ])
    assert.ok(scriptAlerts.includes(known), `koddan topilmadi: ${known}`);
  for (const name of scriptAlerts)
    assert.ok(
      guide.includes(`\`${name}\``),
      `${GUIDE_PATH} da yo‘q ogohlantirish: ${name}`,
    );
});

test('BE-76: monitor logidagi holatlar va kuzatiladigan navbatlar qo‘llanmada', () => {
  assert.ok(code.logs.includes('unhealthy') && code.queues.length > 0);
  for (const name of [...code.logs, ...code.queues])
    assert.ok(guide.includes(`\`${name}\``), `${GUIDE_PATH} da yo‘q: ${name}`);
});

test('BE-76: qo‘llanmadagi xodim ogohlantirishlari notification-service kodida bor', () => {
  const start = guide.indexOf('## 5. ');
  const table = guide.slice(start, guide.indexOf('\n## ', start));
  const types = [...table.matchAll(/^\| `([a-z0-9_]+)`/gm)].map((m) => m[1]);
  assert.ok(types.length > 0);
  const dir = 'apps/notification-service/src/';
  const source = readdirSync(new URL(`../../${dir}`, import.meta.url))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    .map((name) => read(dir + name))
    .join('\n');
  for (const type of types)
    assert.ok(source.includes(`type: '${type}'`), `kodda yo‘q tur: ${type}`);
});

test('BE-76: qo‘llanmadagi ichki havolalar va fayllar mavjud', () => {
  const slug = (title) =>
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .trim()
      .replace(/\s/g, '-');
  const anchors = new Set(
    [...guide.matchAll(/^#{1,4} (.+)$/gm)].map((m) => slug(m[1])),
  );
  for (const [, target] of guide.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^https?:/.test(target)) continue;
    if (target.startsWith('#'))
      assert.ok(anchors.has(target.slice(1)), `havola buzilgan: ${target}`);
    else
      assert.doesNotThrow(
        () => read(`docs/runbooks/${target.split('#')[0]}`),
        `fayl yo‘q: ${target}`,
      );
  }
});

test('BE-76: ajratgich yangi ogohlantirishni ko‘radi, tushunmaganini o‘tkazib yubormaydi', () => {
  // bir xil nomli `const` turli funksiyada — har biri o'z qiymati bilan
  const names = monitorNames(`
    async function a() { const s = ok ? 'a_firing' : 'a_resolved'; await notify(s, ''); }
    async function b() { const s = ok ? 'b_firing' : 'b_resolved'; await notify(s, ''); }
    await condition('disk_full', true);
  `);
  assert.deepEqual(names.alerts, [
    'a_firing',
    'a_resolved',
    'b_firing',
    'b_resolved',
    'disk_full_firing',
    'disk_full_resolved',
  ]);
  for (const hidden of [
    "await notify(buildName(), 'x');",
    "const s = 'x_firing'; async function raise(s) { await notify(s, ''); }",
    "let s = 'x_firing'; await notify(s, '');",
    "const send = notify; await send('x_firing', '');",
    "await fetchOk(webhookUrl, { body: 'x_firing' });",
  ])
    assert.throws(() => monitorNames(hidden), assert.AssertionError, hidden);
});
