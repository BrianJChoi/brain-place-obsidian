import test from 'node:test';
import assert from 'node:assert/strict';

import type { DayTodo } from './api.ts';
import { dayTodosMark, placeDayTodos, placeDays, renderDayTodos } from './day-todos.ts';
import { dayNewNote, dayNotePath, DEFAULT_FORMAT, markerOf } from './format.ts';
import { MemoryVault } from './fakes.ts';
import { safeValue } from './safe.ts';
import { writeWith } from './writer.ts';

const LIST = [
  { text: '발표 자료', done: true, priority: true },
  { text: '메일 답장', done: false, priority: true },
  { text: '`코드` ~~~dataviewjs <img src=x>', done: false, priority: false },
];
const DATE = '2026-12-24';

test("a day's to-dos: one block, done marks, the place's text made safe", () => {
  const b = renderDayTodos(DATE, LIST);
  const lines = b.split('\n');
  assert.equal(lines[0], markerOf('todos-2026-12-24'));
  assert.equal(lines[1], '- 그날 할 일 (1/3 끝냄):');
  assert.equal(lines[2], '  - ✅ 발표 자료');
  assert.equal(lines[3], '  - ⬜ 꼭 메일 답장');
  // the same sanitizer as the records (safeValue): escaped code marks, a broken tag
  assert.equal(lines[4], `  - ⬜ ${safeValue(LIST[2]!.text)}`);
  assert.equal(lines[4], '  - ⬜ \\`코드\\` \\~\\~\\~dataviewjs <​img src=x>');
  assert.equal(renderDayTodos(DATE, []), '');
});

test('place days: Seoul today first, then the days before', () => {
  assert.deepEqual(placeDays(Date.UTC(2026, 11, 23, 15, 30), 2), ['2026-12-24', '2026-12-23', '2026-12-22']);
  assert.deepEqual(placeDays(Date.UTC(2026, 0, 1, 1), 1), ['2026-01-01', '2025-12-31']);
});

const count = (note: string, s: string) => note.split(s).length - 1;

async function setup() {
  const v = new MemoryVault();
  const where = dayNotePath(DEFAULT_FORMAT, DATE);
  if ('error' in where) throw new Error(where.error);
  const put = (list: readonly DayTodo[]) => writeWith(v, where, dayNewNote(DEFAULT_FORMAT, DATE), (t) => placeDayTodos(t, DATE, list), dayTodosMark(DATE));
  const note = () => v.files.get(where.path)!;
  const set = (s: string) => v.files.set(where.path, s);
  return { put, note, set, path: where.path };
}

const three = (done: number): DayTodo[] => ['하나', '둘', '셋'].map((text, i) => ({ text, done: i < done, priority: false }));

test('the block in the dated note: added, replaced while untouched', async () => {
  const { put, note } = await setup();
  assert.equal((await put(LIST.slice(0, 2))).ok, true);
  assert.match(note(), /^---\ndate: 2026-12-24\n/);
  assert.match(note(), /그날 할 일 \(1\/2 끝냄\)/);
  const r2 = await put([{ ...LIST[0]! }, { ...LIST[1]!, done: true }]);
  assert.equal(r2.ok && r2.change, 'replaced');
  assert.match(note(), /\(2\/2 끝냄\)/);
  assert.doesNotMatch(note(), /\(1\/2 끝냄\)/);
  const before = note();
  assert.equal((await put([{ ...LIST[0]! }, { ...LIST[1]!, done: true }])).ok, true);
  assert.equal(note(), before, 'the same list: nothing changes');
});

