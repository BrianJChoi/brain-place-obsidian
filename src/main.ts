// Brain Place for Obsidian. Writes each finished focus or mokakko into the dated note once,
// catches up on what ended while Obsidian was closed, and keeps a side panel. Uses only the
// Vault API, Obsidian's requestUrl and SecretStorage (no Node, Electron or local listener),
// so it also runs on phones.

import { MarkdownView, Notice, Platform, Plugin, PluginSettingTab, requestUrl, Setting, TFile, type App } from 'obsidian';

import { cleanOrigin, MIN_SERVER, PLACE_ORIGIN, PlaceApi, serverSupportsPlugin, VAULT_ID, type BoardCategory, type BoardPost, type Http, type TodoItem } from './core/api.ts';
import { cleanCalendarUrl, nextEvent, nextFree, openCheckboxes, postFileName, postNote, type CalendarEvent, type FreeResult } from './core/local.ts';
import { FreeTimeModal, PostModal, TodoModal } from './modals.ts';
import { DEFAULT_FORMAT, dayNewNote, dayNotePath, isTimeZone, notePath, renderBlock, type NoteFormat } from './core/format.ts';
import { readRecord } from './core/record.ts';
import { Sync, type SyncReport } from './core/sync.ts';
import { dayTodosMark, placeDayTodos, placeDays } from './core/day-todos.ts';
import { FreeSender } from './core/free-send.ts';
import { writeWith } from './core/writer.ts';
import { KeyStore, newSecretRef } from './keys.ts';
import { FOCUS_PROBLEM_TEXT, PANEL_VIEW, PlacePanel, type PanelHost } from './panel.ts';
import { obsidianVault } from './vault.ts';

/** What is kept in data.json: the key's SecretStorage name and options, never the key itself. */
interface Settings {
  server: string;
  secretRef: string;
  /** This vault's random id for the place (one writer per vault); synced with the vault's settings. */
  vaultId: string;
  autoWrite: boolean;
  format: NoteFormat;
  /** Where "노트로" saves board posts (one note per post, never overwritten). */
  boardFolder: string;
  /** Q-012: my next free time (start and end only) goes to the place; off until I turn it on and preview it. */
  freeTime: boolean;
  /** K9: each day's to-do list (and what got done) in that day's note; on by default. */
  dayTodos: boolean;
  /** The first day this vault ran the plugin: earlier days are not filled in. */
  todosFrom: string;
  /** The last past day whose final list was written (days after it are filled in on the next run). */
  todosFinal: string;
}

const DEFAULTS: Settings = { server: PLACE_ORIGIN, secretRef: '', vaultId: '', autoWrite: true, format: DEFAULT_FORMAT, boardFolder: '게시판', freeTime: false, dayTodos: true, todosFrom: '', todosFinal: '' };
const HM = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const CLOCK = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });
const freeText = (f: { start_at: number; end_at: number }) => `${HM.format(new Date(f.start_at))}–${CLOCK.format(new Date(f.end_at))}`;
const CALENDAR_EVERY_MS = 15 * 60000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SYNC_EVERY_MS = 5 * 60000;

const http: Http = async (req) => {
  const r = await requestUrl({ url: req.url, method: req.method, headers: req.headers, ...(req.body !== undefined ? { body: req.body } : {}), throw: false });
  let json: unknown = null;
  try {
    json = r.text ? JSON.parse(r.text) : null;
  } catch {
    json = null;
  }
  return { status: r.status, json };
};

const STOP_TEXT: Record<string, string> = {
  bad_folder: '설정한 폴더 이름을 쓸 수 없어요.',
  bad_name: '설정한 파일 이름을 쓸 수 없어요.',
  folder_is_file: '폴더 자리에 같은 이름의 파일이 있어 기록을 멈췄어요',
  note_is_folder: '노트 자리에 같은 이름의 폴더가 있어 기록을 멈췄어요',
  write_failed: '노트에 쓰지 못했어요',
};

interface Connecting {
  /** Which attempt this is (see BrainPlace.attempt). */
  attempt: number;
  /** The place address this wait was started at; the key it brings is kept for that address only. */
  origin: string;
  deviceCode: string;
  userCode: string;
  verifyUrl: string;
  deadline: number;
  interval: number;
  timer: number | null;
}

/** A preview's connection changed before its send: nothing went. */
const CHANGED = '미리보기를 연 뒤 place 연결이 바뀌었어요. 아무것도 보내지 않았어요. 창을 닫고 다시 열어 주세요.';

