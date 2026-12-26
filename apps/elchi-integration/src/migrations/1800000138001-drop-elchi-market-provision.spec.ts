import { INTEGRATION_DB } from '../database';
import { DropElchiMarketProvision1800000138001 } from './1800000138001-drop-elchi-market-provision';

describe('DropElchiMarketProvision1800000138001 (BE-138)', () => {
  it('up faqat elchi_market_provision ni o‘chiradi; down uni oxirgi ko‘rinishida (geo, butun so‘m tarif) qaytaradi', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    const migration = new DropElchiMarketProvision1800000138001();

    await migration.up({ query } as never);
    expect(query.mock.calls).toEqual([
      [`DROP TABLE IF EXISTS "integration"."elchi_market_provision"`],
    ]);

    query.mockClear();
    await migration.down({ query } as never);
    const sql = query.mock.calls.map(([text]) => text).join('\n');
    expect(sql).toContain(
      'CREATE TABLE "integration"."elchi_market_provision"',
    );
    expect(sql).toContain('"region_id" BIGINT');
    expect(sql).toContain('"tariff_home" BIGINT NOT NULL DEFAULT 0');
    expect(sql).toContain('idx_integration_market_provision_status');
    expect(sql).not.toContain('geo_cache');
  });

  it('CLI va servis ro‘yxatida bor', () => {
    expect(INTEGRATION_DB.migrations).toContain(
      DropElchiMarketProvision1800000138001,
    );
  });
});
