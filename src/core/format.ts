// How a record becomes text in the dated note. Pure: no Obsidian, so it runs in plain tests.

import type { Outcome, PlaceRecord } from './record.ts';
import { safeValue } from './safe.ts';

export interface NoteFormat {
  /** Folder inside the vault, "" for the vault root. "/" separated, no "." or ".." parts. */
  folder: string;
  /** File name without ".md"; {{date}} is the record's day. */
  fileName: string;
  /** Block written once per record; see PLACEHOLDERS. */
  template: string;
  /** Properties (frontmatter lines) for a note the plugin creates. Never added to an existing note. */
  properties: string;
  /** Time zone the day and times are read in (the place's own zone by default). */
  timeZone: string;
}

export const DEFAULT_FORMAT: NoteFormat = {
  folder: '모각코',
  fileName: '{{date}} 모각코',
  template: ['### {{start}}–{{end}} {{kind}} ({{minutes}}분)', '- 할 것: {{task}}', '- 한 것:', '  - {{done}}', '- 상태: {{outcome}}', '- 다음 할 것: {{next}}'].join('\n'),
  properties: ['date: {{date}}', 'tags:', '  - 모각코'].join('\n'),
  timeZone: 'Asia/Seoul',
};

export const PLACEHOLDERS = ['date', 'start', 'end', 'minutes', 'kind', 'task', 'done', 'outcome', 'next'] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];

const OUTCOME_TEXT: Record<Outcome, string> = { done: '끝냄', continue: '이어서', blocked: '막혔어요' };

/** The "한 것" lines: a leading "- " or "* " the person typed is dropped. */
function doneLines(r: PlaceRecord): string[] {
  return r.result_text === '' ? [] : r.result_text.split('\n').map((l) => l.replace(/^\s*[-*]\s+/, '').trim()).filter((l) => l !== '');
}

/** Placeholders whose text comes from the place (what someone wrote): made safe to keep (safe.ts). */
const FROM_PLACE = new Set(['task', 'next', 'done']);

export function markerOf(id: string): string {
  return `<!-- brain-place:${id} -->`;
}

/** Day and clock in the given zone: { date: "2026-12-24", time: "14:05" }. */
export function wallClock(ms: number, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const p = (t: string): string => parts.find((x) => x.type === t)?.value ?? '';
  return { date: `${p('year')}-${p('month')}-${p('day')}`, time: `${p('hour')}:${p('minute')}` };
}

export function isTimeZone(z: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: z });
    return true;
  } catch {
    return false;
  }
}

