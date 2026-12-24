// My calendar feed (iCalendar, RFC 5545) → the next event (shown in the panel only) and my next free
// time (start and end only, Q-012). Repeating events are expanded here, without a library, inside a
// window from now: DAILY, WEEKLY (BYDAY, INTERVAL, WKST), MONTHLY (BYMONTHDAY, BYDAY with 2TU/-1FR),
// YEARLY (BYMONTH with BYMONTHDAY or BYDAY), UNTIL, COUNT, EXDATE, RECURRENCE-ID (a moved or cancelled
// session). Anything it cannot read for sure — another rule part (BYSETPOS, BYWEEKNO, BYHOUR…), a time
// zone Intl does not know, a broken date — makes the result "not sure": no free time is sent then,
// and the next event says it may be wrong. Pure: no Obsidian, no Node, so it also runs on phones.

export interface CalendarEvent {
  title: string;
  start: number;
  allDay: boolean;
  /** something in the feed could not be read: an earlier event may be missing */
  uncertain?: true;
  /** no event found, but something could not be read (title empty, start 0) */
  unknown?: true;
}

export type FreeResult =
  | { ok: true; free: { start_at: number; end_at: number } | null }
  | { ok: false; why: string };

/** A free stretch long enough to focus in: at least this long. */
export const FREE_MIN_MS = 30 * 60000;
/** …and shown at most this long (a whole empty day is not one free time). */
export const FREE_MAX_MS = 3 * 3600000;
/** Looked for within this long from now. */
export const FREE_WITHIN_MS = 24 * 3600000;

const DAY = 86400000;
const WHY_RULE = '반복 규칙 하나를 읽지 못해 빈 시간을 보내지 않았어요.';
const WHY_ZONE = '일정 하나의 시간대를 읽지 못해 빈 시간을 보내지 않았어요.';
const WHY_DATE = '일정 하나의 날짜를 읽지 못해 빈 시간을 보내지 않았어요.';
const WHY_FEED = '캘린더 형식이 아니라서 빈 시간을 보내지 않았어요.';
const WHY_CUT = '캘린더가 중간에 끊겨 와서 빈 시간을 보내지 않았어요.';

class Unsure extends Error {
  readonly why: string;
  constructor(why: string) {
    super(why);
    this.why = why;
  }
}

// ---------------------------------------------------------------- lines and times

/** Unfold RFC 5545 lines (a line starting with a space or tab continues the one before). */
function unfold(ics: string): string[] {
  return ics.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function unescape(v: string): string {
  return v.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1');
}

const formats = new Map<string, Intl.DateTimeFormat>();
function formatIn(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formats.set(tz, f);
  }
  return f;
}

export function knownZone(tz: string): boolean {
  try {
    formatIn(tz);
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock parts in a time zone → epoch ms (two passes for the zone's offset). */
function zoned(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const f = formatIn(tz);
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const offset = (at: number) => {
    const p = f.formatToParts(new Date(at));
    const n = (t: string) => Number(p.find((x) => x.type === t)?.value);
    return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - at;
  };
  const first = guess - offset(guess);
  return guess - offset(first);
}

/** A DTSTART-like value: its local day (days since 1970-01-01), clock and zone ('UTC' for …Z). */
interface When {
  allDay: boolean;
  dn: number;
  h: number;
  mi: number;
  s: number;
  tz: string;
}

function parseWhen(params: string, value: string, fallbackTz: string): When {
  const v = value.trim();
  const tzid = /(?:^|;)TZID=("?)([^;:"]+)\1/i.exec(params)?.[2];
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  const t = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  const m = date ?? t;
  if (!m) throw new Unsure(WHY_DATE);
  const [y, mo, d] = [+m[1]!, +m[2]!, +m[3]!];
  const dn = Date.UTC(y, mo - 1, d) / DAY;
  const back = new Date(dn * DAY);
  if (mo < 1 || mo > 12 || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) throw new Unsure(WHY_DATE);
  const tz = t?.[7] === 'Z' ? 'UTC' : (tzid ?? fallbackTz);
  if (tz !== 'UTC' && !knownZone(tz)) throw new Unsure(WHY_ZONE);
  if (date) return { allDay: true, dn, h: 0, mi: 0, s: 0, tz };
  const [h, mi, s] = [+t![4]!, +t![5]!, +t![6]!];
  if (h > 23 || mi > 59 || s > 60) throw new Unsure(WHY_DATE);
  return { allDay: false, dn, h, mi, s: Math.min(s, 59), tz };
}

/** Epoch ms of a local day at a clock in a zone (all-day: that day's midnight in the zone). */
function at(dn: number, w: { h: number; mi: number; s: number; tz: string }): number {
  const d = new Date(dn * DAY);
  if (w.tz === 'UTC') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), w.h, w.mi, w.s);
  // Seoul: UTC+9 with no summer time since 1988 (the common case, without Intl)
  if (w.tz === 'Asia/Seoul' && d.getUTCFullYear() >= 1989) return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), w.h, w.mi, w.s) - 9 * 3600000;
  return zoned(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), w.h, w.mi, w.s, w.tz);
}

