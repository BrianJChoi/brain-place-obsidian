// Every call to the place goes through one Http function. In Obsidian it is requestUrl
// (src/main.ts); in the tests it is a fake server. Paths and shapes follow the place's plugin API.
// The key goes only in the Authorization header.

import { readRecord, type PlaceRecord } from './record.ts';

export interface HttpRequest {
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers: Record<string, string>;
  body?: string;
}
export interface HttpResponse {
  status: number;
  /** Parsed JSON body, or null when there was none or it was not JSON. */
  json: unknown;
}
export type Http = (req: HttpRequest) => Promise<HttpResponse>;

/**
 * `unauthorized`: the place said the key has ended (401 with its own JSON code `no_session`); only
 * then is the key dropped. `forbidden`: the place refused this one thing (403 `forbidden`), the key
 * stays. Any other 401/403 (a page from something in front of the place, a code this plugin does
 * not know) counts as `offline`: nothing is dropped and it is tried again later.
 */
export type ApiError = 'offline' | 'unauthorized' | 'forbidden' | 'rate_limited' | 'expired' | 'bad_reply' | 'server' | 'conflict' | 'not_found' | 'bad_request';
export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiError; /** the place's own error code, when it gave one */ code?: string };

export interface ConnectStart {
  device_code: string;
  user_code: string;
  verify_url: string;
  expires_in: number;
  interval: number;
}
export type PollState = { status: 'pending' } | { status: 'approved'; token: string } | { status: 'denied' };

export interface RecordPage {
  records: PlaceRecord[];
  /** Entries the server sent that could not be read; skipped and counted (no id to trust). */
  unreadable: number;
  more: boolean;
}

export const PLACE_ORIGIN = 'https://place.braintrinity.com';
/** The first brain_place version with the plugin API (0.3.0). */
export const MIN_SERVER = '0.3.0';
/** Whether a place of version `v` (x.y.z) has the plugin API. */
export function serverSupportsPlugin(v: string): boolean {
  const n = (x: string) => x.split('.').map(Number);
  const [a, b, c] = n(v), [x, y, z] = n(MIN_SERVER);
  if (a === undefined || b === undefined || c === undefined || x === undefined || y === undefined || z === undefined) return false;
  return a !== x ? a > x : b !== y ? b > y : c >= z;
}

/** The vault's own random id (kept in the plugin's data, synced with the vault; no name or path). */
export const VAULT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The label the place shows on its approve page and key list: 1..24 characters. */
export function cleanLabel(raw: string): string {
  const one = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(one).slice(0, 24).join('') || '옵시디언';
}

export type CheckState = 'pending' | 'confirmed' | 'missing' | 'changed';

/** One record as written: the place acknowledges this revision only (a later one still comes). */
export interface Written {
  id: string;
  revision: number;
}

export interface PanelTask {
  id: string;
  text: string;
  done: boolean;
  must: boolean;
  public: boolean;
}
export interface Panel {
  /** Seoul date, YYYY-MM-DD */
  date: string;
  tasks: PanelTask[];
  focus: { phase: string; started_at: number; ends_at: number | null; task_text: string } | null;
  next: { id: string; post_id: string | null; topic: string; occurrence_at: number; joined: boolean } | null;
  /** who is in the room now (not me); [] when I am not in, or the place does not say */
  people: { id: string; name: string; status: string }[];
}

export type FocusProblem = 'not_here' | 'not_seated' | 'running' | 'not_running' | 'unavailable';

export interface TodoItem {
  text: string;
  public?: boolean;
  /** 꼭 할 것 (Task.priority) */
  priority?: boolean;
}

export const BOARD_CATEGORIES = ['notice', 'appointment', 'question', 'resource', 'talk'] as const;
/** Where a post shows: the board, the learning wall (one line), the lounge bookshelf (a link). */
export type Placement = 'board' | 'learning' | 'bookshelf';
export type BoardCategory = (typeof BOARD_CATEGORIES)[number];
export interface BoardPost {
  id: string;
  category: BoardCategory;
  title: string;
  /** the post's own text: shown as text, never as HTML */
  body: string;
  author: string;
  created_at: number;
  comment_count: number;
  unread: boolean;
}

/** The server address: the place itself, or a loopback address for local tests. */
export function cleanOrigin(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.pathname !== '/' || u.search !== '' || u.hash !== '' || u.username !== '' || u.password !== '') return null;
  if (u.protocol === 'https:') return u.origin;
  if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return u.origin;
  return null;
}

/** The place's JSON error code of a reply, when it gave one. */
const codeOf = (json: unknown): string | null => {
  const c = (json as Record<string, unknown> | null)?.error;
  return typeof c === 'string' ? c : null;
};

