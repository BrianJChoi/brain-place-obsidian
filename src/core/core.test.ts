import assert from 'node:assert/strict';
import test from 'node:test';

import { cleanLabel, cleanOrigin, PlaceApi, VAULT_ID } from './api.ts';
import { FakePlace, MemoryVault } from './fakes.ts';
import { appendOnce, DEFAULT_FORMAT, endMarkerOf, markerOf, notePath, placeRecord, renderBlock, renderWrap, wallClock, wrapMarkerOf } from './format.ts';
import { lines, readRecord } from './record.ts';
import { Sync } from './sync.ts';
import { writeRecord } from './writer.ts';
import { keyFor } from '../keys.ts';

// no wait after a new note in the tests; the one test about the wait sets its own
Sync.settleMs = 0;

// 2026-12-24 14:00 and 14:25 in Seoul
const START = Date.UTC(2026, 11, 24, 5, 0);
const END = Date.UTC(2026, 11, 24, 5, 25);
const VID = '3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f';

const raw = {
  id: 41,
  started_at: START,
  ended_at: END,
  focus_ms: 25 * 60000,
  task_text: '플러그인 뼈대',
  result_text: '- 기록 쓰기\n- 열쇠는 SecretStorage\n\n가짜 서버',
  outcome: 'continue',
  next_text: '옆 패널',
};
const rec = () => {
  const r = readRecord(raw);
  assert.ok(r);
  return r;
};

test('reads a record field by field and drops what does not fit', () => {
  assert.equal(readRecord({ ...raw, id: 'x/../y' }), null);
  assert.equal(readRecord({ ...raw, ended_at: START - 1 }), null);
  assert.equal(readRecord(null), null);
  const r = readRecord({ ...raw, outcome: 'weird', task_text: 'a\u0007b‮ c', session_id: 3 });
  assert.ok(r);
  assert.equal(r.outcome, null);
  assert.equal(r.task_text, 'a b c');
  assert.equal(r.kind, 'mokakko');
  assert.equal(rec().id, '41');
  assert.deepEqual(lines('\n\n a \n\n b \n'), ['a', '', 'b']);
  assert.equal(lines(Array.from({ length: 15 }, (_, i) => `l${i}`).join('\n')).length, 10);
});

test('the day and times are read in the place time zone', () => {
  assert.deepEqual(wallClock(END, 'Asia/Seoul'), { date: '2026-12-24', time: '14:25' });
  // 23:50 UTC on the 23rd is already the 24th in Seoul
  assert.equal(wallClock(Date.UTC(2026, 11, 23, 23, 50), 'Asia/Seoul').date, '2026-12-24');
  const p = notePath(DEFAULT_FORMAT, rec());
  assert.deepEqual(p, { folder: '모각코', path: '모각코/2026-12-24 모각코.md' });
});

test('folder and file name settings that could leave the vault are refused', () => {
  for (const folder of ['../out', 'a/../b', '.obsidian', 'a//b', 'x:y']) {
    assert.deepEqual(notePath({ ...DEFAULT_FORMAT, folder }, rec()), { error: 'bad_folder' }, folder);
  }
  for (const fileName of ['a/b', '', '.hidden', 'a:b']) {
    assert.deepEqual(notePath({ ...DEFAULT_FORMAT, fileName }, rec()), { error: 'bad_name' }, fileName);
  }
  assert.deepEqual(notePath({ ...DEFAULT_FORMAT, folder: '' }, rec()), { folder: '', path: '2026-12-24 모각코.md' });
  assert.deepEqual(notePath({ ...DEFAULT_FORMAT, folder: '/일지/모각코/' }, rec()), { folder: '일지/모각코', path: '일지/모각코/2026-12-24 모각코.md' });
});

