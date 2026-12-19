# Messages (staff chat)

A chat for the people who work here, inside the CRM: the **Messages** button in the top bar. Read this before
changing the module, and update it (including "Changes") in the same commit.

Built in stages:

1. **Core messaging** (live): direct chats and groups, replies, reactions, edit and delete, photos and
   PDFs, typing, "seen" ticks, unread badges.
2. **✨ AI writing helper** (live): fix or improve what you typed before sending.
3. **Extras** (live): search inside a chat, pinned messages, forwarding, @mentions, message info (who has
   seen it), desktop alerts. Link previews for ticket and customer links (leads have no link of their own yet).

## Who uses it

Everyone who is signed in. There is no permission for it: nobody is left out of a conversation, and
what a person can read is decided by **membership of the chat**, checked on every request. A chat id
alone gives nothing: someone who is not in the chat gets "not found", the same answer as for a made-up id.

Messages never contain phone numbers or emails of customers unless a person types them. The people
list shows name and team only.

## What it does

- **Direct chats:** one per pair of people, however it is started (`directKey`).
- **Groups:** a name, 3 to 100 people, one or more admins. Admins rename, add and remove people and make
  other admins, and can delete anyone's message. Anyone can leave; if the last admin leaves, the person
  who joined first becomes admin. Changes show as small system lines ("Asha added Ravi").
- **Messages:** up to 3,000 characters, links are clickable. Reply (quoted, click to jump), react with any
  emoji (several per message, a person toggles theirs), edit your own for 24 hours ("Edited"), delete
  (shows "This message was deleted"; its photos can no longer be opened).
- **Photos and PDFs:** up to 5 per message and 4 MB each (the browser shrinks photos). Real file types
  only (JPEG, PNG, WebP, PDF, checked by their first bytes). Files are never public: a short-lived link is
  given only to members of the chat, and a file nobody has sent yet can only be opened by who added it.
  Paste, drag and drop, or the paperclip.
- **Live:** new messages, edits, reactions, "typing…" and "seen" ticks arrive without reloading.
- **Unread:** a number per chat, a badge on the top bar's Messages button, and `(2)` in the browser tab title.
  Muted chats don't count in the top bar. The open chat is marked read while the tab is visible; a
  "New messages" line shows where you stopped reading.
