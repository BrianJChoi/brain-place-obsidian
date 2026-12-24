// The vault as the writer sees it (core/writer.ts VaultLike), on Obsidian's Vault API only.

import { normalizePath, TFile, TFolder, type Vault } from 'obsidian';

import type { VaultLike } from './core/writer.ts';

export function obsidianVault(vault: Vault): VaultLike {
  return {
    kind(path) {
      const f = vault.getAbstractFileByPath(normalizePath(path));
      return f instanceof TFile ? 'file' : f instanceof TFolder ? 'folder' : null;
    },
    async createFolder(path) {
      await vault.createFolder(normalizePath(path));
    },
    async create(path, text) {
      await vault.create(normalizePath(path), text);
    },
    async read(path) {
      const f = vault.getFileByPath(normalizePath(path));
      return f ? vault.read(f) : null;
    },
    async process(path, fn) {
      const f = vault.getFileByPath(normalizePath(path));
      if (!f) throw new Error('note is gone');
      return vault.process(f, fn);
    },
  };
}
