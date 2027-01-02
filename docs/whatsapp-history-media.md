# Proposal: keeping the photos and files of old ConvertWay chats

**Status: not built, not approved.** The import ([whatsapp-history.md](whatsapp-history.md)) keeps the
links only. This is how the files themselves could be kept.

## Do the links stop working?

Not known yet: it depends on where ConvertWay's links point, and no real file has been through the dry
run. The dry run lists every host and what its links say:

| The dry run says                        | What it means                                              |
| --------------------------------------- | ---------------------------------------------------------- |
| "WhatsApp's own links"                  | Meta's links stop after about 5 minutes: already dead      |
| "The last one stops …" (signed links)   | The date in the link: copy before it                       |
| "No end date in the link"               | Works as long as ConvertWay keeps the file, maybe not after the plan ends |

A link without an end date is no promise. Assume files can go when a brand's ConvertWay plan ends.
Links like these usually open for anyone who has them, without signing in.

## Proposed way

1. **Try one brand's sample by hand**: 20 links of each host and age, to learn what still opens, types
   and sizes. This gives the real storage figure.
2. **A separate job**, started by a Super Admin or Developer for one import, never part of the import:
   - only hosts on a short list approved after step 1, https only, no private or internal addresses
     (also checked after each redirect), at most 3 redirects;
   - no cookies or CRM credentials sent; at most 16 MB and 30 seconds a file, 2 at a time;
   - the type is checked from the file's content, not its name. Photos, audio, video, PDF and Office
     files only; anything else is skipped and reported.
3. **Stored in the CRM's private S3 bucket**, as live WhatsApp files are: encrypted, no public access, a
   random name without phone number or customer name, opened through a short-lived link after checking
   that the person may see the chat. The same file sent to many people (a campaign picture) is stored once.
4. The chat shows the CRM's copy if there is one, otherwise the old link. Rolling an import back also
   deletes its copies, unless another message uses them.
5. A report: copied, no longer available, skipped.

MongoDB would hold about 200 bytes a file, so this doesn't change the database size much. S3 cost depends
on the sample.

## Needed first

- A dry run of the real files (hosts and end dates).
- Approval to open the links: it is a request to ConvertWay's or its storage provider's servers.
- Doing it **before** the brand's ConvertWay plan ends.
