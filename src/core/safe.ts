// Text that someone else wrote (a board post, a record from the place) made safe to keep in a vault
// note: saving or opening the note runs nothing and fetches nothing, whatever the vault's settings.
// Some vaults run what is in a note: Templater's "trigger on new file creation" runs `<% … %>` in any
// new note; Dataview runs ```dataviewjs blocks and inline code that starts with its prefixes (`= …`,
// `$= …`, or any prefix the person chose); HTML or a picture from another site is fetched as soon as
// the note is opened. Pure: no Obsidian.
//
// - No inline code at all: every backtick outside a code block is escaped (\`), so no code span can
//   form, whatever prefix Dataview uses and however a span would fold its line breaks. Inline code
//   shows as plain text with its backticks.
// - A code block keeps its language only when Obsidian just shows it (a list below; not mermaid,
//   whose drawings can fetch pictures); others become "text". Only a fence at the start of a line (no
//   indent, quote or list) is kept as a block; outside blocks every run of three or more tildes is
//   escaped like the backticks (\~), wherever it stands (a footnote, a task box, a long number), so no
//   other fence can open. `$$` and `%%` outside blocks are escaped, so no math block or comment can
//   hide where a block starts or ends. U+2028/U+2029 are line breaks first (spaces in one line).
// - An invisible zero-width space (U+200B) goes where it breaks the rest and nothing else, inside
//   blocks too: after "<" when a tag, comment or Templater's "<%" would start, and after "!" before
//   "[" (a picture or an embed becomes a link).
// The person's own template and properties never pass through here.

const ZW = '​';

/** Code block languages that only show text (highlighting). Not mermaid: a drawing can fetch (A@{ img: … }). */
const SHOWN = new Set([
  'text', 'txt', 'plain', 'plaintext', 'markdown', 'md', 'diff', 'csv', 'log',
  'js', 'javascript', 'jsx', 'mjs', 'ts', 'typescript', 'tsx', 'json', 'jsonc', 'json5',
  'html', 'xml', 'svg', 'css', 'scss', 'sass', 'less', 'vue', 'svelte',
  'python', 'py', 'bash', 'sh', 'shell', 'zsh', 'fish', 'console', 'powershell', 'ps1', 'bat', 'cmd',
  'sql', 'java', 'kotlin', 'kt', 'swift', 'c', 'h', 'cpp', 'c++', 'hpp', 'cs', 'csharp', 'go', 'rust', 'rs',
  'ruby', 'rb', 'php', 'perl', 'lua', 'dart', 'scala', 'r', 'julia', 'haskell', 'elixir', 'erlang', 'clojure',
  'yaml', 'yml', 'toml', 'ini', 'dockerfile', 'docker', 'makefile', 'make', 'nginx', 'graphql', 'proto', 'latex', 'tex',
]);

/** A fence line, inside quotes, lists and tasks too (any indent): prefix, the fence, its info. */
const FENCE = /^([ \t]*(?:(?:>|[-*+]|\d{1,9}[.)]|\[[ xX]\])[ \t]*)*)(`{3,}|~{3,})(.*)$/;

/** Any fence-like line keeps a language only when it just shows. */
function fenceLine(line: string): string {
  const m = FENCE.exec(line);
  if (!m) return line;
  const fence = m[2] as string;
  const info = (m[3] as string).trim();
  if (info === '') return line; // a plain fence or a closing one
  if (fence[0] === '`' && info.includes('`')) return line; // not a block (its backticks are escaped below)
  const lang = (info.split(/\s/)[0] as string).toLowerCase();
  return `${m[1]}${fence}${SHOWN.has(lang) ? lang : 'text'}`;
}

/** Tags, comments, "<%", pictures and embeds broken by U+200B (invisible; fine inside code too). */
function breakTags(s: string): string {
  return s.replace(/<(?=[A-Za-z/!?%])/g, `<${ZW}`).replace(/!(?=\[)/g, `!${ZW}`);
}

/**
 * Outside a code block: every backtick escaped (one already escaped stays as it is), a run of tildes
 * that could open a block escaped, and no `$$` or `%%`. Shown, "\`" is a backtick, "\~~~" is "~~~",
 * "$\$" is "$$", "%\%" is "%%".
 */
function plain(s: string): string {
  return breakTags(s)
    .replace(/(\\*)(~{3,})/g, (_all, bs: string, t: string) => bs + (bs.length % 2 === 1 ? '~' : '\\~') + '\\~'.repeat(t.length - 1))
    .replace(/(\\*)`/g, (all, bs: string) => (bs.length % 2 === 1 ? all : `${bs}\\\``))
    .replace(/\](?=:)/g, ']\\')
    .replace(/\$(?=\$)/g, '$\\')
    .replace(/%(?=%)/g, '%\\');
}

