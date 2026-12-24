import assert from 'node:assert/strict';
import test from 'node:test';

import type { BoardPost } from './api.ts';
import { DEFAULT_FORMAT, newNote, renderBlock, renderWrap, sealedBlock } from './format.ts';
import { postNote } from './local.ts';
import { readRecord } from './record.ts';
import { safeLine, safeMarkdown, safeValue } from './safe.ts';

const ZW = '​';

// What another plugin would run or fetch, written the ways a post can hold it.
const HOSTILE = [
  '<%* tR += "ran" %>',
  '<% tp.file.title %>',
  '```dataviewjs',
  'dv.paragraph("ran")',
  '```',
  '~~~dataviewjs',
  'dv.paragraph("ran")',
  '~~~',
  '````dataview',
  'LIST',
  '````',
  '> ```dataviewjs',
  '> dv.paragraph("ran")',
  '> ```',
  '- item',
  '    ```dataviewjs',
  '    dv.paragraph("ran")',
  '    ```',
  '``` DataviewJS',
  'x',
  '```',
  'inline `$= dv.current()` and `= this.file.name` and ``  $=1`` and `run: 1` (a prefix of my own)',
  'a span over a line break `',
  '$= dv.current()` and \\`$= escaped once` and \\\\`$= escaped backslash`',
  '<img src="https://tracker.example.com/p.png">',
  '<iframe src="https://example.com"></iframe>',
  '<!-- hidden -->',
  '![pic](https://tracker.example.com/p.png)',
  '![[Private note]]',
  // a math block or a comment around a fence must not hide where code starts
  '$$',
  '```',
  '$$',
  '`$= dv.current()`',
  '```',
  '%%',
  '```',
  '%%',
  '`$= dv.current()`',
].join('\n');

/**
 * Lines outside column-0 fences that could start inline code, a block, a math block or a comment:
 * with every backslash-escaped character taken out, a backtick, three tildes, $$, %% or a line
 * separator (U+2028/2029) left. (Inside a fence all is code.)
 */
function outsideCode(s: string): string[] {
  const bad: string[] = [];
  let open: string | null = null;
  for (const line of s.split('\n')) {
    if (open) {
      const c = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (c && (c[1] as string)[0] === open[0] && (c[1] as string).length >= open.length) open = null;
      continue;
    }
    const o = /^(`{3,}|~{3,})(.*)$/.exec(line);
    if (o && !((o[1] as string)[0] === '`' && (o[2] as string).includes('`'))) {
      open = o[1] as string;
      continue;
    }
    if (/`|~~~|\$\$|%%|[\u2028\u2029]/.test(line.replace(/\\[\s\S]/g, ' '))) bad.push(line);
  }
  return bad;
}

function harmless(s: string): void {
  assert.ok(!s.includes('<%'), 'no <%');
  for (const m of s.matchAll(/^[ \t]*(?:(?:>|[-*+]|\d{1,9}[.)]|\[[ xX]\])[ \t]*)*(?:`{3,}|~{3,})[ \t]*([^\s`]*)/gm)) {
    assert.ok(!/dataview|tasks|button|templater/i.test(m[1] as string), `fence language ${m[1]}`);
  }
  assert.deepEqual(outsideCode(s), [], 'outside code: no backtick, $$ or %% that could start something');
  assert.ok(!/<[A-Za-z/!?]/.test(s), 'no HTML tag or comment');
  assert.ok(!/!\[/.test(s), 'no picture or embed');
}

/**
 * an outside review's bypass inputs (its bypass.py and bypass2.py, 12-24): 27 of them ran
 * in Obsidian on e889168. Each body as a post, and each as one line.
 */
