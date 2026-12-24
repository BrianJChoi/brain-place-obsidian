import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanCalendarUrl, learningLine, shelfLink, nextEvent, openCheckboxes, postFileName, postNote } from './local.ts';
import { PlaceApi } from './api.ts';

test('open checkboxes: unchecked only, decorations off, code blocks skipped, 꼭 할 것 marks', () => {
  const note = [
    '# 오늘',
    '- [ ] 파서 고치기 📅 2026-12-24',
    '- [x] 끝난 것',
    '  * [ ] 들여쓴 것 ⏫',
    '1. [ ] 번호 붙은 것 ^abc123',
    '```',
    '- [ ] 코드 안',
    '```',
    '- [ ]    ',
    '- [ ] 바꿔‮쓴 글자 !',
    '보통 줄',
  ].join('\n');
  assert.deepEqual(openCheckboxes(note), [
    { line: 1, text: '파서 고치기', must: false },
    { line: 3, text: '들여쓴 것', must: true },
    { line: 4, text: '번호 붙은 것', must: false },
    { line: 9, text: '바꿔 쓴 글자 !', must: true },
  ]);
});

const ICS = [
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT',
  'DTSTART:20261224T050000Z',
  'SUMMARY:지난 일',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;TZID=Asia/Seoul:20261224T190000',
  'SUMMARY:저녁 약속\\, 길게 접힌',
  '  제목',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20261224',
  'SUMMARY:하루 종일',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART:20261224T090000Z',
  'STATUS:CANCELLED',
  'SUMMARY:취소된 것',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

test('the next calendar event: zones, folded lines, all-day, cancelled', () => {
  const now = Date.UTC(2026, 11, 24, 6, 0); // 15:00 Seoul
  // the all-day one (today) starts earliest and is still on
  assert.deepEqual(nextEvent(ICS, now), { title: '하루 종일', start: Date.UTC(2026, 11, 23, 15, 0), allDay: true });
  const noAllDay = ICS.replace(/BEGIN:VEVENT\r\nDTSTART;VALUE=DATE[\s\S]*?END:VEVENT\r\n/, '');
  assert.deepEqual(nextEvent(noAllDay, now), { title: '저녁 약속, 길게 접힌 제목', start: Date.UTC(2026, 11, 24, 10, 0), allDay: false });
  assert.equal(nextEvent(noAllDay, Date.UTC(2026, 11, 25)), null);
  assert.equal(nextEvent('not a calendar', now), null);
});

test('calendar address: https only (webcal becomes https), no user:password', () => {
  assert.equal(cleanCalendarUrl(' webcal://calendar.example.com/x/basic.ics '), 'https://calendar.example.com/x/basic.ics');
  assert.equal(cleanCalendarUrl('http://calendar.example.com/a.ics'), null);
  assert.equal(cleanCalendarUrl('https://u:p@example.com/a.ics'), null);
  assert.equal(cleanCalendarUrl('javascript:alert(1)'), null);
  assert.equal(cleanCalendarUrl('http://127.0.0.1:9/a.ics'), 'http://127.0.0.1:9/a.ics');
});

test('a board post as a note: properties, title, picture lines become links, file name safe', () => {
  const p = { id: '12', category: 'question' as const, title: '../왜 안 될까? #급함', body: '본문\n![화면](image:ab_12)\n- 하나', author: '미나', created_at: Date.UTC(2026, 11, 24, 5, 0), comment_count: 0, unread: false };
  assert.equal(postFileName(p), '왜 안 될까 급함 (12)');
  const t = postNote(p, 'https://place.example.test');
  assert.ok(t.startsWith('---\nsource: "https://place.example.test/board/12"\ncategory: "질문"\nauthor: "미나"\ndate: 2026-12-24\n'), t);
  assert.ok(t.includes('# ../왜 안 될까? #급함\n\n본문\n[그림: 화면](https://place.example.test/board/12)\n- 하나\n'), t);
});

test('focus from the panel: the place\'s reason comes back by name', async () => {
  const api = new PlaceApi(async (req) => {
    if (req.url.endsWith('/focus/start')) {
      assert.deepEqual(JSON.parse(req.body ?? ''), { minutes: 25, task_id: 3 });
      return { status: 409, json: { error: 'not_seated' } };
    }
    return { status: 204, json: null };
  }, 'http://127.0.0.1:1', () => 't');
  assert.deepEqual(await api.focusStart(25, { id: '3' }), { ok: false, error: 'conflict', problem: 'not_seated' });
  assert.deepEqual(await api.focusEnd(), { ok: true, value: null });
});

test('a selection → one line for the learning wall, a link for the bookshelf', () => {
  assert.equal(learningLine('\n- 마커는 한 번만 \n둘째 줄'), '마커는 한 번만');
  assert.equal(learningLine('## 제목\u202e뒤집기'), '제목 뒤집기');
  assert.equal(Array.from(learningLine('가'.repeat(300))).length, 120);
  assert.equal(learningLine('  \n '), '');
  assert.deepEqual(shelfLink('읽을 것: [좋은 책](https://example.test/book?x=1) 메모'), { title: '좋은 책', url: 'https://example.test/book?x=1' });
  assert.deepEqual(shelfLink('see https://example.test/a.'), { title: '', url: 'https://example.test/a' });
  assert.equal(shelfLink('[x](javascript:alert(1))'), null);
  assert.equal(shelfLink('https://u:p@example.test/'), null);
  assert.equal(shelfLink('링크 없음'), null);
  // parentheses inside a URL stay
  assert.deepEqual(shelfLink('[Example](https://example.test/wiki/Example_(topic))'), { title: 'Example', url: 'https://example.test/wiki/Example_(topic)' });
  assert.deepEqual(shelfLink('see https://example.test/wiki/Example_(topic).'), { title: '', url: 'https://example.test/wiki/Example_(topic)' });
  assert.deepEqual(shelfLink('(https://example.test/a)'), { title: '', url: 'https://example.test/a' });
  assert.deepEqual(shelfLink('[x](https://example.test/a) and (more)'), { title: 'x', url: 'https://example.test/a' });
  // nested parentheses stay; one left open is refused, never posted cut short (review of 3208647)
  assert.deepEqual(shelfLink('[Example](https://example.test/wiki/A_(B_(C)))'), { title: 'Example', url: 'https://example.test/wiki/A_(B_(C))' });
  assert.deepEqual(shelfLink('https://example.test/wiki/A_(B_(C)) 끝'), { title: '', url: 'https://example.test/wiki/A_(B_(C))' });
  assert.equal(shelfLink('[x](https://example.test/a_(b'), null);
  assert.equal(shelfLink('https://example.test/a_(b c'), null);
  assert.equal(shelfLink('[x](javascript:alert(1)) https://example.test/ok'), null);
});