test('the block: marker first, each "한 것" line one bullet, empty lines left out', () => {
  const b = renderBlock(DEFAULT_FORMAT, rec());
  assert.equal(
    b,
    [
      markerOf('41'),
      '### 14:00–14:25 집중 (25분)',
      '- 할 것: 플러그인 뼈대',
      '- 한 것:',
      '  - 기록 쓰기',
      '  - 열쇠는 SecretStorage',
      '  - 가짜 서버',
      '- 상태: 이어서',
      '- 다음 할 것: 옆 패널',
    ].join('\n'),
  );
  const bare = renderBlock(DEFAULT_FORMAT, { ...rec(), result_text: '', next_text: '', outcome: null });
  assert.ok(!bare.includes('- 다음 할 것:'));
  assert.ok(!bare.includes('- 상태:'));
  assert.ok(!bare.includes('  - '));
  const own = renderBlock({ ...DEFAULT_FORMAT, template: '* {{start}} {{task}} → {{outcome}} {{unknown}}' }, rec());
  assert.equal(own, `${markerOf('41')}\n* 14:00 플러그인 뼈대 → 이어서 {{unknown}}`);
});

test('appending keeps every byte before it and adds a record once', () => {
  const before = '---\ndate: x\n---\n# 내 노트\n손으로 쓴 줄';
  const once = appendOnce(before, '41', 'BLOCK');
  assert.ok(once.startsWith(before));
  assert.equal(appendOnce(once, '41', 'BLOCK'), once);
  // id 4 is not id 41
  assert.notEqual(appendOnce(once, '4', 'OTHER'), once);
});

test('writes a new note with properties, then only appends', async () => {
  const v = new MemoryVault();
  const w = await writeRecord(v, DEFAULT_FORMAT, rec());
  assert.deepEqual(w, { ok: true, path: '모각코/2026-12-24 모각코.md', added: true, change: 'added', created: true });
  const text = v.files.get('모각코/2026-12-24 모각코.md') ?? '';
  assert.ok(text.startsWith('---\ndate: 2026-12-24\ntags:\n  - 모각코\n---\n'));
  v.files.set('모각코/2026-12-24 모각코.md', `${text}\n내가 덧붙인 생각\n`);
  const again = await writeRecord(v, DEFAULT_FORMAT, rec());
  assert.deepEqual(again, { ok: true, path: '모각코/2026-12-24 모각코.md', added: false, change: 'same', created: false });
  assert.equal(v.files.get('모각코/2026-12-24 모각코.md'), `${text}\n내가 덧붙인 생각\n`);
});

test('two writes of one record at the same moment leave one entry', async () => {
  const v = new MemoryVault();
  const [a, b] = await Promise.all([writeRecord(v, DEFAULT_FORMAT, rec()), writeRecord(v, DEFAULT_FORMAT, rec())]);
  assert.ok(a.ok && b.ok);
  const text = v.files.get('모각코/2026-12-24 모각코.md') ?? '';
  assert.equal(text.split(markerOf('41')).length - 1, 1);
});

test('something of another kind at the path stops the write', async () => {
  const v = new MemoryVault();
  v.files.set('모각코', 'a file named like the folder');
  assert.deepEqual(await writeRecord(v, DEFAULT_FORMAT, rec()), { ok: false, path: '모각코', error: 'folder_is_file' });
  const v2 = new MemoryVault();
  v2.folders.add('모각코');
  v2.folders.add('모각코/2026-12-24 모각코.md');
  assert.deepEqual(await writeRecord(v2, DEFAULT_FORMAT, rec()), { ok: false, path: '모각코/2026-12-24 모각코.md', error: 'note_is_folder' });
  assert.equal(v2.files.size, 0);
});

test('only loopback may use http; other addresses must be https origins', () => {
  assert.equal(cleanOrigin('https://place.braintrinity.com/'), 'https://place.braintrinity.com');
  assert.equal(cleanOrigin('http://127.0.0.1:8123'), 'http://127.0.0.1:8123');
  assert.equal(cleanOrigin('http://place.braintrinity.com'), null);
  assert.equal(cleanOrigin('https://place.braintrinity.com/api'), null);
  assert.equal(cleanOrigin('https://u:p@example.test'), null);
  assert.equal(cleanOrigin('not a url'), null);
});

