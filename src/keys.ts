// The connection key lives only in Obsidian's SecretStorage (this plugin needs 1.16.2 or later), kept on this
// device and out of the vault. data.json holds just the name the key is kept under. The key is
// kept together with the exact place address it was given by, and handed out only for that
// address: a changed address in data.json gets no key.

import type { App } from 'obsidian';

interface SecretStore {
  getSecret(id: string): string | null;
  setSecret(id: string, secret: string): void;
}

function store(app: App): SecretStore | null {
  const s = (app as App & { secretStorage?: Partial<SecretStore> }).secretStorage;
  return s && typeof s.getSecret === 'function' && typeof s.setSecret === 'function' ? (s as SecretStore) : null;
}

/** SecretStorage ids: lowercase letters, digits and dashes. */
export function newSecretRef(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return `brain-place-${Array.from(bytes, (b) => (b % 36).toString(36)).join('')}`;
}

export class KeyStore {
  private readonly app: App;
  private readonly ref: () => string;

  constructor(app: App, ref: () => string) {
    this.app = app;
    this.ref = ref;
  }

  /** False on an Obsidian without SecretStorage: connecting is then switched off. */
  get available(): boolean {
    return store(this.app) !== null;
  }

  /** The key, only if it was given by this exact origin. */
  get(origin: string): string | null {
    const s = store(this.app);
    const v = s?.getSecret(this.ref());
    return v ? keyFor(v, origin) : null;
  }

  set(origin: string, token: string): boolean {
    const s = store(this.app);
    if (!s) return false;
    s.setSecret(this.ref(), JSON.stringify({ origin, token }));
    return true;
  }

  clear(): void {
    store(this.app)?.setSecret(this.ref(), '');
  }
}

/** What SecretStorage holds is {origin, token}; anything else (or another origin) is no key. */
export function keyFor(stored: string, origin: string): string | null {
  try {
    const o = JSON.parse(stored) as { origin?: unknown; token?: unknown };
    return o && o.origin === origin && typeof o.token === 'string' && o.token !== '' ? o.token : null;
  } catch {
    return null;
  }
}
