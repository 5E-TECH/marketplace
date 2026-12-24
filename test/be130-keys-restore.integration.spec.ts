import { execFileSync, spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import { openPinfl, sealPinfl } from '@app/common';

const url = process.env.TEST_DATABASE_URL;
const hasAge = spawnSync('age', ['--version']).status === 0;
const describeRestore = url && hasAge ? describe : describe.skip;
const root = join(__dirname, '..');

/**
 * BE-130 TC3 (kod darajasi): eski serverdagi kalit bilan JShShIR shifrlandi → kalitlar ikki odamga nusxalandi → server
 * yo‘qoldi (env yo‘q, faqat baza va `.age` fayl) → ikkinchi odam nusxadan toza env ga tikladi → JShShIR ochildi.
 * Raqam va kalitlar sintetik; baza — vaqtinchalik.
 */
describeRestore(
  'BE-130 TC3: kalitlar nusxasidan tiklash (PostgreSQL, age)',
  () => {
    const PINFL = '30101900000000';
    const database = `be130_restore_${process.pid}`;
    // `describe.skip` ham shu tanani bajaradi — baza manzilisiz yiqilmasin
    const target = new URL(url ?? 'postgresql://localhost');
    target.pathname = `/${database}`;
    let dir: string;
    const file = (name: string) => join(dir, name);
    let admin: Client;
    let db: Client;

    const envFile = (name: string) =>
      Object.fromEntries(
        readFileSync(file(name), 'utf8')
          .split('\n')
          .filter((line) => /^[A-Z_]+=/.test(line))
          .map((line) => [
            line.slice(0, line.indexOf('=')),
            line.slice(line.indexOf('=') + 1),
          ]),
      ) as Record<string, string>;
    const backup = (env: string, args: string[], input?: string) =>
      spawnSync('sh', ['scripts/keys-backup.sh', ...args], {
        cwd: root,
        input,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, APP_ENV_FILE: file(env) },
      });
    /** Serverdagi kabi: skript stdin dan, kalitlar — konteyner env idan. */
    const openCheck = (env: Record<string, string>) =>
      spawnSync('node', ['--input-type=module', '-'], {
        cwd: root,
        input: readFileSync(join(root, 'scripts/keys-open-check.mjs')),
        encoding: 'utf8',
        env: {
          ...env,
          PATH: process.env.PATH,
          DB_HOST: target.hostname,
          DB_PORT: target.port || '5432',
          DB_USERNAME: decodeURIComponent(target.username),
          DB_PASSWORD: decodeURIComponent(target.password),
          DB_NAME: database,
        },
      });

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'be130-restore-'));
      admin = new Client({ connectionString: url });
      await admin.connect();
      await admin.query(`CREATE DATABASE ${database}`);
      db = new Client({ connectionString: target.href });
      await db.connect();
      // keys-open-check.mjs o‘qiydigan ustunlar (nomlari migratsiyalar bilan secrets-registry.test.mjs da solishtiriladi)
      await db.query(`
        CREATE SCHEMA finance; CREATE SCHEMA identity; CREATE SCHEMA payment; CREATE SCHEMA lead;
        CREATE TABLE finance.self_employed_application (pinfl_cipher text, status text NOT NULL);
        CREATE TABLE finance.payout_card (token_cipher text, status text);
        CREATE TABLE finance.withdrawal_request (card_token_cipher text, status text);
        CREATE TABLE identity.users (totp_secret_enc text, is_deleted boolean);
        CREATE TABLE payment.provider_config (secret_encrypted text, is_active boolean);
        CREATE TABLE lead.stream (postback_secret_enc text, capi_token_enc text, tiktok_token_enc text, is_deleted boolean)`);
    });

    afterAll(async () => {
      await db?.end();
      await admin?.query(`DROP DATABASE IF EXISTS ${database}`);
      await admin?.end();
      rmSync(dir, { recursive: true, force: true });
    });

    it('nusxadagi kalit bilan toza muhitda JShShIR ochiladi; boshqa kalit bilan — yo‘q', async () => {
      // 1. Eski server: kalit, shifrlangan JShShIR, ikki odamga nusxa
      const key = randomBytes(32).toString('hex');
      writeFileSync(
        file('eski.env'),
        `DB_NAME=x\nSELF_EMPLOYED_SECRET_KEY=${key}\n`,
      );
      await db.query(
        `INSERT INTO finance.self_employed_application (pinfl_cipher, status) VALUES ($1, 'VERIFIED'), (NULL, 'VERIFIED')`,
        [sealPinfl(PINFL, key)],
      );
      const recipients = ['odam-1', 'odam-2'].map((name) => {
        execFileSync('age-keygen', ['-o', file(name)], { stdio: 'ignore' });
        return execFileSync('age-keygen', ['-y', file(name)]).toString();
      });
      writeFileSync(file('ochiq.txt'), recipients.join(''));
      const exported = backup('eski.env', [
        'export',
        file('ochiq.txt'),
        file('nusxa.age'),
      ]);
      expect(exported.stderr).not.toContain('XATO');
      expect(exported.status).toBe(0);

      // 2. Server yo‘qoldi: yangi env da kalit yo‘q — ma’lumot ochilmaydi
      rmSync(file('eski.env'));
      writeFileSync(file('yangi.env'), 'DB_NAME=x\n');
      const lost = openCheck(envFile('yangi.env'));
      expect(lost.status).toBe(1);
      expect(lost.stdout).toContain('0/1 ochildi');

      // 3. Ikkinchi odam o‘z shaxsiy kaliti bilan ochadi, serverga faqat stdin orqali
      const plain = execFileSync('age', [
        '-d',
        '-i',
        file('odam-2'),
        file('nusxa.age'),
      ]).toString();
      expect(backup('yangi.env', ['import'], plain).status).toBe(0);

      // 4. JShShIR ochildi — kod (openPinfl) va server tekshiruvi (keys-open-check.mjs) bilan
      const restored = envFile('yangi.env');
      const [{ pinfl_cipher: sealed }] = (
        await db.query(
          `SELECT pinfl_cipher FROM finance.self_employed_application WHERE pinfl_cipher IS NOT NULL`,
        )
      ).rows as Array<{ pinfl_cipher: string }>;
      expect(openPinfl(sealed, restored.SELF_EMPLOYED_SECRET_KEY)).toBe(PINFL);
      const ok = openCheck(restored);
      expect(ok.stderr).toBe('');
      expect(ok.status).toBe(0);
      expect(ok.stdout).toContain(
        'OK finance.self_employed_application.pinfl_cipher: 1/1 ochildi',
      );
      expect(ok.stdout).not.toContain(PINFL);
      expect(ok.stdout).not.toContain(key);

      const wrong = openCheck({
        SELF_EMPLOYED_SECRET_KEY: randomBytes(32).toString('hex'),
      });
      expect(wrong.status).toBe(1);
      expect(wrong.stdout).toContain('0/1 ochildi');
    });

    it('tekshiruv yolg‘on «OK» bermaydi: bo‘sh baza — 2, o‘qib bo‘lmagan jadval — 1; eski kalitdagi tarix — xato emas', async () => {
      const key = randomBytes(32).toString('hex');
      const table = 'finance.self_employed_application';
      await db.query(`TRUNCATE ${table}`);
      const empty = openCheck({ SELF_EMPLOYED_SECRET_KEY: key });
      expect(empty.status).toBe(2);
      expect(empty.stdout).toContain('hech narsa isbotlanmadi');

      await db.query(
        `INSERT INTO ${table} (pinfl_cipher, status) VALUES ($1, 'VERIFIED'), ($2, 'REVOKED')`,
        [
          sealPinfl(PINFL, key),
          sealPinfl(PINFL, randomBytes(32).toString('hex')),
        ],
      );
      const rotated = openCheck({ SELF_EMPLOYED_SECRET_KEY: key });
      expect(rotated.stdout).toContain('1/1 ochildi; tarix 0/1');
      expect(rotated.status).toBe(0);

      await db.query(`DROP TABLE lead.stream`);
      const unreadable = openCheck({ SELF_EMPLOYED_SECRET_KEY: key });
      expect(unreadable.status).toBe(1);
      expect(unreadable.stdout).toContain(
        'XATO lead.stream.capi_token_enc: o‘qib bo‘lmadi',
      );
    });
  },
);