test('sync writes what ended while closed, acks after saving, and a lost ack writes nothing twice', async () => {
  const place = new FakePlace();
  place.pending = [{ ...raw, id: 42, started_at: END + 60000, ended_at: END + 120000 }, raw];
  place.loseAcks = true;
  const v = new MemoryVault();
  let token: string | null = place.token;
  const sync = new Sync(new PlaceApi(place.http, 'http://127.0.0.1:1', () => token), v, () => DEFAULT_FORMAT);
  assert.deepEqual(await sync.run(), { written: 2, already: 0 });
  const text = v.files.get('모각코/2026-12-24 모각코.md') ?? '';
  // oldest first
  assert.ok(text.indexOf(markerOf('41')) < text.indexOf(markerOf('42')));
  const acks = place.calls.filter((c) => c.url.endsWith('/ack'));
  assert.deepEqual(JSON.parse(acks[0]?.body ?? ''), { records: [{ id: '41', revision: 1 }, { id: '42', revision: 1 }] });
  // plugin off and on: the server still lists both, the note keeps one of each
  assert.deepEqual(await sync.run(), { written: 0, already: 2 });
  assert.equal(v.files.get('모각코/2026-12-24 모각코.md'), text);
  place.loseAcks = false;
  await sync.run();
  assert.deepEqual(place.pending, []);
  token = null;
  assert.deepEqual(await sync.run(), { written: 0, already: 0, unauthorized: true });
});

test('a failed write is not acknowledged and stops the run', async () => {
  const place = new FakePlace();
  place.pending = [raw];
  const v = new MemoryVault();
  v.files.set('모각코', 'in the way');
  const sync = new Sync(new PlaceApi(place.http, 'http://127.0.0.1:1', () => place.token), v, () => DEFAULT_FORMAT);
  assert.deepEqual(await sync.run(), { written: 0, already: 0, stopped: { error: 'folder_is_file', path: '모각코' } });
  assert.equal(place.calls.filter((c) => c.url.endsWith('/ack')).length, 0);
  assert.equal(place.pending.length, 1);
});

test('runs asked for during a run join it and one more follows', async () => {
  const place = new FakePlace();
  place.pending = [raw];
  const v = new MemoryVault();
  const sync = new Sync(new PlaceApi(place.http, 'http://127.0.0.1:1', () => place.token), v, () => DEFAULT_FORMAT);
  const [a, b] = await Promise.all([sync.run(), sync.run()]);
  assert.equal(a, b);
  assert.equal(place.calls.filter((c) => c.url.endsWith('/records')).length, 2);
  assert.equal((v.files.get('모각코/2026-12-24 모각코.md') ?? '').split(markerOf('41')).length - 1, 1);
});

test('connect: start checks the browser page is the place, poll reads each state', async () => {
  const place = new FakePlace();
  const api = new PlaceApi(place.http, 'http://127.0.0.1:1', () => null);
  const s = await api.connectStart('맥북', VID);
  assert.ok(s.ok);
  assert.deepEqual(place.vaults, [VID]);
  assert.equal(s.value.user_code, 'KBQF-7M2X');
  assert.deepEqual(await api.connectPoll(s.value.device_code), { ok: true, value: { status: 'pending' } });
  assert.deepEqual(await api.connectPoll(s.value.device_code), { ok: true, value: { status: 'approved', token: place.token } });
  assert.deepEqual(await api.connectPoll('wrong'), { ok: false, error: 'expired', code: 'expired' });
  const evil = new PlaceApi(async () => ({ status: 201, json: { device_code: 'd', user_code: 'u', verify_url: 'https://elsewhere.example/x', expires_in: 600, interval: 2 } }), 'http://127.0.0.1:1', () => null);
  assert.deepEqual(await evil.connectStart('', VID), { ok: false, error: 'bad_reply' });
  const down = new PlaceApi(async () => {
    throw new Error('net');
  }, 'http://127.0.0.1:1', () => 't');
  assert.deepEqual(await down.records(), { ok: false, error: 'offline' });
});

// ---- connection edge cases

