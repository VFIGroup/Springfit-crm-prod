# WhatsApp: importing old ConvertWay chats

**WhatsApp → Settings → Import chat history** reads ConvertWay's CSV exports into the CRM, one brand
at a time, so staff see what was said before the CRM. Messages show in the lead's own WhatsApp chat in
order of time, marked **ConvertWay history**, and can't be answered or reacted to.

Super Admin and Developer only (`whatsapp.history.import`). It is a built-in permission: it isn't in
the role editor and can't be given to another role.

## What it never does

History is kept in its own collections, apart from live chats (`whatsappconversations`,
`whatsappmessages`), because automations, campaigns, the AI, unread counts, audience and the 24-hour
window all read those. The import only **reads** leads, customers and live chats, to compare. So it:

- sends nothing and calls no outside service;
- makes no lead, chat, contact, assignment or notification, and changes none;
- leaves unread counts, the 24-hour window, consent and opt-outs as they are;
- starts no automation, campaign or AI reply.

`tests/whatsapp-history.test.js` compares every other collection before and after an import and a
rollback, and fails if anything calls the network.

## Using it

1. Export from ConvertWay: at most 30 days a file, nothing older than 90 days. Files may overlap.
2. Pick the brand, the files and the time zone, and upload. Each file is one import.
3. The **dry run** starts by itself and stores no messages. It shows how many would be imported, left
   out or need a decision, rows it can't read, the kinds and delivery statuses, how many people have a
   lead, where file links point, the database space needed, and a preview.
4. Check the preview's **times and names** against ConvertWay. If they're wrong, change the time zone
   or date order and press **Check again**.
5. Press **Import**. It runs in the background, can be stopped and continued, and goes on by itself
   after a server restart.
6. Decide the messages under **Need your decision**, if any.
7. **Roll back** takes out what that file brought in and nothing else.

**Imported chats** lists everyone in the files, also people without a lead. Opening one is logged, as
are all import steps (Admin → Activity logs).

## What ConvertWay's files look like

Checked on the 15 real exports of 2 January 2027 (five brands, 4 October to 2 January, 49,344 rows):

- The file name doesn't say the brand. Every file is one brand's; its own website and name in the
  messages show which. Pick the brand by hand: the importer never guesses it.
- Times are India time, to the second, newest first (`2026-12-24 19:57:01`).
- "Sent to" is always the customer, on incoming rows too. Numbers have the country code and no plus.
  The Country column says "India" for nearly everyone, so in such a file it isn't used: `65…` is
  Singapore, not an Indian mobile.
- "Category" says the kind: `whatsapp_chat_incoming`, `whatsapp_chat_outgoing`, `campaign`,
  `custom_flow`, `chat_bot`. Delivered is spelled "Delievered"; nobody is `'-`.
- Photos, files, places, carts and button answers are JSON: `{"type":"image","media_url":"…","text":"…"}`.
  `unsupported` (reactions, polls and the like) has no content: it shows as "can't be shown".
- Quotes after a backslash aren't doubled (PHP's way), which ordinary CSV programs misread. Don't open
  and save the files in Excel first.

## Rules

- **People**: matched by phone number (E.164) **within the brand**. The same number in two brands is two
  chats. Someone without a lead gets none; if they enquire later, the history shows on that lead.
- **The same message in two files**: same brand, number, direction, time (to the second), text and file
  links. If one file has it three times at that moment, three are kept; an overlapping file with the
  same three adds none.
- **Already in the live chat**: same person and direction, same text, up to 2 minutes apart: left out.
  Each live message matches one row only.
- **Needs a decision** (not shown in the chat until decided): same text 2 to 15 minutes apart; one text
  contains the other within 2 minutes; or a live message without text (a file, a template) within a minute.
- **Text**: broken emojis and letters (UTF-8 read as Windows-1252) are repaired; HTML becomes WhatsApp's
  `*bold*`, `_italic_`, `~struck~`; everything else in HTML is dropped. Characters already lost (`?`)
  before the export can't be brought back; the dry run counts them.
- **Files**: the import keeps only the link. The chat shows the CRM's own copy of ConvertWay's files, through
  a short-lived link; ConvertWay's link never reaches the browser. Links to other websites open in a new tab
  and are never loaded by themselves. See [whatsapp-history-media.md](whatsapp-history-media.md).
- **Warnings** must be confirmed: this exact file was imported before; most of these people chat with
  another brand; the time zone looks wrong or differs from earlier files; one number has most incoming
  messages ("Sent to" may be our own number); over 2% of rows can't be read. A file already imported for
  **another brand** can't be imported at all.