const errorOf = (status: number, code: string | null): ApiError =>
  status === 401 || status === 403
    ? status === 401 && code === 'no_session'
      ? 'unauthorized'
      : status === 403 && code === 'forbidden'
        ? 'forbidden'
        : 'offline'
    : status === 429
      ? 'rate_limited'
      : status === 410
        ? 'expired'
        : status === 409
          ? 'conflict'
          : status === 404
            ? 'not_found'
            : status === 400 || status === 413
              ? 'bad_request'
              : 'server';

const str = (v: unknown): v is string => typeof v === 'string';
const ms = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 8.64e15;
const idOf = (v: unknown): string | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? String(v) : str(v) && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null);
/** One line of someone's text, for a text node: control characters out, at most `max`. */
const line = (v: unknown, max: number): string =>
  str(v) ? Array.from(v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()).slice(0, max).join('') : '';

function readPost(j: unknown): BoardPost | null {
  const o = j as Record<string, unknown> | null;
  const id = o ? idOf(o.id) : null;
  if (!o || !id || !str(o.category) || !(BOARD_CATEGORIES as readonly string[]).includes(o.category) || !str(o.title) || !ms(o.created_at)) return null;
  const a = o.author as Record<string, unknown> | null;
  return {
    id,
    category: o.category as BoardCategory,
    title: line(o.title, 120),
    body: str(o.body) ? o.body.slice(0, 10000) : '',
    author: a && str(a.name) ? line(a.name, 40) : '',
    created_at: o.created_at,
    comment_count: Number.isSafeInteger(o.comment_count) && (o.comment_count as number) >= 0 ? (o.comment_count as number) : 0,
    unread: o.unread === true,
  };
}

/** One line of a day's to-do list, as a note shows it. */
export interface DayTodo {
  text: string;
  done: boolean;
  priority: boolean;
}

export class PlaceApi {
  private readonly http: Http;
  private readonly origin: string;
  private readonly token: () => string | null;

  constructor(http: Http, origin: string, token: () => string | null) {
    this.http = http;
    this.origin = origin;
    this.token = token;
  }

