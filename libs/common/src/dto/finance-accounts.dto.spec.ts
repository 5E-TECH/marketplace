import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  ELCHI_AGE_BUCKETS,
  ElchiAccountQueryDto,
  ElchiAgeBucket,
  elchiAgeBucket,
  ElchiParcelsQueryDto,
  ElchiTariffGapsQueryDto,
  FINANCE_ACCOUNT_OWNER_INVALID,
  FINANCE_ACCOUNT_TYPE_INVALID,
  FINANCE_ACCOUNTS_RPC,
  FinanceAccountEntriesQueryDto,
  FinanceAccountsQueryDto,
  FinanceAccountType,
  isOwnerAccountType,
  LedgerEntryState,
  LedgerJournalKind,
  LedgerLineKind,
  parseAccountOwner,
  SYSTEM_OWNER,
} from './finance-accounts.dto';

/** BE-62: hisoblar va Elchi hisobi — umumiy shartnoma (enumlar, yo‘l egasi, yosh guruhlari, so‘rov DTO lari). */
describe('elchiAgeBucket', () => {
  it.each([
    [-1, ElchiAgeBucket.D0_2],
    [0, ElchiAgeBucket.D0_2],
    [2, ElchiAgeBucket.D0_2],
    [3, ElchiAgeBucket.D3_7],
    [7, ElchiAgeBucket.D3_7],
    [8, ElchiAgeBucket.D8_PLUS],
    [400, ElchiAgeBucket.D8_PLUS],
  ])('%i kun → %s', (age, bucket) => {
    expect(elchiAgeBucket(age)).toBe(bucket);
  });

  it('guruhlar uzluksiz, enum tartibida, oxirgisining yuqori chegarasi yo‘q', () => {
    expect(ELCHI_AGE_BUCKETS.map((b) => b.bucket)).toEqual(
      Object.values(ElchiAgeBucket),
    );
    expect(ELCHI_AGE_BUCKETS[0].minDays).toBe(0);
    for (let i = 1; i < ELCHI_AGE_BUCKETS.length; i++)
      expect(ELCHI_AGE_BUCKETS[i].minDays).toBe(
        (ELCHI_AGE_BUCKETS[i - 1].maxDays as number) + 1,
      );
    expect(ELCHI_AGE_BUCKETS[ELCHI_AGE_BUCKETS.length - 1].maxDays).toBeNull();
    // har guruh chegarasi o‘z guruhiga tushadi
    for (const b of ELCHI_AGE_BUCKETS) {
      expect(elchiAgeBucket(b.minDays)).toBe(b.bucket);
      if (b.maxDays !== null) expect(elchiAgeBucket(b.maxDays)).toBe(b.bucket);
    }
  });
});