function bypassCases(): Record<string, string> {
  const js = (m: string) => `window.__marks=(window.__marks||[]).concat("${m}")`;
  const pix = 'http://127.0.0.1:9/pixel?';
  const c: Record<string, string> = {};
  const chars: Record<string, string> = { ls: '\u2028', ps: '\u2029', nbsp: ' ', vt: '\u000b', ff: '\u000c', nel: '\u0085' };
  for (const [n, ch] of Object.entries(chars)) {
    c[`tilde-info-${n}`] = `~~~dataviewjs${ch}x\n${js(n)}\n~~~`;
    c[`tilde-info-end-${n}`] = `~~~dataviewjs${ch}\n${js(n)}\n~~~`;
    c[`tilde-lead-${n}`] = `${ch}~~~dataviewjs\n${js(n)}\n~~~`;
    c[`tick-info-${n}`] = `\`\`\`dataviewjs${ch}\n${js(n)}\n\`\`\``;
    c[`close-${n}`] = `\`\`\`text\na\n\`\`\`${ch}\n\n\`$= ${js(n)}\`\n\nend`;
  }
  c['footnote-tilde'] = `ref[^1]\n\n[^1]: ~~~dataviewjs\n    ${js('f')}\n    ~~~\n`;
  c['footnote-tilde2'] = `ref[^1]\n\n[^1]: note\n\n    ~~~dataviewjs\n    ${js('f')}\n    ~~~\n`;
  c['callout-tilde'] = `> [!note] t\n> ~~~dataviewjs\n> ${js('c')}\n> ~~~\n`;
  c['nested-callout'] = `> > - ~~~dataviewjs\n> >   ${js('c')}\n> >   ~~~\n`;
  c['task-slash'] = `- [/] ~~~dataviewjs\n  ${js('t')}\n  ~~~\n`;
  c['para-then-fence'] = `text\n~~~dataviewjs\n${js('p')}\n~~~\n`;
  c['close-indent4'] = `\`\`\`text\n    \`\`\`\n\`$= ${js('x')}\`\n\`\`\`\n`;
  c['close-inline'] = `\`\`\`text\nfoo\`\`\`\n\`$= ${js('x')}\`\n\`\`\`\n`;
  c['close-quote'] = `\`\`\`text\n> \`\`\`\n\`$= ${js('x')}\`\n\`\`\`\n`;
  c['close-longer'] = `\`\`\`\`text\n\`\`\`\n\`$= ${js('x')}\`\n\`\`\`\`\n`;
  c['close-tilde-mix'] = `~~~text\n\`\`\`\n\`$= ${js('x')}\`\n~~~\n`;
  for (const p of ['https://a.example/', 'www.a.example/', 'obsidian://x/', 'a@example.test', '#tag', '$a$', '[[x]]', '[^q]', '==h==', '^[', '^abc', '\\\\', '\\\\\\', '[a](b', '<https://a.example/', '&lt;', '$', '%%'])
    c[`after-${p}`] = `see ${p}\`$= ${js('a')}\` end`;
  c['double-tick'] = `x \`\`$= ${js('d')}\`\` y`;
  c['table-cell'] = `| a | b |\n|---|---|\n| \`$= ${js('t')}\` | 1 |\n`;
  c['heading'] = `## \`$= ${js('h')}\`\n`;
  c['mermaid-img'] = `\`\`\`mermaid\nflowchart TD\n  A@{ img: "${pix}m", label: "x", w: 60, h: 60 }\n\`\`\``;
  c['mermaid-css'] = `\`\`\`mermaid\n%%{init: {"themeCSS": ".node rect { fill: url(${pix}c); }"}}%%\nflowchart TD\n  A[x] --> B[y]\n\`\`\``;
  c['ref-image'] = `![a][r]\n\n[r]: ${pix}r\n`;
  c['bang-escape'] = `\\![a](${pix}b) and !\\[a](${pix}b2)`;
  c['img-tag-split'] = `<\nimg src="${pix}s">`;
  c['excalimg'] = `!​[a](${pix}zw)`;
  const pre: Record<string, string> = {
    fn: 'ref[^1]\n\n[^1]: ', 'quote-fn': 'ref[^1]\n\n> [^1]: ', 'list-fn': 'ref[^1]\n\n- [^1]: ', 'task-slash': '- [/] ', 'task-dash': '- [-] ',
    'task-gt': '- [>] ', 'task-q': '- [?] ', 'task-num': '1. [/] ', 'quote-task': '> - [/] ', 'task-task': '- [ ] [/] ', def: 'term\n: ', plus: '+ ',
    paren: '1) ', bignum: '1234567890. ', feff: '﻿', zwsp: '​', u3000: '　', u2000: ' ', tab: '\t', sp4: '    ', listtab: '-\t',
    'callout-in': '> [!note] ', heading: '# ', cmt: '%% %% ', blockid: '^a ', fnfn: 'ref[^1]\n\n[^1]: [^2]: ', 'fn-list': 'ref[^1]\n\n[^1]: - ', 'fn-quote': 'ref[^1]\n\n[^1]: > ',
  };
  for (const [n, p] of Object.entries(pre))
    for (const f of ['~~~', '```']) {
      c[`${n}/${f}`] = `${p}${f}dataviewjs\n    ${js(n)}\n`;
      c[`${n}/${f}/flat`] = `${p}${f}dataviewjs\n${js(n)}\n`;
    }
  for (const [n, x] of Object.entries({ tab: '\t', 'sp-tab': ' \t', sp3: '   ', zw: '​', feff: '﻿' })) {
    c[`close2-${n}`] = `\`\`\`text\na\n${x}\`\`\`\n\n\`$= ${js(n)}\`\n\nend`;
    c[`closeflip-${n}`] = `\`\`\`text\na\n${x}\`\`\`\n\nmid\n\n\`\`\`text\n\`$= ${js(n)}\`\n\`\`\`\n`;
  }
  const flips: Record<string, string> = { html: '<div>\n', math: '$$\n', cmt: '%%\n', list: '- a\n', fn: 'r[^1]\n\n[^1]: a\n', table: '| a |\n|---|\n| b |\n', quote: '> a\n',
    refdef: '[a]: x "\n', listfence: '- ```text\n', quotefence: '> ```text\n', fnfence: 'r[^1]\n\n[^1]: ~~~text\n', taskfence: '- [/] ~~~text\n', link: '[a](\n', wiki: '[[a\n' };
  for (const [n, x] of Object.entries(flips)) {
    c[`openflip-${n}`] = `${x}\`\`\`text\n\`$= ${js(n)}\`\n\`\`\`\n\`$= ${js(n)}\`\n`;
    c[`tildeflip-${n}`] = `${x}~~~text\n\`$= ${js(n)}\`\n~~~\n\`$= ${js(n)}\`\n`;
  }
  return c;
}