test('a kept key is handed out only for the address that gave it', () => {
  const kept = JSON.stringify({ origin: 'https://place.braintrinity.com', token: 'plp_x' });
  assert.equal(keyFor(kept, 'https://place.braintrinity.com'), 'plp_x');
  assert.equal(keyFor(kept, 'https://elsewhere.example.com'), null);
  assert.equal(keyFor(kept, 'https://place.braintrinity.com:8443'), null);
  assert.equal(keyFor('plp_bare_key_from_before', 'https://place.braintrinity.com'), null);
  assert.equal(keyFor(JSON.stringify({ origin: 'https://place.braintrinity.com', token: '' }), 'https://place.braintrinity.com'), null);
});

test('a run that is no longer current writes nothing after a held answer, and acks nothing', async () => {
  const place = new FakePlace();
  place.pending = [{ ...raw, id: 61 }];
  const v = new MemoryVault();
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const http: typeof place.http = async (req) => {
    if (new URL(req.url).pathname === '/api/plugin/records') await held;
    return place.http(req);
  };
  let current = true;
  const sync = new Sync(new PlaceApi(http, 'http://127.0.0.1:1', () => place.token), v, () => DEFAULT_FORMAT, () => current);
  const run = sync.run();
  await new Promise((r) => setTimeout(r, 0));
  current = false; // disconnected while the list was on its way
  release();
  const r = await run;
  assert.equal(r.stopped?.error, 'cancelled');
  assert.equal(r.written, 0);
  assert.equal(v.files.size, 0);
  assert.equal(place.calls.filter((c) => c.url.endsWith('/ack')).length, 0);
});

test('times outside Date are refused, and a run that throws does not hold the next back', async () => {
  assert.equal(readRecord({ ...raw, ended_at: 8.7e15 }), null);
  assert.equal(readRecord({ ...raw, started_at: 8.7e15 }), null);
  const place = new FakePlace();
  place.pending = [{ ...raw, id: 62 }];
  const v = new MemoryVault();
  let boom = true;
  // what an out-of-range time did before: the note path threw outside the writer's own catch
  const format = () => {
    if (boom) throw new RangeError('Invalid time value');
    return DEFAULT_FORMAT;
  };
  const sync = new Sync(new PlaceApi(place.http, 'http://127.0.0.1:1', () => place.token), v, format);
  const first = await sync.run();
  assert.ok(first.stopped);
  boom = false;
  const second = await sync.run();
  assert.equal(second.written, 1);
  assert.equal(place.calls.filter((c) => c.url.endsWith('/records')).length, 2);
});

// ---- connection edge cases

test('a write waiting on its folder hands nothing more to the vault once the connection ends', async () => {
  const v = new MemoryVault();
  let release!: () => void;
  const folderMade = new Promise<void>((r) => (release = r));
  const steps: string[] = [];
  const vault = {
    kind: (p: string) => v.kind(p),
    createFolder: async (p: string) => {
      steps.push(`folder ${p}`);
      await folderMade;
      return v.createFolder(p);
    },
    create: (p: string, t: string) => (steps.push(`create ${p}`), v.create(p, t)),
    process: (p: string, fn: (t: string) => string) => (steps.push(`process ${p}`), v.process(p, fn)),
    read: (p: string) => v.read(p),
  };
  let current = true;
  const rec = readRecord({ ...raw, id: 71 })!;
  const w = writeRecord(vault, DEFAULT_FORMAT, rec, () => current);
  await new Promise((r) => setTimeout(r, 0));
  current = false; // disconnected while the folder was being made
  release();
  assert.deepEqual(await w, { ok: false, error: 'cancelled' });
  assert.deepEqual(steps, ['folder 모각코']);
  assert.equal(v.files.size, 0);
});

