// Writes one record into its dated note, once. Talks to the vault through VaultLike so the
// same code runs against Obsidian (src/vault.ts) and against the fake vault in the tests.

import { markerOf, newNote, notePath, placeRecord, renderBlock, renderWrap, type NoteFormat, type PlaceChange } from './format.ts';
import type { PlaceRecord } from './record.ts';

export type Kind = 'file' | 'folder' | null;

export interface VaultLike {
  kind(path: string): Kind;
  createFolder(path: string): Promise<void>;
  create(path: string, text: string): Promise<void>;
  /** Read-modify-write in one step (Obsidian's vault.process): fn gets the current text. */
  process(path: string, fn: (text: string) => string): Promise<string>;
  /** The note as it is on disk now, null when it is not there. */
  read(path: string): Promise<string | null>;
}

export type WriteResult =
  | { ok: true; path: string; added: boolean; change: PlaceChange; /** this write made the note */ created: boolean }
  | { ok: false; path?: string; error: 'bad_folder' | 'bad_name' | 'folder_is_file' | 'note_is_folder' | 'write_failed' | 'cancelled' };

/** Make every folder of `folder`, stopping when a part of it is a file. */
async function ensureFolder(vault: VaultLike, folder: string, alive: () => boolean): Promise<boolean | 'cancelled'> {
  if (folder === '') return true;
  let at = '';
  for (const part of folder.split('/')) {
    at = at === '' ? part : `${at}/${part}`;
    let k = vault.kind(at);
    if (k === null) {
      if (!alive()) return 'cancelled';
      try {
        await vault.createFolder(at);
      } catch {
        // made at the same moment by someone else, or refused: look again
      }
      k = vault.kind(at);
    }
    if (k !== 'folder') return false;
  }
  return true;
}

/**
 * `alive` is asked before each vault step (each folder, the new note, the append): once the
 * connection this write belongs to has ended, nothing more is handed to the vault.
 */
export async function writeRecord(vault: VaultLike, f: NoteFormat, r: PlaceRecord, alive: () => boolean = () => true): Promise<WriteResult> {
  const where = notePath(f, r);
  if ('error' in where) return { ok: false, error: where.error };
  return writeBlock(vault, where, newNote(f, r), r.id, renderBlock(f, r), renderWrap(r), alive);
}

/**
 * One marked block into a note (made with `props` first when it is not there), by placeRecord's
 * rule: added once; replaced while untouched; once the person changed it, `wrap` once right under it.
 */
export async function writeBlock(
  vault: VaultLike,
  where: { folder: string; path: string },
  props: string,
  id: string,
  block: string,
  wrap: string,
  alive: () => boolean = () => true,
): Promise<WriteResult> {
  return writeWith(vault, where, props, (text) => placeRecord(text, id, block, wrap), markerOf(id), alive);
}

/**
 * The plugin's own blocks into a note by `place` (run inside vault.process; on a new note, on its
 * properties): the note must hold `mark` afterwards.
 */
export async function writeWith(
  vault: VaultLike,
  where: { folder: string; path: string },
  props: string,
  place: (text: string) => { text: string; change: PlaceChange },
  mark: string,
  alive: () => boolean = () => true,
): Promise<WriteResult> {
  const { folder, path } = where;
  const made = await ensureFolder(vault, folder, alive);
  if (made === 'cancelled') return { ok: false, error: 'cancelled' };
  if (!made) return { ok: false, path: folder, error: 'folder_is_file' };
  let k = vault.kind(path);
  if (k === null) {
    if (!alive()) return { ok: false, error: 'cancelled' };
    // a new note gets its properties and the record in one step: nothing (a folder template of
    // another plugin, say) can come between an empty note and the record
    const first = place(props).text;
    try {
      await vault.create(path, first);
      return { ok: true, path, added: true, change: 'added', created: true };
    } catch {
      // the note appeared meanwhile; it is written into below
    }
    k = vault.kind(path);
  }
  if (k !== 'file') return { ok: false, path, error: k === 'folder' ? 'note_is_folder' : 'write_failed' };
  let change: PlaceChange = 'same';
  if (!alive()) return { ok: false, error: 'cancelled' };
  let ended = false;
  try {
    const after = await vault.process(path, (text) => {
      // the vault may run this later than it was handed over: ask again
      if (!alive()) {
        ended = true;
        return text;
      }
      const next = place(text);
      change = next.change;
      return next.text;
    });
    if (ended) return { ok: false, error: 'cancelled' };
    if (!after.includes(mark)) return { ok: false, path, error: 'write_failed' };
  } catch {
    return { ok: false, path, error: 'write_failed' };
  }
  return { ok: true, path, added: change !== 'same', change, created: false };
}
