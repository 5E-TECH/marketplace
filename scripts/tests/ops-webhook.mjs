import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

/** Soxta ALERT_WEBHOOK_URL: kelgan payloadlar `sent` da; `state.fail` — 503 qaytaradi. */
export async function alertWebhook(t) {
  const sent = [];
  const state = { fail: false };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      res.statusCode = state.fail ? 503 : 200;
      if (!state.fail) sent.push(JSON.parse(body));
      res.end();
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  return {
    sent,
    state,
    url: `http://127.0.0.1:${server.address().port}/hook`,
  };
}

/** spawnSync emas: webhook serveri shu jarayonda — hodisa sikli bloklanmasin. */
export function run(command, args, options) {
  return new Promise((done, reject) => {
    const child = spawn(command, args, options);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => done({ status, stdout, stderr }));
  });
}