describe('parseAccountOwner', () => {
  const rejects = (type: unknown, ownerId: unknown, message: string) => {
    let error: unknown;
    try {
      parseAccountOwner(type, ownerId);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).message).toBe(message);
  };

  it('tizim hisobi — «-» → bo‘sh ega; egasi bor tur — raqam o‘zi', () => {
    expect(SYSTEM_OWNER).toBe('-');
    expect(parseAccountOwner(FinanceAccountType.ELCHI, '-')).toBe('');
    expect(parseAccountOwner(FinanceAccountType.COD_CLEARING, '-')).toBe('');
    expect(parseAccountOwner(FinanceAccountType.AFFILIATE, '42')).toBe('42');
    expect(parseAccountOwner(FinanceAccountType.WHOLESALER, '501')).toBe('501');
    expect(
      parseAccountOwner(FinanceAccountType.WHOLESALER, '9'.repeat(19)),
    ).toBe('9'.repeat(19));
  });

  it.each([
    [FinanceAccountType.ELCHI, '42'],
    [FinanceAccountType.PLATFORM_SERVICE, ''],
    [FinanceAccountType.AFFILIATE, '-'],
    [FinanceAccountType.AFFILIATE, '4a'],
    [FinanceAccountType.AFFILIATE, '-42'],
    [FinanceAccountType.WHOLESALER, ''],
    [FinanceAccountType.WHOLESALER, undefined],
    [FinanceAccountType.AFFILIATE, '1'.repeat(20)],
  ])('%s / %p → 400', (type, ownerId) => {
    rejects(type, ownerId, FINANCE_ACCOUNT_OWNER_INVALID);
  });

  it('noma’lum tur — 400 «Hisob turi noto‘g‘ri»', () => {
    rejects('FOO', '-', FINANCE_ACCOUNT_TYPE_INVALID);
    rejects(undefined, '-', FINANCE_ACCOUNT_TYPE_INVALID);
    expect(FINANCE_ACCOUNT_TYPE_INVALID).toBe('Hisob turi noto‘g‘ri');
    expect(FINANCE_ACCOUNT_OWNER_INVALID).toBe(
      'ownerId: tizim hisobi uchun «-», optovik, sotuvchi va operator uchun raqam',
    );
  });

  it('egasi bor turlar — faqat WHOLESALER, AFFILIATE va OPERATOR', () => {
    expect(
      Object.values(FinanceAccountType).filter((t) => isOwnerAccountType(t)),
    ).toEqual([
      FinanceAccountType.WHOLESALER,
      FinanceAccountType.AFFILIATE,
      FinanceAccountType.OPERATOR,
    ]);
  });
});

describe('enumlar va RPC nomlari', () => {
  it('bazadagi CHECK qiymatlari bilan bir xil (tartibi ham)', () => {
    expect(Object.values(FinanceAccountType)).toEqual([
      'PLATFORM_SERVICE',
      'CALL_CENTER',
      'WHOLESALER',
      'AFFILIATE',
      'OPERATOR',
      'ELCHI',
      'TAX',
      'COD_CLEARING',
    ]);
    expect(Object.values(LedgerEntryState)).toEqual([
      'HOLD',
      'AVAILABLE',
      'REVERSED',
    ]);
    expect(Object.values(LedgerJournalKind)).toEqual([
      'ORDER_DELIVERED',
      'ORDER_REFUSED',
      'ORDER_REVERSAL',
      'ELCHI_SETTLEMENT',
      'WITHDRAWAL_PAID',
      'WHOLESALER_PAID',
      'STORAGE_FEE',
      'EARLY_PAYMENT',
      'OPERATOR_FEE',
    ]);
    expect(Object.values(LedgerLineKind)).toHaveLength(19);
  });

  it('RPC nomlari takrorlanmaydi', () => {
    const names = Object.values(FINANCE_ACCOUNTS_RPC);
    expect(new Set(names).size).toBe(names.length);
    expect(FINANCE_ACCOUNTS_RPC.ELCHI).toBe('finance.elchi-account.summary');
  });
});