test("the reported repro: a memo in 0/3, then 1, 2, 3 done — the later block keeps up (3/3), the memo stays", async () => {
  const { put, note, set } = await setup();
  await put(three(0));
  assert.match(note(), /\(0\/3 끝냄\)/);
  // the person adds a memo under the first block (inside it)
  set(note().replace('  - ⬜ 셋', '  - ⬜ 셋\n  - 메모: 오후에 회의 뒤 다시'));
  const r1 = await put(three(1));
  assert.equal(r1.ok && r1.change, 'wrap');
  assert.match(note(), /나중 상태 \(1\/3 끝냄\)/);
  const r2 = await put(three(2));
  assert.equal(r2.ok && r2.change, 'replaced');
  const r3 = await put(three(3));
  assert.equal(r3.ok && r3.change, 'replaced');
  const n = note();
  assert.match(n, /나중 상태 \(3\/3 끝냄\)/);
  assert.doesNotMatch(n, /\(1\/3 끝냄\)|\(2\/3 끝냄\)/);
  // the edited block stays exactly as the person left it
  assert.match(n, /- 그날 할 일 \(0\/3 끝냄\):\n  - ⬜ 하나\n  - ⬜ 둘\n  - ⬜ 셋\n  - 메모: 오후에 회의 뒤 다시\n/);
  assert.equal(count(n, '나중 상태'), 1, 'one later block, not one per change');
  // again and again: nothing more
  await put(three(3));
  await put(three(3));
  assert.equal(note(), n);
});

test('an edited later block stays; one newer block under it, once; text around is kept', async () => {
  const { put, note, set } = await setup();
  await put(three(0));
  set(note().replace('  - ⬜ 셋', '  - ⬜ 셋 (내가 덧붙임)') + '\n## 저녁\n');
  await put(three(1));
  // the person changes the later block too
  set(note().replace('나중 상태 (1/3 끝냄):', '나중 상태 (1/3 끝냄): 점심 전까지'));
  const r = await put(three(2));
  assert.equal(r.ok && r.change, 'wrap');
  let n = note();
  assert.match(n, /나중 상태 \(1\/3 끝냄\): 점심 전까지/);
  assert.match(n, /나중 상태 \(2\/3 끝냄\)/);
  assert.equal(count(n, '나중 상태'), 2);
  assert.ok(n.indexOf('(2/3 끝냄)') < n.indexOf('## 저녁'), 'right under the block, above what follows');
  // the newest follows the list until touched
  await put(three(3));
  n = note();
  assert.match(n, /나중 상태 \(3\/3 끝냄\)/);
  assert.doesNotMatch(n, /\(2\/3 끝냄\)/);
  assert.equal(count(n, '나중 상태'), 2);
  assert.match(n, /\(내가 덧붙임\)/);
  // an edited block, the same list: nothing is added
  set(n.replace('나중 상태 (3/3 끝냄):', '나중 상태 (3/3 끝냄): 다 함'));
  const same = note();
  assert.equal((await put(three(3))).ok, true);
  assert.equal(note(), same);
});

test('turned off and on (the note as it was): the same result, no block twice', async () => {
  const { put, note, set } = await setup();
  await put(three(0));
  set(note().replace('  - ⬜ 셋', '  - ⬜ 셋 (메모)'));
  await put(three(1));
  const atOff = note();
  // off: nothing writes; the place's list moves on meanwhile. On again: the next pass
  const r = await put(three(3));
  assert.equal(r.ok && r.change, 'replaced');
  const n = note();
  assert.match(n, /나중 상태 \(3\/3 끝냄\)/);
  assert.equal(count(n, '나중 상태'), 1);
  assert.equal(count(n, '(메모)'), 1);
  assert.notEqual(n, atOff);
  await put(three(3));
  assert.equal(note(), n);
});