- **Rollback with overlapping files**: a message that another imported file had too stays, and belongs
  to that import from then on.

## Limits to know

- A lead that has only old messages isn't in the WhatsApp inbox list; the history is on the lead and
  under Imported chats.
- A later file with a newer delivery status doesn't change a message that is already stored.
- Two identical messages in the same second, one at the end of a file and one at the start of the next,
  count as one.

## Data and security

| Collection                  | Holds                                                                  |
| --------------------------- | ---------------------------------------------------------------------- |
| `whatsapphistoryimports`    | One per file: settings, progress, results, who did what                |
| `whatsapphistoryuploads`    | The uploaded file in parts; deleted after the import, at most 7 days   |
| `whatsapphistorychats`      | One per brand and number: phone (encrypted) and its hash, counts       |
| `whatsapphistorymessages`   | Messages: text, sender and links in one encrypted field                |
| `whatsapphistoryreviews`    | Messages waiting for a decision                                        |
| `whatsapphistoryissues`     | Row numbers and reasons (no numbers, no text), at most 5,000 a file    |

Phones, text, staff names and links are encrypted with
`LEAD_DATA_KEY` (AES-256-GCM), also in the uploaded file and the preview. Nightly backups include these
collections. Files go up in parts of 700 KB, so nginx's 1 MB limit stays as it is.

## Space and speed

Measured with `scripts/whatsapp-history-perf.js` (made-up files, the real import, local MongoDB):

|                     | 500,000 messages, 187,000 people |
| ------------------- | -------------------------------- |
| Messages            | 347 bytes each + 66 for indexes  |
| People              | 245 bytes each + 102 for indexes |
| **Total**           | **259 MB** (209 data, 50 index)  |
| Opening a chat      | 0.4 ms, slowest 1.1 ms           |
| Rolling back 33,333 | 1.8 s without the speed limit    |

The 15 real files: 49,320 messages and 22,000 people take **29 MB** (20 MB messages, 8 MB people), and the
dry runs said 28. Importing them takes about 16 minutes at the normal speed.

About **0.52 to 0.58 MB per 1,000 messages**. Real texts can be longer or shorter: the dry run measures each
file. Atlas Free holds 512 MB for everything, and a full database stops the whole CRM, so:

- an import won't start, and stops, when the CRM's database would pass
  `WHATSAPP_HISTORY_MAX_DB_MB` (400);
- it stores at most `WHATSAPP_HISTORY_ROWS_PER_SECOND` (50) rows a second, as Atlas Free allows 100
  operations a second for the whole CRM: about 3.5 minutes for 10,000 rows, 2.8 hours for 500,000.

The limit counts this database only; other databases on the same cluster use the 512 MB too.

## Code

`backend/src/modules/whatsapp/history/`: `history.csv.js` (reading), `history.text.js` (repair, HTML,
links), `history.rows.js` (a row → a message), `history.match.js` (live duplicates), `history.store.js`
(ids, encryption, pages), `history.media.js` (the copies of files), `history.worker.js` (dry run, import, rollback), `history.service.js`,
`history.routes.js` (`/api/v1/whatsapp/history`). Frontend: `pages/whatsapp/settings/`,
`api/chatHistory.js`; the chat bubbles are in `pages/whatsapp/WhatsAppChat.jsx`.

Tests: `tests/whatsapp-history-parse.test.js`, `tests/whatsapp-history.test.js`, `tests/whatsapp-history-media.test.js`,
`tests/whatsapp-history-files.test.js`. To see the screens, run the sandbox (`docs/whatsapp-marketing.md`).

## Changes

- **2027-01-02**: Photos, videos, voice notes and documents show inside the imported messages, from the CRM's
  private copies, with preview and download (`feature/history-media`, not deployed). Escape in a window that
  was opened from another window now closes only the top one (all of the CRM).
- **2027-01-02**: Tried with the 15 real files on a local database. Fixed: `65…` numbers read as Indian,
  JSON messages shown as code, `chat_bot` rows refused, rows with `\"` refused, "Delievered" not known,
  `'-` shown as a name. File names and places show in the chat.
- **2027-01-02**: The 15 exports are imported on production: 45,065 messages, 20,499 people, 30 MB. 4,046 were
  already in live chats, 209 wait for a decision, 24 have no valid number.
- **2027-01-02**: First version. On production since 2 January 2027 (`d180d0a`).