export default class BrainPlace extends Plugin {
  settings: Settings = { ...DEFAULTS, format: { ...DEFAULT_FORMAT } };
  keys!: KeyStore;
  connecting: Connecting | null = null;
  lastReport: SyncReport | null = null;
  private sync: Sync | null = null;
  /**
   * The connection's generation. Disconnecting, connecting again, a refused key, a changed
   * address and the plugin going down move it on; a sync or a server answer from before then is
   * dropped instead of writing a note or forgetting a newer key.
   */
  private gen = 0;
  /** True while the place is being asked to end the key: no sync starts meanwhile. */
  private disconnecting = false;
  /**
   * The current connect attempt. Starting one, stopping it and unloading move it on, so a late
   * answer to an older attempt opens no browser page and sets no timer.
   */
  private attempt = 0;
  private starting = false;
  private unloaded = false;
  private stopShown = '';
  private tab: SettingsTab | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.keys = new KeyStore(this.app, () => this.settings.secretRef);
    this.registerView(PANEL_VIEW, (leaf) => new PlacePanel(leaf, this.panelHost()));
    this.addRibbonIcon('armchair', 'Brain Place 패널 열기', () => void this.openPanel());
    this.addCommand({ id: 'open-panel', name: '옆 패널 열기', callback: () => void this.openPanel() });
    this.addCommand({ id: 'write-now', name: '지금 기록 가져오기', callback: () => void this.runSync(true) });
    this.addCommand({ id: 'send-todos', name: '이 노트의 체크박스를 오늘 할 일로 보내기', callback: () => this.sendTodosFromNote() });
    this.addCommand({
      id: 'post-selection',
      name: '고른 부분을 place에 올리기 (게시판·배운 것 벽·책장)',
      editorCallback: (editor) => this.postSelection(editor.getSelection()),
    });
    this.tab = new SettingsTab(this.app, this);
    this.addSettingTab(this.tab);
    if (!this.keys.available) new Notice('Brain Place: 옵시디언 1.16.2 이상에서 연결할 수 있어요. 옵시디언을 업데이트해 주세요.', 10000);
    this.app.workspace.onLayoutReady(() => void this.runSync(false));
    this.registerInterval(window.setInterval(() => void this.runSync(false), SYNC_EVERY_MS));
    this.app.workspace.onLayoutReady(() => void this.freeTimeTick());
    this.registerInterval(window.setInterval(() => void this.freeTimeTick(), CALENDAR_EVERY_MS));
    // phones pause in the background; catch up and resume a waiting connection on return
    this.registerDomEvent(document, 'visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      void this.runSync(false);
      if (this.connecting) this.pollSoon(0);
    });
  }

  onunload(): void {
    this.unloaded = true;
    this.endRuns();
    this.stopConnecting();
  }

  private endRuns(): void {
    this.gen++;
    this.sync = null;
  }

  async loadSettings(): Promise<void> {
    const raw = ((await this.loadData()) ?? {}) as Partial<Settings>;
    const f = (raw.format ?? {}) as Partial<NoteFormat>;
    const text = (v: unknown, d: string): string => (typeof v === 'string' ? v : d);
    this.settings = {
      server: cleanOrigin(text(raw.server, PLACE_ORIGIN)) ?? PLACE_ORIGIN,
      secretRef: typeof raw.secretRef === 'string' && /^brain-place-[a-z0-9]{6,32}$/.test(raw.secretRef) ? raw.secretRef : newSecretRef(),
      vaultId: typeof raw.vaultId === 'string' && VAULT_ID.test(raw.vaultId) ? raw.vaultId : crypto.randomUUID(),
      autoWrite: raw.autoWrite !== false,
      boardFolder: text(raw.boardFolder, DEFAULTS.boardFolder),
      freeTime: raw.freeTime === true,
      dayTodos: raw.dayTodos !== false,
      todosFrom: typeof raw.todosFrom === 'string' && DATE.test(raw.todosFrom) ? raw.todosFrom : placeDays(Date.now(), 0)[0]!,
      todosFinal: typeof raw.todosFinal === 'string' && DATE.test(raw.todosFinal) ? raw.todosFinal : '',
      format: {
        folder: text(f.folder, DEFAULT_FORMAT.folder),
        fileName: text(f.fileName, DEFAULT_FORMAT.fileName),
        template: text(f.template, DEFAULT_FORMAT.template),
        properties: text(f.properties, DEFAULT_FORMAT.properties),
        timeZone: isTimeZone(text(f.timeZone, '')) ? text(f.timeZone, '') : DEFAULT_FORMAT.timeZone,
      },
    };
    if (raw.secretRef !== this.settings.secretRef || raw.vaultId !== this.settings.vaultId || raw.todosFrom !== this.settings.todosFrom) await this.saveSettings();
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.endRuns();
  }

  /** The key for the address in settings, if this device was connected there. */
  private key(): string | null {
    return this.keys.get(this.settings.server);
  }

  get connected(): boolean {
    return this.keys.available && this.key() !== null;
  }

  /** Calls to the address in settings, with the key it gave (or the one given) and no other. */
  api(token: string | null = this.key()): PlaceApi {
    return new PlaceApi(http, this.settings.server, () => token);
  }

  /**
   * The connection a preview was opened on: its send goes there or nowhere. If it has been
   * disconnected, connected again (another account), pointed at another address or is being
   * ended meanwhile, null — nothing chosen on one connection goes out on another.
   */
  pinnedApi(): () => PlaceApi | null {
    const gen = this.gen;
    const server = this.settings.server;
    const token = this.keys.available ? this.key() : null;
    return () => {
      if (!token || this.gen !== gen || this.disconnecting || this.unloaded || this.settings.server !== server) return null;
      if ((this.keys.available ? this.key() : null) !== token) return null;
      return this.api(token);
    };
  }

  async runSync(asked: boolean): Promise<SyncReport | null> {
    if (this.disconnecting || this.unloaded) return null;
    const token = this.keys.available ? this.key() : null;
    if (!token) {
      if (asked) new Notice('Brain Place: 먼저 설정에서 place와 연결해 주세요.');
      return null;
    }
    // "저절로 쓰기" off: only the command writes
    if (!asked && !this.settings.autoWrite) return null;
    const gen = this.gen;
    this.sync ??= new Sync(this.api(token), obsidianVault(this.app.vault), () => this.settings.format, () => this.gen === gen);
    const r = await this.sync.run();
    if (this.gen !== gen) return null; // disconnected, connected again or unloaded meanwhile
    this.lastReport = r;
    if (r.unauthorized) {
      // the refused key only: a newer one is left alone
      if (this.key() === token) this.keys.clear();
      this.endRuns();
      new Notice('Brain Place: place에서 연결이 끊겼어요. 설정에서 다시 연결해 주세요.', 10000);
    } else if (r.stopped && STOP_TEXT[r.stopped.error]) {
      const msg = `Brain Place: ${STOP_TEXT[r.stopped.error]}${r.stopped.path ? `: ${r.stopped.path}` : ''}`;
      // once per kind of trouble, not every five minutes
      if (asked || msg !== this.stopShown) new Notice(msg, 10000);
      this.stopShown = msg;
    } else if (!r.stopped) {
      this.stopShown = '';
      if (asked) new Notice(r.written > 0 ? `Brain Place: 기록 ${r.written}개를 노트에 남겼어요.` : 'Brain Place: 새 기록이 없어요.');
    } else if (asked) {
      new Notice('Brain Place: place에 닿지 않아요. 잠시 뒤 다시 해 볼게요.');
    }
    if (!r.unauthorized) await this.writeDayTodos(token, gen);
    this.tab?.refresh();
    return r;
  }

  /**
   * K9: today's list follows the place while its block is untouched; a past day is written once
   * more after it ended (its final state), and days Obsidian was closed are filled in here (the
   * place keeps 14 days). What the place sends goes through the same sanitizer as the records.
   */
  private todosBusy = false;
  /** Where the last pass stopped and why (null: it went through); the next sync goes on from there. */
  todosStopped: { date: string; error: string } | null = null;
  /** Asked again while a pass ran (it may have read older settings): one more pass after it. */
  private todosAgain = false;
  private async writeDayTodos(token: string, gen: number): Promise<void> {
    if (!this.settings.dayTodos) return;
    if (this.todosBusy) {
      this.todosAgain = true;
      return;
    }
    this.todosBusy = true;
    try {
      do {
        this.todosAgain = false;
        await this.dayTodosPass(token, gen);
      } while (this.todosAgain && this.settings.dayTodos && this.gen === gen && !this.unloaded);
    } finally {
      this.todosBusy = false;
    }
  }

  private async dayTodosPass(token: string, gen: number): Promise<void> {
    {
      const api = this.api(token);
      const vault = obsidianVault(this.app.vault);
      const alive = () => this.gen === gen && !this.disconnecting && !this.unloaded;
      const days = placeDays(Date.now(), 14);
      const today = days[0]!;
      const past = days.slice(1).filter((d) => d >= this.settings.todosFrom && d > this.settings.todosFinal).reverse();
      this.todosStopped = null;
      for (const date of [...past, today]) {
        if (!alive()) return;
        const r = await api.todosOn(date);
        if (!r.ok) {
          this.todosStopped = { date, error: r.error }; // tried again on the next sync
          return;
        }
        if (r.value.length > 0) {
          const where = dayNotePath(this.settings.format, date);
          if ('error' in where) return;
          const list = r.value;
          const w = await writeWith(vault, where, dayNewNote(this.settings.format, date), (text) => placeDayTodos(text, date, list), dayTodosMark(date), alive);
          if (!w.ok) return;
        }
        if (date !== today) {
          this.settings.todosFinal = date;
          await this.saveSettings();
        }
      }
    }
  }

  async openPanel(): Promise<void> {
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(PANEL_VIEW)[0] ?? null;
    if (!leaf) {
      leaf = ws.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: PANEL_VIEW, active: true });
    }
    await ws.revealLeaf(leaf);
  }

  // ---------------------------------------------------------------- the panel and what it starts

  refreshPanels(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(PANEL_VIEW)) {
      const v = leaf.view;
      if (v instanceof PlacePanel) void v.refresh();
    }
  }

  private panelHost(): PanelHost {
    const p = this;
    return {
      get connected() {
        return p.connected;
      },
      openOnSite: (path) => {
        if (path.startsWith('/') && !path.startsWith('//')) window.open(p.settings.server + path);
      },
      openSettings: () => {
        const s = (p.app as App & { setting?: { open(): void; openTabById(id: string): void } }).setting;
        s?.open();
        s?.openTabById(p.manifest.id);
      },
      loadPanel: async () => {
        const r = await p.api().panel();
        return r.ok ? r : { ok: false, error: r.error };
      },
      loadPosts: async () => {
        const r = await p.api().boardPosts();
        return r.ok ? r.value : null;
      },
      hasCalendar: () => p.calendarUrl() !== null,
      nextEvent: () => p.nextCalendarEvent(),
      startFocus: async (minutes, task) => {
        const r = await p.api().focusStart(minutes, task);
        return r.ok ? '집중을 시작했어요.' : 'problem' in r ? FOCUS_PROBLEM_TEXT[r.problem] : p.trouble(r.error);
      },
      endFocus: async () => {
        const r = await p.api().focusEnd();
        return r.ok ? '집중을 끝냈어요. 끝맺음은 place에서 적어요.' : 'problem' in r ? FOCUS_PROBLEM_TEXT[r.problem] : p.trouble(r.error);
      },
      sendTodosFromNote: () => p.sendTodosFromNote(),
      savePost: (post) => p.savePost(post),
    };
  }

  /** A failed call in words. */
  trouble(error: string): string {
    if (error === 'unauthorized') return 'place에서 연결이 끊겼어요. 설정에서 다시 연결해 주세요.';
    if (error === 'forbidden') return 'place가 이 일은 받지 않아요.';
    if (error === 'rate_limited') return '짧은 시간에 너무 많이 했어요. 잠시 뒤 다시 해 주세요.';
    if (error === 'offline') return 'place에 닿지 않아요.';
    return '처리하지 못했어요. 잠시 뒤 다시 해 주세요.';
  }

  /** The open note's unchecked boxes → a preview → today's tasks. */
  sendTodosFromNote(): void {
    if (!this.connected) return void new Notice('Brain Place: 먼저 설정에서 place와 연결해 주세요.');
    const file = this.app.workspace.getActiveViewOfType(MarkdownView)?.file ?? this.app.workspace.getActiveFile();
    if (!(file instanceof TFile) || file.extension !== 'md') return void new Notice('Brain Place: 체크박스가 있는 노트를 먼저 열어 주세요.');
    const pinned = this.pinnedApi();
    void this.app.vault.cachedRead(file).then((text) => {
      new TodoModal(this.app, openCheckboxes(text), async (items: TodoItem[]) => {
        const api = pinned();
        if (!api) return { ok: false, text: CHANGED };
        const r = await api.todos(items);
        if (r.ok) {
          this.refreshPanels();
          return { ok: true, text: `오늘 할 일에 ${r.value}개를 보냈어요.` };
        }
        if (r.error === 'conflict') return { ok: false, text: "오늘 할 일이 50개를 넘거나 '꼭 할 것'이 3개를 넘어요. 아무것도 보내지 않았어요." };
        if (r.error === 'bad_request') return { ok: false, text: '보낼 수 없는 줄이 있어요(너무 길거나 빈 줄). 아무것도 보내지 않았어요.' };
        return { ok: false, text: this.trouble(r.error) };
      }).open();
    });
  }

  /** The chosen part of a note → a preview → a board post. */
  postSelection(selection: string): void {
    if (!this.connected) return void new Notice('Brain Place: 먼저 설정에서 place와 연결해 주세요.');
    const pinned = this.pinnedApi();
    new PostModal(this.app, selection, async (d) => {
      const api = pinned();
      if (!api) return { ok: false, text: CHANGED };
      const r = await api.createPost(d.category, d.title, d.body, d.placement);
      if (r.ok) {
        this.refreshPanels();
        if (d.placement === 'learning') return { ok: true, text: '배운 것 벽에 붙였어요.' };
        if (d.placement === 'bookshelf') return { ok: true, text: `라운지 책장에 꽂았어요: ${r.value.title}` };
        return { ok: true, text: `게시판에 올렸어요: ${r.value.title}` };
      }
      if (r.error === 'bad_request') return { ok: false, text: '올릴 수 없는 글이에요(제목·본문 길이나 글자를 확인해 주세요).' };
      if (r.error === 'forbidden') return { ok: false, text: '공지는 관리자만 올릴 수 있어요.' };
      return { ok: false, text: this.trouble(r.error) };
    }).open();
  }

  /** A board post → its own note in the board folder; an existing note is never overwritten. */
  async savePost(listed: BoardPost): Promise<string> {
    const r = await this.api().boardPost(listed.id);
    if (!r.ok) return this.trouble(r.error);
    const folder = this.settings.boardFolder.trim().replace(/^\/+|\/+$/g, '');
    if (folder.split('/').some((s) => s === '' || s === '.' || s === '..' || s.startsWith('.')) && folder !== '') return '게시판 폴더 이름을 쓸 수 없어요.';
    const path = `${folder ? `${folder}/` : ''}${postFileName(r.value)}.md`;
    const v = this.app.vault;
    const there = v.getAbstractFileByPath(path);
    if (there) return `이미 저장한 글이에요: ${path}`;
    try {
      if (folder && !v.getAbstractFileByPath(folder)) await v.createFolder(folder);
      await v.create(path, postNote(r.value, this.settings.server));
    } catch {
      return `노트로 저장하지 못했어요: ${path}`;
    }
    return `노트로 저장했어요: ${path}`;
  }

  // ---- my calendar: the secret address stays in this device's SecretStorage; its next event is
  // shown in the panel only and nothing of it goes to the place

  private calRef(): string {
    return `${this.settings.secretRef}-calendar`;
  }

  private secretStore(): { getSecret(id: string): string | null; setSecret(id: string, v: string): void } | null {
    const s = (this.app as App & { secretStorage?: { getSecret?: unknown; setSecret?: unknown } }).secretStorage;
    return s && typeof s.getSecret === 'function' && typeof s.setSecret === 'function' ? (s as { getSecret(id: string): string | null; setSecret(id: string, v: string): void }) : null;
  }

  calendarUrl(): string | null {
    const v = this.secretStore()?.getSecret(this.calRef());
    return v ? cleanCalendarUrl(v) : null;
  }

  setCalendarUrl(raw: string): boolean {
    const s = this.secretStore();
    if (!s) return false;
    const url = raw.trim() === '' ? '' : cleanCalendarUrl(raw);
    if (url === null) return false;
    s.setSecret(this.calRef(), url);
    this.calendarCache = null;
    this.feed = null;
    this.refreshPanels();
    return true;
  }

  private calendarCache: { url: string; at: number; event: CalendarEvent | null } | null = null;

  async nextCalendarEvent(): Promise<CalendarEvent | null | undefined> {
    const url = this.calendarUrl();
    if (!url) return null;
    const now = Date.now();
    const c = this.calendarCache;
    // the feed is read at most every 15 minutes, sooner once the event it gave has started
    const still = (e: CalendarEvent | null) => e === null || e.unknown === true || e.start + (e.allDay ? 86400000 : 0) > now;
    if (c && c.url === url && now - c.at < CALENDAR_EVERY_MS && still(c.event)) return c.event;
    const text = await this.calendarFeed(url, now, 0);
    if (text === null) return undefined;
    const event = nextEvent(text, now);
    this.calendarCache = { url, at: now, event };
    return event;
  }

  private feed: { url: string; at: number; text: string } | null = null;

  /** The feed's text, read again only when what was read is older than `maxAge`; null when it could not be read. */
  private async calendarFeed(url: string, now: number, maxAge: number): Promise<string | null> {
    const f = this.feed;
    if (f && f.url === url && now - f.at < maxAge) return f.text;
    try {
      const r = await requestUrl({ url, method: 'GET', throw: false });
      if (r.status !== 200 || r.text.length > 5_000_000) return null;
      this.feed = { url, at: now, text: r.text };
      return r.text;
    } catch {
      return null;
    }
  }

  // ---- my free time (Q-012): off by default. Turned on after a preview, its start and end (only)
  // go to the place every 15 minutes while on; turned off, the place forgets it at once.

  /** Sends and clears of my free time, in order (core/free-send.ts). */
  readonly free = new FreeSender(
    () => {
      const token = this.keys.available ? this.key() : null;
      if (!token || this.disconnecting || this.unloaded) return null;
      // the connection is its address and key (kept in memory only, never shown or logged)
      return { id: `${this.settings.server}\n${token}`, api: this.api(token) };
    },
    () => this.settings.freeTime,
  );

  /** `fresh`: the preview reads the feed now; the 15-minute update uses one the panel read meanwhile. */
  private async freeNow(fresh: boolean): Promise<FreeResult | undefined> {
    const url = this.calendarUrl();
    if (!url) return undefined;
    const now = Date.now();
    const text = await this.calendarFeed(url, now, fresh ? 0 : CALENDAR_EVERY_MS);
    return text === null ? undefined : nextFree(text, now);
  }

  /** The setting turned on: work out the next free time, show it, and send it only when I say so. */
  async turnFreeTimeOn(done: () => void): Promise<void> {
    // the connection is pinned before the calendar is read: what is shown goes there or nowhere
    const p = await this.free.preview(() => this.freeNow(true));
    if (p === null) return void new Notice('Brain Place: 먼저 place와 연결해 주세요.');
    if (p === 'moved') return void new Notice('Brain Place: 그사이 연결이 바뀌었어요. 다시 켜 주세요.');
    const { conn: c, res } = p;
    if (res === undefined) return void new Notice('Brain Place: 캘린더를 읽지 못했어요. 캘린더 비밀 주소를 확인해 주세요.');
    // not sure of the calendar: nothing to send, and the preview says why (fail closed)
    if (!res.ok) return void new FreeTimeModal(this.app, '', null, res.why).open();
    const f = res.free;
    if (f === null) return void new Notice('Brain Place: 앞으로 24시간 안에 30분 넘는 빈 시간이 없어요.');
    new FreeTimeModal(this.app, freeText(f), async () => {
      // the connection the preview was opened on: there or nowhere
      const r = await this.free.sendNow(c, f);
      if (r === null) return { ok: false, text: '그사이 설정이 바뀌었어요. 다시 켜 주세요.' };
      if (!r.ok) return { ok: false, text: r.error === 'rate_limited' ? '잠시 뒤 다시 해 주세요.' : '보내지 못했어요. 잠시 뒤 다시 해 주세요.' };
      this.settings.freeTime = true;
      await this.saveSettings();
      done();
      return { ok: true, text: '보냈어요. 내 책상 컴퓨터에 보여요.' };
    }).open();
  }

  async turnFreeTimeOff(): Promise<void> {
    // first, at once (FreeSender.off): no update that started before this may send any more
    const cleared = this.free.off();
    this.settings.freeTime = false;
    await this.saveSettings();
    const ok = await cleared;
    if (ok === null) return;
    new Notice(ok ? 'Brain Place: 빈 시간 보내기를 껐어요. place에서도 지웠어요.' : 'Brain Place: 껐어요. place에서 지우지 못했으면 사이트에서 다시 꺼 주세요.');
  }

  /** While on: the next free time again (start and end only) when it changed or the last one ended. */
  async freeTimeTick(): Promise<void> {
    await this.free.tick(() => this.freeNow(false));
  }

  // Connecting: the place opens a browser page where the person allows this device; the plugin
  // waits for the answer and keeps the key in SecretStorage. No key is copied by hand.

  async startConnect(): Promise<void> {
    if (!this.keys.available || this.connecting || this.starting || this.disconnecting || this.unloaded) return;
    // the attempt and its address are fixed before asking; the answer counts only for them
    const attempt = ++this.attempt;
    const origin = this.settings.server;
    this.starting = true;
    let r: Awaited<ReturnType<PlaceApi['connectStart']>>;
    try {
      r = await new PlaceApi(http, origin, () => null).connectStart(Platform.isMobile ? '옵시디언 (폰)' : '옵시디언', this.settings.vaultId);
    } finally {
      if (attempt === this.attempt) this.starting = false;
    }
    if (attempt !== this.attempt || this.unloaded || origin !== this.settings.server) return; // stopped, unloaded or moved meanwhile
    if (!r.ok) {
      if (r.error === 'not_found' || r.error === 'bad_reply' || r.error === 'bad_request') {
        // a place without the plugin API (older than 0.3) or something else at that address
        const v = await new PlaceApi(http, origin, () => null).serverVersion();
        if (attempt !== this.attempt || this.unloaded || origin !== this.settings.server) return;
        new Notice(
          v && !serverSupportsPlugin(v)
            ? `Brain Place: 이 place는 ${v} 버전이에요. 플러그인은 brain_place ${MIN_SERVER} 이상에서 연결돼요.`
            : `Brain Place: 이 주소는 플러그인 연결을 받지 않아요. 주소를 확인해 주세요(brain_place ${MIN_SERVER} 이상 필요).`,
          10000,
        );
        return;
      }
      new Notice(r.error === 'rate_limited' ? 'Brain Place: 잠시 뒤 다시 해 주세요.' : 'Brain Place: place에 닿지 않아요.');
      return;
    }
    this.connecting = {
      attempt,
      origin,
      deviceCode: r.value.device_code,
      userCode: r.value.user_code,
      verifyUrl: r.value.verify_url,
      deadline: Date.now() + r.value.expires_in * 1000,
      interval: r.value.interval * 1000,
      timer: null,
    };
    window.open(r.value.verify_url);
    this.pollSoon(this.connecting.interval);
    this.tab?.refresh();
  }

  stopConnecting(): void {
    if (this.connecting?.timer != null) window.clearTimeout(this.connecting.timer);
    this.connecting = null;
    this.attempt++;
    this.starting = false;
    this.tab?.refresh();
  }

  private pollSoon(ms: number): void {
    const c = this.connecting;
    if (!c || this.unloaded) return;
    if (c.timer != null) window.clearTimeout(c.timer);
    c.timer = window.setTimeout(() => void this.poll(), ms);
  }

  private async poll(): Promise<void> {
    const c = this.connecting;
    if (!c) return;
    c.timer = null;
    if (Date.now() > c.deadline) {
      this.stopConnecting();
      new Notice('Brain Place: 허용을 기다리는 시간이 지났어요. 다시 연결해 주세요.');
      return;
    }
    const r = await new PlaceApi(http, c.origin, () => null).connectPoll(c.deviceCode);
    if (this.connecting !== c || c.attempt !== this.attempt || this.unloaded) return; // cancelled meanwhile
    if (c.origin !== this.settings.server) {
      this.stopConnecting(); // the address changed while waiting: start again there
      return;
    }
    if (r.ok && r.value.status === 'approved') {
      this.endRuns();
      // a new connection (maybe another account): my free time goes there only after its own preview
      if (this.settings.freeTime) {
        this.settings.freeTime = false;
        await this.saveSettings();
      }
      this.keys.set(c.origin, r.value.token);
      this.stopConnecting();
      new Notice('Brain Place: 연결했어요.');
      void this.runSync(false);
      this.refreshPanels();
      return;
    }
    if ((r.ok && r.value.status === 'denied') || (!r.ok && r.error === 'expired')) {
      this.stopConnecting();
      new Notice(r.ok ? 'Brain Place: 연결을 거절했어요.' : 'Brain Place: 허용을 기다리는 시간이 지났어요.');
      return;
    }
    this.pollSoon(!r.ok && r.error === 'rate_limited' ? c.interval * 2 : c.interval);
  }

  /** Ends the key at the place first, then forgets it here. */
  async disconnect(): Promise<void> {
    if (this.disconnecting) return;
    const token = this.key();
    // nothing more is written once disconnecting starts, and no new run starts until it is over
    // (the key is still kept while the place answers), whatever the place answers
    // my free time first, while the key still works: the place forgets it, and sending stays off
    // until it is turned on again (with its preview) on a connection
    const free = this.free.pin();
    this.disconnecting = true;
    this.endRuns();
    try {
      if (this.settings.freeTime) {
        this.settings.freeTime = false;
        await this.saveSettings();
      }
      // the place keeps my free time when only the key ends: it is cleared first, and if that fails
      // the key is kept (still connected, sending off) so that it can be cleared and ended again
      if (free && (await this.free.off(free)) !== true) {
        new Notice('Brain Place: place에서 빈 시간을 지우지 못해 끊지 않았어요. 빈 시간 보내기는 껐어요. 잠시 뒤 다시 끊어 주세요.');
        return;
      }
      if (token) {
        const r = await this.api(token).disconnect();
        if (!r.ok) {
          new Notice('Brain Place: place에 닿지 않아 끊지 못했어요. 이어지면 다시 해 주세요.');
          return;
        }
      }
      if (this.key() === token) this.keys.clear();
      this.endRuns();
    } finally {
      this.disconnecting = false;
    }
    new Notice('Brain Place: 연결을 끊었어요.');
    this.tab?.refresh();
    this.refreshPanels();
  }
}

