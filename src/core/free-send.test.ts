import test from 'node:test';
import assert from 'node:assert/strict';

import type { FreeResult } from './calendar.ts';
import { FreeSender, type FreeApi, type FreeConn, type FreeTime } from './free-send.ts';

/** A fake place: records calls; each PUT or DELETE can be held until released. */
function fakePlace(name = '') {
  const calls: string[] = [];
  let value: FreeTime | null = null;
  const held: (() => void)[] = [];
  let hold = false;
  const later = <T>(f: () => T): Promise<T> => (hold ? new Promise((ok) => held.push(() => ok(f()))) : Promise.resolve(f()));
  const api: FreeApi = {
    freeTimePut: (start_at, end_at) => {
      calls.push(name + 'PUT');
      return later(() => {
        value = { start_at, end_at };
        return { ok: true as const, value: { start_at, end_at } };
      });
    },
    freeTimeClear: () => {
      calls.push(name + 'DELETE');
      return later(() => {
        value = null;
        return { ok: true as const, value: null };
      });
    },
  };
  const conn: FreeConn = { id: `conn-${name}`, api };
  return {
    api,
    conn,
    calls,
    value: () => value,
    hold: (h: boolean) => (hold = h),
    release: () => held.splice(0).forEach((f) => f()),
  };
}

const FREE: FreeResult = { ok: true, free: { start_at: Date.now() + 3600000, end_at: Date.now() + 7200000 } };
const tick = () => new Promise((ok) => setTimeout(ok, 0));

test('turned off while the calendar is still being read: the late answer sends nothing (review repro)', async () => {
  const place = fakePlace();
  let on = true;
  const s = new FreeSender(() => place.conn, () => on);
  let answer!: (r: FreeResult) => void;
  const running = s.tick(() => new Promise((ok) => (answer = ok)));
  await tick();
  on = false;
  assert.equal(await s.off(), true);
  answer(FREE);
  await running;
  assert.deepEqual(place.calls, ['DELETE']);
  assert.equal(place.value(), null);
  assert.equal(s.sent, null);
});

test('turned off while a send is on its way: the clear lands after it', async () => {
  const place = fakePlace();
  let on = true;
  const s = new FreeSender(() => place.conn, () => on);
  place.hold(true);
  const running = s.tick(async () => FREE);
  await tick();
  assert.deepEqual(place.calls, ['PUT']);
  on = false;
  const off = s.off();
  await tick();
  assert.deepEqual(place.calls, ['PUT'], 'the clear waits for the send');
  place.release();
  await tick();
  place.release();
  await running;
  assert.equal(await off, true);
  assert.deepEqual(place.calls, ['PUT', 'DELETE']);
  assert.equal(place.value(), null);
  assert.equal(s.sent, null);
});

test('not sure or unreadable: cleared once, sent again when readable', async () => {
  const place = fakePlace();
  const s = new FreeSender(() => place.conn, () => true);
  await s.tick(async () => FREE);
  assert.deepEqual(place.calls, ['PUT']);
  await s.tick(async () => ({ ok: false, why: '반복 규칙 하나를 읽지 못해 빈 시간을 보내지 않았어요.' }));
  await s.tick(async () => undefined);
  await s.tick(async () => ({ ok: true, free: null }));
  assert.deepEqual(place.calls, ['PUT', 'DELETE'], 'one clear for repeated failures');
  assert.equal(s.problem, '');
  await s.tick(async () => undefined);
  assert.equal(s.problem, '캘린더를 읽지 못했어요.');
  await s.tick(async () => FREE);
  assert.deepEqual(place.calls, ['PUT', 'DELETE', 'PUT']);
  await s.tick(async () => FREE);
  assert.equal(place.calls.length, 3, 'the same free time is not sent again');
});

test('after a restart (nothing sent this session): an unreadable calendar still clears the place once', async () => {
  const place = fakePlace();
  const s = new FreeSender(() => place.conn, () => true);
  await s.tick(async () => undefined);
  await s.tick(async () => undefined);
  assert.deepEqual(place.calls, ['DELETE']);
});

test('보내기 while an older update waits its turn: the older one sends nothing', async () => {
  const place = fakePlace();
  const s = new FreeSender(() => place.conn, () => true);
  let answer!: (r: FreeResult) => void;
  const running = s.tick(() => new Promise((ok) => (answer = ok)));
  await tick();
  const f = { start_at: Date.now() + 600000, end_at: Date.now() + 4200000 };
  const r = await s.sendNow(place.conn, f);
  assert.ok(r && r.ok);
  answer(FREE);
  await running;
  assert.deepEqual(place.calls, ['PUT']);
  assert.deepEqual(place.value(), f);
});

