# Keeping the photos and files of old ConvertWay chats

The import ([whatsapp-history.md](whatsapp-history.md)) keeps links only. **Status: a script that copies the
files to a folder is ready and tested, but hasn't downloaded anything. Showing the copies in the CRM isn't
built.**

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

In size, from the sample: about 1 to 1.5 GB, most of it PDFs. The exact size is known after copying.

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

## Step 2: show the copies in the CRM (proposal)

1. Put the files in the CRM's private S3 bucket, as live WhatsApp files are: encrypted, no public access,
   opened through a short-lived link after checking that the person may see the chat.
2. Check the type from the content, not the name: photos, audio, video, PDF and Office files only.
3. The chat shows the CRM's copy if there is one, otherwise the old link. Messages don't have to be
   imported again: the script's file name is made from the link, so each link finds its copy.
4. Rolling an import back also deletes its copies, unless another message uses them.

MongoDB isn't affected much (about 0.3 MB).

## Needs approval

- Step 1: downloading the files, and where to keep them.
- Step 2: building it, and uploading the files to S3.
