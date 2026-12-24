import { OperatorShiftStatus, OperatorWorkState } from '@app/common';
import { fromTashkent } from './lead-schedule';
import { calcShift, StateEvent } from './operator-shift-calc';
import { operatorShiftCsv, shiftTimes } from './operator-shift.service';

const S = OperatorWorkState;
/** 2026-12-23 Toshkent vaqti. */
const at = (hour: number, minute = 0, day = 23) =>
  fromTashkent(2026, 12, day, hour, minute);
const window = {
  arrivalFrom: at(0),
  startsAt: at(9),
  endsAt: at(18),
};
const ev = (state: OperatorWorkState, hour: number, minute = 0, day = 23) =>
  ({ state, at: at(hour, minute, day) }) satisfies StateEvent;
const evening = at(20);

describe('BE-88 smena hisobi — sof qism', () => {
  it('TC1: smena 09:00, onlayn 09:12, chegara 10 → kechikish 12 daqiqa', () => {
    const r = calcShift(window, [ev(S.ONLINE, 9, 12)], 10, evening);
    expect(r.arrivedAt).toEqual(at(9, 12));
    expect(r).toMatchObject({ late: true, lateMinutes: 12, absent: false });
    expect(r.status).toBe(OperatorShiftStatus.FINISHED);
  });

  it('chegara ichida (09:10, chegara 10) — kechikish emas; 09:11 — 11', () => {
    expect(calcShift(window, [ev(S.ONLINE, 9, 10)], 10, evening)).toMatchObject(
      {
        late: false,
        lateMinutes: 0,
      },
    );
    expect(calcShift(window, [ev(S.ONLINE, 9, 11)], 10, evening)).toMatchObject(
      {
        late: true,
        lateMinutes: 11,
      },
    );
    // chegara o‘zgarsa (sozlama 15) — 12 daqiqa kechikish emas
    expect(calcShift(window, [ev(S.ONLINE, 9, 12)], 15, evening).late).toBe(
      false,
    );
  });

  it('TC2: ikki tanaffus 15 + 20 → jami 35 daqiqa', () => {
    const r = calcShift(
      window,
      [
        ev(S.ONLINE, 8, 55),
        ev(S.BREAK, 11, 0),
        ev(S.ONLINE, 11, 15),
        ev(S.BREAK, 14, 0),
        ev(S.ONLINE, 14, 20),
        ev(S.OFFLINE, 18, 0),
      ],
      10,
      evening,
    );
    expect(r).toMatchObject({
      late: false,
      lateMinutes: 0,
      breakCount: 2,
      breakMinutes: 35,
      onlineMinutes: 9 * 60 - 35,
    });
  });

  it('smenadan tashqari tanaffus kesiladi; tugamagan tanaffus — hozirgacha', () => {
    const r = calcShift(
      window,
      [
        ev(S.ONLINE, 8, 0),
        ev(S.BREAK, 8, 50),
        ev(S.ONLINE, 9, 5),
        ev(S.BREAK, 17, 50),
      ],
      10,
      at(18, 30),
    );
    // 09:00–09:05 (5) va 17:50–18:00 (10)
    expect(r).toMatchObject({ breakCount: 2, breakMinutes: 15, late: false });

    const active = calcShift(
      window,
      [ev(S.ONLINE, 9, 0), ev(S.BREAK, 12, 0)],
      10,
      at(12, 7),
    );
    expect(active).toMatchObject({
      status: OperatorShiftStatus.ACTIVE,
      breakMinutes: 7,
      absent: false,
    });
  });

  it('kelmadi: smena tugadi, ONLINE yo‘q; boshqa kungi ONLINE hisobga kirmaydi', () => {
    const r = calcShift(
      window,
      [ev(S.ONLINE, 10, 0, 22), ev(S.OFFLINE, 18, 0, 22), ev(S.BREAK, 9, 30)],
      10,
      evening,
    );
    expect(r).toMatchObject({
      arrivedAt: null,
      absent: true,
      late: false,
      lateMinutes: 0,
    });
    expect(calcShift(window, [], 10, at(8)).status).toBe(
      OperatorShiftStatus.PLANNED,
    );
    expect(calcShift(window, [], 10, at(8)).absent).toBe(false);
  });

  it('kun boshida allaqachon ONLINE — kelish kun boshi', () => {
    const r = calcShift(window, [ev(S.ONLINE, 23, 0, 22)], 10, evening);
    expect(r.arrivedAt).toEqual(at(0));
    expect(r.late).toBe(false);
  });

  it('review: ketma-ket tungi smenalar — oldingi smenadan qolgan ONLINE kelish emas (22:45 → 45 daqiqa kechikish)', () => {
    // 22–23 kechasi 22:00–06:00 ishladi, 23-kuni 22:00–06:00 smenaga 22:45 da keldi
    const night = {
      arrivalFrom: at(6), // max(23-kun boshi, oldingi smena tugashi 06:00)
      startsAt: at(22),
      endsAt: at(6, 0, 24),
    };
    const r = calcShift(
      night,
      [ev(S.ONLINE, 22, 0, 22), ev(S.OFFLINE, 6), ev(S.ONLINE, 22, 45)],
      10,
      at(7, 0, 24),
    );
    expect(r.arrivedAt).toEqual(at(22, 45));
    expect(r).toMatchObject({ late: true, lateMinutes: 45 });
    // oyna kun boshidan bo‘lganda xato edi: kelish 00:00 deb olinardi
    expect(
      calcShift(
        { ...night, arrivalFrom: at(0) },
        [ev(S.ONLINE, 22, 0, 22), ev(S.OFFLINE, 6), ev(S.ONLINE, 22, 45)],
        10,
        at(7, 0, 24),
      ).late,
    ).toBe(false);
  });

  it('smena vaqtlari: tungi smena ertasi kunga; 1–16 soatdan tashqari — 400', () => {
    expect(shiftTimes('2026-12-23', '09:00', '18:00')).toEqual({
      startsAt: at(9),
      endsAt: at(18),
    });
    expect(shiftTimes('2026-12-23', '22:00', '06:00')).toEqual({
      startsAt: at(22),
      endsAt: at(6, 0, 24),
    });
    expect(() => shiftTimes('2026-12-23', '09:00', '09:30')).toThrow('1–16');
    expect(() => shiftTimes('2026-12-23', '06:00', '23:00')).toThrow('1–16');
    expect(() => shiftTimes('2026-12-23', '9:00', '18:00')).toThrow('HH:mm');
  });

  it('CSV: BOM, «;», har smena qatori va operator jami; matn formula himoyasi bilan', () => {
    const file = operatorShiftCsv({
      from: '2026-12-23',
      to: '2026-12-23',
      lateThresholdMinutes: 10,
      operators: [
        {
          operatorId: '61',
          operatorName: '=Aziza',
          shifts: 1,
          lateCount: 1,
          lateMinutes: 12,
          absentCount: 0,
          breakCount: 2,
          breakMinutes: 35,
          onlineMinutes: 400,
          items: [
            {
              id: '1',
              operatorId: '61',
              operatorName: '=Aziza',
              date: '2026-12-23',
              start: '09:00',
              end: '18:00',
              startsAt: at(9).toISOString(),
              endsAt: at(18).toISOString(),
              comment: null,
              createdBy: null,
              updatedBy: null,
              updatedAt: at(8).toISOString(),
              status: OperatorShiftStatus.FINISHED,
              arrivedAt: at(9, 12).toISOString(),
              lateThresholdMinutes: 10,
              lateMinutes: 12,
              late: true,
              absent: false,
              breakCount: 2,
              breakMinutes: 35,
              onlineMinutes: 400,
            },
          ],
        },
      ],
    });
    expect(file.fileName).toBe('operator-shifts_2026-12-23_2026-12-23.csv');
    const lines = file.content.split('\r\n');
    expect(lines[0].startsWith('\ufeffOperator ID;')).toBe(true);
    expect(lines[1]).toBe(
      "61;'=Aziza;2026-12-23;09:00;18:00;Tugagan;09:12;10;12;;2;35;400",
    );
    expect(lines[2]).toBe('61;Jami;1 smena;;;;;;12;0;2;35;400');
  });
});