test('an append the vault runs late changes nothing once the connection has ended', async () => {
  const v = new MemoryVault();
  await v.createFolder('모각코');
  await v.create('모각코/2026-12-24 모각코.md', '# 오늘\n');
  let release!: () => void;
  const later = new Promise<void>((r) => (release = r));
  const vault = {
    kind: (p: string) => v.kind(p),
    createFolder: (p: string) => v.createFolder(p),
    create: (p: string, t: string) => v.create(p, t),
    // handed over now, run after the connection ended
    process: async (p: string, fn: (t: string) => string) => {
      await later;
      return v.process(p, fn);
    },
  read: (p: string) => v.read(p),
  };
  let current = true;
  const w = writeRecord(vault, DEFAULT_FORMAT, readRecord({ ...raw, id: 72 })!, () => current);
  await new Promise((r) => setTimeout(r, 0));
  current = false;
  release();
  assert.deepEqual(await w, { ok: false, error: 'cancelled' });
  assert.equal(v.files.get('모각코/2026-12-24 모각코.md'), '# 오늘\n');
});

// ---- plugin contract

test('connect sends the vault id and a clean label; a vault id that is not one is never sent', async () => {
  const place = new FakePlace();
  const api = new PlaceApi(place.http, 'http://127.0.0.1:1', () => null);
  assert.deepEqual(await api.connectStart('맥북', 'not-a-uuid'), { ok: false, error: 'bad_request' });
  assert.equal(place.calls.length, 0);
  assert.equal(cleanLabel('  맥북\n\u202e 프로  '), '맥북 프로');
  assert.equal(cleanLabel('가'.repeat(30)), '가'.repeat(24));
  assert.equal(cleanLabel(' \n '), '옵시디언');
  assert.ok(VAULT_ID.test(crypto.randomUUID()));
});

test('an ack refused because a record went away acknowledges only those still waiting', async () => {
  const place = new FakePlace();
  place.pending = [raw, { ...raw, id: 42, started_at: END + 60000, ended_at: END + 120000 }];
  place.gone.add('41');
  const v = new MemoryVault();
  const sync = new Sync(new PlaceApi(place.http, 'http://127.0.0.1:1', () => place.token), v, () => DEFAULT_FORMAT);
  assert.deepEqual(await sync.run(), { written: 2, already: 0 });
  const acks = place.calls.filter((c) => c.url.endsWith('/ack')).map((c) => JSON.parse(c.body ?? '').records.map((x: { id: string }) => x.id));
  assert.deepEqual(acks, [['41', '42'], ['42']]);
  assert.ok(place.calls.some((c) => c.url.endsWith('/records/check')));
  assert.deepEqual([...place.confirmed], ['42']);
  // all gone: nothing to acknowledge again, and the run is fine
  const p2 = new FakePlace();
  p2.pending = [raw];
  p2.gone.add('41');
  const s2 = new Sync(new PlaceApi(p2.http, 'http://127.0.0.1:1', () => p2.token), new MemoryVault(), () => DEFAULT_FORMAT);
  assert.deepEqual(await s2.run(), { written: 1, already: 0 });
  assert.equal(p2.calls.filter((c) => c.url.endsWith('/ack')).length, 1);
});

test('panel and board answers are read field by field; text stays text', async () => {
  const place = new FakePlace();
  const api = new PlaceApi(place.http, 'http://127.0.0.1:1', () => place.token);
  place.panelReply = {
    date: '2026-12-24',
    tasks: [{ id: 3, text: '파서\u202e 고치기', done: false, must: true, public: false }, { id: 'x y', text: 'bad id' }, { text: 'no id' }],
    focus: { phase: 'focus', started_at: END, ends_at: END + 1500000, task_text: '<b>파서</b>' },
    next_appointment: { id: 9, post_id: 12, topic: '모각코', occurrence_at: END + 3600000, joined: true },
  };
  const p = await api.panel();
  assert.ok(p.ok);
  assert.deepEqual(p.value.tasks, [{ id: '3', text: '파서  고치기', done: false, must: true, public: false }]);
  assert.equal(p.value.focus?.task_text, '<b>파서</b>');
  assert.deepEqual(p.value.next, { id: '9', post_id: '12', topic: '모각코', occurrence_at: END + 3600000, joined: true });
  place.panelReply = { date: 'today', tasks: [] };
  assert.deepEqual(await api.panel(), { ok: false, error: 'bad_reply' });
  place.postsReply = { posts: [{ id: 1, category: 'question', title: '질문', body: 'x', author: { id: 2, name: '미나' }, created_at: END, comment_count: 2, unread: true }, { id: 2, category: 'spam', title: 't', created_at: END }] };
  const b = await api.boardPosts();
  assert.ok(b.ok);
  assert.equal(b.value.length, 1);
  assert.equal(b.value[0]?.author, '미나');
  assert.deepEqual(await api.todos([]), { ok: false, error: 'bad_request' });
  assert.deepEqual(await api.todos([{ text: '하나', priority: true }]), { ok: true, value: 1 });
  assert.deepEqual(JSON.parse(place.calls.at(-1)?.body ?? ''), { items: [{ text: '하나', priority: true }] });
});

