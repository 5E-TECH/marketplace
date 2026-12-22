// BE-112 testlari uchun: skriptlarning o'zi haqiqiy; `ssh` — mahalliy sh («zaxira serveri» — papka), ilova image'idagi
// buyruqlar — shu yerdagi node bilan. Postgres — yo o'rinbosar (tez testlar), yo haqiqiy konteyner (wal-pitr.test.mjs).
import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const CLUSTER = '7350000000000000001';
const realAge = existsSync('scripts/backup/age.mjs');

// age.mjs BE-75 (#213) da. U `dev` ga kirguncha — shu o'rinbosar: faqat «mos kalitsiz ochilmaydi» xulqini takrorlaydi.
// #213 merge bo'lgach ishlatilmaydi (haqiqiysi bor) va o'chirilishi mumkin.
const FAKE_AGE = `
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const [command, argument] = process.argv.slice(2);
const mask = (bytes) => bytes.map((byte) => byte ^ 0x5a);
const input = readFileSync(0);
if (command === 'encrypt') {
  process.stdout.write(Buffer.concat([Buffer.from('sinov-age ' + argument + '\\n'), mask(input)]));
} else {
  const identity = /AGE-SECRET-KEY-\\S+/.exec(readFileSync(argument, 'utf8'))[0];
  const header = 'sinov-age age1' + createHash('sha256').update(identity).digest('hex') + '\\n';
  if (!input.subarray(0, header.length).equals(Buffer.from(header))) {
    console.error('XATO: Yopiq kalit bu nusxaga mos emas');
    process.exit(1);
  }
  process.stdout.write(mask(input.subarray(header.length)));
}
`;

export async function newKey(dir, name) {
  let identity = `AGE-SECRET-KEY-${randomBytes(16).toString('hex').toUpperCase()}`;
  let recipient = `age1${createHash('sha256').update(identity).digest('hex')}`;
  if (realAge) {
    const age = await import('age-encryption');
    identity = await age.generateX25519Identity();
    recipient = await age.identityToRecipient(identity);
  }
  const file = join(dir, name);
  await writeFile(file, `${identity}\n`, { mode: 0o600 });
  return { file, recipient };
}

/** Skript alohida jarayonda (kanal shu jarayonda javob beradi — spawnSync bo'lmaydi). */
export async function run(command, args, env) {
  const child = spawn(command, args, { env, cwd: resolve('.') });
  child.stdin.end();
  const output = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr'])
    child[name].on('data', (chunk) => (output[name] += chunk));
  const [status] = await once(child, 'close');
  return { status, ...output };
}

/** Vaqtinchalik muhit: `docker`, `ssh`, `df` o'rinbosarlari, kalit, ogohlantirish kanali va env fayli. */
export async function workspace(t, { realDocker = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'be112-'));
  /** Papka o'chirilishidan oldin bajariladiganlar */
  const before = [];
  t.after(async () => {
    for (const step of before) await step();
    await rm(dir, { recursive: true, force: true });
  });
  // image'dagi /app: skriptlar va node_modules
  const app = join(dir, 'app');
  await cp('scripts/backup', join(app, 'scripts/backup'), { recursive: true });
  await symlink(resolve('node_modules'), join(app, 'node_modules'));
  if (!realAge) await writeFile(join(app, 'scripts/backup/age.mjs'), FAKE_AGE);

  const bin = join(dir, 'bin');
  await mkdir(bin);
  const tool = (name, body) =>
    writeFile(join(bin, name), `#!/bin/sh\n${body}`, { mode: 0o700 });
  const docker = spawnSync('sh', ['-c', 'command -v docker'], {
    encoding: 'utf8',
  }).stdout.trim();
  // `docker run … elchi-marketplace:latest <buyruq>` — shu yerda; qolgani — haqiqiy docker yoki $DOCKER_FAKE
  await tool(
    'docker',
    `printf '%s\\n' "$*" >> "${dir}/calls"
case "$*" in
  *' elchi-marketplace:latest '*)
    while [ "$1" != elchi-marketplace:latest ]; do shift; done
    shift
    if [ -n "\${APP_FAIL:-}" ]; then exit 1; fi
    for a in "$@"; do
      shift
      if [ "$a" = /run/identity ]; then a=$BACKUP_AGE_IDENTITY_FILE; fi
      set -- "$@" "$a"
    done
    cd "${app}" && exec "$@" ;;
esac
${realDocker ? `exec '${docker}' "$@"` : '. "$DOCKER_FAKE"'}
`,
  );
  // SSH_FAIL — ulanmaydi; SSH_CUT, SSH_CUT_BASE=<bayt> — oqim o'rtada uziladi; SSH_CORRUPT — shifrlangan baytlar buziladi;
  // SSH_NO_ACK — zaxira serverining javobi yo'lda yo'qoladi
  await tool(
    'ssh',
    `for a in "$@"; do last="$a"; done
if [ -n "\${SSH_FAIL:-}" ]; then echo 'ssh: connect: Connection refused' >&2; exit 255; fi
# qadam — birinchi qatorda (matnning qolgani — wal-remote.sh)
case "$(printf '%s\\n' "$last" | sed -n '1s/.* step=\\([a-z]*\\).*/\\1/p')" in
  receive)
    if [ -n "\${SSH_CUT:-}" ]; then head -c "$SSH_CUT" | sh -c "$last"; exit $?; fi
    if [ -n "\${SSH_CORRUPT:-}" ]; then
      LC_ALL=C sed 's/sinov-age age1/sinov-agE age1/; s/age-encryption.org/agE-encryption.org/' | sh -c "$last"; exit $?
    fi
    if [ -n "\${SSH_NO_ACK:-}" ]; then sh -c "$last" | grep -v '^qabul'; exit 0; fi ;;
  base)
    if [ -n "\${SSH_CUT_BASE:-}" ]; then head -c "$SSH_CUT_BASE" | sh -c "$last"; exit $?; fi ;;
esac
exec sh -c "$last"
`,
  );
  // ALERT_FAIL — ogohlantirish kanali ishlamaydi
  await tool(
    'curl',
    `[ -z "\${ALERT_FAIL:-}" ] || exit 7
PATH=\${PATH#*:} exec curl "$@"
`,
  );

  const alerts = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      alerts.push(JSON.parse(body));
      response.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const key = await newKey(dir, 'key.txt');
  const remote = join(dir, 'zaxira');
  await mkdir(remote);
  const envFile = join(dir, 'app.env');
  const writeEnv = (extra = {}) =>
    writeFile(
      envFile,
      Object.entries({
        DB_USERNAME: 'sinov',
        DB_PASSWORD: 'sinov',
        DB_NAME: 'sinov',
        BACKUP_REMOTE: `zaxira@server:${remote}`,
        BACKUP_AGE_RECIPIENT: key.recipient,
        ALERT_WEBHOOK_URL: `http://127.0.0.1:${server.address().port}/hook`,
        ...extra,
      })
        .map(([name, value]) => `${name}=${value}\n`)
        .join(''),
    );
  await writeEnv();
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    BACKUP_DIR: join(dir, 'backups'),
    APP_ENV_FILE: envFile,
  };
  const statuses = () => alerts.splice(0).map((alert) => alert.status);
  return { dir, env, key, tool, remote, alerts, statuses, writeEnv, before };
}

export const read = (...path) => readFile(join(...path), 'utf8');
