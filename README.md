# Brain Place for Obsidian

[한국어](#한국어) · [English](#english)

## 한국어

Brain Place는 승인된 사람끼리 함께 집중하는 작은 온라인 방이에요(자리, 타이머, 모각코, 게시판). 이 플러그인은 내 옵시디언 볼트를 그 방에 이어 줘요. Brain Place 서버의 계정이 있어야 쓸 수 있어요(기본 `https://place.braintrinity.com`).

**필요한 것**: 서버는 brain_place 0.3 이상, 옵시디언은 1.16.2 이상. 더 오래된 place에 연결하면 연결하지 않고 그 버전을 알려 줘요.

**하는 일**

- 집중이나 모각코가 끝나면 그날 노트에 기록을 남겨요(시간, 할 것, 한 것, 상태, 다음 할 것). 옵시디언이 꺼져 있던 동안 끝난 것은 다음에 열 때 채워요. 기록마다 숨은 표시가 있어 두 번 쓰지 않아요.
- 끝맺음을 나중에 적으면, 내가 손대지 않은 기록은 그 자리에서 바뀌고, 손댄 기록은 그대로 두고 바로 아래에 "끝맺음"을 한 번만 붙여요.
- 폴더, 파일 이름, 문장 틀, 새 노트의 속성을 내가 정해요. 기본은 `모각코/YYYY-MM-DD 모각코.md`.
- 옆 패널: 남은 시간, 오늘 할 일, 방에 있는 사람, 다음 모각코, 새 게시글. 집중을 시작하고 끝낼 수 있어요.
- 명령 *이 노트의 체크박스를 오늘 할 일로 보내기*, *고른 부분을 place에 올리기*: 미리 보기에서 보내는 것을 그대로 보여 준 다음에만 보내요.
- 게시글을 노트로 저장해요(기본 `게시판/`). 있는 노트는 덮어쓰지 않아요.
- 내 캘린더 iCal 주소를 주면 다음 일정을 이 기기 패널에만 보여 줘요. place로 보내지 않아요.
- **빈 시간 보내기**(기본 꺼짐): 켜면 캘린더에서 다음 빈 시간(30분 이상, 24시간 안)의 시작·끝 시각만 계산해 미리 보여 주고, 확인하면 place의 내 책상 컴퓨터에 보이게 보내요. 일정 제목·장소·주소·참석자는 보내지 않아요. 반복 일정(매일·매주·매달·매년, 빠진 날·옮긴 회차 포함)도 펼쳐서 계산해요. 읽지 못하는 반복 규칙이나 시간대가 하나라도 있으면 틀린 빈 시간을 보내지 않도록 아무것도 보내지 않고, place에 있던 값도 지워요. 켜 둔 동안 15분마다 다시 계산하고, 끄면 place에서 바로 지워요.
- **그날 할 일 남기기**(기본 켜짐): 날짜별 노트에 그날 할 일과 끝냈는지를 한 덩어리로 남겨요. 플러그인이 마지막으로 쓴 덩어리는 손대지 않은 동안 새 상태로 바뀌어요. 손대면 그대로 두고, 바로 아래에 새 덩어리를 한 번 덧붙여 그 덩어리가 이어서 바뀌어요. 옵시디언이 꺼져 있던 날(14일까지)은 다음에 켜질 때 채워요.

**설치**

1. 최신 릴리스에서 `main.js`, `manifest.json`, `styles.css`를 받아요. 로그인한 사람은 place의 **옵시디언 플러그인** 페이지(`/plugin`)에서도 받을 수 있어요.
2. `<내 볼트>/.obsidian/plugins/brain-place/`에 넣어요.
3. 옵시디언 설정 → 커뮤니티 플러그인에서 **Brain Place**를 켜요.

**연결**

플러그인 설정에서 **연결**을 누르면 브라우저에 place 페이지가 열려요. 거기서 로그인하고, 옵시디언에 보이는 코드와 같은지 보고 허락해요. 열쇠를 손으로 옮길 일은 없어요. **연결 끊기**는 place에서 열쇠를 먼저 끝내고 여기서 지워요.

**하지 않는 일**

- 노트에 이미 있는 글을 고치거나 지우지 않아요. 자기 기록만 더하고, 자기가 쓴 그대로일 때만 그 기록을 바꿔요.
- 내가 고르지 않은 것은 보내지 않아요: 노트의 다른 줄, 노트 이름, 볼트 이름, 파일 경로 모두.
- 열쇠를 볼트에 두지 않아요. 연결 열쇠와 캘린더 주소는 이 기기의 옵시디언 비밀 저장소에만 있어요.
- 남이 쓴 글(게시글, place에서 온 기록)은 볼트 설정이 어떻든 노트를 저장하거나 열어도 아무것도 실행되거나 바깥에서 불러오지 않게 바꿔서 저장해요. 인라인 코드는 만들지 않고 백틱째 글자로 보여요(Dataview 접두어가 무엇이든). 코드 블록은 보여 주기만 하는 언어일 때만 블록으로 남아요(mermaid 그림은 바깥 그림을 불러올 수 있어 글자로 보여요). Templater `<%`, HTML 태그, 다른 사이트의 그림은 보이지 않는 글자로 끊어 글자로 보여요. 내가 고른 틀과 속성은 건드리지 않아요.
- Node, Electron, 로컬 수신기를 쓰지 않아요. 옵시디언 API만 써서 휴대폰에서도 돌아가요.

**네트워크**: 연결한 Brain Place 서버, 그리고 내가 준 캘린더 주소(패널이 열려 있을 때, 또는 빈 시간 보내기를 켰을 때 15분에 한 번까지). 그 밖의 호출, 분석, 광고는 없어요.

## English

Brain Place is a small online room where approved members focus together: a seat, a timer, a 모각코 (mokakko, "let's study or code together"), a board. This plugin connects your Obsidian vault to it. It only works with an account on a Brain Place server (by default `https://place.braintrinity.com`).

**Requires** brain_place 0.3 or later on the server, and Obsidian 1.16.2 or later. Connecting to an older place tells you its version instead of connecting.

## What it does

- **Records written for you.** When a focus or a mokakko ends, the plugin adds it to that day's note: the time, what you planned, what you did (each line a bullet), how it went, and what's next. Anything that ended while Obsidian was closed is filled in the next time it opens.
- **Each record once.** Every record carries a hidden marker (`<!-- brain-place:ID -->`). Turning the plugin off and on, restarting Obsidian or a lost network reply never writes it twice.
- **A wrap written later.** If you write a mokakko's wrap-up after the plugin has already written the record, the record is updated in place, but only if you have not touched it. If you have, your text stays as you left it and one "끝맺음" (wrap-up) chunk is added right under it, once.
- **Your format.** You choose the folder, the file name, the sentence template and the properties of new notes. The default is `모각코/YYYY-MM-DD 모각코.md`.
- **A side panel** with the time left, today's tasks, who is in the room, the next mokakko and the newest board posts. You can start and end a focus there.
- **To-dos from a note.** The command *이 노트의 체크박스를 오늘 할 일로 보내기* lists the open note's unchecked boxes. You pick the ones to send and see exactly what goes before anything is sent.
- **Posting a chosen part.** The command *고른 부분을 place에 올리기* sends the text you selected to the board, its first line to the learning wall, or its link to the lounge bookshelf. A preview shows exactly what goes.
- **A board post as a note.** *노트로* in the panel saves a post as its own note in a folder you choose (default `게시판/`). An existing note is never overwritten.
- **Your calendar, on this device only.** You can give the secret iCal address of your own calendar. The next event shows in the side panel only and is never sent to the place.
- **Your next free time, if you turn it on** (off by default). The plugin works out the start and end of your next free stretch (30 minutes or more, within 24 hours) from your calendar, shows it, and sends it only when you confirm, so it shows on your desk computer at the place. Only those two times go: no titles, places, addresses or attendees. While it is on, it is worked out again every 15 minutes; turning it off removes it from the place at once.
- **The day's to-dos in the dated note** (on by default). One block with that day's to-do list and which ones got done. While you have not touched the block it follows the list; once you have, it stays as you left it and the newer list goes right under it, once. Days Obsidian was closed (up to 14) are filled in the next time it runs.

## What it never does

- It never edits or deletes text that is already in a note. It only adds its own records, and updates a record of its own only while it is exactly as the plugin wrote it.
- It sends nothing from your vault that you did not pick: no other lines of a note, no note names, no vault name, no file paths. To-dos and posts go only after a preview.
- It does not keep your key in the vault. The connection key and your calendar address live in Obsidian's secret storage on this device. `data.json` holds only the storage name and your options, so a vault synced by Dropbox or Git carries neither.
- It never lets text someone else wrote run or fetch anything in your vault, whatever your vault's settings. Board posts and records from the place are saved so that saving or opening the note runs nothing: no inline code is made at all (backticks are escaped and shown as text, so no Dataview prefix can match), a code block stays a block only in a language Obsidian just shows (not mermaid: its drawings can fetch pictures, so it shows as text), and Templater `<%`, HTML tags and pictures from other sites are broken with an invisible character so they show as text. Your own template and properties are left as you wrote them.
- It uses no Node, Electron or local listener, only Obsidian's own APIs, so it also runs on phones.

## Network use

- **The Brain Place server you connect to** (by default `https://place.braintrinity.com`). This is where your records, panel, tasks and board posts come from, and where the to-dos and posts you choose go. Every call carries only the connection key.
- **Your calendar address**, only if you give one. While the side panel is open, or while sending your free time is on, the plugin reads it at most every 15 minutes.

There are no other calls, no analytics and no ads.

## Installing

1. Download `main.js`, `manifest.json` and `styles.css` from the latest release. A signed-in member can also get them from the place's **옵시디언 플러그인** page (`/plugin`).
2. Put them in `<your vault>/.obsidian/plugins/brain-place/`.
3. In Obsidian, open Settings → Community plugins and turn on **Brain Place**.

## Connecting

Open the plugin's settings and press **연결** (Connect). A page of the place opens in your browser. Sign in there, check that the code matches the one shown in Obsidian, and allow it. The plugin waits for the answer and keeps the key, so you never copy a key by hand. **연결 끊기** (Disconnect) ends the key at the place first, then forgets it here. The place's **옵시디언 플러그인** page also lists connected vaults, and a key can be ended from there.

If a file or folder of the wrong kind sits where the note should go, the plugin stops and tells you. It does not write around it.

## Template placeholders

`{{date}}` `{{start}}` `{{end}}` `{{minutes}}` `{{kind}}` `{{task}}` `{{done}}` `{{outcome}}` `{{next}}`

The line holding `{{done}}` repeats once for each line of "what I did". A line whose placeholders are all empty is left out.

## Several devices, one vault

Let one device write records for a synced vault: the place allows one writer per vault. Two devices writing offline at once could each add the same record before the sync meets. The marker lets the next run see a record that is already there, but it cannot undo a conflict the sync tool made.

## Building

```
npm install
npm run build    # main.js
npm test         # core tests with a fake vault and a fake server
npm run check    # types
```


## License

MIT © BC (Brain Trinity)