const SAMPLE = readRecord({
  id: 'sample',
  started_at: Date.UTC(2026, 11, 24, 5, 0),
  ended_at: Date.UTC(2026, 11, 24, 5, 25),
  focus_ms: 25 * 60000,
  task_text: '플러그인 설정 보기',
  result_text: '- 폴더 고르기\n- 문장 틀 고치기',
  outcome: 'done',
  next_text: '옆 패널 열어 보기',
});

class SettingsTab extends PluginSettingTab {
  private readonly plugin: BrainPlace;

  constructor(app: App, plugin: BrainPlace) {
    super(app, plugin);
    this.plugin = plugin;
  }

  refresh(): void {
    if (this.containerEl.isShown()) this.display();
  }

  display(): void {
    const p = this.plugin;
    const el = this.containerEl;
    el.empty();

    new Setting(el).setName('place와 연결').setHeading();
    if (!p.keys.available) {
      el.createEl('p', { cls: 'brain-place-warn', text: '이 옵시디언에는 열쇠를 안전하게 둘 곳(SecretStorage)이 없어요. 1.16.2 이상으로 업데이트하면 연결할 수 있어요.' });
    } else if (p.connecting) {
      const s = new Setting(el).setName(`브라우저에서 허용해 주세요. 코드: ${p.connecting.userCode}`).setDesc('열린 place 화면의 코드가 이것과 같은지 확인하세요.');
      s.addButton((b) => b.setButtonText('브라우저 다시 열기').onClick(() => window.open(p.connecting?.verifyUrl)));
      s.addButton((b) => b.setButtonText('그만두기').onClick(() => p.stopConnecting()));
    } else if (p.connected) {
      new Setting(el)
        .setName('연결됨')
        .setDesc('열쇠는 이 기기의 옵시디언 비밀 저장소에만 있어요. 볼트에는 남지 않아요.')
        .addButton((b) => b.setButtonText('연결 끊기').setWarning().onClick(() => void p.disconnect()));
    } else {
      new Setting(el)
        .setName('연결하기')
        .setDesc('브라우저에서 place에 로그인해 이 기기를 허용해요. 열쇠를 복사해 붙이지 않아요.')
        .addButton((b) => b.setButtonText('연결').setCta().onClick(() => void p.startConnect()));
    }
    const r = p.lastReport;
    if (r?.stopped) el.createEl('p', { cls: 'brain-place-warn', text: `마지막 기록: 멈춤 (${r.stopped.error}${r.stopped.path ? ` · ${r.stopped.path}` : ''})` });

    new Setting(el).setName('노트에 남기기').setHeading();
    new Setting(el)
      .setName('저절로 쓰기')
      .setDesc('집중이나 모각코가 끝나면 날짜별 노트에 덧붙여요. 이미 있는 글은 고치지 않아요.')
      .addToggle((t) => t.setValue(p.settings.autoWrite).onChange(async (v) => {
        p.settings.autoWrite = v;
        await p.saveSettings();
      }));
    new Setting(el)
      .setName('그날 할 일 남기기')
      .setDesc('날짜별 노트에 그날 할 일과 끝냈는지를 한 덩어리로 남겨요. 손대지 않은 덩어리는 새 상태로 바꾸고, 고친 덩어리는 그대로 두고 바로 아래에 한 번만 덧붙여요. 옵시디언이 꺼져 있던 날(14일까지)은 다음에 켜질 때 채워요.')
      .addToggle((t) => t.setValue(p.settings.dayTodos).onChange(async (v) => {
        p.settings.dayTodos = v;
        await p.saveSettings();
      }));
    const f = p.settings.format;
    const preview = el.createEl('pre', { cls: 'brain-place-preview' });
    const where = el.createEl('p', { cls: 'brain-place-dim' });
    const show = (): void => {
      if (!SAMPLE) return;
      const path = notePath(f, SAMPLE);
      where.setText('error' in path ? `쓸 수 없는 이름이에요 (${path.error})` : `예: ${path.path}`);
      preview.setText(renderBlock(f, SAMPLE));
    };
    const text = (name: string, desc: string, key: 'folder' | 'fileName' | 'timeZone'): void => {
      new Setting(el).setName(name).setDesc(desc).addText((t) => t.setValue(f[key]).onChange(async (v) => {
        if (key === 'timeZone' && !isTimeZone(v)) return;
        f[key] = v;
        await p.saveSettings();
        show();
      }));
    };
    text('폴더', '볼트 안 폴더. 비우면 볼트 맨 위.', 'folder');
    text('파일 이름', '{{date}}가 그날 날짜(YYYY-MM-DD)로 바뀌어요.', 'fileName');
    text('시간대', '날짜와 시각을 읽는 시간대. 기본 Asia/Seoul.', 'timeZone');
    const area = (name: string, desc: string, key: 'template' | 'properties'): void => {
      new Setting(el).setName(name).setDesc(desc).addTextArea((t) => {
        t.inputEl.rows = key === 'template' ? 7 : 4;
        t.setValue(f[key]).onChange(async (v) => {
          f[key] = v;
          await p.saveSettings();
          show();
        });
      });
    };
    area('문장 틀', '{{start}} {{end}} {{minutes}} {{kind}} {{task}} {{done}} {{outcome}} {{next}} {{date}}. {{done}} 줄은 "한 것" 한 줄마다 되풀이돼요. 비어 있는 칸만 있는 줄은 빠져요.', 'template');
    area('속성', '플러그인이 새로 만드는 노트의 frontmatter. 이미 있는 노트에는 넣지 않아요.', 'properties');
    new Setting(el).addButton((b) => b.setButtonText('기본으로 되돌리기').onClick(async () => {
      p.settings.format = { ...DEFAULT_FORMAT };
      await p.saveSettings();
      this.display();
    }));
    el.createEl('p', { cls: 'brain-place-dim', text: '미리보기' });
    el.appendChild(where);
    el.appendChild(preview);
    show();

    new Setting(el).setName('게시판').setHeading();
    new Setting(el)
      .setName('게시판 글 저장 폴더')
      .setDesc('옆 패널의 "노트로"가 글 하나를 노트 하나로 저장하는 곳. 이미 있는 노트는 덮어쓰지 않아요.')
      .addText((t) => t.setValue(p.settings.boardFolder).onChange(async (v) => {
        p.settings.boardFolder = v;
        await p.saveSettings();
      }));

    new Setting(el).setName('내 일정').setHeading();
    const has = p.calendarUrl() !== null;
    const cal = new Setting(el)
      .setName(has ? '캘린더 비밀 주소: 넣어 둠' : '캘린더 비밀 주소')
      .setDesc('iCal(.ics) 비밀 주소(https). 이 기기의 비밀 저장소에만 두고, 다음 일정은 옆 패널에만 보여요. place로 보내지 않아요.');
    let typed = '';
    cal.addText((t) => {
      t.inputEl.type = 'password';
      t.inputEl.autocomplete = 'off';
      t.setPlaceholder(has ? '바꾸려면 새 주소' : 'https://…/basic.ics').onChange((v) => (typed = v));
    });
    cal.addButton((b) => b.setButtonText('저장').onClick(() => {
      if (!p.setCalendarUrl(typed)) return void new Notice('Brain Place: https로 시작하는 캘린더 주소만 쓸 수 있어요.');
      new Notice(typed.trim() === '' ? 'Brain Place: 캘린더 주소를 지웠어요.' : 'Brain Place: 캘린더 주소를 넣어 뒀어요.');
      this.display();
    }));
    if (has) cal.addButton((b) => b.setButtonText('지우기').onClick(() => {
      p.setCalendarUrl('');
      if (p.settings.freeTime) void p.turnFreeTimeOff().then(() => this.display());
      else this.display();
    }));
    new Setting(el)
      .setName('빈 시간을 place에 보내기')
      .setDesc(
        p.settings.freeTime
          ? `켜 둠. 다음 빈 시간의 시작·끝 시각만 15분마다 보내요(일정 제목·장소·주소는 안 가요).${p.free.sent ? ` 마지막으로 보낸 것: ${freeText(p.free.sent)}` : ''}${p.free.problem ? ` 지금은 보내지 않아요: ${p.free.problem}` : ''}`
          : '기본 꺼짐. 켜면 캘린더에서 다음 빈 시간(30분 이상)의 시작·끝만 계산해 미리 보여 주고, 확인하면 내 책상 컴퓨터에 보이게 보내요. 일정 제목·장소·주소는 보내지 않아요.',
      )
      .addToggle((t) => {
        t.setValue(p.settings.freeTime).setDisabled(!has && !p.settings.freeTime);
        t.onChange((on) => {
          if (on === p.settings.freeTime) return;
          if (on) {
            t.setValue(false); // on only after the preview is sent
            void p.turnFreeTimeOn(() => this.display());
          } else void p.turnFreeTimeOff().then(() => this.display());
        });
      });
  }
}
