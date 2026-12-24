// The side panel: time left, today's tasks, who is in, the next mokakko, start and end
// a focus; the next event from my own calendar (shown here only, never sent); the board's newest
// posts, each savable as a note. Built with Obsidian's DOM helpers only (no HTML strings): every
// name and line from the place is a text node.

import { ItemView, type WorkspaceLeaf } from 'obsidian';
import type { BoardPost, FocusProblem, Panel, PanelTask } from './core/api.ts';
import type { CalendarEvent } from './core/local.ts';

export const PANEL_VIEW = 'brain-place-panel';

/** What the panel asks of the plugin. */
export interface PanelHost {
  readonly connected: boolean;
  /** the place's page in the browser (never an obsidian:// link) */
  openOnSite(path: string): void;
  openSettings(): void;
  loadPanel(): Promise<{ ok: true; value: Panel } | { ok: false; error: string }>;
  loadPosts(): Promise<BoardPost[] | null>;
  /** null: no calendar address on this device; undefined: it could not be read */
  nextEvent(): Promise<CalendarEvent | null | undefined>;
  hasCalendar(): boolean;
  startFocus(minutes: number, task: { id: string } | { text: string; public: boolean }): Promise<string | null>;
  endFocus(): Promise<string | null>;
  sendTodosFromNote(): void;
  savePost(p: BoardPost): Promise<string>;
}

const REFRESH_MS = 30_000;

export const FOCUS_PROBLEM_TEXT: Record<FocusProblem, string> = {
  not_here: '먼저 place 방에 들어가 주세요.',
  not_seated: '내 의자나 열람실 자리에 앉아 주세요.',
  running: '모각코에 참여하고 있어서 따로 시작할 수 없어요.',
  not_running: '진행 중인 집중이 없어요.',
  unavailable: '지금은 집중을 쓸 수 없어요.',
};

const PHASE_TEXT: Record<string, string> = { focus: '집중', break: '쉬는 시간', wrap: '끝맺음', blocked: '막혔어요' };
const STATUS_TEXT: Record<string, string> = { focus: '집중 중', break: '쉬는 중', here: '방에 있음', blocked: '막혔어요', wrap: '끝맺는 중' };
const CATEGORY_TEXT: Record<string, string> = { notice: '공지', appointment: '약속', question: '질문', resource: '자료', talk: '이야기' };