function parseDuration(v: string): number | null {
  const s = v.trim().toUpperCase();
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s);
  if (!m || s.endsWith('P') || s.endsWith('T')) return null;
  const [w, d, h, mi, se] = m.slice(2).map((x) => Number(x ?? 0)) as [number, number, number, number, number];
  const ms = ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + se) * 1000;
  return m[1] === '-' ? null : ms;
}

// ---------------------------------------------------------------- repeat rules

const WD: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  until: When | null;
  count: number | null;
  byday: { n: number; wd: number }[] | null;
  bymonthday: number[] | null;
  bymonth: number[] | null;
  wkst: number;
}

function ints(v: string, lo: number, hi: number, nonZero = false): number[] {
  const out = v.split(',').map((x) => {
    if (!/^[+-]?\d{1,3}$/.test(x)) throw new Unsure(WHY_RULE);
    const n = Number(x);
    if (Math.abs(n) < lo || Math.abs(n) > hi || (nonZero && n === 0)) throw new Unsure(WHY_RULE);
    return n;
  });
  return out;
}

function parseRule(v: string, fallbackTz: string): Rule {
  const parts = new Map<string, string>();
  for (const p of v.trim().split(';')) {
    const m = /^([A-Z]+)=(.+)$/i.exec(p);
    if (!m || parts.has(m[1]!.toUpperCase())) throw new Unsure(WHY_RULE);
    parts.set(m[1]!.toUpperCase(), m[2]!.toUpperCase());
  }
  const known = new Set(['FREQ', 'INTERVAL', 'UNTIL', 'COUNT', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'WKST']);
  for (const k of parts.keys()) if (!known.has(k)) throw new Unsure(WHY_RULE);
  const freq = parts.get('FREQ');
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') throw new Unsure(WHY_RULE);
  const interval = parts.has('INTERVAL') ? ints(parts.get('INTERVAL')!, 1, 999)[0]! : 1;
  if (parts.has('UNTIL') && parts.has('COUNT')) throw new Unsure(WHY_RULE);
  const count = parts.has('COUNT') ? ints(parts.get('COUNT')!, 1, 999)[0]! : null;
  const until = parts.has('UNTIL') ? parseWhen('', parts.get('UNTIL')!, fallbackTz) : null;
  const byday = parts.has('BYDAY')
    ? parts.get('BYDAY')!.split(',').map((x) => {
        const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x);
        if (!m) throw new Unsure(WHY_RULE);
        const n = m[1] ? Number(m[1]) : 0;
        if (n === 0 && m[1]) throw new Unsure(WHY_RULE);
        if (Math.abs(n) > 5) throw new Unsure(WHY_RULE);
        return { n, wd: WD[m[2]!]! };
      })
    : null;
  const bymonthday = parts.has('BYMONTHDAY') ? ints(parts.get('BYMONTHDAY')!, 1, 31, true) : null;
  const bymonth = parts.has('BYMONTH') ? ints(parts.get('BYMONTH')!, 1, 12, true) : null;
  const wkst = parts.has('WKST') ? WD[parts.get('WKST')!] : 1;
  if (wkst === undefined) throw new Unsure(WHY_RULE);
  // what this reader does not do for sure
  if (byday?.some((b) => b.n !== 0) && freq !== 'MONTHLY' && !(freq === 'YEARLY' && bymonth)) throw new Unsure(WHY_RULE);
  if (freq === 'YEARLY' && byday && !bymonth) throw new Unsure(WHY_RULE);
  if (freq === 'WEEKLY' && bymonthday) throw new Unsure(WHY_RULE);
  return { freq, interval, until, count, byday, bymonthday, bymonth, wkst };
}

