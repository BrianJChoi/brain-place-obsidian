import test from 'node:test';
import assert from 'node:assert/strict';

import { FREE_MAX_MS, nextEvent, nextFree, readCalendar } from './calendar.ts';

/** Seoul wall clock → epoch ms. */
const kst = (mo: number, d: number, h: number, m = 0, y = 2026) => Date.UTC(y, mo - 1, d, h - 9, m);
const ev = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const cal = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR'].join('\r\n');
const free = (ics: string, now: number) => {
  const r = nextFree(ics, now);
  assert.ok(r.ok, `not sure: ${!r.ok ? r.why : ''}`);
  return r.ok ? r.free : null;
};
const at = (h: number, m = 0) => kst(12, 24, h, m);
// the reported repro: from 12-03, every Thursday 10:00–12:00 (12-24 is a Thursday)
const CLASS = ['UID:class@example.test', 'SUMMARY:수업 (비밀 강의실)', 'DTSTART;TZID=Asia/Seoul:20261203T100000', 'DTEND;TZID=Asia/Seoul:20261203T120000'];

test("the reported repro: a weekly class is busy on its later Thursdays, and it is the next event", () => {
  const ics = cal(ev(...CLASS, 'RRULE:FREQ=WEEKLY;BYDAY=TH'));
  assert.deepEqual(free(ics, at(10)), { start_at: at(12), end_at: at(12) + FREE_MAX_MS });
  assert.deepEqual(nextEvent(ics, at(9)), { title: '수업 (비밀 강의실)', start: at(10), allDay: false });
  // a week later too, and in UTC 'Z' the same
  assert.deepEqual(free(ics, kst(12, 31, 10)), { start_at: kst(12, 31, 12), end_at: kst(12, 31, 12) + FREE_MAX_MS });
  const z = cal(ev('UID:z@example.test', 'DTSTART:20261203T010000Z', 'DTEND:20261203T030000Z', 'RRULE:FREQ=WEEKLY'));
  assert.equal(free(z, at(10))?.start_at, at(12));
});

test('EXDATE takes a week out; a moved session (RECURRENCE-ID) and a cancelled one', () => {
  const ex = cal(ev(...CLASS, 'RRULE:FREQ=WEEKLY;BYDAY=TH', 'EXDATE;TZID=Asia/Seoul:20261217T100000,20261224T100000'));
  assert.deepEqual(free(ex, at(10)), { start_at: at(10), end_at: at(13) });
  const moved = cal(ev(...CLASS, 'RRULE:FREQ=WEEKLY;BYDAY=TH'),
    ev('UID:class@example.test', 'RECURRENCE-ID;TZID=Asia/Seoul:20261224T100000', 'DTSTART;TZID=Asia/Seoul:20261224T140000', 'DTEND;TZID=Asia/Seoul:20261224T160000'));
  // 10:00 is free now; the class is at 14:00 this week
  assert.deepEqual(free(moved, at(10)), { start_at: at(10), end_at: at(13) });
  assert.deepEqual(free(moved, at(13, 50)), { start_at: at(16), end_at: at(19) });
  const off = cal(ev(...CLASS, 'RRULE:FREQ=WEEKLY;BYDAY=TH'),
    ev('UID:class@example.test', 'RECURRENCE-ID;TZID=Asia/Seoul:20261224T100000', 'STATUS:CANCELLED', 'DTSTART;TZID=Asia/Seoul:20261224T100000', 'DTEND;TZID=Asia/Seoul:20261224T120000'));
  assert.deepEqual(free(off, at(10)), { start_at: at(10), end_at: at(13) });
  assert.equal(nextEvent(off, at(9))?.start, kst(12, 31, 10));
});

