import { AdminSeeder } from './admin.seeder';

/** Seed qoidasi haqiqiy bazada — admin.seeder.integration.spec.ts. */
describe('AdminSeeder (C4.7)', () => {
  it.each([
    [{}],
    [{ SEED_ADMIN_PHONE: '+998901234567' }],
    [{ SEED_ADMIN_PASSWORD: 'parol' }],
  ])(
    'env da ikkala qator ham bo‘lmasa bazaga tegmaydi: %j',
    async (env: Record<string, string>) => {
      const transaction = jest.fn();
      const seeder = new AdminSeeder(
        { manager: { transaction } } as never,
        { get: (key: string) => env[key] } as never,
      );
      await seeder.onApplicationBootstrap();
      expect(transaction).not.toHaveBeenCalled();
    },
  );
});
