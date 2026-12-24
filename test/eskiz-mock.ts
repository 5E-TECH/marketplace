import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';

type Fields = Record<string, string>;
interface Reply {
  status: number;
  body: unknown;
}

/**
 * BE-71: soxta Eskiz serveri (haqiqiy HTTP). `auth/login` → JWT, `message/sms/send` → `{ id, status: 'waiting' }`;
 * eskirgan token — 401. `failNext` — keyingi yuborish javoblarini almashtiradi.
 */
export class EskizMock {
  readonly email = 'test@example.uz';
  readonly password = 'mock-parol-1';
  readonly logins: Fields[] = [];
  readonly sent: Array<Fields & { id: string }> = [];
  /** `message/sms/send` ga kelgan hamma so‘rov, rad etilgani ham. */
  requests = 0;
  /** Login javobi (null — odatdagidek). */
  loginReply: Reply | null = null;
  /** Javob shuncha kechikadi (ms). */
  delayMs = 0;
  tokenLifetimeSeconds = 30 * 24 * 60 * 60;
  private readonly replies: Reply[] = [];
  private validToken = '';
  private server: Server;

  async start(): Promise<this> {
    this.server = createServer((request, response) => {
      void this.handle(request).then(
        ({ status, body }) => {
          response.writeHead(status, {
            'content-type':
              typeof body === 'string' ? 'text/html' : 'application/json',
          });
          response.end(typeof body === 'string' ? body : JSON.stringify(body));
        },
        (error: Error) => {
          response.writeHead(599).end(error.message);
        },
      );
    });
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done));
    return this;
  }

  stop(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((done) => this.server.close(() => done()));
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/api`;
  }

  /** Provayder sozlamasi (env). */
  env(over: Record<string, string> = {}): Record<string, string> {
    return {
      SMS_PROVIDER: 'eskiz',
      ESKIZ_API_URL: this.url,
      ESKIZ_EMAIL: this.email,
      ESKIZ_PASSWORD: this.password,
      ...over,
    };
  }

  /** Token muddati tugadi: keyingi yuborish 401 oladi. */
  expireToken(): void {
    this.validToken = '';
  }

  failNext(...replies: Reply[]): void {
    this.replies.push(...replies);
  }

  private async handle(request: IncomingMessage): Promise<Reply> {
    if (this.delayMs)
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const form = await new Response(Buffer.concat(chunks), {
      headers: { 'content-type': request.headers['content-type'] ?? '' },
    }).formData();
    const fields = Object.fromEntries(form.entries()) as Fields;
    if (request.method !== 'POST' || !request.headers.accept?.includes('json'))
      return { status: 405, body: '<html></html>' };

    if (request.url === '/api/auth/login') {
      this.logins.push(fields);
      if (this.loginReply) return this.loginReply;
      if (fields.email !== this.email || fields.password !== this.password)
        return { status: 401, body: { message: 'Invalid credentials' } };
      const payload = {
        sub: '1',
        jti: String(this.logins.length),
        exp: Math.floor(Date.now() / 1000) + this.tokenLifetimeSeconds,
      };
      this.validToken = [{ alg: 'HS256' }, payload, 'imzo']
        .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
        .join('.');
      return {
        status: 200,
        body: {
          message: 'token_generated',
          data: { token: this.validToken },
          token_type: 'bearer',
        },
      };
    }
    if (request.url !== '/api/message/sms/send')
      return { status: 404, body: { message: 'Not found' } };

    this.requests += 1;
    if (
      !this.validToken ||
      request.headers.authorization !== `Bearer ${this.validToken}`
    )
      return { status: 401, body: { message: 'Expired' } };
    const reply = this.replies.shift();
    if (reply) return reply;
    const id = `59bf10a2-aba8-4694-8fd5-${String(this.sent.length + 1).padStart(12, '0')}`;
    this.sent.push({ ...fields, id });
    return {
      status: 200,
      body: { id, message: 'Waiting for SMS provider', status: 'waiting' },
    };
  }
}