test('every other week, UNTIL past, COUNT used up', () => {
  const two = (from: string) => cal(ev('UID:b@example.test', `DTSTART;TZID=Asia/Seoul:${from}T100000`, `DTEND;TZID=Asia/Seoul:${from}T120000`, 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TH'));
  assert.equal(free(two('20261203'), at(10))?.start_at, at(10)); // 12-03, 12-17, 12-31
  assert.equal(free(two('20261210'), at(10))?.start_at, at(12)); // 12-10, 12-24
  const until = cal(ev(...CLASS, 'RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20261217T235959Z'));
  assert.equal(free(until, at(10))?.start_at, at(10));
  const count = (n: number) => cal(ev(...CLASS, `RRULE:FREQ=WEEKLY;COUNT=${n}`));
  assert.equal(free(count(3), at(10))?.start_at, at(10)); // 12-03, 12-10, 12-17
  assert.equal(free(count(4), at(10))?.start_at, at(12)); // …and 12-24
});

test('monthly on the nth weekday, yearly, weekdays only, all-day ones do not block', () => {
  const nth = (by: string) => cal(ev('UID:m@example.test', 'DTSTART;TZID=Asia/Seoul:20261126T100000', 'DTEND;TZID=Asia/Seoul:20261126T120000', `RRULE:FREQ=MONTHLY;BYDAY=${by}`));
  assert.equal(free(nth('4TH'), at(10))?.start_at, at(12)); // 12-24 is December's 4th Thursday
  assert.equal(free(nth('-1TH'), at(10))?.start_at, at(10)); // the last is 12-31
  assert.equal(nextEvent(nth('-1TH'), at(9))?.start, kst(12, 31, 10));
  const day = cal(ev('UID:d@example.test', 'DTSTART;TZID=Asia/Seoul:20261124T100000', 'DTEND;TZID=Asia/Seoul:20261124T120000', 'RRULE:FREQ=MONTHLY'));
  assert.equal(free(day, at(10))?.start_at, at(12)); // the 24th of every month
  const yearly = cal(ev('UID:y@example.test', 'DTSTART;TZID=Asia/Seoul:20201224T100000', 'DTEND;TZID=Asia/Seoul:20201224T120000', 'RRULE:FREQ=YEARLY'));
  assert.equal(free(yearly, at(10))?.start_at, at(12));
  const workdays = cal(ev('UID:w@example.test', 'DTSTART;TZID=Asia/Seoul:20261201T100000', 'DTEND;TZID=Asia/Seoul:20261201T120000', 'RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR'));
  assert.equal(free(workdays, at(10))?.start_at, at(12));
  assert.equal(free(workdays, kst(12, 26, 10))?.start_at, kst(12, 26, 10)); // a Saturday
  const allDay = cal(ev('UID:a@example.test', 'DTSTART;VALUE=DATE:20261203', 'DTEND;VALUE=DATE:20261204', 'RRULE:FREQ=WEEKLY'));
  assert.equal(free(allDay, at(10))?.start_at, at(10));
});

test('a session past midnight; another zone that Intl knows', () => {
  const late = cal(ev('UID:n@example.test', 'DTSTART;TZID=Asia/Seoul:20261220T230000', 'DTEND;TZID=Asia/Seoul:20261221T010000', 'RRULE:FREQ=DAILY'));
  assert.equal(free(late, at(23, 30))?.start_at, kst(12, 25, 1));
  assert.equal(free(late, kst(12, 25, 0, 30))?.start_at, kst(12, 25, 1)); // the one that began yesterday
  // Wednesday 20:00 in New York (EST) is Thursday 10:00 in Seoul
  const ny = cal(ev('UID:ny@example.test', 'DTSTART;TZID=America/New_York:20261202T200000', 'DTEND;TZID=America/New_York:20261202T220000', 'RRULE:FREQ=WEEKLY;BYDAY=WE'));
  assert.equal(free(ny, at(10))?.start_at, at(12));
});

test('what it cannot read for sure: no free time (and why), the next event says it may be wrong', () => {
  for (const [line, why] of [
    ['RRULE:FREQ=MONTHLY;BYDAY=TH;BYSETPOS=-1', /반복 규칙/],
    ['RRULE:FREQ=YEARLY;BYWEEKNO=20', /반복 규칙/],
    ['RRULE:FREQ=DAILY;BYHOUR=9,15', /반복 규칙/],
    ['RRULE:FREQ=HOURLY', /반복 규칙/],
    ['RRULE:FREQ=WEEKLY;BYDAY=2TH', /반복 규칙/],
    ['RDATE;TZID=Asia/Seoul:20261224T100000', /반복 규칙/],
  ] as const) {
    const ics = cal(ev(...CLASS, line), ev('UID:x@example.test', 'SUMMARY:다른 일', 'DTSTART;TZID=Asia/Seoul:20261224T150000', 'DTEND;TZID=Asia/Seoul:20261224T160000'));
    const r = nextFree(ics, at(10));
    assert.equal(r.ok, false, line);
    if (!r.ok) assert.match(r.why, why);
    assert.equal(nextEvent(ics, at(9))?.uncertain, true, line);
  }
  const zone = cal(ev('UID:k@example.test', 'DTSTART;TZID=Korea Standard Time:20261224T100000', 'DTEND;TZID=Korea Standard Time:20261224T120000'));
  const r = nextFree(zone, at(10));
  assert.ok(!r.ok && /시간대/.test(r.why));
  const broken = cal(ev('UID:q@example.test', 'DTSTART;TZID=Asia/Seoul:20261332T100000'));
  const b = nextFree(broken, at(10));
  assert.ok(!b.ok && /날짜/.test(b.why));
  const notCal = nextFree('not a calendar', at(10));
  assert.equal(notCal.ok, false);
  // readable feeds say nothing of the sort
  assert.equal(nextEvent(cal(ev(...CLASS, 'RRULE:FREQ=WEEKLY')), at(9))?.uncertain, undefined);
});

test('only start and end leave; cancelled and "free" (TRANSP) events and a DURATION', () => {
  const ics = cal(
    ev('UID:1@example.test', 'SUMMARY:치과 (역삼)', 'LOCATION:서울 강남구 어딘가', 'DTSTART;TZID=Asia/Seoul:20261224T100000', 'DTEND;TZID=Asia/Seoul:20261224T110000'),
    ev('UID:2@example.test', 'SUMMARY:점심', 'DTSTART:20261224T032000Z', 'DURATION:PT40M'),
    ev('UID:3@example.test', 'STATUS:CANCELLED', 'DTSTART;TZID=Asia/Seoul:20261224T120000', 'DTEND;TZID=Asia/Seoul:20261224T150000'),
    ev('UID:4@example.test', 'TRANSP:TRANSPARENT', 'DTSTART;TZID=Asia/Seoul:20261224T120000', 'DTEND;TZID=Asia/Seoul:20261224T150000'),
    ev('UID:5@example.test', 'DTSTART;TZID=Asia/Seoul:20261224T163000', 'DTEND;TZID=Asia/Seoul:20261224T170000'),
  );
  const r = nextFree(ics, at(9, 47));
  assert.deepEqual(r, { ok: true, free: { start_at: at(11), end_at: at(12, 20) } });
  if (r.ok) assert.deepEqual(Object.keys(r.free ?? {}), ['start_at', 'end_at']);
  assert.deepEqual(free(ics, at(12, 58)), { start_at: at(13), end_at: at(16) });
  assert.deepEqual(free(ics, at(16, 40)), { start_at: at(17), end_at: at(17) + FREE_MAX_MS });
  assert.deepEqual(free(cal(), at(9, 1)), { start_at: at(9, 5), end_at: at(9, 5) + FREE_MAX_MS });
});

test('a long-running daily series stays quick (expanded only up to the window)', () => {
  const ics = cal(ev('UID:old@example.test', 'DTSTART;TZID=Asia/Seoul:20100101T070000', 'DTEND;TZID=Asia/Seoul:20100101T080000', 'RRULE:FREQ=DAILY'));
  const t = Date.now();
  assert.equal(free(ics, at(6, 50))?.start_at, at(8));
  assert.ok(Date.now() - t < 2000, `${Date.now() - t} ms`);
  assert.ok((readCalendar(ics, at(0), at(23))?.events.length ?? 0) < 60);
});

test('EXDATE by day and by time; a floating UNTIL in the series zone; Seoul matches Intl', () => {
  const day = cal(ev(...CLASS, 'RRULE:FREQ=WEEKLY', 'EXDATE;VALUE=DATE:20261224'));
  assert.equal(free(day, at(10))?.start_at, at(10));
  // a timed EXDATE for another time does not take the day out
  const other = cal(ev(...CLASS, 'RRULE:FREQ=WEEKLY', 'EXDATE:20261224T000000Z'));
  assert.equal(free(other, at(10))?.start_at, at(12));
  // UNTIL 12-24 10:00 Seoul (floating): the 12-24 session is the last, included
  const until = cal(ev(...CLASS, 'RRULE:FREQ=WEEKLY;UNTIL=20261224T100000'));
  assert.equal(free(until, at(10))?.start_at, at(12));
  assert.equal(free(until, kst(12, 31, 10))?.start_at, kst(12, 31, 10));
  const viaIntl = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hourCycle: 'h23', hour: 'numeric', minute: 'numeric' });
  assert.equal(viaIntl.format(new Date(at(10))), '10:00');
});