const recWith = (o: Record<string, unknown>) => {
  const r = readRecord({ ...raw, ...o });
  assert.ok(r);
  return r;
};

// ---- a wrap written later: replace what is untouched, add once under what the person changed

test('a record that comes again: same → nothing; changed and untouched → the block is replaced in place', async () => {
  const v = new MemoryVault();
  const P = '모각코/2026-12-24 모각코.md';
  const first = recWith({ result_text: '', outcome: undefined, next_text: '' });
  assert.equal((await writeRecord(v, DEFAULT_FORMAT, first)).ok, true);
  v.files.set(P, `${v.files.get(P)}\n내 메모 아래\n`);
  const before = v.files.get(P) ?? '';
  assert.ok(before.includes(endMarkerOf('41', renderBlock(DEFAULT_FORMAT, first).split('\n').slice(1).join('\n'))));
  assert.deepEqual(await writeRecord(v, DEFAULT_FORMAT, first), { ok: true, path: P, added: false, change: 'same', created: false });
  assert.equal(v.files.get(P), before);
  const later = rec();
  const w = await writeRecord(v, DEFAULT_FORMAT, later);
  assert.equal(w.ok && w.change, 'replaced');
  const after = v.files.get(P) ?? '';
  assert.equal(after.split(markerOf('41')).length - 1, 1);
  assert.ok(after.includes('- 한 것:\n  - 기록 쓰기') && after.endsWith('\n내 메모 아래\n'), after);
  assert.ok(after.startsWith(before.slice(0, before.indexOf(markerOf('41')))));
  // and again with the same: nothing
  assert.deepEqual(await writeRecord(v, DEFAULT_FORMAT, later), { ok: true, path: P, added: false, change: 'same', created: false });
});

test('the person changed the block: it stays; a changed record adds one 끝맺음 chunk right under it, once', async () => {
  const v = new MemoryVault();
  const P = '모각코/2026-12-24 모각코.md';
  const first = recWith({ result_text: '', outcome: undefined, next_text: '' });
  await writeRecord(v, DEFAULT_FORMAT, first);
  const t0 = v.files.get(P) ?? '';
  const mine = t0.replace('- 할 것:', '- 할 것 (내가 고침):') + '\n다음 단락\n';
  v.files.set(P, mine);
  // a lost ack brings the same record: nothing
  assert.deepEqual(await writeRecord(v, DEFAULT_FORMAT, first), { ok: true, path: P, added: false, change: 'same', created: false });
  const w = await writeRecord(v, DEFAULT_FORMAT, rec());
  assert.equal(w.ok && w.change, 'wrap');
  const t1 = v.files.get(P) ?? '';
  assert.ok(t1.includes('- 할 것 (내가 고침):'), 'the person\'s line stays');
  const end = t1.indexOf('<!-- /brain-place:41 ');
  const wrapAt = t1.indexOf(wrapMarkerOf('41'));
  assert.ok(wrapAt > end && t1.slice(end, wrapAt).split('\n').length === 2, 'right under the block');
  assert.ok(t1.includes('- 끝맺음 (나중에 적음):\n  - 한 것: 기록 쓰기'));
  assert.ok(t1.endsWith('\n다음 단락\n'));
  // once: a further change adds nothing more
  assert.deepEqual(await writeRecord(v, DEFAULT_FORMAT, recWith({ next_text: '또 바뀜' })), { ok: true, path: P, added: false, change: 'same', created: false });
  assert.equal(v.files.get(P), t1);
});

