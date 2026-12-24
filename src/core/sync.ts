// Fetches the records the note does not have yet and writes them, oldest first. Runs when the
// plugin loads (catching up on what ended while Obsidian was closed), when the app comes back to
// the front, and on a timer. One run at a time; a run asked for meanwhile happens right after.

import type { PlaceApi, Written } from './api.ts';
import { markerOf, type NoteFormat } from './format.ts';
import { writeRecord, type VaultLike, type WriteResult } from './writer.ts';

/** The run belonged to a connection that has ended: stopped, nothing more written. */
function cancelled(report: SyncReport): SyncReport {
  return { ...report, stopped: { error: 'cancelled' } };
}

export interface SyncReport {
  written: number;
  already: number;
  /** Why the run stopped early, if it did. Records after the failed one wait for the next run. */
  stopped?: { error: string; path?: string };
  /** The place refused the key: the connection must be made again. */
  unauthorized?: boolean;
}

const MAX_PAGES = 20;

export class Sync {
  /**
   * How long to wait, after a run made a new note, before reading it back for the ack: another
   * plugin acting on new notes (a template on creation) has had its turn by then.
   */
  static settleMs = 1000;

  private running: Promise<SyncReport> | null = null;
  private again = false;

  private readonly api: PlaceApi;
  private readonly vault: VaultLike;
  private readonly format: () => NoteFormat;
  private readonly alive: () => boolean;

  /**
   * `alive` says whether this run still belongs to the current connection: after a disconnect,
   * a new connection or the plugin going down it is false, and the run stops at its next step
   * (after a server answer, before each write and before the ack) without writing anything.
   */
  constructor(api: PlaceApi, vault: VaultLike, format: () => NoteFormat, alive: () => boolean = () => true) {
    this.api = api;
    this.vault = vault;
    this.format = format;
    this.alive = alive;
  }

  run(): Promise<SyncReport> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        let report: SyncReport;
        do {
          this.again = false;
          report = await this.once();
        } while (this.again && !report.stopped && !report.unauthorized);
        return report;
      } catch {
        return { written: 0, already: 0, stopped: { error: 'write_failed' } };
      } finally {
        // a run that threw must not hold the next one back
        this.running = null;
      }
    })();
    return this.running;
  }

  private async once(): Promise<SyncReport> {
    const report: SyncReport = { written: 0, already: 0 };
    for (let page = 0; page < MAX_PAGES; page++) {
      const got = await this.api.records();
      if (!this.alive()) return cancelled(report);
      if (!got.ok) {
        if (got.error === 'unauthorized') report.unauthorized = true;
        else report.stopped = { error: got.error };
        return report;
      }
      const saved: (Written & { path: string })[] = [];
      let created = false;
      let changed = false;
      let failed: WriteResult | null = null;
      for (const r of got.value.records) {
        if (!this.alive()) return cancelled(report);
        const w = await writeRecord(this.vault, this.format(), r, this.alive);
        if (!w.ok && w.error === 'cancelled') return cancelled(report);
        if (!w.ok) {
          failed = w;
          break;
        }
        saved.push({ id: r.id, revision: r.revision, path: w.path });
        if (w.created) created = true;
        if (w.added) report.written++;
        else report.already++;
      }
      // Read each note back right before the ack: a record that is not in it any more (rewritten
      // meanwhile by something else) is not acknowledged, so it comes again and is written again.
      if (saved.length > 0) {
        if (created && Sync.settleMs > 0) await new Promise((r) => setTimeout(r, Sync.settleMs));
        if (!this.alive()) return cancelled(report);
        const texts = new Map<string, string | null>();
        for (const w of saved) if (!texts.has(w.path)) texts.set(w.path, await this.vault.read(w.path).catch(() => null));
        if (!this.alive()) return cancelled(report);
        const lost = saved.findIndex((w) => !(texts.get(w.path) ?? '').includes(markerOf(w.id)));
        if (lost >= 0) {
          const w = saved[lost] as Written & { path: string };
          saved.splice(lost);
          failed = { ok: false, path: w.path, error: 'write_failed' };
        }
      }
      // Acknowledge only what is in the note. If this fails the same records come again and
      // their markers make the next run skip them.
      if (saved.length > 0) {
        if (!this.alive()) return cancelled(report);
        let a = await this.api.ack(saved);
        if (!this.alive()) return cancelled(report);
        // one of them was deleted or changed meanwhile (409 records_changed): ask which still
        // wait and acknowledge only those
        if (!a.ok && a.error === 'conflict') {
          const c = await this.api.check(saved);
          if (!this.alive()) return cancelled(report);
          if (c.ok) {
            const pending = saved.filter((w) => c.value.get(w.id) === 'pending');
            // a newer wrap was saved meanwhile: read again (it is not acknowledged by this one)
            changed = saved.some((w) => c.value.get(w.id) === 'changed');
            a = pending.length > 0 ? await this.api.ack(pending) : { ok: true, value: null };
            if (!this.alive()) return cancelled(report);
          } else a = c.error === 'unauthorized' ? c : { ok: false, error: 'conflict' };
        }
        if (!a.ok) {
          if (a.error === 'unauthorized') report.unauthorized = true;
          else report.stopped = { error: `ack_${a.error}` };
          return report;
        }
      }
      if (failed && !failed.ok) {
        report.stopped = { error: failed.error, ...(failed.path !== undefined ? { path: failed.path } : {}) };
        return report;
      }
      if ((!got.value.more && !changed) || saved.length === 0) return report;
    }
    return report;
  }
}