const BAD_NAME = /[\\/:*?"<>|#^[\]]/;

/** Vault-relative path of the record's note, or why the settings cannot make one. */
export function notePath(f: NoteFormat, r: PlaceRecord): { folder: string; path: string } | { error: 'bad_folder' | 'bad_name' } {
  return dayNotePath(f, wallClock(r.ended_at, f.timeZone).date);
}

/** Vault-relative path of a day's note ("2026-12-24"), or why the settings cannot make one. */
export function dayNotePath(f: NoteFormat, date: string): { folder: string; path: string } | { error: 'bad_folder' | 'bad_name' } {
  const folder = f.folder.trim().replace(/^\/+|\/+$/g, '');
  const parts = folder === '' ? [] : folder.split('/');
  if (parts.some((s) => s.trim() === '' || s === '.' || s === '..' || s.startsWith('.') || BAD_NAME.test(s.replace(/[/]/g, '')))) return { error: 'bad_folder' };
  const name = f.fileName.replace(/\{\{date\}\}/g, date).trim();
  if (name === '' || name.startsWith('.') || BAD_NAME.test(name)) return { error: 'bad_name' };
  return { folder, path: (folder === '' ? '' : `${folder}/`) + `${name}.md` };
}

function values(f: NoteFormat, r: PlaceRecord): Record<Exclude<Placeholder, 'done'>, string> {
  const start = wallClock(r.started_at, f.timeZone);
  const end = wallClock(r.ended_at, f.timeZone);
  return {
    date: end.date,
    start: start.time,
    end: end.time,
    minutes: String(Math.round(r.focus_ms / 60000)),
    kind: r.kind === 'mokakko' ? '모각코' : '집중',
    task: r.task_text,
    outcome: r.outcome ? OUTCOME_TEXT[r.outcome] : '',
    next: r.next_text,
  };
}

const TOKEN = /\{\{(\w+)\}\}/g;

/**
 * The block for one record, marker first. A template line whose placeholders are all empty is
 * left out (no "- 다음 할 것: " with nothing after it). The line holding {{done}} repeats once
 * per "한 것" line; a leading "- " or "* " the person typed is dropped, the template's bullet stays.
 */
export function renderBlock(f: NoteFormat, r: PlaceRecord): string {
  const v = values(f, r);
  const done = doneLines(r);
  const out: string[] = [markerOf(r.id)];
  for (const line of f.template.replace(/\r\n?/g, '\n').split('\n')) {
    const names = [...line.matchAll(TOKEN)].map((m) => m[1] as string);
    if (names.includes('done')) {
      for (const d of done) out.push(fill(line, v, d));
      continue;
    }
    const known = names.filter((n): n is Exclude<Placeholder, 'done'> => n in v);
    if (known.length > 0 && known.every((n) => v[n] === '')) continue;
    out.push(fill(line, v, ''));
  }
  return out.join('\n');
}

/**
 * The template line with its placeholders filled. What came from the place is made safe to keep; a
 * line with backticks of its own may hold it inside the person's inline code (safeValue). The
 * template itself is the person's and stays as written.
 */
function fill(line: string, v: Record<string, string>, done: string): string {
  const code = line.includes('`');
  return line.replace(TOKEN, (all, n: string) => {
    const text = n === 'done' ? done : n in v ? (v[n] as string) : null;
    if (text === null) return all;
    return FROM_PLACE.has(n) ? safeValue(text, code) : text;
  });
}

/** Frontmatter for a note the plugin creates, "" when no properties are set. */
export function newNote(f: NoteFormat, r: PlaceRecord): string {
  return dayNewNote(f, wallClock(r.ended_at, f.timeZone).date);
}

/** Frontmatter for a day's note the plugin creates ("2026-12-24"), "" when no properties are set. */
export function dayNewNote(f: NoteFormat, date: string): string {
  const props = f.properties.replace(/\r\n?/g, '\n').trim();
  if (props === '') return '';
  return `---\n${props.replace(/\{\{date\}\}/g, date)}\n---\n`;
}

// ---- a record that comes again (a wrap written later; text already in a note is never
// changed): the block the plugin wrote ends with a marker holding the hash of what it wrote. If the
// block is still exactly that, it is replaced with the new one. If the person changed it, it stays
// as they left it and one "끝맺음" chunk goes right under it, once. A record that has not changed
// since it was written (an ack lost on the way) changes nothing either way.

/** 53-bit string hash (cyrb53), as 14 hex characters. Not for secrets: only "is it the same text". */
export function textHash(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

export function endMarkerOf(id: string, body: string): string {
  return `<!-- /brain-place:${id} h:${textHash(body)} -->`;
}

export function wrapMarkerOf(id: string): string {
  return `<!-- brain-place-wrap:${id} -->`;
}

/** The "끝맺음" chunk for a block the person changed: "" when the record has no wrap to add. */
export function renderWrap(r: PlaceRecord): string {
  const done = doneLines(r);
  const lines: string[] = [];
  for (const d of done) lines.push(`  - 한 것: ${safeValue(d)}`);
  if (r.outcome) lines.push(`  - 상태: ${OUTCOME_TEXT[r.outcome]}`);
  if (r.next_text !== '') lines.push(`  - 다음 할 것: ${safeValue(r.next_text)}`);
  if (lines.length === 0) return '';
  return [wrapMarkerOf(r.id), '- 끝맺음 (나중에 적음):', ...lines].join('\n');
}

export type PlaceChange = 'added' | 'replaced' | 'wrap' | 'same';

const lf = (s: string): string => s.replace(/\r\n?/g, '\n');

/**
 * Runs inside vault.process. `block` is renderBlock's (marker first), `wrap` renderWrap's.
 * - no marker yet: the block is added at the end, sealed with its end marker;
 * - the block as the plugin wrote it: replaced when the new one differs;
 * - the block changed by the person: left as it is; if the record changed since, the wrap chunk
 *   goes right under it, once. A block from before end markers counts as changed by the person.
 * Nothing outside the record's own lines is touched.
 */
/**
 * The block exactly as the plugin writes it into a note: start marker, body, end marker with the
 * body's hash. The site's '옵시디언에 남기기' writes this too, with the record id the place gives
 * (`<instance>-<focus id>`), so the plugin later sees it as its own: unchanged → nothing, a wrap
 * that came later → replaced in place while untouched, or one 끝맺음 chunk under it once edited.
 */
export function sealedBlock(f: NoteFormat, r: PlaceRecord): string {
  return placeRecord('', r.id, renderBlock(f, r), '').text.replace(/\n$/, '');
}

export function placeRecord(text: string, id: string, block: string, wrap: string): { text: string; change: PlaceChange } {
  const marker = markerOf(id);
  const lines = lf(block).split('\n');
  if (lines[0] !== marker) lines.unshift(marker);
  const body = lines.slice(1).join('\n');
  const sealed = `${marker}\n${body}\n${endMarkerOf(id, body)}`;
  const at = text.indexOf(marker);
  if (at < 0) {
    const sep = text === '' ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    return { text: `${text}${sep}${sealed}\n`, change: 'added' };
  }
  const startLineEnd = text.indexOf('\n', at);
  if (startLineEnd < 0) return { text, change: 'same' };
  const endRe = new RegExp(`^<!-- /brain-place:${id} h:([0-9a-f]{14}) -->\\r?$`, 'm');
  const rest = text.slice(startLineEnd + 1);
  const m = endRe.exec(rest);
  let blockEnd: number; // index in text just after the block's last line (before its newline)
  if (m) {
    const current = lf(rest.slice(0, m.index).replace(/\r?\n$/, ''));
    const stored = m[1] as string;
    blockEnd = startLineEnd + 1 + m.index + m[0].length;
    if (textHash(current) === stored) {
      // still exactly what the plugin wrote
      if (current === body) return { text, change: 'same' };
      return { text: text.slice(0, at) + sealed + text.slice(blockEnd), change: 'replaced' };
    }
    // the person changed it: nothing more unless the record itself changed since
    if (textHash(body) === stored) return { text, change: 'same' };
  } else {
    // a block from before end markers: it ends at the first blank line or the next marker
    const stop = /\n[ \t]*\r?\n|\n<!-- brain-place/.exec(text.slice(startLineEnd));
    blockEnd = stop ? startLineEnd + stop.index : text.replace(/\s+$/, '').length;
    const old = lf(text.slice(at, blockEnd));
    if (lines.slice(1).every((l) => old.includes(l))) return { text, change: 'same' };
  }
  if (wrap === '' || text.includes(wrapMarkerOf(id))) return { text, change: 'same' };
  return { text: `${text.slice(0, blockEnd)}\n${lf(wrap)}${text.slice(blockEnd)}`, change: 'wrap' };
}

/**
 * Runs inside vault.process: the text comes back unchanged when the record's marker is already
 * there, otherwise the block is added at the end. Nothing before it is touched.
 */
export function appendOnce(text: string, id: string, block: string): string {
  const marker = markerOf(id);
  if (text.includes(marker)) return text;
  // the marker is what makes the next pass skip it, whatever the template made of the block
  if (!block.includes(marker)) block = `${marker}\n${block}`;
  const sep = text === '' ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  return `${text}${sep}${block}\n`;
}