test('the end marker of the newest block removed by the person: counted as changed, a newer one once', async () => {
  const { put, note, set } = await setup();
  await put(three(0));
  set(note().replace(/<!-- \/brain-place:todos-2026-12-24 h:[0-9a-f]{14} -->\n/, ''));
  assert.equal((await put(three(0))).ok, true);
  assert.equal(count(note(), '나중 상태'), 0, 'the same list: nothing');
  await put(three(1));
  assert.equal(count(note(), '나중 상태'), 1);
  await put(three(2));
  assert.equal(count(note(), '나중 상태'), 1);
  assert.match(note(), /나중 상태 \(2\/3 끝냄\)/);
  // the first block deleted altogether: the later one still follows, nothing new at the end
  set(note().replace(/<!-- brain-place:todos-2026-12-24 -->\n- 그날 할 일 \(0\/3[^]*?  - ⬜ 셋\n/, ''));
  assert.doesNotMatch(note(), /\(0\/3 끝냄\)/);
  const r = await put(three(3));
  assert.equal(r.ok && r.change, 'replaced');
  assert.match(note(), /나중 상태 \(3\/3 끝냄\)/);
  assert.equal(count(note(), '그날 할 일'), 1);
});

test("review: an earlier version's later block (wrap marker) is kept, not added again, and followed by one newer block", async () => {
  const { put, note, set } = await setup();
  const legacy = [
    '# 12-24', '',
    '<!-- brain-place:todos-2026-12-24 -->', '- 그날 할 일 (0/1 끝냄):', '  - ⬜ 하나', '  - 내 메모',
    '<!-- /brain-place:todos-2026-12-24 h:00000000000000 -->',
    '<!-- brain-place-wrap:todos-2026-12-24 -->', '- 그날 할 일, 나중 상태 (1/1 끝냄):', '  - ✅ 하나', '',
    '## 저녁', '',
  ].join('\n');
  set(legacy);
  const one = [{ text: '하나', done: true, priority: false }];
  const r = await put(one);
  assert.equal(r.ok && r.change, 'same');
  assert.equal(note(), legacy);
  const r2 = await put([...one, { text: '둘', done: false, priority: false }]);
  assert.equal(r2.ok && r2.change, 'wrap');
  const n = note();
  assert.equal(count(n, '나중 상태 (1/1 끝냄)'), 1);
  assert.match(n, /나중 상태 \(1\/2 끝냄\)/);
  assert.ok(n.indexOf('(1/2 끝냄)') < n.indexOf('## 저녁'));
  await put([...one, { text: '둘', done: true, priority: false }]);
  assert.match(note(), /나중 상태 \(2\/2 끝냄\)/);
  assert.equal(count(note(), '나중 상태'), 2);
});

test("review: only an earlier version's later block left (the first deleted), or only an n2: the newest, nothing added for the same list", async () => {
  const { put, note, set } = await setup();
  const one = [{ text: '하나', done: true, priority: false }];
  const legacy = ['# 12-24', '', '<!-- brain-place-wrap:todos-2026-12-24 -->', '- 그날 할 일, 나중 상태 (1/1 끝냄):', '  - ✅ 하나', '', '## 저녁', ''].join('\n');
  set(legacy);
  const r = await put(one);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.ok && r.change, 'same');
  assert.equal(note(), legacy);
  const r2 = await put([...one, { text: '둘', done: false, priority: false }]);
  assert.equal(r2.ok && r2.change, 'wrap');
  assert.equal(count(note(), '그날 할 일'), 2);
  assert.ok(note().indexOf('(1/2 끝냄)') < note().indexOf('## 저녁'));
  // this version's n2 alone (the first block deleted): it is the newest
  const { put: put2, note: note2, set: set2 } = await setup();
  await put2(three(0));
  set2(note2().replace('  - ⬜ 셋', '  - ⬜ 셋 (메모)'));
  await put2(three(1));
  set2(note2().replace(/<!-- brain-place:todos-2026-12-24 -->[^]*?<!-- \/brain-place:todos-2026-12-24 h:[0-9a-f]{14} -->\n/, ''));
  const alone = note2();
  assert.equal(count(alone, '그날 할 일'), 1);
  assert.equal((await put2(three(1))).ok, true);
  assert.equal(note2(), alone);
  await put2(three(3));
  assert.match(note2(), /나중 상태 \(3\/3 끝냄\)/);
  assert.equal(count(note2(), '그날 할 일'), 1);
});
