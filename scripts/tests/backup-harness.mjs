// BE-75 testlari uchun: xotiradagi S3 (MinIO o'rnida), ogohlantirish kanali, `docker` va `ssh` o'rinbosarlari.
// `docker … node scripts/…` — shu yerdagi node bilan (skriptlarning o'zi haqiqiy), `ssh` — mahalliy sh.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { generateX25519Identity, identityToRecipient } from 'age-encryption';

const xml = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

async function listen(t, handler) {
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => handler(request, response, Buffer.concat(chunks)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return server.address().port;
}

/** `minio` klientiga yetadigan S3: ListBuckets, ListObjectsV2 (sahifasi 2 ta — sahifalash ham sinaladi), GET, PUT, HEAD. */
export async function fakeMinio(t) {
  const buckets = new Map();
  const put = (bucket, key, body, headers = {}) => {
    if (!buckets.has(bucket)) buckets.set(bucket, new Map());
    const bytes = Buffer.from(body);
    buckets.get(bucket).set(key, {
      body: bytes,
      headers: { 'content-type': 'application/octet-stream', ...headers },
      etag: createHash('md5').update(bytes).digest('hex'),
    });
  };
  const port = await listen(t, (request, response, body) => {
    const url = new URL(request.url, 'http://s3');
    const [, bucket, ...rest] = decodeURIComponent(url.pathname).split('/');
    const key = rest.join('/');
    const reply = (status, text = '', headers = {}) =>
      response.writeHead(status, headers).end(text);
    if (!bucket)
      return reply(
        200,
        `<ListAllMyBucketsResult><Buckets>${[...buckets.keys()].map((name) => `<Bucket><Name>${name}</Name><CreationDate>2026-12-22T00:00:00Z</CreationDate></Bucket>`).join('')}</Buckets></ListAllMyBucketsResult>`,
      );
    const objects = buckets.get(bucket);
    if (!key && request.method === 'PUT') {
      buckets.set(bucket, new Map());
      return reply(200);
    }
    if (!objects) return reply(404, '<Error><Code>NoSuchBucket</Code></Error>');
    if (!key && request.method === 'HEAD') return reply(200);
    if (!key) {
      const keys = [...objects.keys()].sort();
      const from = Number(
        url.searchParams.get('continuation-token')?.slice(1) || 0,
      );
      const page = keys.slice(from, from + 2);
      const more = from + 2 < keys.length;
      return reply(
        200,
        `<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>t${from + 2}</NextContinuationToken>` : ''}${page.map((name) => `<Contents><Key>${xml(name)}</Key><LastModified>2026-12-22T00:00:00Z</LastModified><ETag>"${objects.get(name).etag}"</ETag><Size>${objects.get(name).body.length}</Size></Contents>`).join('')}</ListBucketResult>`,
      );
    }
    if (request.method === 'PUT') {
      const headers = Object.fromEntries(
        Object.entries(request.headers).filter(
          ([name]) => name === 'content-type' || name.startsWith('x-amz-meta-'),
        ),
      );
      put(bucket, key, body, headers);
      return reply(200, '', { etag: `"${objects.get(key).etag}"` });
    }
    const object = objects.get(key);
    if (!object) return reply(404, '<Error><Code>NoSuchKey</Code></Error>');
    return reply(200, object.body, {
      ...object.headers,
      etag: `"${object.etag}"`,
      'content-length': object.body.length,
    });
  });
  return {
    buckets,
    put,
    env: {
      MINIO_ENDPOINT: '127.0.0.1',
      MINIO_PORT: String(port),
      MINIO_ACCESS_KEY: 'test-access',
      MINIO_SECRET_KEY: 'test-secret',
    },
  };
}

/** ALERT_WEBHOOK_URL qabul qiluvchisi: kelgan JSON lar. */
export async function alertChannel(t) {
  const alerts = [];
  const port = await listen(t, (_request, response, body) => {
    alerts.push(JSON.parse(body.toString('utf8')));
    response.end('ok');
  });
  return { alerts, url: `http://127.0.0.1:${port}/hook` };
}

export async function newKey(dir, name) {
  const identity = await generateX25519Identity();
  const file = join(dir, name);
  await writeFile(file, `# public key: …\n${identity}\n`, { mode: 0o600 });
  return { identity, file, recipient: await identityToRecipient(identity) };
}

export async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'be75-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await newKey(dir, 'key.txt');
  const tool = (name, body) =>
    writeFile(join(dir, name), `#!/bin/sh\n${body}`, { mode: 0o700 });
  // DOCKER_FAKE — testning o'z javoblari (compose exec, up …); `node scripts/…` — haqiqiy skript
  await tool(
    'docker',
    `printf '%s\\n' "$*" >> "${dir}/calls"
if [ -n "\${DOCKER_FAKE:-}" ]; then . "$DOCKER_FAKE"; fi
while [ $# -gt 0 ] && [ "$1" != node ]; do shift; done
[ $# -gt 0 ] || exit 0
for a in "$@"; do
  shift
  if [ "$a" = /run/identity ]; then a="$BACKUP_AGE_IDENTITY_FILE"; fi
  set -- "$@" "$a"
done
exec "$@"
`,
  );
  // SSH_CUT=<bayt> — tar oqimi shuncha baytdan keyin uziladi; SSH_FAIL — ulanmaydi
  await tool(
    'ssh',
    `printf 'ssh\\n' >> "${dir}/calls"
for a in "$@"; do last="$a"; done
if [ -n "\${SSH_FAIL:-}" ]; then echo 'ssh: connect: refused' >&2; exit 255; fi
case "$last" in
  *step=receive*) if [ -n "\${SSH_CUT:-}" ]; then head -c "$SSH_CUT" | sh -c "$last"; exit $?; fi ;;
esac
exec sh -c "$last"
`,
  );
  // SHA_FAIL — yuklangan fayllarni tekshirish yiqiladi (zaxira serverida disk to'la: ro'yxat yozilmaydi)
  await tool(
    'sha256sum',
    `case "\${SHA_FAIL:-}:$*" in 1:*incoming/blobs*) exit 1 ;; esac
PATH="\${PATH#*:}" exec sha256sum "$@"
`,
  );
  const env = {
    PATH: `${dir}:${process.env.PATH}`,
    HOME: dir,
    BACKUP_DIR: join(dir, 'backups'),
  };
  return { dir, env, key, tool, remote: join(dir, 'remote') };
}

/** Skript alohida jarayonda (S3 va kanal shu jarayonda javob berib tursin — spawnSync bo'lmaydi). */
export async function run(command, args, env) {
  const child = spawn(command, args, { env, cwd: resolve('.') });
  child.stdin.end();
  const output = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr'])
    child[name].on('data', (chunk) => (output[name] += chunk));
  const [status] = await once(child, 'close');
  return { status, ...output };
}
