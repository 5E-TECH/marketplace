import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { OutboxEvent } from '@app/common';
import { ElchiApiError } from './elchi-api.client';
import { INTEGRATION_DB } from './database';
import { ParcelAddressService } from './parcel-address.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const OLD = {
  regionSoato: '1726',
  districtSoato: '1726264',
  addressLine: 'Navoiy ko‘chasi 12-uy',
};
const NEW = {
  regionSoato: '1726',
  districtSoato: '1726266',
  addressLine: 'Turkiston ko‘chasi 27-uy',
};
const ELCHI_IDS: Record<string, string> = {
  '1726264': '1401',
  '1726266': '1403',
};

/** BE-143 (FE-74): manzil tuzatilganda posilka so‘rovi va Elchi’dagi posilka. */
describeWithPostgres('BE-143 posilka manzili (PostgreSQL)', () => {
  let ds: DataSource;
  let elchi: { updateShipmentAddress: jest.Mock };
  let service: ParcelAddressService;

  const seed = (
    seq: number,
    status: string,
    extra: { shipmentId?: string; sent?: boolean } = {},
  ) =>
    ds.query(
      `INSERT INTO integration.parcel_request (order_id, parcel_seq, status, payload, shipment_id, last_create_at)
       VALUES ('701', $1, $2, $3::jsonb, $4, $5)`,
      [
        seq,
        status,
        JSON.stringify({
          orderId: '701',
          recipient: { name: 'Dilnoza', ...OLD },
        }),
        extra.shipmentId ?? null,
        extra.sent ? new Date() : null,
      ],
    );
  const recipients = async () =>
    (
      (await ds.query(
        `SELECT payload->'recipient'->>'addressLine' AS line,
                payload->'recipient'->>'districtSoato' AS district
           FROM integration.parcel_request WHERE order_id = '701' ORDER BY parcel_seq`,
      )) as Array<{ line: string; district: string }>
    ).map((row) => `${row.district} ${row.line}`);

  beforeAll(async () => {
    const url = new URL(testDatabaseUrl!);
    if (!url.pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    const admin = new Client({ connectionString: testDatabaseUrl });
    await admin.connect();
    await admin.query('DROP SCHEMA IF EXISTS integration CASCADE');
    await admin.query('CREATE SCHEMA integration');
    await admin.end();
    ds = await new DataSource({
      type: 'postgres',
      url: testDatabaseUrl,
      schema: 'integration',
      entities: [OutboxEvent],
      migrations: INTEGRATION_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
  });

  beforeEach(async () => {
    await ds.query('TRUNCATE integration.parcel_request');
    elchi = { updateShipmentAddress: jest.fn(async () => undefined) };
    const geo = {
      resolveAddress: jest.fn(async (input: typeof NEW) =>
        ELCHI_IDS[input.districtSoato]
          ? {
              ok: true,
              elchiRegionId: '14',
              elchiDistrictId: ELCHI_IDS[input.districtSoato],
            }
          : { ok: false, field: 'districtSoato', error: 'tuman topilmadi' },
      ),
    };
    service = new ParcelAddressService(ds, geo as never, elchi as never);
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS integration CASCADE');
      await ds.destroy();
    }
  });

  it('TC2: Elchi’ga yuborilmagan — navbatdagi so‘rov yangilanadi, Elchi chaqirilmaydi', async () => {
    await seed(1, 'PENDING');
    await expect(
      service.updateRecipient({ orderId: '701', recipient: NEW }),
    ).resolves.toEqual({ ok: true, parcels: [{ seq: 1, action: 'QUEUED' }] });
    expect(elchi.updateShipmentAddress).not.toHaveBeenCalled();
    expect(await recipients()).toEqual(['1726266 Turkiston ko‘chasi 27-uy']);
  });

  it('TC3: bo‘lingan, Elchi’da yaratilgan — ikkala posilka Elchi’da va bizda yangilanadi', async () => {
    await seed(1, 'CREATED', { shipmentId: '9001', sent: true });
    await seed(2, 'CREATED', { shipmentId: '9002', sent: true });
    const result = await service.updateRecipient({
      orderId: '701',
      recipient: NEW,
    });
    expect(result).toEqual({
      ok: true,
      parcels: [
        { seq: 1, action: 'ELCHI_UPDATED' },
        { seq: 2, action: 'ELCHI_UPDATED' },
      ],
    });
    expect(elchi.updateShipmentAddress.mock.calls).toEqual([
      [
        '9001',
        { address: NEW.addressLine, region_id: '14', district_id: '1403' },
      ],
      [
        '9002',
        { address: NEW.addressLine, region_id: '14', district_id: '1403' },
      ],
    ]);
    expect(await recipients()).toEqual([
      '1726266 Turkiston ko‘chasi 27-uy',
      '1726266 Turkiston ko‘chasi 27-uy',
    ]);
  });

  it('Elchi 2-posilkani rad etsa — 1-si eski manzilga qaytariladi, bizda o‘zgarmaydi', async () => {
    await seed(1, 'CREATED', { shipmentId: '9001', sent: true });
    await seed(2, 'CREATED', { shipmentId: '9002', sent: true });
    elchi.updateShipmentAddress
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new ElchiApiError(409, 'Filialga jo‘natilgan'));
    const result = await service.updateRecipient({
      orderId: '701',
      recipient: NEW,
    });
    expect(result).toMatchObject({ ok: false, code: 'ELCHI_REFUSED' });
    expect(elchi.updateShipmentAddress).toHaveBeenLastCalledWith('9001', {
      address: OLD.addressLine,
      region_id: '14',
      district_id: '1401',
    });
    expect(await recipients()).toEqual([
      '1726264 Navoiy ko‘chasi 12-uy',
      '1726264 Navoiy ko‘chasi 12-uy',
    ]);
  });

  it('Elchi javob bermasa — ELCHI_UNAVAILABLE; rad etilgan qator FAILED deb qaytadi', async () => {
    await seed(1, 'CREATED', { shipmentId: '9001', sent: true });
    elchi.updateShipmentAddress.mockRejectedValueOnce(new Error('timeout'));
    await expect(
      service.updateRecipient({ orderId: '701', recipient: NEW }),
    ).resolves.toMatchObject({ ok: false, code: 'ELCHI_UNAVAILABLE' });

    await ds.query('TRUNCATE integration.parcel_request');
    await seed(1, 'FAILED');
    await expect(
      service.updateRecipient({ orderId: '701', recipient: NEW }),
    ).resolves.toEqual({ ok: true, parcels: [{ seq: 1, action: 'FAILED' }] });
  });

  it('yuborilayotgan, bekor qilingan, navbatda yo‘q, noma’lum tuman — rad, hech narsa o‘zgarmaydi', async () => {
    await expect(
      service.updateRecipient({ orderId: '701', recipient: NEW }),
    ).resolves.toMatchObject({ ok: false, code: 'NOT_QUEUED' });
    await seed(1, 'PENDING', { sent: true });
    await expect(
      service.updateRecipient({ orderId: '701', recipient: NEW }),
    ).resolves.toMatchObject({ ok: false, code: 'SENDING' });
    await ds.query(
      `UPDATE integration.parcel_request SET status = 'CANCEL_PENDING'`,
    );
    await expect(
      service.updateRecipient({ orderId: '701', recipient: NEW }),
    ).resolves.toMatchObject({ ok: false, code: 'CANCELLED' });
    await expect(
      service.updateRecipient({
        orderId: '701',
        recipient: { ...NEW, districtSoato: '9999' },
      }),
    ).resolves.toMatchObject({ ok: false, code: 'ADDRESS_INVALID' });
    expect(await recipients()).toEqual(['1726264 Navoiy ko‘chasi 12-uy']);
    expect(elchi.updateShipmentAddress).not.toHaveBeenCalled();
  });
});
