// Things the plugin reads only on this device and never sends as they are: a note's checkboxes
// (the person picks lines, a preview shows exactly what goes), the calendar feed (its next event
// shows in the panel only), and a board post saved as a note. Pure: no Obsidian, plain tests.

import type { BoardPost } from './api.ts';
import { wallClock } from './format.ts';
import { safeLine, safeMarkdown, safeProperty } from './safe.ts';

// ---------------------------------------------------------------- checkboxes → today's tasks

export interface Checkbox {
  /** 0-based line in the note */
  line: number;
  text: string;
  /** "!" or "⏫" in the line: 꼭 할 것 (the person still decides in the preview) */
  must: boolean;
}

const TASK_TEXT_MAX = 200;

/** Unchecked "- [ ] …" lines (also "* [ ]", "1. [ ]", indented), text cleaned to one line. */
export function openCheckboxes(note: string): Checkbox[] {
  const out: Checkbox[] = [];
  let fence = false;
  note.split(/\r?\n/).forEach((raw, line) => {
    if (/^\s*(```|~~~)/.test(raw)) fence = !fence;
    if (fence) return;
    const m = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+(.+)$/.exec(raw);
    if (!m) return;
    let text = (m[1] as string)
      // Obsidian task decorations that mean nothing at the place
      .replace(/\s*(?:📅|⏳|🛫|✅|➕|🔁)\s*\S+/gu, '')
      .replace(/\s+\^[A-Za-z0-9-]+$/, '')
      .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const must = /(^|\s)(!|⏫|🔺)(\s|$)/u.test(text);
    text = text.replace(/(^|\s)(⏫|🔺|🔼|🔽|⏬)(?=\s|$)/gu, ' ').replace(/\s+/g, ' ').trim();
    if (text === '') return;
    out.push({ line, text: Array.from(text).slice(0, TASK_TEXT_MAX).join(''), must });
  });
  return out;
}

// ---------------------------------------------------------------- my calendar (src/core/calendar.ts)

export { FREE_MAX_MS, FREE_MIN_MS, FREE_WITHIN_MS, nextEvent, nextFree, type CalendarEvent, type FreeResult } from './calendar.ts';

/** Only https feeds (a secret address; plain http would show it on the way); http on loopback for tests. */
export function cleanCalendarUrl(raw: string): string | null {
  const s = raw.trim().replace(/^webcal:\/\//i, 'https://');
  try {
    const u = new URL(s);
    const loopback = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]');
    return (u.protocol === 'https:' || loopback) && u.hostname !== '' && u.username === '' && u.password === '' ? u.toString() : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- a board post → a note

const CATEGORY_TEXT: Record<string, string> = { notice: '공지', appointment: '모각코 약속', question: '질문', resource: '자료', talk: '이야기' };

/** A file name from the title: characters a vault cannot hold go, at most 60, the post id last. */
export function postFileName(p: BoardPost): string {
  const base = Array.from(p.title.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '')).slice(0, 60).join('').trim();
  return `${base || '게시판 글'} (${p.id})`;
}

/**
 * The note for a board post: properties (where it came from), then its text. Board image lines
 * become links to the place (the picture stays there). The post's text is the author's markdown,
 * made safe to keep (safe.ts): nothing in it runs or is fetched when the note is saved or opened.
 */
export function postNote(p: BoardPost, origin: string, timeZone = 'Asia/Seoul'): string {
  const when = wallClock(p.created_at, timeZone);
  const q = (s: string) => JSON.stringify(safeProperty(s));
  const url = `${origin}/board/${encodeURIComponent(p.id)}`;
  const body = safeMarkdown(p.body.replace(/\r\n?/g, '\n').replace(/^!\[([^\]\n]*)\]\(image:[A-Za-z0-9_-]+\)$/gm, (_all, alt: string) => `[그림: ${alt || '게시판 그림'}](${url})`));
  return [
    '---',
    `source: ${q(url)}`,
    `category: ${q(CATEGORY_TEXT[p.category] ?? p.category)}`,
    `author: ${q(p.author)}`,
    `date: ${when.date}`,
    'tags:',
    '  - 게시판',
    '---',
    `# ${safeLine(p.title)}`,
    '',
    body,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- a selection → the learning wall or the bookshelf

const LINE_MAX = 120;
const URL_MAX = 2048;

/** The learning wall takes one line: the selection's first non-empty line, list marks off, ≤120. */
export function learningLine(selection: string): string {
  const first = selection.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)]|#+)\s+/, '').trim()).find((l) => l !== '') ?? '';
  return Array.from(first.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, LINE_MAX).join('');
}

/** The bookshelf takes a link and its title: the selection's first [title](url) or bare http(s) URL. */
export function shelfLink(selection: string): { title: string; url: string } | null {
  const ok = (u: string): string | null => {
    try {
      const x = new URL(u);
      return (x.protocol === 'http:' || x.protocol === 'https:') && x.hostname !== '' && !x.username && !x.password && u.length <= URL_MAX ? x.toString() : null;
    } catch {
      return null;
    }
  };
  // the selection's first [title](url), else its first bare http(s) URL; a URL may hold nested,
  // balanced parentheses (…/A_(B_(C))). One that does not close is refused, never cut short.
  const md = /\[([^\]\n]+)\]\(/.exec(selection);
  if (md) {
    const from = md.index + md[0].length;
    const end = urlEnd(selection, from, false);
    if (!/^https?:\/\//i.test(selection.slice(from)) || end < 0 || selection[end] !== ')') return null;
    const url = ok(selection.slice(from, end));
    return url ? { title: Array.from((md[1] as string).trim()).slice(0, LINE_MAX).join(''), url } : null;
  }
  const bare = /https?:\/\//i.exec(selection);
  if (!bare) return null;
  const end = urlEnd(selection, bare.index, true);
  const url = end < 0 ? null : ok(selection.slice(bare.index, end).replace(/[.,;:!?'"]+$/, ''));
  return url ? { title: '', url } : null;
}

/**
 * Where a URL starting at `from` ends: at whitespace, < or >, (bare) [ or ], or a ")" that closes
 * nothing. Parentheses nest. -1 if one is left open (the URL would be cut short).
 */
function urlEnd(s: string, from: number, bare: boolean): number {
  let depth = 0;
  let i = from;
  for (; i < s.length; i++) {
    const c = s[i] as string;
    if (/\s/.test(c) || c === '<' || c === '>' || (bare && (c === '[' || c === ']'))) break;
    if (c === '(') depth++;
    else if (c === ')') {
      if (depth === 0) break;
      depth--;
    }
  }
  return depth === 0 ? i : -1;
}
