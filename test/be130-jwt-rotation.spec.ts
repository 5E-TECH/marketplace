import { Controller, Get, INestApplication, UseGuards } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'net';
import { CommonAuthModule, JwtAuthGuard, Role } from '@app/common';
import { AuthService } from '../apps/identity-service/src/auth/auth.service';

/**
 * BE-130 TC2: JWT siri almashtirilganda eski token o‘tmaydi, yangisi ishlaydi (docs/BE-130-SIRLAR.md 3.2).
 * Har «deploy» — haqiqiy `CommonAuthModule` va `JwtAuthGuard` (gateway tomoni) hamda `AuthService` (identity); baza
 * (foydalanuvchi va sessiyalar) deploylar orasida saqlanadi. Sirlar sintetik.
 */
@Controller('probe')
class ProbeController {
  @Get()
  @UseGuards(JwtAuthGuard)
  get() {
    return { ok: true };
  }
}

const user = {
  id: '7',
  role: Role.AFFILIATE,
  authVersion: 1,
  isActive: true,
  isBlocked: false,
};
type Session = { id: string };
const sessions = new Map<string, Session>();
const users = { findOne: async () => user };
const sessionRepo = {
  create: (value: Session) => ({ ...value }),
  save: async (value: Session) => (sessions.set(value.id, value), value),
  findOne: async ({ where }: { where: Session }) =>
    sessions.get(where.id) ?? null,
};

describe('BE-130 TC2: JWT sirlarini almashtirish', () => {
  const apps: INestApplication[] = [];
  afterAll(() => Promise.all(apps.map((app) => app.close())));

  async function deploy(access: string, refresh: string) {
    const env = { JWT_SECRET: access, JWT_REFRESH_SECRET: refresh };
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
          skipProcessEnv: true,
          load: [() => env],
        }),
        CommonAuthModule,
      ],
      controllers: [ProbeController],
    }).compile();
    const app = module.createNestApplication();
    apps.push(app);
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    const auth = new AuthService(
      users as never,
      sessionRepo as never,
      app.get(JwtService),
      app.get(ConfigService),
      {} as never,
      {} as never,
    );
    return {
      login: () => auth.buildAuthResult(user as never),
      refresh: (token: string) => auth.refresh(token),
      status: async (token: string) =>
        (
          await fetch(`http://127.0.0.1:${port}/probe`, {
            headers: { authorization: `Bearer ${token}` },
          })
        ).status,
    };
  }

  const secret = (name: string) => `sintetik-${name}-`.padEnd(40, 'x');

  it('faqat JWT_SECRET: eski access 401, eski refresh yangi access beradi — qayta kirish shart emas', async () => {
    const before = await deploy(secret('access-1'), secret('refresh-1'));
    const old = await before.login();
    expect(await before.status(old.accessToken)).toBe(200);

    const after = await deploy(secret('access-2'), secret('refresh-1'));
    expect(await after.status(old.accessToken)).toBe(401);
    const renewed = await after.refresh(old.refreshToken);
    expect(await after.status(renewed.accessToken)).toBe(200);
  });

  it('faqat JWT_REFRESH_SECRET: access muddati tugaguncha ishlaydi, eski refresh 401', async () => {
    const before = await deploy(secret('access-1'), secret('refresh-1'));
    const old = await before.login();

    const after = await deploy(secret('access-1'), secret('refresh-2'));
    expect(await after.status(old.accessToken)).toBe(200);
    await expect(after.refresh(old.refreshToken)).rejects.toMatchObject({
      status: 401,
    });
  });

  it('ikkalasi: eski access va refresh 401, qayta kirgach yangi token ishlaydi', async () => {
    const before = await deploy(secret('access-1'), secret('refresh-1'));
    const old = await before.login();

    const after = await deploy(secret('access-2'), secret('refresh-2'));
    expect(await after.status(old.accessToken)).toBe(401);
    await expect(after.refresh(old.refreshToken)).rejects.toMatchObject({
      status: 401,
    });
    const fresh = await after.login();
    expect(await after.status(fresh.accessToken)).toBe(200);
    expect((await after.refresh(fresh.refreshToken)).accessToken).toBeTruthy();
  });
});