test('a block from before end markers counts as the person\'s; no wrap to add means nothing is added', () => {
  const r = rec();
  const block = renderBlock(DEFAULT_FORMAT, r);
  const oldStyle = `앞\n\n${block}\n\n뒤\n`;
  assert.deepEqual(placeRecord(oldStyle, '41', block, renderWrap(r)), { text: oldStyle, change: 'same' });
  const older = renderBlock(DEFAULT_FORMAT, recWith({ result_text: '', outcome: undefined, next_text: '' }));
  const t = `앞\n\n${older}\n\n뒤\n`;
  const out = placeRecord(t, '41', block, renderWrap(r));
  assert.equal(out.change, 'wrap');
  assert.ok(out.text.startsWith(`앞\n\n${older}\n${wrapMarkerOf('41')}\n- 끝맺음`) && out.text.endsWith('\n\n뒤\n'), out.text);
  const empty = recWith({ result_text: '', outcome: undefined, next_text: '' });
  assert.equal(renderWrap(empty), '');
});

test('revisions: a wrap saved after the read is not acknowledged by the old one, and is read again', async () => {
  const place = new FakePlace();
  place.pending = [{ ...raw, result_text: '', outcome: undefined as unknown as string, next_text: '', revision: 1 }];
  const v = new MemoryVault();
  const api = new PlaceApi(place.http, 'http://127.0.0.1:1', () => place.token);
  // the place saves the wrap (revision 2) between the plugin's read and its ack
  const realHttp = place.http;
  let bumped = false;
  const http: typeof realHttp = async (req) => {
    if (!bumped && req.url.endsWith('/records/ack')) {
      bumped = true;
      place.pending = [{ ...raw, revision: 2 }];
    }
    return realHttp(req);
  };
  const sync = new Sync(new PlaceApi(http, 'http://127.0.0.1:1', () => place.token), v, () => DEFAULT_FORMAT);
  const rep = await sync.run();
  assert.equal(rep.stopped, undefined);
  const acks = place.calls.filter((c) => c.url.endsWith('/ack')).map((c) => JSON.parse(c.body ?? '').records);
  assert.deepEqual(acks, [[{ id: '41', revision: 1 }], [{ id: '41', revision: 2 }]]);
  const text = v.files.get('모각코/2026-12-24 모각코.md') ?? '';
  assert.equal(text.split(markerOf('41')).length - 1, 1);
  assert.ok(text.includes('  - 기록 쓰기'), 'the newer wrap is in the note');
  assert.deepEqual(place.pending, []);
  void api;
});

// ---- an older place (no plugin API): its version, read without a key
test('the place version: read without a key; 0.3.0 and later have the plugin API', async () => {
  const { serverSupportsPlugin } = await import('./api.ts');
  for (const [v, ok] of [['0.2.9', false], ['0.3.0', true], ['0.3.1', true], ['0.10.0', true], ['1.0.0', true], ['0.1.0', false]] as const) assert.equal(serverSupportsPlugin(v), ok, v);
  const seen: { url: string; auth?: string }[] = [];
  const http = async (r: { url: string; headers: Record<string, string> }) => {
    seen.push({ url: r.url, auth: r.headers.Authorization });
    return r.url.endsWith('/version') ? { status: 200, json: { version: '0.2.4', commit: 'x' } } : { status: 404, json: { error: 'not_found' } };
  };
  const api = new PlaceApi(http as never, 'https://example.test', () => null);
  assert.deepEqual(await api.connectStart('옵시디언', '0b3f6e6a-3a4b-4c5d-8e9f-0a1b2c3d4e5f'), { ok: false, error: 'not_found', code: 'not_found' });
  assert.equal(await api.serverVersion(), '0.2.4');
  assert.deepEqual(seen.map((x) => [x.url, x.auth]), [['https://example.test/api/plugin/connect/start', undefined], ['https://example.test/version', undefined]]);
  const odd = new PlaceApi((async () => ({ status: 200, json: { version: 'v3' } })) as never, 'https://example.test', () => null);
  assert.equal(await odd.serverVersion(), null);
});