test('not sure, and no event found: the panel is told it does not know', () => {
  const e = nextEvent(cal(ev('UID:k@example.test', 'DTSTART;TZID=Nowhere/Else:20261224T100000', 'DTEND;TZID=Nowhere/Else:20261224T120000')), at(9));
  assert.equal(e?.unknown, true);
  assert.equal(e?.uncertain, true);
});

test('a one-off with an unknown zone far from the window does not block; near it, it does', () => {
  const old = ev('UID:o@example.test', 'DTSTART;TZID=Korea Standard Time:20190301T100000', 'DTEND;TZID=Korea Standard Time:20190301T110000');
  assert.equal(free(cal(old, ev(...CLASS, 'RRULE:FREQ=WEEKLY')), at(10))?.start_at, at(12));
  const near = ev('UID:p@example.test', 'DTSTART;TZID=Korea Standard Time:20261224T150000', 'DTEND;TZID=Korea Standard Time:20261224T160000');
  assert.equal(nextFree(cal(near), at(10)).ok, false);
  // a repeating one with an unknown zone: never guessed
  const rep = ev('UID:r@example.test', 'DTSTART;TZID=Korea Standard Time:20190301T100000', 'DTEND;TZID=Korea Standard Time:20190301T110000', 'RRULE:FREQ=YEARLY');
  assert.equal(nextFree(cal(rep), at(10)).ok, false);
});

