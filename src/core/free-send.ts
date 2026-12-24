// My free time to the place (Q-012): the order of sends and clears. Pure: no Obsidian.
// - Every PUT and DELETE goes out one after another, in the order asked for, so a clear asked for
//   while a send is on its way lands after it.
// - Each update and each 보내기 belongs to the connection it started on (address and key): it goes
//   there or nowhere. Connected again (another key) or elsewhere meanwhile, it sends nothing.
// - Turning sending off (or pressing 보내기 again) counts a generation up at once: an update that
//   started before then, still reading the calendar or waiting its turn, sends nothing.
// - Not sure of the calendar, it could not be read, or no free time now: the place's value is
//   cleared once per connection (a value from before a restart too), and sent again when there is one.

import type { FreeResult } from './calendar.ts';

export interface FreeTime {
  start_at: number;
  end_at: number;
}
type Reply<T> = { ok: true; value: T } | { ok: false; error: string };
export interface FreeApi {
  freeTimePut(start_at: number, end_at: number): Promise<Reply<FreeTime>>;
  freeTimeClear(): Promise<Reply<unknown>>;
}
/** A connection: `id` tells one from another (address and key; kept in memory only). */
export interface FreeConn {
  id: string;
  api: FreeApi;
}

export class FreeSender {
  /** Why the last update sent nothing, for settings ("" when it did or had nothing to say). */
  problem = '';
  /** The connection `last` and `cleared` are about; another one starts with neither. */
  private forId: string | null = null;
  private last: FreeTime | null = null;
  /** The place is known to hold no free time of mine on that connection (cleared since the last send). */
  private cleared = false;
  private gen = 0;
  private line: Promise<unknown> = Promise.resolve();
  private readonly conn: () => FreeConn | null;
  private readonly on: () => boolean;

  /** `conn`: the connection now (null when not connected or ending); `on`: whether sending is on. */
  constructor(conn: () => FreeConn | null, on: () => boolean) {
    this.conn = conn;
    this.on = on;
  }

  /** What went last on the connection now (shown in settings), this session. */
  get sent(): FreeTime | null {
    return this.forId !== null && this.conn()?.id === this.forId ? this.last : null;
  }

  /** The connection now, for a preview to pin its send to. */
  pin(): FreeConn | null {
    return this.conn();
  }

  /**
   * A preview: the connection is pinned before the calendar is read, and still has to be the one
   * when it answers ('moved' otherwise; null: not connected). Its 보내기 goes through sendNow on it.
   */
  async preview<T>(read: () => Promise<T>): Promise<{ conn: FreeConn; res: T } | 'moved' | null> {
    const c = this.conn();
    if (!c) return null;
    const res = await read();
    return this.same(c) ? { conn: c, res } : 'moved';
  }

  private inLine<T>(job: () => Promise<T>): Promise<T> {
    const run = this.line.then(job, job);
    this.line = run.catch(() => undefined);
    return run;
  }

  private note(id: string, f: { last?: FreeTime | null; cleared?: boolean }): void {
    if (this.forId !== id) {
      this.forId = id;
      this.last = null;
      this.cleared = false;
    }
    if (f.last !== undefined) this.last = f.last;
    if (f.cleared !== undefined) this.cleared = f.cleared;
  }

  private same(c: FreeConn): boolean {
    return this.conn()?.id === c.id;
  }

  /** 보내기 in a preview opened on `c`: this one send (null when something newer came first or the connection changed). */
  async sendNow(c: FreeConn, f: FreeTime): Promise<Reply<FreeTime> | null> {
    const gen = ++this.gen;
    const ok = () => gen === this.gen && this.same(c);
    const r = await this.inLine(() => (ok() ? c.api.freeTimePut(f.start_at, f.end_at) : Promise.resolve(null)));
    if (r === null || !ok()) return null;
    if (r.ok) {
      this.note(c.id, { last: r.value, cleared: false });
      this.problem = '';
    }
    return r;
  }

  /**
   * Turned off, or the connection `c` is about to end: nothing started before this sends any more,
   * and the place forgets it (after a send on its way). null: not connected.
   */
  async off(c: FreeConn | null = this.conn()): Promise<boolean | null> {
    this.gen++;
    this.problem = '';
    if (!c) return null;
    this.note(c.id, { last: null });
    const r = await this.inLine(() => c.api.freeTimeClear());
    if (r.ok) this.note(c.id, { cleared: true });
    return r.ok;
  }

  /** The 15-minute update: `read` works out the next free time (undefined: the feed did not answer). */
  async tick(read: () => Promise<FreeResult | undefined>): Promise<void> {
    const c = this.conn();
    if (!c || !this.on()) return;
    const gen = this.gen;
    const still = () => gen === this.gen && this.on() && this.same(c);
    const res = await read();
    if (!still()) return;
    this.note(c.id, {});
    if (res === undefined || !res.ok || res.free === null) {
      this.problem = res === undefined ? '캘린더를 읽지 못했어요.' : res.ok ? '' : res.why;
      if (this.cleared) return;
      const r = await this.inLine(() => (still() ? c.api.freeTimeClear() : Promise.resolve(null)));
      if (r?.ok && still()) this.note(c.id, { last: null, cleared: true });
      return;
    }
    this.problem = '';
    const f = res.free;
    const last = this.last;
    if (last && last.start_at === f.start_at && last.end_at === f.end_at && last.end_at > Date.now()) return;
    const r = await this.inLine(() => (still() ? c.api.freeTimePut(f.start_at, f.end_at) : Promise.resolve(null)));
    if (r?.ok && still()) this.note(c.id, { last: r.value, cleared: false });
  }
}