test('off or not connected: the update does nothing', async () => {
  const place = fakePlace();
  await new FreeSender(() => place.conn, () => false).tick(async () => FREE);
  await new FreeSender(() => null, () => true).tick(async () => FREE);
  assert.deepEqual(place.calls, []);
  assert.equal(await new FreeSender(() => null, () => false).off(), null);
});

test('connected again (another key) while the calendar is read: nothing goes to either (review repro)', async () => {
  const A = fakePlace('A:');
  const B = fakePlace('B:');
  let now: FreeConn | null = A.conn;
  const s = new FreeSender(() => now, () => true);
  let answer!: (r: FreeResult) => void;
  const running = s.tick(() => new Promise((ok) => (answer = ok)));
  await tick();
  now = B.conn;
  answer(FREE);
  await running;
  assert.deepEqual([...A.calls, ...B.calls], []);
});

test("one connection's state is not another's: B's clear is not skipped because A was cleared (review repro)", async () => {
  const A = fakePlace('A:');
  const B = fakePlace('B:');
  let now: FreeConn | null = A.conn;
  const s = new FreeSender(() => now, () => true);
  await s.tick(async () => FREE);
  await s.tick(async () => undefined);
  assert.deepEqual(A.calls, ['A:PUT', 'A:DELETE']);
  now = B.conn;
  assert.equal(s.sent, null, "A's last send is not shown for B");
  await s.tick(async () => undefined);
  assert.deepEqual(B.calls, ['B:DELETE']);
  await s.tick(async () => FREE);
  assert.deepEqual(B.calls, ['B:DELETE', 'B:PUT'], "B gets its own send (A's last one does not count)");
});

test('보내기 from a preview opened on A, after connecting to B: nothing goes out (review repro)', async () => {
  const A = fakePlace('A:');
  const B = fakePlace('B:');
  let now: FreeConn | null = A.conn;
  const s = new FreeSender(() => now, () => true);
  const pinned = s.pin()!;
  A.hold(true);
  const running = s.tick(async () => FREE); // an update on its way holds the line…
  await tick();
  const sending = s.sendNow(pinned, { start_at: Date.now() + 60000, end_at: Date.now() + 3600000 });
  now = B.conn; // …and the connection changes before 보내기's turn
  A.release();
  await running;
  assert.equal(await sending, null);
  assert.deepEqual(A.calls, ['A:PUT']);
  assert.deepEqual(B.calls, []);
});

test('the connection ending: its value is cleared on it, after a send on its way', async () => {
  const A = fakePlace('A:');
  let now: FreeConn | null = A.conn;
  const s = new FreeSender(() => now, () => true);
  A.hold(true);
  const running = s.tick(async () => FREE);
  await tick();
  const c = s.pin();
  now = null; // disconnecting
  const off = s.off(c);
  A.release();
  await tick();
  A.release();
  await running;
  assert.equal(await off, true);
  assert.deepEqual(A.calls, ['A:PUT', 'A:DELETE']);
  assert.equal(A.value(), null);
});

test('a preview pins its connection before the calendar is read: connected to B meanwhile, nothing is shown or sent (review repro)', async () => {
  const A = fakePlace('A:');
  const B = fakePlace('B:');
  let now: FreeConn | null = A.conn;
  const s = new FreeSender(() => now, () => true);
  let answer!: (r: FreeResult) => void;
  const opening = s.preview(() => new Promise<FreeResult>((ok) => (answer = ok)));
  await tick();
  now = B.conn;
  answer(FREE);
  assert.equal(await opening, 'moved');
  // the same connection all along: opened on it, and its 보내기 goes there
  now = A.conn;
  const p = await s.preview(async () => FREE);
  assert.ok(p && p !== 'moved' && p.conn.id === A.conn.id && p.res.ok && p.res.free);
  assert.ok((await s.sendNow(p.conn, p.res.free))?.ok);
  assert.deepEqual([...A.calls, ...B.calls], ['A:PUT']);
  assert.equal(await new FreeSender(() => null, () => true).preview(async () => FREE), null);
});

test('a clear that fails is reported (a disconnect then keeps the key to try again)', async () => {
  const A = fakePlace('A:');
  A.api.freeTimeClear = async () => ({ ok: false as const, error: 'rate_limited' });
  const s = new FreeSender(() => A.conn, () => true);
  assert.equal(await s.off(A.conn), false);
});