describe('so‘rov DTO lari (gateway ValidationPipe bilan bir xil)', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const check = <T>(metatype: new () => T, query: Record<string, unknown>) =>
    pipe.transform(query, { type: 'query', metatype }) as Promise<T>;
  const fails = async (
    metatype: new () => unknown,
    query: Record<string, unknown>,
  ) => {
    await expect(check(metatype, query)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  };

  it('to‘g‘ri so‘rovlar — sonlar o‘giriladi, bo‘sh so‘rov ham to‘g‘ri', async () => {
    await expect(
      check(FinanceAccountsQueryDto, {
        type: 'AFFILIATE',
        ownerId: '42',
        page: '2',
        limit: '100',
      }),
    ).resolves.toEqual({
      type: 'AFFILIATE',
      ownerId: '42',
      page: 2,
      limit: 100,
    });
    await expect(
      check(FinanceAccountEntriesQueryDto, {
        state: 'HOLD',
        journalKind: 'ORDER_REVERSAL',
        from: '2027-01-01',
        to: '2027-01-17',
        search: 'L-1184',
        limit: '1',
      }),
    ).resolves.toMatchObject({ state: 'HOLD', limit: 1 });
    await expect(
      check(ElchiParcelsQueryDto, { bucket: 'D8_PLUS', page: '1' }),
    ).resolves.toEqual({ bucket: 'D8_PLUS', page: 1 });
    await expect(
      check(ElchiTariffGapsQueryDto, {
        from: '2026-12-19',
        to: '2027-01-17',
        state: 'MATCHED',
        search: '502',
      }),
    ).resolves.toMatchObject({ state: 'MATCHED' });
    for (const metatype of [
      FinanceAccountsQueryDto,
      FinanceAccountEntriesQueryDto,
      ElchiAccountQueryDto,
      ElchiParcelsQueryDto,
      ElchiTariffGapsQueryDto,
    ] as Array<new () => object>)
      await expect(check(metatype, {})).resolves.toEqual({});
  });

  it('sahifalash: limit 1..100, page ≥ 1, butun son', async () => {
    for (const metatype of [
      FinanceAccountsQueryDto,
      FinanceAccountEntriesQueryDto,
      ElchiParcelsQueryDto,
      ElchiTariffGapsQueryDto,
    ]) {
      await fails(metatype, { limit: '101' });
      await fails(metatype, { limit: '0' });
      await fails(metatype, { page: '0' });
      await fails(metatype, { page: '1.5' });
      await fails(metatype, { page: 'abc' });
    }
  });

  it('enum filtrlar: noma’lum qiymat — 400 (`8+` emas, D8_PLUS)', async () => {
    await fails(FinanceAccountsQueryDto, { type: 'FOO' });
    await fails(FinanceAccountEntriesQueryDto, { state: 'FOO' });
    await fails(FinanceAccountEntriesQueryDto, { journalKind: 'X' });
    await fails(ElchiParcelsQueryDto, { bucket: '8+' });
    // so‘rov satrida `+` bo‘sh joyga aylanadi
    await fails(ElchiParcelsQueryDto, { bucket: '8 ' });
    await fails(ElchiTariffGapsQueryDto, { state: 'PAID' });
  });

  it('kunlar — YYYY-MM-DD', async () => {
    await fails(FinanceAccountEntriesQueryDto, { from: '2026-1-1' });
    await fails(FinanceAccountEntriesQueryDto, { to: '17.01.2027' });
    await fails(ElchiAccountQueryDto, { from: '2026-1-1' });
    await fails(ElchiAccountQueryDto, { to: '2027-01-17T00:00:00Z' });
    await fails(ElchiTariffGapsQueryDto, { from: '2026-1-1' });
  });

  it('ownerId — faqat raqam (1–19 ta)', async () => {
    await fails(FinanceAccountsQueryDto, { ownerId: '-' });
    await fails(FinanceAccountsQueryDto, { ownerId: '4a' });
    await fails(FinanceAccountsQueryDto, { ownerId: '1'.repeat(20) });
  });

  it('noma’lum parametr (masalan FE dagi `sotuvchi`) — 400', async () => {
    await fails(FinanceAccountsQueryDto, { sotuvchi: '1' });
    await fails(FinanceAccountEntriesQueryDto, { ownerId: '42' });
    await fails(ElchiAccountQueryDto, { page: '1' });
    await fails(ElchiParcelsQueryDto, { state: 'PARTIAL' });
  });

  it('search — ko‘pi bilan 64 belgi', async () => {
    const long = 'x'.repeat(65);
    await expect(
      check(FinanceAccountEntriesQueryDto, { search: 'x'.repeat(64) }),
    ).resolves.toEqual({ search: 'x'.repeat(64) });
    await fails(FinanceAccountEntriesQueryDto, { search: long });
    await fails(ElchiParcelsQueryDto, { search: long });
    await fails(ElchiTariffGapsQueryDto, { search: long });
  });
});