// ---- the site writes the same block (its '옵시디언에 남기기' button)
test('sealedBlock is the block placeRecord adds, and the plugin then sees it as its own', async () => {
  const { sealedBlock, placeRecord, renderBlock, DEFAULT_FORMAT } = await import('./format.ts');
  const r = { ...rec(), id: 'abc-1' };
  const block = sealedBlock(DEFAULT_FORMAT, r);
  assert.equal(placeRecord('', 'abc-1', renderBlock(DEFAULT_FORMAT, r), '').text, block + '\n');
  const note = '# 오늘\n\n' + block + '\n';
  assert.deepEqual(placeRecord(note, 'abc-1', renderBlock(DEFAULT_FORMAT, r), '끝맺음').change, 'same');
});

// ---- the key is dropped only when the place says it has ended (401 no_session)

test('401 no_session ends the key; a 403 page, a 401 without the code or an unknown 403 keep it', async () => {
  const answer = { status: 401, json: { error: 'no_session' } as unknown };
  const http = async () => ({ ...answer });
  const api = new PlaceApi(http, 'http://127.0.0.1:1', () => 'plp_x');
  const sync = () => new Sync(api, new MemoryVault(), () => DEFAULT_FORMAT).run();
  assert.deepEqual(await sync(), { written: 0, already: 0, unauthorized: true });
  for (const [status, json] of [
    [403, null], // a page from something in front of the place (not JSON)
    [401, null],
    [401, { error: 'something_new' }],
    [403, { error: 'disabled' }],
  ] as const) {
    answer.status = status;
    answer.json = json;
    const r = await sync();
    assert.equal(r.unauthorized, undefined, `${status} ${JSON.stringify(json)}`);
    assert.deepEqual(r.stopped, { error: 'offline' });
  }
  // a post the place refuses (a notice from the plugin) is that one refusal only
  answer.status = 403;
  answer.json = { error: 'forbidden' };
  assert.deepEqual(await api.createPost('talk', 't', 'b'), { ok: false, error: 'forbidden', code: 'forbidden' });
  // disconnecting a key that has already ended still counts as disconnected; a page does not
  answer.status = 401;
  answer.json = { error: 'no_session' };
  assert.equal((await api.disconnect()).ok, true);
  answer.json = null;
  assert.equal((await api.disconnect()).ok, false);
});

// ---- read back before the ack: a record that is not in the note any more is not acknowledged

test('a new note is made with the record in one step and read back before the ack', async () => {
  const place = new FakePlace();
  place.pending = [raw];
  const v = new MemoryVault();
  const made: string[] = [];
  // another plugin rewrites a new note right after it is made (as a template on creation would)
  v.afterCreate = (path) => {
    made.push(v.files.get(path) ?? '');
    setTimeout(() => v.files.set(path, '# 틀만 남음\n'), 5);
  };
  Sync.settleMs = 30;
  try {
    const sync = new Sync(new PlaceApi(place.http, 'http://127.0.0.1:1', () => place.token), v, () => DEFAULT_FORMAT);
    const r = await sync.run();
    assert.deepEqual(r.stopped, { error: 'write_failed', path: '모각코/2026-12-24 모각코.md' });
    // one create held both the properties and the record
    assert.equal(made.length, 1);
    assert.ok(made[0]?.startsWith('---\ndate: 2026-12-24\n') && made[0].includes(markerOf('41')));
    assert.equal(place.calls.filter((c) => c.url.endsWith('/ack')).length, 0);
    assert.equal(place.pending.length, 1);
    // the next run writes it again into the note that is there and acknowledges it
    v.afterCreate = null;
    assert.deepEqual(await sync.run(), { written: 1, already: 0 });
    assert.ok(v.files.get('모각코/2026-12-24 모각코.md')?.startsWith('# 틀만 남음\n'));
    assert.ok(v.files.get('모각코/2026-12-24 모각코.md')?.includes(markerOf('41')));
    assert.deepEqual(place.pending, []);
  } finally {
    Sync.settleMs = 0;
  }
});