const ymd = (dn: number) => {
  const d = new Date(dn * DAY);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay() };
};
const dnOf = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / DAY;
const monthLen = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The days of one month a rule picks (MONTHLY, or YEARLY within one of its months). */
function monthDays(y: number, m: number, r: Rule, startDay: number): number[] {
  const len = monthLen(y, m);
  let days: number[] | null = null;
  if (r.bymonthday) days = r.bymonthday.map((x) => (x > 0 ? x : len + x + 1)).filter((x) => x >= 1 && x <= len);
  if (r.byday) {
    const picked: number[] = [];
    for (const b of r.byday) {
      const all: number[] = [];
      for (let d = 1; d <= len; d++) if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === b.wd) all.push(d);
      if (b.n === 0) picked.push(...all);
      else {
        const x = b.n > 0 ? all[b.n - 1] : all[all.length + b.n];
        if (x !== undefined) picked.push(x);
      }
    }
    days = days ? days.filter((d) => picked.includes(d)) : picked;
  }
  if (!days) days = startDay <= len ? [startDay] : [];
  return [...new Set(days)].sort((a, b) => a - b);
}

/**
 * The local days a repeating event happens on, from its first (DTSTART always counts first) up to
 * `lastDn`, minding UNTIL (`untilAt`, compared on the start) and COUNT. Throws Unsure past a bound.
 */