  private async call(method: HttpRequest['method'], path: string, body?: unknown, auth = true): Promise<Result<unknown>> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) {
      const t = this.token();
      if (!t) return { ok: false, error: 'unauthorized' };
      headers.Authorization = `Bearer ${t}`;
    }
    let res: HttpResponse;
    try {
      res = await this.http({ url: this.origin + path, method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    } catch {
      return { ok: false, error: 'offline' };
    }
    if (res.status < 200 || res.status >= 300) {
      const code = codeOf(res.json);
      return { ok: false, error: errorOf(res.status, code), ...(code !== null ? { code: code.slice(0, 40) } : {}) };
    }
    return { ok: true, value: res.json };
  }

  /** The place's own version (GET /version, no key), or null when it does not say. */
  async serverVersion(): Promise<string | null> {
    const r = await this.call('GET', '/version', undefined, false);
    const v = r.ok ? (r.value as Record<string, unknown> | null)?.version : null;
    return typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? v : null;
  }

  async connectStart(label: string, vaultId: string): Promise<Result<ConnectStart>> {
    if (!VAULT_ID.test(vaultId)) return { ok: false, error: 'bad_request' };
    const r = await this.call('POST', '/api/plugin/connect/start', { label: cleanLabel(label), vault_id: vaultId }, false);
    if (!r.ok) return r;
    const o = r.value as Record<string, unknown> | null;
    const ok =
      o &&
      typeof o.device_code === 'string' &&
      typeof o.user_code === 'string' &&
      typeof o.verify_url === 'string' &&
      typeof o.expires_in === 'number' &&
      typeof o.interval === 'number' &&
      // the browser page must be the place's own
      o.verify_url.startsWith(`${this.origin}/`);
    if (!ok) return { ok: false, error: 'bad_reply' };
    return {
      ok: true,
      value: {
        device_code: o.device_code as string,
        user_code: o.user_code as string,
        verify_url: o.verify_url as string,
        expires_in: Math.min(Math.max(o.expires_in as number, 30), 1800),
        interval: Math.min(Math.max(o.interval as number, 1), 30),
      },
    };
  }

  async connectPoll(deviceCode: string): Promise<Result<PollState>> {
    const r = await this.call('POST', '/api/plugin/connect/poll', { device_code: deviceCode }, false);
    if (!r.ok) return r;
    const o = r.value as Record<string, unknown> | null;
    if (o?.status === 'pending' || o?.status === 'denied') return { ok: true, value: { status: o.status } };
    if (o?.status === 'approved' && typeof o.token === 'string' && /^[\x21-\x7e]{16,512}$/.test(o.token)) {
      return { ok: true, value: { status: 'approved', token: o.token } };
    }
    return { ok: false, error: 'bad_reply' };
  }

  /** Records the plugin has not acknowledged yet, oldest first. */
  async records(): Promise<Result<RecordPage>> {
    const r = await this.call('GET', '/api/plugin/records');
    if (!r.ok) return r;
    const o = r.value as Record<string, unknown> | null;
    if (!o || !Array.isArray(o.records)) return { ok: false, error: 'bad_reply' };
    const records: PlaceRecord[] = [];
    let unreadable = 0;
    for (const raw of o.records) {
      const rec = readRecord(raw);
      if (rec) records.push(rec);
      else unreadable++;
    }
    records.sort((a, b) => a.ended_at - b.ended_at);
    return { ok: true, value: { records, unreadable, more: o.more === true } };
  }

  /** Tell the place these records are in the note. Only called after the note was saved. */
  async ack(records: Written[]): Promise<Result<null>> {
    const r = await this.call('POST', '/api/plugin/records/ack', { records: records.map(({ id, revision }) => ({ id, revision })) });
    return r.ok ? { ok: true, value: null } : r;
  }

  /**
   * After an ack refused as records_changed (409): what became of each written revision. Pending
   * ones are acknowledged again; changed ones come again on the next read; confirmed and missing
   * (deleted, someone else's) are left.
   */
  async check(records: Written[]): Promise<Result<Map<string, CheckState>>> {
    const ids = records.map((x) => x.id);
    const r = await this.call('POST', '/api/plugin/records/check', { records: records.map(({ id, revision }) => ({ id, revision })) });
    if (!r.ok) return r;
    const items = (r.value as Record<string, unknown> | null)?.items;
    if (!Array.isArray(items)) return { ok: false, error: 'bad_reply' };
    const out = new Map<string, CheckState>();
    for (const x of items) {
      const o = x as Record<string, unknown> | null;
      if (o && str(o.id) && ids.includes(o.id) && (o.status === 'pending' || o.status === 'confirmed' || o.status === 'missing' || o.status === 'changed')) out.set(o.id, o.status);
    }
    return { ok: true, value: out };
  }

  /** My today, my focus now, my next public appointment (the side panel). */
  async panel(): Promise<Result<Panel>> {
    const r = await this.call('GET', '/api/plugin/panel');
    if (!r.ok) return r;
    const o = r.value as Record<string, unknown> | null;
    if (!o || !str(o.date) || !/^\d{4}-\d{2}-\d{2}$/.test(o.date) || !Array.isArray(o.tasks)) return { ok: false, error: 'bad_reply' };
    const tasks: PanelTask[] = [];
    for (const t of o.tasks as unknown[]) {
      const x = t as Record<string, unknown> | null;
      const id = x ? idOf(x.id) : null;
      if (x && id && str(x.text)) tasks.push({ id, text: line(x.text, 200), done: x.done === true, must: x.must === true, public: x.public === true });
    }
    const f = o.focus as Record<string, unknown> | null;
    const focus = f && str(f.phase) && ms(f.started_at) ? { phase: f.phase, started_at: f.started_at, ends_at: ms(f.ends_at) ? f.ends_at : null, task_text: line(f.task_text, 200) } : null;
    const n = o.next_appointment as Record<string, unknown> | null;
    const nid = n ? idOf(n.id) : null;
    const next = n && nid && ms(n.occurrence_at) && str(n.topic) ? { id: nid, post_id: idOf(n.post_id), topic: line(n.topic, 80), occurrence_at: n.occurrence_at, joined: n.joined === true } : null;
    const people: Panel['people'] = [];
    if (Array.isArray(o.people))
      for (const x of (o.people as unknown[]).slice(0, 30)) {
        const p = x as Record<string, unknown> | null;
        const pid = p ? idOf(p.id) : null;
        if (p && pid && str(p.name)) people.push({ id: pid, name: line(p.name, 40), status: str(p.status) ? line(p.status, 20) : '' });
      }
    return { ok: true, value: { date: o.date, tasks, focus, next, people } };
  }

  /**
   * Start a focus from the panel: the place's own rules (I must be in the room, seated, not in a
   * mokakko). The answer's error code says which, for the panel to say.
   */
  async focusStart(minutes: number, task: { id: string } | { text: string; public: boolean }): Promise<Result<null> | { ok: false; error: ApiError; problem: FocusProblem }> {
    const body = { minutes, ...('id' in task ? { task_id: Number(task.id) || task.id } : { task_text: task.text, task_public: task.public }) };
    return this.focusCall('/api/plugin/focus/start', body);
  }

  async focusEnd(): Promise<Result<null> | { ok: false; error: ApiError; problem: FocusProblem }> {
    return this.focusCall('/api/plugin/focus/end', {});
  }

  private async focusCall(path: string, body: unknown): Promise<Result<null> | { ok: false; error: ApiError; problem: FocusProblem }> {
    const r = await this.call('POST', path, body);
    if (r.ok) return { ok: true, value: null };
    const known: string[] = ['not_here', 'not_seated', 'running', 'not_running', 'unavailable'];
    return r.code !== undefined && known.includes(r.code) ? { ok: false, error: r.error, problem: r.code as FocusProblem } : { ok: false, error: r.error };
  }


  /** Lines I chose to put on today's list (all or none: the place rolls back on a refusal). */
  async todos(items: TodoItem[]): Promise<Result<number>> {
    if (items.length < 1 || items.length > 50) return { ok: false, error: 'bad_request' };
    const body = items.map((i) => ({ text: i.text, ...(i.public !== undefined ? { public: i.public } : {}), ...(i.priority !== undefined ? { priority: i.priority } : {}) }));
    const r = await this.call('POST', '/api/plugin/todos', { items: body });
    if (!r.ok) return r;
    const t = (r.value as Record<string, unknown> | null)?.tasks;
    return Array.isArray(t) ? { ok: true, value: t.length } : { ok: false, error: 'bad_reply' };
  }

  /** The board's newest posts (the panel's list). */
  async boardPosts(category?: BoardCategory): Promise<Result<BoardPost[]>> {
    const r = await this.call('GET', `/api/plugin/board/posts${category ? `?category=${category}` : ''}`);
    if (!r.ok) return r;
    const p = (r.value as Record<string, unknown> | null)?.posts;
    if (!Array.isArray(p)) return { ok: false, error: 'bad_reply' };
    return { ok: true, value: p.map(readPost).filter((x): x is BoardPost => x !== null) };
  }

  async boardPost(id: string): Promise<Result<BoardPost>> {
    if (!idOf(id)) return { ok: false, error: 'bad_request' };
    const r = await this.call('GET', `/api/plugin/board/posts/${encodeURIComponent(id)}`);
    if (!r.ok) return r;
    const post = readPost((r.value as Record<string, unknown> | null)?.post);
    return post ? { ok: true, value: post } : { ok: false, error: 'bad_reply' };
  }

  /** Post what I chose to post (a preview first, in the plugin). */
  async createPost(category: BoardCategory, title: string, body: string, placement: Placement = 'board'): Promise<Result<BoardPost>> {
    const r = await this.call('POST', '/api/plugin/board/posts', { category, title, body, ...(placement !== 'board' ? { placement } : {}) });
    if (!r.ok) return r;
    const post = readPost((r.value as Record<string, unknown> | null)?.post);
    return post ? { ok: true, value: post } : { ok: false, error: 'bad_reply' };
  }

  /**
   * My next free time, its start and end only (Q-012): what the desk computer shows.
   * Nothing else of the calendar ever goes.
   */
  async freeTimePut(start_at: number, end_at: number): Promise<Result<{ start_at: number; end_at: number }>> {
    const r = await this.call('PUT', '/api/plugin/free-time', { start_at, end_at, previewed: true });
    if (!r.ok) return r;
    const f = (r.value as Record<string, unknown> | null)?.free_time as Record<string, unknown> | null | undefined;
    return f && Number.isSafeInteger(f.start_at) && Number.isSafeInteger(f.end_at)
      ? { ok: true, value: { start_at: f.start_at as number, end_at: f.end_at as number } }
      : { ok: false, error: 'bad_reply' };
  }

  /** The free time taken back at the place (turned off). */
  async freeTimeClear(): Promise<Result<null>> {
    const r = await this.call('DELETE', '/api/plugin/free-time');
    return r.ok ? { ok: true, value: null } : r;
  }

  /** My to-do list of one day (today and the 14 before), in its order. */
  async todosOn(date: string): Promise<Result<DayTodo[]>> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'bad_request' };
    const r = await this.call('GET', `/api/plugin/todos?date=${date}`);
    if (!r.ok) return r;
    const t = (r.value as Record<string, unknown> | null)?.tasks;
    if (!Array.isArray(t)) return { ok: false, error: 'bad_reply' };
    return {
      ok: true,
      value: t.flatMap((x) => {
        const o = x as Record<string, unknown> | null;
        return o && typeof o.text === 'string' && (typeof o.done === 'boolean' || o.done === 0 || o.done === 1) ? [{ text: o.text, done: o.done === true || o.done === 1, priority: o.priority === true || o.priority === 1 }] : [];
      }),
    };
  }

  /** End this connection at the place (the key stops working there). */
  async disconnect(): Promise<Result<null>> {
    const r = await this.call('DELETE', '/api/plugin/token');
    return r.ok || r.error === 'unauthorized' ? { ok: true, value: null } : r;
  }
}
