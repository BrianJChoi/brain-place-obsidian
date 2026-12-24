// Test doubles: a vault held in memory and a place server that answers the plugin's calls.
// dev/check_obsidian.py's fake place answers the same paths the same way.

import type { Http, HttpRequest } from './api.ts';
import type { Kind, VaultLike } from './writer.ts';

export class MemoryVault implements VaultLike {
  files = new Map<string, string>();
  folders = new Set<string>();
  /** Calls to process, to show a second pass changed nothing. */
  processed = 0;

  kind(path: string): Kind {
    return this.files.has(path) ? 'file' : this.folders.has(path) ? 'folder' : null;
  }
  async createFolder(path: string): Promise<void> {
    await Promise.resolve();
    if (this.kind(path) !== null) throw new Error('exists');
    this.folders.add(path);
  }
  async create(path: string, text: string): Promise<void> {
    await Promise.resolve();
    if (this.kind(path) !== null) throw new Error('exists');
    this.files.set(path, text);
    this.afterCreate?.(path);
  }
  /** Runs after each create (another plugin acting on a new note, in the tests). */
  afterCreate: ((path: string) => void) | null = null;
  async read(path: string): Promise<string | null> {
    await Promise.resolve();
    return this.files.get(path) ?? null;
  }
  async process(path: string, fn: (text: string) => string): Promise<string> {
    await Promise.resolve();
    const text = this.files.get(path);
    if (text === undefined) throw new Error('missing');
    this.processed++;
    const next = fn(text);
    this.files.set(path, next);
    return next;
  }
}

export interface FakeRecord {
  id: number;
  revision?: number;
  started_at: number;
  ended_at: number;
  focus_ms?: number;
  task_text?: string;
  result_text?: string;
  outcome?: string;
  next_text?: string;
  session_id?: number;
}

export class FakePlace {
  pending: FakeRecord[] = [];
  /** When set, ack answers 200 but forgets nothing: the same records come back next time. */
  loseAcks = false;
  token = 'plp_fake_token_for_tests_only_0001';
  calls: HttpRequest[] = [];
  polls = 0;
  approveAfter = 2;
  denied = false;
  revoked = false;
  /** The vault id each connect/start sent. */
  vaults: string[] = [];
  /** Ids deleted at the place since they were listed: an ack holding one is refused (409 records_changed). */
  gone = new Set<string>();
  /** Ids already acknowledged. */
  confirmed = new Set<string>();
  /** When set, the panel / board answers. */
  panelReply: unknown = null;
  postsReply: unknown = { posts: [] };

  readonly http: Http = async (req) => {
    this.calls.push(req);
    const path = new URL(req.url).pathname;
    const body = req.body ? (JSON.parse(req.body) as Record<string, unknown>) : {};
    const authed = req.headers.Authorization === `Bearer ${this.token}` && !this.revoked;
    if (path === '/api/plugin/connect/start' && req.method === 'POST') {
      if (typeof body.vault_id !== 'string' || typeof body.label !== 'string' || Object.keys(body).length !== 2) return { status: 400, json: { error: 'bad_request' } };
      this.vaults.push(body.vault_id);
      return { status: 201, json: { device_code: 'd'.repeat(43), user_code: 'KBQF-7M2X', verify_url: `${new URL(req.url).origin}/plugin/connect?code=KBQF-7M2X`, expires_in: 600, interval: 1 } };
    }
    if (path === '/api/plugin/connect/poll' && req.method === 'POST') {
      if (body.device_code !== 'd'.repeat(43)) return { status: 410, json: { error: 'expired' } };
      this.polls++;
      if (this.denied) return { status: 200, json: { status: 'denied' } };
      if (this.polls < this.approveAfter) return { status: 200, json: { status: 'pending' } };
      return { status: 200, json: { status: 'approved', token: this.token } };
    }
    if (!authed) return { status: 401, json: { error: 'no_session' } };
    if (path === '/api/plugin/records' && req.method === 'GET') return { status: 200, json: { records: this.pending, more: false } };
    if (path === '/api/plugin/records/ack' && req.method === 'POST') {
      const recs = (body.records as { id: string; revision: number }[]) ?? [];
      const ids = new Set(recs.map((x) => x.id));
      const now = (id: string) => this.pending.find((r) => String(r.id) === id)?.revision ?? 1;
      if (recs.some((x) => this.gone.has(x.id) || (!this.confirmed.has(x.id) && x.revision !== now(x.id)))) return { status: 409, json: { error: 'records_changed' } };
      if (!this.loseAcks) {
        this.pending = this.pending.filter((r) => !ids.has(String(r.id)));
        for (const id of ids) this.confirmed.add(id);
      }
      return { status: 204, json: null };
    }
    if (path === '/api/plugin/records/check' && req.method === 'POST') {
      const recs = (body.records as { id: string; revision: number }[]) ?? [];
      const now = (id: string) => this.pending.find((r) => String(r.id) === id)?.revision ?? 1;
      const status = (x: { id: string; revision: number }) =>
        this.gone.has(x.id) ? 'missing' : this.confirmed.has(x.id) ? 'confirmed' : x.revision !== now(x.id) ? 'changed' : 'pending';
      return { status: 200, json: { items: recs.map((x) => ({ id: x.id, revision: now(x.id), status: status(x) })) } };
    }
    if (path === '/api/plugin/panel' && req.method === 'GET') return { status: 200, json: this.panelReply };
    if (path === '/api/plugin/board/posts' && req.method === 'GET') return { status: 200, json: this.postsReply };
    if (path === '/api/plugin/todos' && req.method === 'POST') {
      const items = (body.items as unknown[]) ?? [];
      return { status: 201, json: { tasks: items.map((_, i) => ({ id: i + 1 })) } };
    }
    if (path === '/api/plugin/token' && req.method === 'DELETE') {
      this.revoked = true;
      return { status: 204, json: null };
    }
    return { status: 404, json: { error: 'not_found' } };
  };
}
