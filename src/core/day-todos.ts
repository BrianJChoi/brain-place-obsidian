// 0.3 K9: a day's to-do list in that day's note (the dated 모각코 note), with what got done. On by
// default (a setting turns it off). The blocks of one day form a chain: the first, then (once the
// person changed one) a newer one right under it. Only the LAST block the plugin wrote follows the
// list: while it is exactly as the plugin wrote it (its end marker holds the hash of what it wrote),
// it is replaced with the new state; once the person changed it, it stays as they left it and one
// new block goes right under it (a later block must not freeze at its first state).
// Days Obsidian was closed are filled the next time it runs (the place keeps today and 14 days back).
// Pure: no Obsidian.

import type { DayTodo } from './api.ts';
import { endMarkerOf, markerOf, textHash, type PlaceChange } from './format.ts';
import { safeValue } from './safe.ts';

/** The first block's id in the note: one chain per day. */
export const dayTodosId = (date: string): string => `todos-${date}`;
/** What a note holding the day's blocks has in it (this version's markers and an earlier one's). */
export const dayTodosMark = (date: string): string => `:todos-${date}`;
/** The n-th block of a day's chain (n ≥ 2: a newer list under one the person changed). */
const chainId = (date: string, n: number): string => (n === 1 ? dayTodosId(date) : `${dayTodosId(date)}-n${n}`);

const item = (t: DayTodo): string => `  - ${t.done ? '✅' : '⬜'} ${!t.done && t.priority ? '꼭 ' : ''}${safeValue(t.text)}`;

/** The n-th block's body (without its markers); "" for a day with no to-dos (nothing is written). */
function body(n: number, todos: readonly DayTodo[]): string {
  if (todos.length === 0) return '';
  const done = todos.filter((t) => t.done).length;
  const head = n === 1 ? `- 그날 할 일 (${done}/${todos.length} 끝냄):` : `- 그날 할 일, 나중 상태 (${done}/${todos.length} 끝냄):`;
  return [head, ...todos.map(item)].join('\n');
}

/** The first block, marker first ("" for none). */
export function renderDayTodos(date: string, todos: readonly DayTodo[]): string {
  const b = body(1, todos);
  return b === '' ? '' : `${markerOf(dayTodosId(date))}\n${b}`;
}

const lf = (s: string): string => s.replace(/\r\n?/g, '\n');
const sealed = (id: string, b: string): string => `${markerOf(id)}\n${b}\n${endMarkerOf(id, b)}`;

/** Where a block of the chain is: its start, the end of its last line, what it holds now and the hash it was sealed with. */
function find(text: string, id: string, marker = markerOf(id), from = 0): { start: number; end: number; current: string; stored: string | null } | null {
  const start = text.indexOf(marker, from);
  if (start < 0) return null;
  const lineEnd = text.indexOf('\n', start);
  if (lineEnd < 0) return { start, end: text.length, current: '', stored: null };
  const rest = text.slice(lineEnd + 1);
  const m = new RegExp(`^<!-- /brain-place:${id} h:([0-9a-f]{14}) -->\\r?$`, 'm').exec(rest);
  if (m) return { start, end: lineEnd + 1 + m.index + m[0].length, current: lf(rest.slice(0, m.index).replace(/\r?\n$/, '')), stored: m[1]! };
  // its end marker is gone: the person changed it; it ends at the first blank line or the next marker
  const stop = /\n[ \t]*\r?\n|\n<!-- brain-place/.exec(text.slice(lineEnd));
  const end = stop ? lineEnd + stop.index : text.replace(/\s+$/, '').length;
  return { start, end, current: lf(text.slice(lineEnd + 1, end)), stored: null };
}

/**
 * Runs inside vault.process: the day's chain brought up to `todos`.
 * - no block yet: the first goes at the end of the note;
 * - the last block untouched: replaced in place when the list changed;
 * - the last block changed by the person: left as it is; if the list changed since the plugin
 *   wrote it, a new block goes right under it (that one then follows the list until touched).
 * Nothing outside the plugin's own blocks is touched.
 */
export function placeDayTodos(text: string, date: string, todos: readonly DayTodo[]): { text: string; change: PlaceChange } {
  if (todos.length === 0) return { text, change: 'same' };
  // the newest block of the chain still in the note (a gap, say the first deleted, does not matter)
  let n = 0;
  for (const m of text.matchAll(new RegExp(`<!-- brain-place:todos-${date}(?:-n(\\d{1,3}))? -->`, 'g'))) n = Math.max(n, m[1] ? Number(m[1]) : 1);
  let last = n > 0 ? find(text, chainId(date, n)) : null;
  // an earlier version's later block (wrap marker, no end marker), under an edited first block or
  // left alone (the first deleted): the newest block, as the person may have changed it
  const old = n <= 1 ? find(text, '', `<!-- brain-place-wrap:${dayTodosId(date)} -->`, last?.start ?? 0) : null;
  const untouched = (b: NonNullable<typeof last>) => b.stored !== null && textHash(b.current) === b.stored;
  let want = body(n, todos);
  if (old && (!last || !untouched(last))) {
    last = { ...old, stored: null };
    n = 1;
    want = body(2, todos);
  }
  if (!last) {
    const sep = text === '' ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    return { text: `${text}${sep}${sealed(chainId(date, 1), body(1, todos))}\n`, change: 'added' };
  }
  if (last.stored !== null && textHash(last.current) === last.stored) {
    // still exactly what the plugin wrote
    if (last.current === want) return { text, change: 'same' };
    return { text: text.slice(0, last.start) + sealed(chainId(date, n), want) + text.slice(last.end), change: 'replaced' };
  }
  // the person changed it: nothing new unless the list changed since the plugin wrote it
  const cur = last.current;
  if (last.stored !== null ? textHash(want) === last.stored : want.split('\n').every((l) => cur.includes(l))) return { text, change: 'same' };
  return { text: `${text.slice(0, last.end)}\n${sealed(chainId(date, n + 1), body(n + 1, todos))}${text.slice(last.end)}`, change: 'wrap' };
}

/** "2026-12-24" in Seoul (the place's days), and the n days before it. */
export function placeDays(now: number, before: number): string[] {
  const out: string[] = [];
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = fmt.format(new Date(now));
  const at = Date.parse(`${today}T00:00:00Z`);
  for (let i = 0; i <= before; i++) out.push(new Date(at - i * 86400000).toISOString().slice(0, 10));
  return out;
}