- **Edit and delete** are buttons in the toolbar that shows when you hover (or tap) your own message: a pencil
  (24 hours after sending) and a bin (group admins can also delete anyone's). A message you changed shows
  "Edited" next to the time. A deleted one stays in the chat as "You deleted this message" or "Asha deleted
  this message" (the API sends `deletedBy`), so nothing silently vanishes.
- **Pin and mute** are per person. A chat nobody has written in is hidden from the list.
- **Search** in the left pane filters chats and also finds colleagues to start a chat with.
- **Sending is safe to retry:** the browser sends a `clientId` with each message, so a retry after a bad
  connection never saves it twice. A message that could not be sent stays on screen with **Retry**.
- A deactivated person can no longer be messaged (existing chats stay readable).

No bell notification is stored for each message: that would flood the 90-day notification inbox. A message
shows as a pop-up (with **Open**) when you are not looking at that chat, unless it is muted or you are on
the Messages page.

## Stage 3 extras

- **Search in a chat:** the magnifier in the chat header. Finds text in that chat only (two letters or
  more, newest first, deleted messages left out; typed characters are plain text, not patterns). Choosing a
  result scrolls to the message, loading older history until it is found (up to 40 pages), and flashes it.
- **Pinned messages:** anyone in the chat can pin or unpin from the message's ⋯ menu, up to 10 per chat.
  A slim bar under the header shows the latest pin; each click jumps to it and moves to the next pin. The
  chat gets a line "Asha pinned a message". Pins are shared by everyone in the chat.
- **Forward:** ⋯ → Forward, up to 5 of your chats at once. All or nothing: if any chat is not yours,
  nothing is sent. Text and files are copied (files are new records pointing at the same stored file, so
  members of the new chat can open them); replies, tags and reactions are not. Shown as "Forwarded". System
  lines and deleted messages cannot be forwarded.
- **@mentions** (groups): typing `@` lists the other members; the name is inserted as `@Name` and the
  person is saved on the message (`mentions`). The server keeps only members of that chat and never the
  sender. A tagged name is highlighted. Tagging breaks through **mute**: the person still gets a pop-up and
  the chat still counts in their menu number (only the tagged messages), and the chat list shows an `@` badge.
- **Message info:** ⋯ → Message info on your own message shows who has seen it (and when) and who has not,
  from each person's read marker. Only the sender can open it.
- **Link previews:** a link to a ticket or customer page of this CRM (same address as the browser's) shows a
  small card under the text: kind, title (`T-000123 · subject` or the customer's name), one line of context
  (the ticket's customer, or the customer's city and brands) and the ticket's stage. Nothing is stored on the
  message; each viewer's browser asks `GET /chat/link-preview` and the server checks that person with the
  page's own rules (`ticketVisibility`, `canReadCustomers`). If they could not open the page, or it does not
  exist, the answer is the same 404 and no card is drawn, so a card never reveals that a record exists.
  Cards never carry a phone number, email or address. Up to three per message; clicking opens the page in the
  app. Lead links are not covered because leads open in a drawer and have no address of their own.
- **Desktop alerts:** a one-time banner above the chat list offers browser notifications for messages that
  arrive while the tab is in the background (not for muted chats unless you are tagged). Clicking the alert
  opens the chat. Nothing is stored on the server; the choice is remembered in the browser.

## How live delivery works

No new connection: chat events travel on the stream every signed-in screen already keeps
(`GET /notifications/stream`, Server-Sent Events), published through `notification.bus.js`. Sending, editing,
typing and so on are plain requests. The browser applies each event straight to its cached chat list and
history (`frontend/src/api/chatLive.js`); after a reconnection it reloads what is on screen.

Events (all carry `conversationId`): `chat.message` (`message`), `chat.update` (an edited, deleted or
reacted-to `message`), `chat.read` (`userId`, `at`), `chat.typing` (`user`), `chat.conversation` (the list
changed; `removed: true` for someone taken out of the chat).

The event bus and "online" are in memory, which is why the API runs as a single process
(`ecosystem.config.cjs`). With several processes the bus needs Redis first (noted in `notification.bus.js`).
"Online" is the same as for the rest of the CRM (a stream is open, with a 90 s grace period).

## Data (MongoDB collections)

- `chatconversations`: `type` (direct | group), `name`, `createdBy`, `directKey` (unique for direct
  chats), `members[{ user, role, joinedAt, lastReadAt, pinned, mutedUntil }]`, `lastMessage` (preview for
  the list) and `lastMessageAt`. A member's `lastReadAt` drives both their unread count and the others'
  "seen" ticks.
- `chatmessages`: `conversation`, `kind` (text | system), `sender`, `text`, `replyTo`, `attachments`,
  `reactions[{ emoji, users }]`, `editedAt`, `deletedAt`, `clientId` (unique per chat and sender).
  Messages are kept (no expiry): they are company records. Deleting only hides.
- `chatfiles`: the stored file's key, type, size, the chat, who added it, and the message that uses it.
- `chataiusages`: tokens per ✨ use (stage 2). Never the text.

Files live under `chat-files/YYYY/MM/<uuid>.<ext>` in the same storage as other uploads
(`FILE_STORAGE=disk|s3`).

## Audit log

Only two things are written to Admin → Activity logs, and never any message text:
`chat.group_create` ("Created a message group") and `chat.message_removed` (an admin removed someone else's
message from a group).

## API

All under `/api/v1/chat`, signed-in users only.

- `GET  /people?q&limit`: colleagues (`id`, `name`, `team`, `online`).
- `GET  /unread`: `{ messages, chats }` for the top bar badge (muted chats left out).
- `GET  /conversations`: my chats, newest first, each with `unread`, `pinned`, `muted`, `members`, `lastMessage`.
- `POST /conversations/direct` `{ userId }`: opens (or creates) the chat with that person.
- `POST /conversations/group` `{ name, memberIds }`.
- `GET  /conversations/:id`; `PATCH /conversations/:id` `{ name }` (admin).
- `PATCH /conversations/:id/me` `{ pinned?, muted? }`.
- `POST /conversations/:id/members` `{ userIds }` (admin); `DELETE /conversations/:id/members/:userId`
  (admin, or yourself to leave); `PATCH /conversations/:id/members/:userId` `{ admin }` (admin).
- `GET  /conversations/:id/search?q&limit` → `{ messages }` (newest first); `GET /conversations/:id/pinned` → `{ messages }`.
- `GET  /conversations/:id/messages?before=<messageId>&limit` → `{ messages, hasMore }` (30 a page, oldest first).
- `POST /conversations/:id/messages` `{ text, replyTo?, fileIds?, mentions?, clientId }`.
- `POST /conversations/:id/read`; `POST /conversations/:id/typing` (nothing stored, at most one per 1.5 s).
- `POST /conversations/:id/files?name=`: the file's bytes with its own `Content-Type` (4 MB).
  nginx allows this one route up to 5 MB (`deploy/nginx/vfi-crm.conf`); everything else stays at 1 MB.
- `GET  /files/:id`: a short-lived link to a file.
- `GET  /link-preview?type=ticket|customer&id=` → `{ preview }`; 404 `LINK_NOT_AVAILABLE` when this person cannot open it.
- `GET  /ai/status` → `{ available, modes }`; `POST /ai/rewrite` `{ text, mode }` → `{ text, unchanged }`.
  Modes: improve, fix, professional, friendly, shorter, longer, english. 503 `AI_NOT_SET_UP` without a key,
  429 over 20 a minute per person, 422 `REWRITE_REFUSED`.
- `PATCH /messages/:id/pin` `{ pinned }`; `POST /messages/:id/forward` `{ conversationIds }` (1 to 5) → `{ messages }`;
  `GET /messages/:id/info` → `{ sentAt, seen, notYet }`.
- `PATCH /messages/:id` `{ text }`; `DELETE /messages/:id`; `POST /messages/:id/reactions` `{ emoji }` (toggle).

## Code

- `backend/src/modules/chat/`: `chat.model.js`, `chat.service.js` (chats, messages, reactions, read, typing),
  `chat-file.service.js` (uploads and links), `chat-ai.service.js` (✨ rewrite), `chat-link.service.js` (link cards), `chat.routes.js`, `chat.validation.js`.
- `backend/src/constants/chat.js`: limits.
- `frontend/src/pages/messages/`: `MessagesPage` (two panes; one at a time on phones), `ConversationList`,
  `ConversationItem`, `ChatPane`, `MessageList` (grouping, smart scrolling, older history on scroll up),
  `MessageBubble`, `Composer` (with the @ list), `AiAssist` (✨ popover), `ChatSearch`, `PinnedBar`,
  `ForwardDialog`, `MessageInfoDialog`, `DesktopAlertsBanner`, `LinkPreview`, `NewChatDialog`, `ConversationInfo`, `PeoplePicker`, `ChatAttachments`,
  `chatFormat.js`.
- `frontend/src/api/chat.js` (queries, mutations, optimistic sending), `chatLive.js` (live events),
  `useChatTitleBadge.js`; `frontend/src/lib/chatTyping.js`.
- New shared pieces: `components/ui/Popover.jsx`, `Menu.jsx`, `EmojiPicker.jsx`. The bubbles use the
  existing theme tokens (no new ones), so all six themes work.

## Tests

`backend/tests/chat.test.js` (in-memory MongoDB):

- People list (no contact details), one direct chat per pair, no chat with yourself or a deactivated person.
- Sending, unread counts and mark-read, sending twice with one `clientId` saves once, paging with `before`,
  replies with the quoted message, empty messages refused.
- A non-member gets 404 on every chat route.
- Edit (author only, 24 h), delete (author; admin in groups), reactions toggling, non-emoji refused.
- Groups: size rules, admin-only changes, a removed member loses access, last admin leaving, audit entries
  without message text, pin and mute kept private, muted chats out of the menu number.
- Files: only members open them, only real photos and PDFs, size limit, a file is sent once, deleting the
  message hides it.
- Stage 3 (`backend/tests/chat-extras.test.js`): search (order, deleted left out, special characters, members
  only), pins (shared, 10 at most, not on deleted messages), forwarding (files copied and openable only in the
  new chat, all or nothing, refused for deleted and system messages), mentions (only other members, mute
  break-through counts only tagged messages, none shown on deleted ones), message info (sender only).
- Link previews (`backend/tests/chat-links.test.js`): ticket card for those who can open the ticket, the same 404 for
  hidden, missing and malformed links, customer card without contact details, login needed.
- Live: the other member (and the sender's other tabs) get `chat.message` and `chat.typing` on the stream;
  someone outside the chat gets nothing.

## ✨ AI writing helper

The ✨ button in the composer (or Ctrl/Cmd+Shift+E) sends the draft to the WhatsApp AI layer
(`modules/whatsapp/ai/ai.providers.js`, first model in `AI_MODELS_ENABLED` with a key, Haiku 5.5) and shows
the result in a card. Nothing changes until **Use this**; a toast offers Undo. The draft goes to the AI only
when ✨ is pressed. The text is never stored or logged; `ChatAiUsage` keeps only token counts. The button is
hidden when no AI key is set up. The draft is passed inside `<message>` tags as data, with a fixed system prompt.

## Changes

- **2026-12-18**: Stage 1 built: direct chats and groups, replies, reactions, edit and delete, photos and PDFs,
  typing, seen ticks, unread badges (menu, list and tab title), pop-ups, pin and mute.
- **2026-12-18**: Stage 2 built: ✨ writing helper (7 modes, Use this / Another version / Undo, rate limit,
  token usage only). `ai.providers.js` now leaves out `tools` when there are none. Real-model quality not yet
  tried with a live key. Tests: `backend/tests/chat-ai.test.js`.
- **2026-12-18**: Stage 3 built: search in a chat, pinned messages, forwarding, @mentions (break through
  mute), message info, desktop alerts. `chatmessages` gained `mentions`, `forwarded`, `pinnedAt`, `pinnedBy`
  (all optional, so old messages keep working; one new partial index on `pinnedAt`). Link previews for CRM
  records are not built: they would need each person's lead and ticket permissions checked per link.
- **2026-12-18**: Link previews for ticket and customer links (checked per viewer, no contact details, no data stored).

- **2026-12-18**: Chat list: the options (⋯) button no longer covers the time (it takes the badges' place on hover). Edit and delete moved out of the ⋯ menu into the message toolbar; deleted messages say who deleted them.
- **2026-12-19**: Messages moved from the sidebar to a button in the new top bar (`components/AppHeader.jsx`),
  with the unread badge; it still updates live.
- **2026-12-19**: Orbi (`docs/orbi.md`) can write a message for someone: it shows a draft, and the person's
  **Send** posts it through the normal API (`/conversations/direct`, then `/messages` with a `clientId`).