function left(ms: number): string {
  if (ms <= 0) return '0:00';
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function clock(at: number, allDay = false): string {
  const f = new Intl.DateTimeFormat('ko-KR', allDay ? { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', weekday: 'short' } : { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return f.format(new Date(at)) + (allDay ? ' 하루 종일' : '');
}

export class PlacePanel extends ItemView {
  private readonly host: PanelHost;
  private data: Panel | null = null;
  private problem = '';
  private posts: BoardPost[] | null = null;
  private event: CalendarEvent | null | undefined = null;
  private note = '';
  private busy = false;
  private timeEl: HTMLElement | null = null;
  /** a load that comes back after a newer one changes nothing */
  private loads = 0;

  constructor(leaf: WorkspaceLeaf, host: PanelHost) {
    super(leaf);
    this.host = host;
  }

  getViewType(): string {
    return PANEL_VIEW;
  }
  getDisplayText(): string {
    return 'Brain Place';
  }
  getIcon(): string {
    return 'armchair';
  }

  async onOpen(): Promise<void> {
    this.render();
    void this.refresh();
    this.registerInterval(window.setInterval(() => this.tick(), 1000));
    this.registerInterval(window.setInterval(() => {
      if (document.visibilityState === 'visible') void this.refresh();
    }, REFRESH_MS));
  }

  /** Read everything again (after connecting, after an action, on the timer). */
  async refresh(): Promise<void> {
    const n = ++this.loads;
    if (!this.host.connected) {
      this.data = null;
      this.posts = null;
      this.problem = '';
    } else {
      const [p, posts] = await Promise.all([this.host.loadPanel(), this.host.loadPosts()]);
      if (n !== this.loads) return;
      if (p.ok) {
        this.data = p.value;
        this.problem = '';
      } else this.problem = p.error === 'unauthorized' ? 'place에서 연결이 끊겼어요. 설정에서 다시 연결해 주세요.' : 'place에 닿지 않아요. 잠시 뒤 다시 볼게요.';
      this.posts = posts;
    }
    const ev = this.host.hasCalendar() ? await this.host.nextEvent() : null;
    if (n !== this.loads) return;
    this.event = ev;
    this.render();
  }

  private tick(): void {
    const f = this.data?.focus;
    if (this.timeEl && f?.ends_at) this.timeEl.setText(left(f.ends_at - Date.now()));
  }

  private async act(run: () => Promise<string | null>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.note = '';
    this.render();
    try {
      this.note = (await run()) ?? '';
    } finally {
      this.busy = false;
    }
    await this.refresh();
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('brain-place-panel');
    this.timeEl = null;
    if (!this.host.connected) {
      root.createEl('p', { cls: 'brain-place-dim', text: 'place와 연결하면 내 집중, 할 일, 다음 모각코가 여기 보여요.' });
      const b = root.createEl('button', { cls: 'mod-cta', text: '설정에서 연결하기' });
      b.addEventListener('click', () => this.host.openSettings());
      this.calendarBlock(root);
      return;
    }
    if (this.problem) root.createEl('p', { cls: 'brain-place-warn', text: this.problem, attr: { role: 'alert' } });
    if (this.note) root.createEl('p', { cls: 'brain-place-note', text: this.note, attr: { role: 'status' } });
    const d = this.data;
    if (!d) {
      root.createEl('p', { cls: 'brain-place-dim', text: '불러오는 중…' });
      return;
    }
    this.focusBlock(root, d);
    this.tasksBlock(root, d.tasks);
    this.peopleBlock(root, d.people);
    this.nextBlock(root, d);
    this.calendarBlock(root);
    this.boardBlock(root);
  }

  private focusBlock(root: HTMLElement, d: Panel): void {
    const el = root.createDiv({ cls: 'brain-place-block', attr: { 'data-block': 'focus' } });
    el.createEl('h4', { text: '남은 시간' });
    const f = d.focus;
    if (f) {
      el.createDiv({ cls: 'brain-place-phase', text: PHASE_TEXT[f.phase] ?? f.phase });
      this.timeEl = el.createDiv({ cls: 'brain-place-time', text: f.ends_at ? left(f.ends_at - Date.now()) : '—' });
      if (f.task_text) el.createDiv({ cls: 'brain-place-dim', text: f.task_text });
      const end = el.createEl('button', { text: '집중 끝내기', attr: { 'data-action': 'end-focus' } });
      end.disabled = this.busy;
      end.addEventListener('click', () => void this.act(() => this.host.endFocus()));
      return;
    }
    el.createDiv({ cls: 'brain-place-dim', text: '지금은 집중하고 있지 않아요.' });
    const form = el.createDiv({ cls: 'brain-place-start' });
    const pick = form.createEl('select', { attr: { 'aria-label': '집중할 일' } });
    const open = d.tasks.filter((t) => !t.done);
    for (const t of open) pick.createEl('option', { value: `id:${t.id}`, text: t.text });
    pick.createEl('option', { value: 'text', text: '직접 적기' });
    const text = form.createEl('input', { type: 'text', attr: { placeholder: '무엇에 집중할까요?', maxlength: '120', 'aria-label': '직접 적는 할 일' } });
    const showText = () => text.toggleClass('is-hidden', pick.value !== 'text');
    pick.addEventListener('change', showText);
    showText();
    const minutes = form.createEl('select', { attr: { 'aria-label': '집중 시간' } });
    for (const m of [25, 50]) minutes.createEl('option', { value: String(m), text: `${m}분` });
    const go = form.createEl('button', { cls: 'mod-cta', text: '집중 시작', attr: { 'data-action': 'start-focus' } });
    go.disabled = this.busy;
    go.addEventListener('click', () => {
      const m = Number(minutes.value);
      if (pick.value === 'text') {
        const t = text.value.replace(/\s+/g, ' ').trim();
        if (!t) {
          this.note = '집중할 일을 적어 주세요.';
          this.render();
          return;
        }
        void this.act(() => this.host.startFocus(m, { text: t, public: false }));
      } else void this.act(() => this.host.startFocus(m, { id: pick.value.slice(3) }));
    });
    el.createDiv({ cls: 'brain-place-dim', text: 'place 방의 내 의자나 열람실 자리에 앉아 있을 때 시작돼요.' });
  }

  private tasksBlock(root: HTMLElement, tasks: PanelTask[]): void {
    const el = root.createDiv({ cls: 'brain-place-block', attr: { 'data-block': 'tasks' } });
    el.createEl('h4', { text: '오늘 할 것' });
    if (tasks.length === 0) el.createDiv({ cls: 'brain-place-dim', text: '아직 없어요.' });
    const ul = el.createEl('ul', { cls: 'brain-place-tasks' });
    for (const t of tasks) {
      const li = ul.createEl('li', { text: t.text });
      if (t.done) li.addClass('is-done');
      if (t.must) li.addClass('is-must');
    }
    const send = el.createEl('button', { text: '이 노트의 체크박스 보내기…', attr: { 'data-action': 'send-todos' } });
    send.addEventListener('click', () => this.host.sendTodosFromNote());
  }

  private peopleBlock(root: HTMLElement, people: Panel['people']): void {
    const el = root.createDiv({ cls: 'brain-place-block', attr: { 'data-block': 'people' } });
    el.createEl('h4', { text: '지금 있는 사람' });
    if (people.length === 0) {
      el.createDiv({ cls: 'brain-place-dim', text: '방에 다른 사람이 없거나, 내가 방에 없어요.' });
      return;
    }
    const ul = el.createEl('ul', { cls: 'brain-place-people' });
    for (const p of people) ul.createEl('li', { text: p.status ? `${p.name} · ${STATUS_TEXT[p.status] ?? p.status}` : p.name });
  }

  private nextBlock(root: HTMLElement, d: Panel): void {
    const el = root.createDiv({ cls: 'brain-place-block', attr: { 'data-block': 'next' } });
    el.createEl('h4', { text: '다음 모각코' });
    const n = d.next;
    if (!n) {
      el.createDiv({ cls: 'brain-place-dim', text: '잡힌 약속이 없어요.' });
      return;
    }
    el.createDiv({ text: n.topic });
    el.createDiv({ cls: 'brain-place-dim', text: `${clock(n.occurrence_at)}${n.joined ? ' · 참여해요' : ''}` });
    if (n.post_id) {
      const b = el.createEl('button', { text: '게시판에서 보기', attr: { 'data-action': 'open-appointment' } });
      b.addEventListener('click', () => this.host.openOnSite(`/board/${encodeURIComponent(n.post_id ?? '')}`));
    }
  }

  private calendarBlock(root: HTMLElement): void {
    if (!this.host.hasCalendar()) return;
    const el = root.createDiv({ cls: 'brain-place-block', attr: { 'data-block': 'calendar' } });
    el.createEl('h4', { text: '내 다음 일정' });
    const e = this.event;
    if (e === undefined) el.createDiv({ cls: 'brain-place-warn', text: '캘린더를 읽지 못했어요. 설정의 주소를 확인해 주세요.' });
    else if (e === null) el.createDiv({ cls: 'brain-place-dim', text: '다가오는 일정이 없어요.' });
    else if (e.unknown) el.createDiv({ cls: 'brain-place-warn', attr: { 'data-uncertain': '' }, text: '확실하지 않음: 캘린더의 일정 하나를 읽지 못해 다음 일정을 알 수 없어요.' });
    else {
      el.createDiv({ text: e.title });
      el.createDiv({ cls: 'brain-place-dim', text: clock(e.start, e.allDay) });
      if (e.uncertain) el.createDiv({ cls: 'brain-place-warn', attr: { 'data-uncertain': '' }, text: '확실하지 않음: 캘린더의 일정 하나를 읽지 못해, 더 이른 일정이 빠졌을 수 있어요.' });
    }
    el.createDiv({ cls: 'brain-place-dim', text: '이 기기에서만 보여요. place로 보내지 않아요.' });
  }

  private boardBlock(root: HTMLElement): void {
    const el = root.createDiv({ cls: 'brain-place-block', attr: { 'data-block': 'board' } });
    el.createEl('h4', { text: '게시판' });
    if (this.posts === null) {
      el.createDiv({ cls: 'brain-place-dim', text: '게시판을 읽지 못했어요.' });
      return;
    }
    if (this.posts.length === 0) el.createDiv({ cls: 'brain-place-dim', text: '아직 글이 없어요.' });
    const ul = el.createEl('ul', { cls: 'brain-place-posts' });
    for (const p of this.posts.slice(0, 6)) {
      const li = ul.createEl('li', { attr: { 'data-post': p.id } });
      if (p.unread) li.addClass('is-unread');
      li.createSpan({ cls: 'brain-place-dim', text: `${CATEGORY_TEXT[p.category] ?? ''} ` });
      const t = li.createEl('a', { text: p.title, href: '#' });
      t.addEventListener('click', (ev) => {
        ev.preventDefault();
        this.host.openOnSite(`/board/${encodeURIComponent(p.id)}`);
      });
      const save = li.createEl('button', { cls: 'brain-place-small', text: '노트로', attr: { 'data-action': 'save-post', 'aria-label': `${p.title} 노트로 저장` } });
      save.addEventListener('click', () => void this.act(() => this.host.savePost(p)));
    }
    const more = el.createEl('button', { text: '게시판 열기', attr: { 'data-action': 'open-board' } });
    more.addEventListener('click', () => this.host.openOnSite('/board'));
  }
}