test('a big feed (200 weekly series over years) reads quickly', () => {
  const many = Array.from({ length: 200 }, (_, i) => ev(`UID:s${i}@example.test`, `DTSTART;TZID=Asia/Seoul:2020010${(i % 7) + 1}T${String(8 + (i % 10)).padStart(2, '0')}0000`, `DTEND;TZID=Asia/Seoul:2020010${(i % 7) + 1}T${String(8 + (i % 10)).padStart(2, '0')}3000`, 'RRULE:FREQ=WEEKLY'));
  const ics = cal(...many);
  const t = Date.now();
  nextEvent(ics, at(9));
  nextFree(ics, at(9));
  assert.ok(Date.now() - t < 1500, `${Date.now() - t} ms`);
});

test('review: a yearly BYMONTHDAY is that day of every month; a long occurrence that began long ago', () => {
  const ym = cal(ev('UID:ym@example.test', 'DTSTART:20260124T010000Z', 'DTEND:20260124T030000Z', 'RRULE:FREQ=YEARLY;BYMONTHDAY=24'));
  assert.equal(free(ym, at(10))?.start_at, at(12));
  const long = cal(ev('UID:l@example.test', 'DTSTART;TZID=Asia/Seoul:20251101T090000', 'DURATION:P60D', 'RRULE:FREQ=YEARLY'));
  assert.equal(free(long, at(10)), null, 'busy all of 12-24 (11-01 + 60 days)');
});

test('review: a feed cut short is not read as an empty one', () => {
  const whole = cal(ev(...CLASS));
  const cut = whole.slice(0, whole.indexOf('END:VEVENT'));
  const r = nextFree(cut, at(10));
  assert.ok(!r.ok && /끊겨/.test(r.why), JSON.stringify(r));
  const noEnd = whole.replace(/\r\nEND:VCALENDAR$/, '');
  assert.equal(nextFree(noEnd, at(10)).ok, false);
  assert.equal(nextEvent(cut, at(9))?.uncertain, true);
});
