// Previews before anything leaves the vault: the person picks, sees exactly what
// goes, then sends. Nothing is sent from a note without passing through one of these.

import { App, Modal, Notice } from 'obsidian';
import type { BoardCategory, Placement, TodoItem } from './core/api.ts';
import { learningLine, shelfLink, type Checkbox } from './core/local.ts';

export const TODOS_MAX = 50;
export const MUST_MAX = 3;

/** Checkboxes of the open note → today's tasks. `send` answers the line to show (done or why not). */
export class TodoModal extends Modal {
  private readonly boxes: Checkbox[];
  private readonly send: (items: TodoItem[]) => Promise<{ ok: boolean; text: string }>;
  private picked = new Set<number>();
  private must = new Set<number>();
  private message = '';
  private sending = false;

  constructor(app: App, boxes: Checkbox[], send: (items: TodoItem[]) => Promise<{ ok: boolean; text: string }>) {
    super(app);
    this.boxes = boxes;
    this.send = send;
    for (const b of boxes) if (b.must) this.must.add(b.line);
  }

  onOpen(): void {
    this.titleEl.setText('오늘 할 일로 보내기');
    this.draw();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private items(): TodoItem[] {
    return this.boxes.filter((b) => this.picked.has(b.line)).map((b) => ({ text: b.text, priority: this.must.has(b.line) }));
  }

  private draw(): void {
    const el = this.contentEl;
    el.empty();
    el.addClass('brain-place-modal');
    if (this.boxes.length === 0) {
      el.createEl('p', { text: '이 노트에 아직 안 한 체크박스(- [ ] …)가 없어요.' });
      return;
    }
    el.createEl('p', { cls: 'brain-place-dim', text: '보낼 줄을 고르세요. 고른 줄의 글자만 place로 가요. 노트의 다른 내용, 노트 이름은 가지 않아요.' });
    const list = el.createEl('ul', { cls: 'brain-place-pick' });
    for (const b of this.boxes) {
      const li = list.createEl('li');
      const id = `bp-todo-${b.line}`;
      const box = li.createEl('input', { type: 'checkbox', attr: { id, 'data-line': String(b.line) } });
      box.checked = this.picked.has(b.line);
      box.addEventListener('change', () => {
        if (box.checked) this.picked.add(b.line);
        else this.picked.delete(b.line);
        this.message = '';
        this.draw();
      });
      li.createEl('label', { text: b.text, attr: { for: id } });
      const must = li.createEl('button', { cls: 'brain-place-small', text: this.must.has(b.line) ? '꼭 ✓' : '꼭', attr: { 'aria-pressed': String(this.must.has(b.line)), 'data-must': String(b.line), 'aria-label': `${b.text} 꼭 할 것` } });
      must.addEventListener('click', () => {
        if (this.must.has(b.line)) this.must.delete(b.line);
        else this.must.add(b.line);
        this.draw();
      });
    }
    const items = this.items();
    const musts = items.filter((i) => i.priority).length;
    // the preview: exactly what goes
    const pre = el.createDiv({ cls: 'brain-place-preview', attr: { 'data-preview': 'todos' } });
    pre.createEl('h4', { text: `보낼 줄 ${items.length}개` });
    if (items.length === 0) pre.createDiv({ cls: 'brain-place-dim', text: '아직 고른 줄이 없어요.' });
    const ol = pre.createEl('ol');
    for (const i of items) ol.createEl('li', { text: i.priority ? `${i.text} (꼭)` : i.text });
    let why = '';
    if (items.length > TODOS_MAX) why = `한 번에 ${TODOS_MAX}개까지 보낼 수 있어요.`;
    else if (musts > MUST_MAX) why = `'꼭 할 것'은 하루 ${MUST_MAX}개까지예요.`;
    if (why) el.createEl('p', { cls: 'brain-place-warn', text: why });
    if (this.message) el.createEl('p', { cls: this.message.startsWith('✓') ? 'brain-place-note' : 'brain-place-warn', text: this.message, attr: { role: 'status' } });
    const row = el.createDiv({ cls: 'modal-button-container' });
    const go = row.createEl('button', { cls: 'mod-cta', text: `보내기 (${items.length}개)`, attr: { 'data-action': 'send' } });
    go.disabled = this.sending || items.length === 0 || why !== '';
    go.addEventListener('click', () => void this.go());
    row.createEl('button', { text: '닫기' }).addEventListener('click', () => this.close());
  }

  private async go(): Promise<void> {
    const items = this.items();
    if (this.sending || items.length === 0) return;
    this.sending = true;
    this.draw();
    const r = await this.send(items);
    this.sending = false;
    this.message = r.ok ? `✓ ${r.text}` : r.text;
    if (r.ok) this.picked.clear();
    this.draw();
  }
}

const POST_TITLE_MAX = 80;
const POST_BODY_MAX = 10000;
export const POST_CATEGORIES: { value: BoardCategory; text: string }[] = [
  { value: 'question', text: '질문' },
  { value: 'resource', text: '자료' },
  { value: 'talk', text: '이야기' },
];

/** What leaves the note, per placement (the same shapes the site sends). */
export type PostDraft = { category: BoardCategory; placement: Placement; title: string; body: string };
export type PostSend = (draft: PostDraft) => Promise<{ ok: boolean; text: string }>;

export const PLACEMENTS: { value: Placement; text: string; button: string }[] = [
  { value: 'board', text: '게시판', button: '게시판에 올리기' },
  { value: 'learning', text: '배운 것 벽 (한 줄)', button: '배운 것 벽에 붙이기' },
  { value: 'bookshelf', text: '라운지 책장 (링크)', button: '책장에 꽂기' },
];

/** A chosen part of a note → the board, the learning wall or the lounge bookshelf, after a
 *  preview of exactly what goes: the board takes the text, the wall its first line, the shelf a
 *  link and its title — nothing else of the selection. */
export class PostModal extends Modal {
  private readonly body: string;
  private readonly send: PostSend;
  private placement: Placement = 'board';
  private category: BoardCategory = 'resource';
  private title: string;
  private shelfTitle: string;
  private readonly line: string;
  private readonly link: { title: string; url: string } | null;
  private message = '';
  private sending = false;
  private done = false;

