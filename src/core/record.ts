// A finished focus (alone or in a mokakko) as the place sends it to the plugin. Mirrors the
// server's 0.3 Focus: times are epoch ms, texts are the
// owner's own. Read field by field: nothing the server sends is trusted as it is.

export type Outcome = 'done' | 'continue' | 'blocked';

export interface PlaceRecord {
  /** Server focus id; the note marker is built from it, so it is checked strictly. */
  id: string;
  /** 1 when the focus ended, +1 each time its wrap is saved later */
  revision: number;
  kind: 'focus' | 'mokakko';
  started_at: number;
  ended_at: number;
  focus_ms: number;
  task_text: string;
  /** "한 것": up to 10 lines, "- " bullets kept as plain text. */
  result_text: string;
  outcome: Outcome | null;
  next_text: string;
  wrap_skipped: boolean;
}

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const OUTCOMES = new Set<Outcome>(['done', 'continue', 'blocked']);
const TEXT_MAX = 1200;
const LINE_MAX = 120;
const LINES_MAX = 10;

const str = (v: unknown): v is string => typeof v === 'string';
// Date's own range ends at 8.64e15 ms; later numbers are safe integers but no time
const ms = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 8.64e15;

/** One line: control characters out, spaces folded, at most `max` characters. */
export function oneLine(v: unknown, max = LINE_MAX): string {
  if (!str(v)) return '';
  return Array.from(v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim())
    .slice(0, max)
    .join('');
}

/** Several lines (the "한 것"): each line cleaned, blank lines at both ends dropped, limits kept. */
export function lines(v: unknown): string[] {
  if (!str(v)) return [];
  const out = v
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => oneLine(l))
    .slice(0, LINES_MAX);
  while (out.length > 0 && out[0] === '') out.shift();
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  let total = 0;
  const kept: string[] = [];
  for (const l of out) {
    if (total + l.length > TEXT_MAX) break;
    total += l.length;
    kept.push(l);
  }
  return kept;
}

export function readRecord(j: unknown): PlaceRecord | null {
  const o = j as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return null;
  const id = typeof o.id === 'number' && Number.isSafeInteger(o.id) && o.id > 0 ? String(o.id) : o.id;
  if (!str(id) || !ID.test(id)) return null;
  if (!ms(o.started_at) || !ms(o.ended_at) || o.ended_at < o.started_at) return null;
  const focusMs = typeof o.focus_ms === 'number' && Number.isFinite(o.focus_ms) && o.focus_ms >= 0 ? Math.round(o.focus_ms) : o.ended_at - o.started_at;
  const outcome = str(o.outcome) && OUTCOMES.has(o.outcome as Outcome) ? (o.outcome as Outcome) : null;
  return {
    id,
    revision: typeof o.revision === 'number' && Number.isSafeInteger(o.revision) && o.revision >= 1 ? o.revision : 1,
    kind: o.session_id !== undefined && o.session_id !== null ? 'mokakko' : 'focus',
    started_at: o.started_at,
    ended_at: o.ended_at,
    focus_ms: focusMs,
    task_text: oneLine(o.task_text),
    result_text: lines(o.result_text).join('\n'),
    outcome,
    next_text: oneLine(o.next_text),
    wrap_skipped: o.wrap_skipped === true,
  };
}