function repeatDays(start: When, r: Rule, lastDn: number, startAt: (dn: number) => number): number[] {
  const out: number[] = [];
  let made = 0;
  let steps = 0;
  const untilAt = r.until ? (r.until.allDay ? at(r.until.dn + 1, { h: 0, mi: 0, s: 0, tz: start.tz }) - 1 : at(r.until.dn, r.until)) : null;
  const s = ymd(start.dn);
  const okMonth = (dn: number) => !r.bymonth || r.bymonth.includes(ymd(dn).m);
  // false: stop
  const take = (dn: number): boolean => {
    if (dn > lastDn) return false;
    if (r.count !== null && made >= r.count) return false;
    if (untilAt !== null && startAt(dn) > untilAt) return false;
    made++;
    out.push(dn);
    return true;
  };
  if (!take(start.dn)) return out;
  const guard = () => {
    if (++steps > 200000) throw new Unsure(WHY_RULE);
  };
  if (r.freq === 'DAILY') {
    for (let dn = start.dn + r.interval; ; dn += r.interval) {
      guard();
      if (dn > lastDn) break;
      const p = ymd(dn);
      if (r.byday && !r.byday.some((b) => b.wd === p.wd)) continue;
      if (r.bymonthday && !r.bymonthday.some((x) => (x > 0 ? x : monthLen(p.y, p.m) + x + 1) === p.d)) continue;
      if (!okMonth(dn)) continue;
      if (!take(dn)) break;
    }
  } else if (r.freq === 'WEEKLY') {
    const wds = r.byday ? [...new Set(r.byday.map((b) => b.wd))] : [s.wd];
    const order = wds.map((wd) => (wd - r.wkst + 7) % 7).sort((a, b) => a - b);
    const week0 = start.dn - ((s.wd - r.wkst + 7) % 7);
    outer: for (let w = week0; ; w += 7 * r.interval) {
      guard();
      if (w > lastDn) break;
      for (const off of order) {
        const dn = w + off;
        if (dn <= start.dn || !okMonth(dn)) continue;
        if (!take(dn)) break outer;
      }
    }
  } else if (r.freq === 'MONTHLY') {
    outer: for (let k = 0; ; k += r.interval) {
      guard();
      const y = s.y + Math.floor((s.m - 1 + k) / 12);
      const m = ((s.m - 1 + k) % 12) + 1;
      if (dnOf(y, m, 1) > lastDn) break;
      if (r.bymonth && !r.bymonth.includes(m)) continue;
      for (const d of monthDays(y, m, r, s.d)) {
        const dn = dnOf(y, m, d);
        if (dn <= start.dn) continue;
        if (!take(dn)) break outer;
      }
    }
  } else {
    outer: for (let y = s.y; ; y += r.interval) {
      guard();
      if (dnOf(y, 1, 1) > lastDn) break;
      // BYMONTHDAY without BYMONTH in a yearly rule: that day of every month (RFC 5545 3.3.10)
      const months = r.bymonth ? [...r.bymonth].sort((a, b) => a - b) : r.bymonthday ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [s.m];
      for (const m of months) {
        const days = r.bymonthday || r.byday ? monthDays(y, m, r, s.d) : s.d <= monthLen(y, m) ? [s.d] : [];
        for (const d of days) {
          const dn = dnOf(y, m, d);
          if (dn <= start.dn) continue;
          if (!take(dn)) break outer;
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- the feed → its events in a window

interface Occurrence {
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  /** TRANSP:TRANSPARENT: shown as free in the calendar */
  free: boolean;
}

interface Raw {
  uid: string;
  title: string;
  start: When | null;
  startParams: string;
  startValue: string;
  end: { params: string; value: string } | null;
  dur: string | null;
  rrule: string | null;
  exdates: { params: string; value: string }[];
  recurrenceId: { params: string; value: string } | null;
  cancelled: boolean;
  free: boolean;
}

/**
 * Every occurrence that may overlap [from, to], and whether everything in the feed could be read.
 * `null` when the text is not a calendar at all.
 */
export function readCalendar(ics: string, from: number, to: number, timeZone = 'Asia/Seoul'): { events: Occurrence[]; unsure: string | null } | null {
  const lines = unfold(ics);
  if (!lines.some((l) => /^BEGIN:VCALENDAR$/i.test(l.trim()))) return null;
  const raws: Raw[] = [];
  let cur: Raw | null = null;
  let depth = 0; // VALARM and the like inside an event
  let unsure: string | null = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT$/i.test(line)) {
      cur = { uid: '', title: '', start: null, startParams: '', startValue: '', end: null, dur: null, rrule: null, exdates: [], recurrenceId: null, cancelled: false, free: false };
      depth = 0;
      continue;
    }
    if (!cur) continue;
    if (/^END:VEVENT$/i.test(line)) {
      raws.push(cur);
      cur = null;
      continue;
    }
    if (/^BEGIN:/i.test(line)) depth++;
    else if (/^END:/i.test(line)) depth--;
    if (depth > 0) continue;
    const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/i.exec(line);
    if (!m) continue;
    const name = m[1]!.toUpperCase();
    const params = m[2] ?? '';
    const value = m[3]!;
    if (name === 'UID') cur.uid = value.trim();
    else if (name === 'SUMMARY') cur.title = Array.from(unescape(value).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()).slice(0, 80).join('');
    else if (name === 'DTSTART') {
      cur.startParams = params;
      cur.startValue = value;
    } else if (name === 'DTEND') cur.end = { params, value };
    else if (name === 'DURATION') cur.dur = value;
    else if (name === 'RRULE') {
      if (cur.rrule !== null) unsure ??= WHY_RULE; // two rules in one event
      cur.rrule = value;
    } else if (name === 'RDATE' || name === 'EXRULE') unsure ??= WHY_RULE;
    else if (name === 'EXDATE') cur.exdates.push({ params, value });
    else if (name === 'RECURRENCE-ID') cur.recurrenceId = { params, value };
    else if (name === 'STATUS' && /^CANCELLED$/i.test(value.trim())) cur.cancelled = true;
    else if (name === 'TRANSP' && /^TRANSPARENT$/i.test(value.trim())) cur.free = true;
  }
  // cut short (a dropped connection, a size limit): what is missing could be busy
  if (cur || !lines.some((l) => /^END:VCALENDAR$/i.test(l.trim()))) unsure ??= WHY_CUT;

  const events: Occurrence[] = [];
  // moved or cancelled sessions of a series: by uid, the original start they replace
  const replaced = new Map<string, Set<number>>();
  const masters: Raw[] = [];
  const firstDn = Math.floor(from / DAY) - 2;
  const lastDn = Math.ceil(to / DAY) + 2;
  // a one-off event whose zone is not known but whose day is far outside the window cannot be in it
  const outside = (r: Raw): boolean => {
    if (r.rrule || r.recurrenceId) return false;
    const m = /^(\d{4})(\d{2})(\d{2})(?:T\d{6}Z?)?$/.exec(r.startValue.trim());
    const e = r.end ? /^(\d{4})(\d{2})(\d{2})(?:T\d{6}Z?)?$/.exec(r.end.value.trim()) : m;
    if (!m || !e || r.dur !== null) return false;
    const s0 = dnOf(+m[1]!, +m[2]!, +m[3]!);
    const e0 = dnOf(+e[1]!, +e[2]!, +e[3]!);
    return e0 < firstDn - 1 || s0 > lastDn + 1;
  };
  for (const r of raws) {
    try {
      if (!r.startValue) throw new Unsure(WHY_DATE);
      try {
        r.start = parseWhen(r.startParams, r.startValue, timeZone);
      } catch (e) {
        if (e instanceof Unsure && e.why === WHY_ZONE && outside(r)) continue;
        throw e;
      }
      if (r.recurrenceId) {
        if (/(?:^|;)RANGE=/i.test(r.recurrenceId.params)) throw new Unsure(WHY_RULE);
        const o = parseWhen(r.recurrenceId.params, r.recurrenceId.value, timeZone);
        const set = replaced.get(r.uid) ?? new Set<number>();
        set.add(o.allDay ? o.dn * DAY : at(o.dn, o));
        replaced.set(r.uid, set);
        if (!r.cancelled) events.push(...occurrences(r, [r.start.dn], timeZone));
      } else masters.push(r);
    } catch (e) {
      if (!(e instanceof Unsure)) throw e;
      unsure ??= e.why;
    }
  }
  for (const r of masters) {
    try {
      const start = r.start!;
      if (r.cancelled) continue;
      if (!r.rrule) {
        events.push(...occurrences(r, [start.dn], timeZone));
        continue;
      }
      const rule = parseRule(r.rrule, start.tz); // a floating UNTIL is in the series' zone
      // occurrences that began before the window still count while they last (a 60-day one, say)
      const len = lengthOf(r, timeZone);
      const days = repeatDays(start, rule, lastDn, (dn) => (start.allDay ? dn * DAY : at(dn, start))).filter((dn) => (dn + 2 - firstDn) * DAY + len >= 0);
      const ex = new Set<number>(); // times taken out
      const exDays = new Set<number>(); // days taken out (EXDATE;VALUE=DATE)
      for (const x of r.exdates)
        for (const v of x.value.split(',')) {
          const w = parseWhen(x.params, v, start.tz);
          if (w.allDay) exDays.add(w.dn);
          else ex.add(at(w.dn, w));
        }
      const moved = replaced.get(r.uid) ?? new Set<number>();
      const keep = days.filter((dn) => {
        const key = start.allDay ? dn * DAY : at(dn, start);
        return !exDays.has(dn) && !ex.has(key) && !moved.has(key);
      });
      events.push(...occurrences(r, keep, timeZone));
    } catch (e) {
      if (!(e instanceof Unsure)) throw e;
      unsure ??= e.why;
    }
  }
  return { events: events.filter((e) => e.end > from - DAY && e.start < to + DAY), unsure };
}

/** One event's occurrences on the given local days, with its length from DTEND or DURATION. */
function occurrences(r: Raw, days: number[], timeZone: string): Occurrence[] {
  const start = r.start!;
  const len = lengthOf(r, timeZone);
  return days.map((dn) => {
    const s = start.allDay ? at(dn, { h: 0, mi: 0, s: 0, tz: start.tz === 'UTC' ? 'UTC' : timeZone }) : at(dn, start);
    return { title: r.title || '(제목 없음)', start: s, end: s + Math.max(len, start.allDay ? DAY : 0), allDay: start.allDay, free: r.free };
  });
}

/** An event's length from DTEND or DURATION (none: a day, or to be safe half an hour). */
function lengthOf(r: Raw, timeZone: string): number {
  const start = r.start!;
  let len: number;
  if (r.end) {
    const e = parseWhen(r.end.params, r.end.value, timeZone);
    const s0 = start.allDay ? start.dn * DAY : at(start.dn, start);
    const e0 = e.allDay ? e.dn * DAY : at(e.dn, e);
    len = start.allDay ? (e.dn - start.dn) * DAY : e0 - s0;
    if (len < 0) throw new Unsure(WHY_DATE);
  } else if (r.dur !== null) {
    const d = parseDuration(r.dur);
    if (d === null) throw new Unsure(WHY_DATE);
    len = d;
  } else len = start.allDay ? DAY : 30 * 60000;
  return len;
}

// ---------------------------------------------------------------- what the plugin asks

/**
 * The next event that has not started (all-day ones: not before their day ends) within a year.
 * `uncertain` when something in the feed could not be read (an earlier one may be missing).
 */
export function nextEvent(ics: string, now: number, timeZone = 'Asia/Seoul'): CalendarEvent | null {
  const cal = readCalendar(ics, now, now + 366 * DAY, timeZone);
  if (!cal) return null;
  let best: CalendarEvent | null = null;
  for (const e of cal.events) {
    const upcoming = e.allDay ? e.end > now : e.start >= now;
    if (upcoming && (!best || e.start < best.start)) best = { title: e.title, start: e.start, allDay: e.allDay };
  }
  if (!cal.unsure) return best;
  return best ? { ...best, uncertain: true } : { title: '', start: 0, allDay: false, uncertain: true, unknown: true };
}

/**
 * My next free time from a feed: only its start and end (Q-012) — no title, place or address leaves
 * this function. Busy are timed occurrences, not cancelled and not marked free (TRANSP:TRANSPARENT);
 * all-day ones do not block. The first stretch of FREE_MIN_MS or more from now (rounded up to five
 * minutes) within FREE_WITHIN_MS, cut at FREE_MAX_MS. Not sure of the feed: nothing (fail closed).
 */
export function nextFree(ics: string, now: number, timeZone = 'Asia/Seoul'): FreeResult {
  const until = now + FREE_WITHIN_MS;
  const cal = readCalendar(ics, now - 7 * DAY, until, timeZone);
  if (!cal) return { ok: false, why: WHY_FEED };
  if (cal.unsure) return { ok: false, why: cal.unsure };
  const busy = cal.events.filter((e) => !e.allDay && !e.free && e.end > e.start).sort((a, b) => a.start - b.start);
  const step = 5 * 60000;
  let from = Math.ceil(now / step) * step;
  for (const b of busy) {
    if (b.end <= from) continue;
    if (b.start >= until) break;
    if (b.start - from >= FREE_MIN_MS) return { ok: true, free: { start_at: from, end_at: Math.min(b.start, from + FREE_MAX_MS) } };
    from = Math.max(from, Math.ceil(b.end / step) * step);
  }
  return { ok: true, free: until - from >= FREE_MIN_MS ? { start_at: from, end_at: Math.min(until, from + FREE_MAX_MS) } : null };
}