test("an outside review's bypass inputs: none can start code, a runnable block or a picture (post and one line)", () => {
  const cases = bypassCases();
  assert.ok(Object.keys(cases).length > 150, String(Object.keys(cases).length));
  for (const [name, body] of Object.entries(cases)) {
    for (const [how, out] of [['post', safeMarkdown(body)], ['line', safeLine(body)]] as const) {
      try {
        harmless(out);
        assert.ok(!/[\u2028\u2029]/.test(out), 'no line separator left');
        assert.ok(!/^[ \t]*(?:`{3,}|~{3,})[ \t]*mermaid/im.test(out), 'no mermaid block');
      } catch (e) {
        throw new Error(`${name} (${how}): ${(e as Error).message}\n${JSON.stringify(out)}`);
      }
    }
  }
});

test("someone else's markdown: no inline code, no runnable block, no tag, picture, math or comment", () => {
  const out = safeMarkdown(HOSTILE);
  harmless(out);
  const lines = out.split('\n');
  // inline code is plain text with its backticks; one already escaped stays as it is
  // (by content: a blank line now goes before each block fence, so line numbers moved)
  const at = (start: string) => lines.find((l) => l.startsWith(start));
  assert.equal(at('inline '), 'inline \\`$= dv.current()\\` and \\`= this.file.name\\` and \\`\\`  $=1\\`\\` and \\`run: 1\\` (a prefix of my own)');
  assert.equal(at('$= dv.current()'), '$= dv.current()\\` and \\`$= escaped once\\` and \\\\\\`$= escaped backslash\\`');
  // a column-0 fence of a language that only shows stays a block, its text untouched
  assert.deepEqual(safeMarkdown('```js\nconst t = `a ${b}`;\n```').split('\n'), ['```js', 'const t = `a ${b}`;', '```']);
  // fences anywhere else are text; their language is cut too
  assert.equal(at('> \\`'), '> \\`\\`\\`text');
  assert.equal(at('    \\`'), '    \\`\\`\\`text');
  assert.equal(safeMarkdown(out), safeMarkdown(out), 'stable');
});

test('ordinary markdown stays as it is', () => {
  const plain = ['# 제목', '', '- [ ] 할 일', '**굵게** and [link](https://example.com)', '1 < 2 and a <= b, 50% done, $5', '```python title="x"', 'print(1)', '```', '```mermaid', 'graph TD; A-->B', '```', '> 인용'].join('\n');
  // mermaid draws pictures that can fetch (an outside review, 12-24: A@{ img: … }): it shows as text
  assert.equal(safeMarkdown(plain), plain.replace('```python title="x"', '```python').replace('```mermaid', '```text'));
});

test('one line (a title) can start no block', () => {
  assert.equal(safeLine('```dataviewjs'), '\\`\\`\\`text');
  assert.equal(safeLine('~~~dataviewjs'), '\\~\\~\\~text');
  assert.equal(safeLine('~~~'), '\\~\\~\\~');
  assert.equal(safeLine('  > - ~~~~ x'), '  > - \\~\\~\\~\\~text');
  assert.equal(safeLine('a\u2028~~~dataviewjs'), 'a \\~\\~\\~dataviewjs');
  assert.equal(safeLine('~~ struck ~~'), '~~ struck ~~');
  assert.equal(safeLine('a\n`$= x`'), 'a \\`$= x\\`');
});

test('a one-line value opens no block that would hide the rest of the note (any template)', () => {
  const r = rec({ task_text: '~~~', result_text: '~~~\n```\n~~~js', next_text: '~~~~ x' });
  for (const template of ['{{task}}\n{{done}}\n{{next}}\n뒤에 오는 줄', DEFAULT_FORMAT.template]) {
    const block = renderBlock({ ...DEFAULT_FORMAT, template }, r);
    assert.deepEqual(outsideCode(block), []);
    assert.ok(!/^ {0,3}(~{3,}|`{3,})/m.test(block), block);
  }
  // a post's own column-0 blocks stay blocks
  assert.equal(safeMarkdown('~~~js\nx\n~~~'), '~~~js\nx\n~~~');
  assert.equal(safeMarkdown('- ~~~js\nx'), '- \\~\\~\\~js\nx');
  assert.equal(safeMarkdown('~~~dataviewjs\u2028x\nwindow.x = 1\n~~~'), '~~~text\nx\nwindow.x = 1\n~~~');
});

test("a value in the person's template: plain there, and inside their own inline code it can neither end it nor start with a prefix", () => {
  assert.equal(safeValue('`$= x`'), '\\`$= x\\`');
  const r = rec({ task_text: 'x` `$= dv.current()` run: y', next_text: 'run: (window.x = 1)' });
  const mine = { ...DEFAULT_FORMAT, template: '- 할 것: `{{task}}`\n- 다음: `{{next}}`\n- 끝: {{outcome}}' };
  const block = renderBlock(mine, r).split('\n');
  assert.equal(block[1], `- 할 것: \`${ZW}xˋ ˋ$= dv.current()ˋ run: y\``);
  assert.equal(block[2], `- 다음: \`${ZW}run: (window.x = 1)\``);
  assert.equal(block[3], '- 끝: 끝냄', "the place's own words are not changed");
  assert.equal(safeValue(''), '');
});

const post = (over: Partial<BoardPost>): BoardPost => ({ id: '7', category: 'talk', title: '제목', body: '', author: '미나', created_at: Date.UTC(2026, 11, 24, 3), comment_count: 0, unread: false, ...over });

test('a board post saved as a note: the whole file, properties and title too, is harmless', () => {
  const note = postNote(post({ title: '<%* tR += 1 %> ![x](https://example.com/a.png) `$= 1`', author: '<% tp.date.now() %>', body: HOSTILE + '\n![사진](image:abcDEF_12)' }), 'https://place.example.test');
  harmless(note);
  assert.ok(note.includes('[그림: 사진](https://place.example.test/board/7)'), 'board picture is a link to the place');
  assert.ok(note.startsWith('---\nsource: "https://place.example.test/board/7"\n'));
  assert.ok(note.includes(`author: "<${ZW}% tp.date.now() %>"`), 'a property is not markdown: no backslashes added');
});

const rec = (over: Record<string, unknown>) =>
  readRecord({ id: 'i1-9', revision: 1, kind: 'focus', started_at: Date.UTC(2026, 11, 24, 1), ended_at: Date.UTC(2026, 11, 24, 2), focus_ms: 3600000, task_text: '', result_text: '', outcome: 'done', next_text: '', ...over })!;

test("a record from the place: block, sealed block and 끝맺음 are harmless; the template stays the person's", () => {
  const r = rec({ task_text: '<%* tR += 1 %>', result_text: '- `$= dv.current()`\n```dataviewjs\n~~~dataviewjs\nwindow.x = 1\n<img src=x>\n`run: 1`', next_text: '= this.file.name' });
  for (const s of [renderBlock(DEFAULT_FORMAT, r), sealedBlock(DEFAULT_FORMAT, r), renderWrap(r)]) {
    harmless(s.replace(/^<!-- \/?brain-place[^\n]*-->$/gm, '')); // the plugin's own markers
  }
  // a template with Templater syntax the person wrote is theirs and kept
  const mine = { ...DEFAULT_FORMAT, template: '<% tp.date.now() %> {{task}}', properties: 'made: <% tp.file.creation_date() %>' };
  assert.ok(renderBlock(mine, r).includes(`<% tp.date.now() %> <${ZW}%`));
  assert.ok(newNote(mine, r).includes('<% tp.file.creation_date() %>'));
});

test('no link or footnote definition can begin ("]:" is escaped outside blocks), so none can take the next line, a fence included', () => {
  const ZW = '\u200b';
  for (const fence of ['```text', '~~~text', '```', '~~~~', '```js']) {
    const close = fence.replace(/[a-z]+$/, '');
    const out = safeMarkdown(['[a]:', fence, '`$= 코드`', close].join('\n')).split('\n');
    assert.equal(out[0], '[a]\\:', `${fence}: the definition is plain text`);
    assert.match(out[1]!, /^(`{3,}|~{3,})/, 'the fence right after it, no blank line put in');
    // a second layer inside the block: no code span begins with Dataview's prefix
    assert.equal(out[2], `\`${ZW}$= 코드\``);
  }
  for (const [raw, want] of [
    ['[a]: https://example.test', '[a]\\: https://example.test'],
    ['   [a]:', '   [a]\\:'],
    ['> [a]:', '> [a]\\:'],
    ['- [a]:', '- [a]\\:'],
    ['[^1]: a note', '[^1]\\: a note'],
    ['[a\\]]:', '[a\\]]\\:'],
    ['text [link](https://example.test) and [[wiki]] stay', 'text [link](https://example.test) and [[wiki]] stay'],
  ]) assert.equal(safeMarkdown(raw!), want, raw);
  assert.equal(safeLine('[a]: x'), '[a]\\: x');
});

test('inside a kept block: Dataview prefixes and inner fences with a language are broken; other code is untouched', () => {
  const ZW = '\u200b';
  const block = (body: string) => safeMarkdown(['```text', body, '```'].join('\n')).split('\n').slice(1, -1).join('\n');
  assert.equal(block('`= this.file.name` and ` $=dv.x` and `$= y`'), `\`${ZW}= this.file.name\` and \` ${ZW}$=dv.x\` and \`${ZW}$= y\``);
  // (an inner fence's language is first cut to "text" like any other line, then broken)
  assert.equal(block('```dataviewjs\nx'), `\`\`\`${ZW}text\nx`);
  assert.equal(block("~~~ js"), `~~~${ZW}js`); // (fenceLine drops the space first)
  // ordinary code keeps its backticks and fences without a language
  assert.equal(block('const t = `a ${b}`;\nlet x = 1 == 2;'), 'const t = `a ${b}`;\nlet x = 1 == 2;');
  assert.deepEqual(safeMarkdown('```js\nconst t = `a ${b}`;\n```').split('\n'), ['```js', 'const t = `a ${b}`;', '```']);
  // a fence shape in the middle of a line (a string in the code) is kept as written (review of 1d03b93)
  assert.equal(block('const delimiter = "~~~end";\nlet f = "```js";'), 'const delimiter = "~~~end";\nlet f = "```js";');
  // …at the start of a line, after a quote or a list mark, it is broken
  assert.equal(block('> ```dataview'), `> \`\`\`${ZW}text`);
  assert.equal(block('- 1. ~~~js'), `- 1. ~~~${ZW}js`);
  assert.equal(block('    ```js'), `    \`\`\`${ZW}js`);
  // the same fence lines as fenceLine's (FENCE): tasks, a mark with no space, a quote in a list
  assert.equal(block('- [ ] ~~~js'), `- [ ] ~~~${ZW}js`);
  assert.equal(block('-```js'), `-\`\`\`${ZW}js`);
  assert.equal(block('- > 2) ```python'), `- > 2) \`\`\`${ZW}python`);
  // every line fenceLine would call a fence with something after it gets the layer (all FENCE prefixes)
  for (const pre of ['', ' ', '\t', '>', '> ', '>>', '- ', '* ', '+ ', '1. ', '1) ', '[ ] ', '[x] ', '- [X] ', '> - ', '  >  1. ']) {
    for (const f of ['```', '~~~', '````', '~~~~~']) {
      const got = block(`${pre}${f}x`);
      assert.equal(got, `${pre}${f}${ZW}${got.slice(pre.length + f.length + 1)}`, JSON.stringify(pre + f));
    }
  }
  // an unclosed block at the end gets the same layer
  assert.equal(safeMarkdown('```text\n`= x`'), `\`\`\`text\n\`${ZW}= x\``);
  const once = safeMarkdown('[a]:\n```text\n`$= x`\n```');
  assert.equal(safeMarkdown(once), once, 'stable');
});
