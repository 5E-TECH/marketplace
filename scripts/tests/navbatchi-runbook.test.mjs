// BE-76 TC1: health-monitor.mjs dagi har ogohlantirish nomi docs/runbooks/NAVBATCHI.md da bor (va teskarisi —
// qo'llanmada kodda yo'q nom qolmagan). Nomlar koddan AST bilan olinadi: yangi `notify` yoki `condition` chaqiruvi
// tushunilmasa ham test yiqiladi — ogohlantirish jim o'tib ketmaydi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  const constants = new Map();
  const alerts = new Set();
  const logs = new Set();
  let queues = [];

  /** Ifodaning mumkin bo'lgan matn qiymatlari; aniqlab bo'lmasa — null. */
  const values = (node) => {
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isParenthesizedExpression(node)) return values(node.expression);
    if (ts.isConditionalExpression(node)) {
      const [yes, no] = [values(node.whenTrue), values(node.whenFalse)];
      return yes && no && [...yes, ...no];
    }
    if (ts.isIdentifier(node) && constants.has(node.text))
      return values(constants.get(node.text));
    return null;
  };
  const callee = (node) =>
    ts.isCallExpression(node) && ts.isIdentifier(node.expression)
      ? node.expression.text
      : null;
  const enclosingFunction = (node) => {
    let parent = node.parent;
    while (parent && !ts.isFunctionDeclaration(parent)) parent = parent.parent;
    return parent?.name?.text;
  };
  const walk = (node, visit) => {
    visit(node);
    ts.forEachChild(node, (child) => walk(child, visit));
  };

  walk(file, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    )
      constants.set(node.name.text, node.initializer);
  });
  walk(file, (node) => {
    const where = () =>
      `health-monitor.mjs:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    if (callee(node) === 'condition') {
      const names = values(node.arguments[0]);
      assert.ok(names, `${where()}: condition() nomi matn bo‘lishi kerak`);
      for (const name of names)
        alerts.add(`${name}_firing`).add(`${name}_resolved`);
    }
    // `condition` ichidagi notify — nom yuqorida, chaqiruvchidan olinadi
    if (callee(node) === 'notify' && enclosingFunction(node) !== 'condition') {
      const names = values(node.arguments[0]);
      assert.ok(names, `${where()}: notify() nomi aniqlanmadi`);
      for (const name of names) alerts.add(name);
    }
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'status'
    )
      for (const name of values(node.initializer) ?? []) logs.add(name);
  });
  const list = constants.get('requiredQueues');
  if (list && ts.isArrayLiteralExpression(list))
    queues = list.elements.flatMap((element) => values(element) ?? []);
  return { alerts: [...alerts].sort(), logs: [...logs].sort(), queues };
}

/** `### ` sarlavhasidagi nom → bo'lim matni. */
function sections(guide) {
  const found = new Map();
  for (const part of guide.split(/^(?=#{2,3} )/m)) {
    const name = /^### `([a-z_]+)`\s*$/m.exec(part.split('\n', 1)[0])?.[1];
    if (name) found.set(name, part);
  }
  return found;
}

const code = monitorNames(read('scripts/health-monitor.mjs'));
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
    [...guide.matchAll(/`([a-z_]*(?:firing|resolved))`/g)].map((m) => m[1]),
  );
  assert.deepEqual([...mentioned].sort(), code.alerts);
});

test('BE-76: monitor logidagi holatlar va kuzatiladigan navbatlar qo‘llanmada', () => {
  assert.ok(code.logs.includes('unhealthy') && code.queues.length > 0);
  for (const name of [...code.logs, ...code.queues])
    assert.ok(guide.includes(`\`${name}\``), `${GUIDE_PATH} da yo‘q: ${name}`);
});

test('BE-76: qo‘llanmadagi xodim ogohlantirishlari notification-service kodida bor', () => {
  const start = guide.indexOf('## 5. ');
  const table = guide.slice(start, guide.indexOf('\n## ', start));
  const types = [...table.matchAll(/^\| `([a-z_]+)`/gm)].map((m) => m[1]);
  assert.ok(types.length > 0);
  const source = [
    'notification-events.controller.ts',
    'cabinet-messages.controller.ts',
    'elchi-forecast-messages.controller.ts',
    'lead-messages.controller.ts',
    'problem-orders-messages.controller.ts',
  ]
    .map((name) => read(`apps/notification-service/src/${name}`))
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
  const names = monitorNames(
    "await condition('disk_full', true); const s = ok ? 'a_firing' : 'a_resolved'; await notify(s, '');",
  );
  assert.deepEqual(names.alerts, [
    'a_firing',
    'a_resolved',
    'disk_full_firing',
    'disk_full_resolved',
  ]);
  assert.throws(
    () => monitorNames('await notify(buildName(), "x");'),
    /aniqlanmadi/,
  );
});