  constructor(app: App, selection: string, send: PostSend) {
    super(app);
    this.body = selection.replace(/\r\n?/g, '\n').trim();
    this.send = send;
    const first = this.body.split('\n')[0]?.replace(/^#+\s*/, '').trim() ?? '';
    this.title = Array.from(first).slice(0, POST_TITLE_MAX).join('');
    this.line = learningLine(this.body);
    this.link = shelfLink(this.body);
    this.shelfTitle = this.link?.title ?? '';
  }

  onOpen(): void {
    this.titleEl.setText('place에 올리기');
    this.draw();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  /** null when this placement has nothing it can take from the selection. */
  draft(): PostDraft | null {
    if (this.placement === 'learning') return this.line ? { category: 'talk', placement: 'learning', title: '배운 것', body: this.line } : null;
    if (this.placement === 'bookshelf') return this.link ? { category: 'resource', placement: 'bookshelf', title: this.shelfTitle.replace(/\s+/g, ' ').trim(), body: this.link.url } : null;
    return { category: this.category, placement: 'board', title: this.title.replace(/\s+/g, ' ').trim(), body: this.body };
  }

  private draw(): void {
    const el = this.contentEl;
    el.empty();
    el.addClass('brain-place-modal');
    if (this.body === '') {
      el.createEl('p', { text: '올릴 부분을 노트에서 먼저 골라(선택해) 주세요.' });
      return;
    }
    const where = el.createEl('select', { attr: { 'aria-label': '어디에', 'data-field': 'placement' } });
    for (const p of PLACEMENTS) where.createEl('option', { value: p.value, text: p.text });
    where.value = this.placement;
    where.disabled = this.sending || this.done;
    where.addEventListener('change', () => {
      this.placement = where.value as Placement;
      this.message = '';
      this.draw();
    });
    const d = this.draft();
    const pre = el.createDiv({ cls: 'brain-place-preview', attr: { 'data-preview': 'post' } });
    let blocked = d === null;
    if (this.placement === 'board') {
      const cat = el.createEl('select', { attr: { 'aria-label': '분류', 'data-field': 'category' } });
      for (const c of POST_CATEGORIES) cat.createEl('option', { value: c.value, text: c.text });
      cat.value = this.category;
      cat.addEventListener('change', () => (this.category = cat.value as BoardCategory));
      const title = el.createEl('input', { type: 'text', attr: { 'aria-label': '제목', 'data-field': 'title', maxlength: String(POST_TITLE_MAX), placeholder: '제목' } });
      title.value = this.title;
      title.addEventListener('input', () => (this.title = title.value));
      el.appendChild(pre);
      pre.createEl('h4', { text: '올라갈 내용 (그대로)' });
      pre.createEl('pre', { text: this.body });
      const n = Array.from(this.body).length;
      if (n > POST_BODY_MAX) {
        blocked = true;
        el.createEl('p', { cls: 'brain-place-warn', text: `본문은 ${POST_BODY_MAX}자까지예요 (지금 ${n}자).` });
      }
      el.createEl('p', { cls: 'brain-place-dim', text: '그림은 올라가지 않아요. 고른 글자만 게시판에 올라가요.' });
    } else if (this.placement === 'learning') {
      el.appendChild(pre);
      pre.createEl('h4', { text: '벽에 붙을 한 줄 (그대로)' });
      if (d) pre.createEl('pre', { text: d.body });
      el.createEl('p', { cls: 'brain-place-dim', text: d ? '고른 부분의 첫 줄만 붙어요(120자까지). 나머지 줄은 가지 않아요.' : '고른 부분에 글자가 없어요.' });
    } else {
      if (this.link) {
        const title = el.createEl('input', { type: 'text', attr: { 'aria-label': '책 제목', 'data-field': 'shelf-title', maxlength: '120', placeholder: '책장에 보일 제목' } });
        title.value = this.shelfTitle;
        title.addEventListener('input', () => (this.shelfTitle = title.value));
      }
      el.appendChild(pre);
      pre.createEl('h4', { text: '책장에 꽂힐 링크 (그대로)' });
      if (d) pre.createEl('pre', { text: d.body });
      el.createEl('p', { cls: 'brain-place-dim', text: d ? '링크와 제목만 가요. 고른 부분의 다른 글자는 가지 않아요.' : '고른 부분에 http(s) 링크가 없어요. 링크가 든 줄을 골라 주세요.' });
    }
    if (this.message) el.createEl('p', { cls: this.done ? 'brain-place-note' : 'brain-place-warn', text: this.message, attr: { role: 'status' } });
    const row = el.createDiv({ cls: 'modal-button-container' });
    const label = PLACEMENTS.find((p) => p.value === this.placement)?.button ?? '올리기';
    const go = row.createEl('button', { cls: 'mod-cta', text: label, attr: { 'data-action': 'post' } });
    go.disabled = this.sending || this.done || blocked;
    go.addEventListener('click', () => void this.go());
    row.createEl('button', { text: '닫기' }).addEventListener('click', () => this.close());
  }

  private async go(): Promise<void> {
    const d = this.draft();
    if (!d) return;
    if (!d.title) {
      this.message = '제목을 적어 주세요.';
      return this.draw();
    }
    this.sending = true;
    this.draw();
    const r = await this.send(d);
    this.sending = false;
    this.done = r.ok;
    this.message = r.text;
    this.draw();
  }
}

/**
 * Q-012: my next free time, before it goes. Exactly what goes is shown — its start and end — and that
 * nothing else of the calendar does. `send` answers the line to show.
 */
export class FreeTimeModal extends Modal {
  private readonly shown: string;
  private readonly send: (() => Promise<{ ok: boolean; text: string }>) | null;
  /** set: nothing can go (the calendar could not be read for sure), and this says why */
  private readonly why: string;

  constructor(app: App, shown: string, send: (() => Promise<{ ok: boolean; text: string }>) | null, why = '') {
    super(app);
    this.shown = shown;
    this.send = send;
    this.why = why;
  }

  onOpen(): void {
    const el = this.contentEl;
    el.empty();
    el.addClass('brain-place-modal');
    const send = this.send;
    if (!send || this.why) {
      el.createEl('h3', { text: '빈 시간을 보내지 않았어요' });
      el.createEl('p', { text: this.why, attr: { 'data-free-why': '' } });
      el.createEl('p', { cls: 'brain-place-dim', text: '틀린 빈 시간을 보내지 않으려고, 캘린더를 확실히 읽을 수 없으면 아무것도 보내지 않아요. 지금은 반복 규칙 중 DAILY·WEEKLY·MONTHLY·YEARLY(요일·날짜·몇째 요일, 끝 날짜·횟수, 빠진 날·옮긴 회차)를 읽어요.' });
      const row = el.createDiv({ cls: 'brain-place-actions' });
      row.createEl('button', { text: '닫기', attr: { 'data-action': 'cancel' } }).addEventListener('click', () => this.close());
      return;
    }
    el.createEl('h3', { text: '빈 시간을 place에 보낼까요?' });
    el.createEl('p', { text: `보낼 것: ${this.shown}` });
    el.createEl('p', { cls: 'brain-place-dim', text: '시작과 끝 시각만 가요. 일정 제목·장소·주소·참석자는 가지 않아요. 내 책상 컴퓨터에만 보이고, 켜 둔 동안 15분마다 같은 방식으로 새로 계산해 보내요. 끄면 place에서 바로 지워요.' });
    const status = el.createEl('p', { cls: 'brain-place-dim' });
    const row = el.createDiv({ cls: 'brain-place-actions' });
    const go = row.createEl('button', { text: '보내기', cls: 'mod-cta', attr: { 'data-action': 'send-free' } });
    const no = row.createEl('button', { text: '보내지 않기', attr: { 'data-action': 'cancel' } });
    no.addEventListener('click', () => this.close());
    go.addEventListener('click', () => {
      go.disabled = true;
      void send().then((r) => {
        // done: closed at once (a timer can wait long in a window in the background), said in a notice
        if (r.ok) {
          new Notice(`Brain Place: ${r.text}`);
          this.close();
          return;
        }
        status.setText(r.text);
        go.disabled = false;
      });
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
