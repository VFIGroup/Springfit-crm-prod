# Keeping the photos and files of old ConvertWay chats

The import ([whatsapp-history.md](whatsapp-history.md)) keeps links only. A script copies the files
themselves. **Status: all 1,390 were copied on 2 January 2027 (1.33 GB, encrypted disk, outside the
repository), with a second copy in the CRM's private S3 bucket. Chats show that copy (Step 2): built and
tested, not deployed.**

## Do the links stop working?

Checked on 2 January 2027 with the 15 real exports: 1,390 files, each in one message.

| Brand     | Files |
| --------- | ----- |
| Springfit | 615   |
| Serta     | 463   |
| Durfi     | 125   |
| Amore     | 103   |
| Simmons   | 84    |

- All are in ConvertWay's own Amazon storage. None is a Meta link.
- No link has an end date, and Amazon reports no planned deletion. A sample of 54 from October to January
  all still opened (only their headers were asked for).
- **Treat the links as customer data**: a link is enough to open the file. Don't share or publish them.
- Nothing says how long ConvertWay keeps them after a plan ends. Treat **every link as at risk** from that day.

One Springfit file is empty (0 bytes) at ConvertWay too.

## Step 1: copy them before the plans end

`node scripts/whatsapp-history-media.js <folder with the CSVs>` counts; `--save <new folder>` downloads. It
asks ConvertWay's storage only (other links in messages are often spam and are never opened), follows no
redirects, can be run again for what is missing, and writes two lists without phone numbers:

- `manifest.csv`: each link, its file, size and checksum.
- `messages.csv`: which message each file belongs to (export, row, date, the file's own name). The link is
  also kept with the imported message, so the CRM can find the copy by it.

To start with one brand, put its exports in a folder of their own and run the script for that folder.

- Save to an encrypted disk, outside the repository. Then keep a second copy in the private S3 bucket.
- Order: the brand whose plan ends first. Springfit's ends on 5 January 2027. All five at once is simplest.
- Files sent after the export need a new export and another run.

## Step 2: the chats show the copies

Photos, videos, voice notes and documents show inside the imported messages: in a lead's chat, under
**Imported chats**, and under **Need your decision**.

| Kind                                  | In the chat            | Preview        | Download |
| ------------------------------------- | ---------------------- | -------------- | -------- |
| Photo, sticker                        | the photo              | larger, in a window | in the preview |
| Video, voice note                     | a player               | plays in place | yes      |
| PDF                                   | a card with its name   | in a window    | yes      |
| Office files, zip, anything not known | a card with its name   | no             | yes      |
| No copy, or an empty file             | a card that says so    | no             | no       |

- **Finding the copy**: `convertway-media/<brand>/<start of the SHA-256 of the link>.<ending>`, the name the
  script gives it. Nothing is stored with the message, so a copy added later shows by itself.
- **Who may open a file**: whoever may open a lead with the same brand and phone number (the rule for live
  WhatsApp files), and people who may import chat history. Checked at every request. Everyone else gets
  "not found". Files under **Need your decision** are for people who may import only.
- **Links**: the CRM signs one when the file comes on screen; it works for 10 to 20 minutes. The bucket stays private. A
  link that has run out is renewed once by itself. Whoever has a link can open that one file until it ends.
- **ConvertWay's links stay on the server.** The browser doesn't get them, so nothing depends on ConvertWay.
  A link to any other website shows as a link, as before, and is never loaded by itself.
- **What a file is** comes from its first bytes, not its name: 109 of the 111 ".mp3" files are really
  WhatsApp voice notes (Ogg) and 2 are MP4 audio. The download gets the right ending.
- If storage can't be reached, the message says so and has **Try again**. The rest of the chat works.
- Opening a file changes nothing: no read mark, no message, nothing in the database.

API: `GET /whatsapp/messages/:messageId/history-files/:index`, `GET /whatsapp/history/review/:id/files/:index`.
Code: `history/history.media.js`, `services/file-storage.js`, `pages/whatsapp/HistoryFile.jsx`. Tests:
`tests/whatsapp-history-files.test.js`.

Checked on 2 January 2027 with the real files, on the Mac only: 1,389 of 1,390 open (one is empty). All 111
voice notes and 53 of 54 videos play in Chrome; the other video can be downloaded.

**To know**

- Files of a later export need both steps again: the script, then the upload to S3. Until then the message
  says that the CRM has no copy.
- Rolling an import back leaves the copies in S3. Importing the file again finds them.

## Second copy in S3

Not in the backups bucket: that one deletes by age. 1.33 GB costs about $0.03 a month. The bucket keeps
versions, and the upload never replaces a file. The server's rights don't allow reading the bucket's own
public-access setting, so it was checked from outside: opening a file without signing in is refused (403).