/**
 * The inside of a kept block, a second layer: should Obsidian ever read the block as plain text, no code
 * span in it starts with one of Dataview's own prefixes and no fence in it has a language. The fence
 * lines are the same ones fenceLine sees (FENCE: start of a line, any indent, quotes, lists, tasks), so
 * every line fenceLine treats as a fence gets this layer; a "~~~" or "```" in the middle of a line, a
 * string in the code say, is not a fence and is kept as written.
 */
function inside(s: string): string {
  return breakTags(s)
    .replace(/(`\s*)(?=\$?=)/g, `$1${ZW}`)
    .split('\n')
    .map((line) => {
      const m = FENCE.exec(line);
      if (!m) return line;
      const info = m[3] as string;
      const lead = (/^[ \t]*/.exec(info) as RegExpExecArray)[0];
      return info.length > lead.length ? `${m[1]}${m[2]}${lead}${ZW}${info.slice(lead.length)}` : line;
    })
    .join('\n');
}

/** Someone else's markdown, safe to keep (see above). */
export function safeMarkdown(text: string): string {
  const out: string[] = [];
  let open: { ch: string; len: number } | null = null;
  let block: string[] = [];
  const endBlock = () => {
    if (block.length > 0) out.push(inside(block.join('\n')));
    block = [];
  };
  for (const raw of text.replace(/\r\n?|[\u2028\u2029]/g, '\n').split('\n')) {
    const line = fenceLine(raw);
    if (open) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && (close[1] as string)[0] === open.ch && (close[1] as string).length >= open.len) {
        open = null;
        endBlock();
        out.push(line);
      } else block.push(line);
      continue;
    }
    const start = /^(`{3,}|~{3,})(.*)$/.exec(line);
    if (start && !((start[1] as string)[0] === '`' && (start[2] as string).includes('`'))) {
      open = { ch: (start[1] as string)[0] as string, len: (start[1] as string).length };
      out.push(breakTags(line));
      continue;
    }
    out.push(plain(line));
  }
  endBlock();
  return out.join('\n');
}

/** One line of someone else's text (a title, a list line): no code block can start in it. */
export function safeLine(text: string): string {
  return plain(fenceLine(text.replace(/[\r\n\u2028\u2029]+/g, ' ')));
}

/**
 * A value put into the person's own template. Usually it is plain text there (safeLine). A template
 * line with backticks of its own may hold the value inside the person's inline code, where escapes do
 * not work: there the value's backticks become "ˋ" (U+02CB) and it starts with U+200B, so it can
 * neither end that code nor start with a query prefix.
 */
export function safeValue(text: string, inCode = false): string {
  if (text === '') return '';
  if (!inCode) return safeLine(text);
  return ZW + breakTags(text.replace(/[\r\n\u2028\u2029]+/g, ' ')).replace(/`/g, 'ˋ');
}

/** A property value (frontmatter): only tags and "<%" are broken; properties are not markdown. */
export function safeProperty(text: string): string {
  return breakTags(text.replace(/[\r\n\u2028\u2029]+/g, ' '));
}
