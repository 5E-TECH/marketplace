import { ConfigService } from '@nestjs/config';
import {
  ELCHI_FORECAST_CHANNEL,
  elchiForecastChannelFactory,
  OffElchiForecastChannel,
  StubElchiForecastChannel,
} from './elchi-forecast.channel';
import {
  addDays,
  ElchiForecastService,
  parseSendTime,
  tashkentMinuteOfDay,
} from './elchi-forecast.service';

const config = (values: Record<string, string | undefined>) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

/** BE-101: sozlamalar, kanal tanlash va Toshkent vaqti (PostgreSQL siz). */
describe('BE-101: Elchi prognozi — sozlamalar va kanal adapteri', () => {
  it('Toshkent vaqti: UTC+5, kun chegarasi', () => {
    expect(tashkentMinuteOfDay(new Date('2027-01-12T13:00:00Z'))).toBe(18 * 60);
    expect(tashkentMinuteOfDay(new Date('2027-01-12T18:59:00Z'))).toBe(
      23 * 60 + 59,
    );
    expect(tashkentMinuteOfDay(new Date('2027-01-12T19:00:00Z'))).toBe(0);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -28)).toBe('2027-02-01');
  });

  it('ELCHI_FORECAST_TIME: HH:MM; bo‘sh yoki noto‘g‘ri — 18:00 [taklif]', () => {
    expect(parseSendTime('07:30')).toBe(450);
    expect(parseSendTime(' 23:59 ')).toBe(1439);
    expect(parseSendTime(undefined)).toBe(1080);
    expect(parseSendTime('')).toBe(1080);
    expect(parseSendTime('24:00')).toBe(1080);
    expect(parseSendTime('7:30')).toBe(1080);
  });

  it('servis sozlamalari env dan: vaqt va kunlar (1–6), aks holda sukut', () => {
    const make = (values: Record<string, string | undefined>) =>
      new ElchiForecastService(
        {} as never,
        {} as never,
        new OffElchiForecastChannel(),
        config(values),
      ).settings;
    expect(make({})).toEqual({
      sendMinute: 1080,
      days: 3,
      maxAttempts: 4,
      retryMinutes: 15,
    });
    expect(
      make({ ELCHI_FORECAST_TIME: '16:45', ELCHI_FORECAST_DAYS: '6' }),
    ).toMatchObject({ sendMinute: 16 * 60 + 45, days: 6 });
    expect(make({ ELCHI_FORECAST_DAYS: '7' }).days).toBe(3);
    expect(make({ ELCHI_FORECAST_DAYS: '0' }).days).toBe(3);
    expect(make({ ELCHI_FORECAST_DAYS: 'x' }).days).toBe(3);
  });

  it('kanal: sukut — off (yuborilmaydi); stub — faqat log; noma’lum — off', async () => {
    const off = elchiForecastChannelFactory(config({}));
    expect(off).toBeInstanceOf(OffElchiForecastChannel);
    expect(off.enabled).toBe(false);
    await expect(off.send({} as never)).rejects.toThrow('o‘chiq');

    const stub = elchiForecastChannelFactory(
      config({ ELCHI_FORECAST_CHANNEL: ' STUB ' }),
    );
    expect(stub).toBeInstanceOf(StubElchiForecastChannel);
    expect(stub.enabled).toBe(true);
    await expect(
      stub.send({
        key: 'elchi-forecast:2027-01-12',
        asOfDate: '2027-01-12',
        generatedAt: '',
        method: '',
        weeks: 4,
        days: [{ date: '2027-01-13', total: 5, regions: [] }],
      }),
    ).resolves.toEqual({ reference: null });

    expect(
      elchiForecastChannelFactory(config({ ELCHI_FORECAST_CHANNEL: 'api' })),
    ).toBeInstanceOf(OffElchiForecastChannel);
    expect(typeof ELCHI_FORECAST_CHANNEL).toBe('symbol');
  });

  it('vaqtdan oldin cron hech narsa qilmaydi (bazaga tegmaydi)', async () => {
    const service = new ElchiForecastService(
      {} as never,
      {} as never,
      new OffElchiForecastChannel(),
      config({}),
    );
    service.clock = () => new Date('2027-01-12T12:59:00Z'); // 17:59
    await expect(service.scheduled()).resolves.toBeUndefined();
    await expect(service.tick()).resolves.toEqual({
      date: '2027-01-12',
      outcome: 'BEFORE_TIME',
    });
  });
});
