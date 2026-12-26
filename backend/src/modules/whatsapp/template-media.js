/**
 * Files for template media headers (images, videos, PDFs), per brand.
 *
 * - Checked on the way in: the type must be one WhatsApp takes for that header, the file's own
 *   bytes must say the same type (a renamed file is refused), and it must be small enough.
 * - Kept privately (file-storage.js) and only ever listed or linked for its own brand.
 * - Uploaded to WhatsApp when it is sent, for the sending number (media ids last about 30 days,
 *   so after 25 the file is uploaded again), or to Meta's upload API as a new template's sample.
 */
import { createHash, randomUUID } from 'node:crypto';
import { LEAD_BRANDS } from '#constants/leads.js';
import { extensionFor, fileLink, readStoredFile, saveFile } from '#services/file-storage.js';
import { ApiError } from '#utils/api-error.js';
import { HEADER_MEDIA } from './template-compat.js';
import { WhatsAppTemplateMedia } from './template.model.js';
import * as graph from './whatsapp.graph.js';

export const MEDIA_TYPES = Object.freeze(Object.values(HEADER_MEDIA).flatMap((rule) => rule.types));
export const MAX_MEDIA_BYTES = Math.max(...Object.values(HEADER_MEDIA).map((rule) => rule.maxBytes));
const REUPLOAD_AFTER_MS = 25 * 24 * 60 * 60 * 1000;

const kindOf = (mimeType) =>
  Object.entries(HEADER_MEDIA).find(([, rule]) => rule.types.includes(mimeType))?.[0] ?? null;
const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;

/** The type a file's first bytes say it is (only the types headers take), or null. */
export function sniffType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return 'image/png';
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buffer.subarray(4, 8).toString('latin1') === 'ftyp') {
    return buffer.subarray(8, 11).toString('latin1') === '3gp' ? 'video/3gpp' : 'video/mp4';
  }
  return null;
}

const toDTO = (media) => ({
  id: String(media._id),
  brand: media.brand,
  kind: media.kind,
  mimeType: media.mimeType,
  size: media.size,
  filename: media.filename,
  uploadedAt: media.createdAt,
  uploadedBy: media.uploadedBy?.name
    ? { id: String(media.uploadedBy._id), name: media.uploadedBy.name }
    : null,
});

const cleanName = (filename, mimeType) =>
  String(filename ?? '')
    .replace(/[\\/\0\r\n]/g, ' ')
    .trim()
    .slice(0, 200) || `header.${extensionFor(mimeType)}`;

/** Keeps a header file for a brand (or returns the same file kept before). */
export async function uploadTemplateMedia({ actor, brand, buffer, mimeType, filename }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw ApiError.badRequest('Choose a file.');
  const kind = kindOf(mimeType);
  if (!kind) {
    throw ApiError.badRequest(
      'Template headers take JPEG or PNG images, MP4 or 3GP videos, or PDF documents.',
      {
        code: 'WHATSAPP_MEDIA_TYPE',
      },
    );
  }
  if (sniffType(buffer) !== mimeType) {
    throw ApiError.badRequest('The file isn’t what its type says it is.', { code: 'WHATSAPP_MEDIA_TYPE' });
  }
  if (buffer.length > HEADER_MEDIA[kind].maxBytes) {
    throw ApiError.badRequest(
      `${HEADER_MEDIA[kind].label} headers can be at most ${HEADER_MEDIA[kind].maxBytes / 1024 / 1024} MB.`,
      { code: 'WHATSAPP_MEDIA_SIZE' },
    );
  }
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const same = await WhatsAppTemplateMedia.findOne({ brand, sha256, removedAt: null })
    .populate('uploadedBy', 'name')
    .lean();
  if (same) return toDTO(same);
  const at = new Date();
  const key = `whatsapp-templates/${brand}/${at.getUTCFullYear()}/${String(at.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}.${extensionFor(mimeType)}`;
  await saveFile(key, buffer, { contentType: mimeType });
  const media = await WhatsAppTemplateMedia.create({
    brand,
    kind,
    mimeType,
    size: buffer.length,
    filename: cleanName(filename, mimeType),
    key,
    sha256,
    uploadedBy: actor?.id ?? null,
  });
  return toDTO({ ...media.toObject(), uploadedBy: actor?.id ? { _id: actor.id, name: actor.name } : null });
}

/** A brand's header files, newest first (optionally one kind). */
export async function listTemplateMedia(brand, { kind } = {}) {
  const items = await WhatsAppTemplateMedia.find({ brand, removedAt: null, ...(kind && { kind }) })
    .sort({ createdAt: -1 })
    .limit(200)
    .populate('uploadedBy', 'name')
    .lean();
  return items.map(toDTO);
}

/** One of the brand's files, or 404 (another brand's file is never found). */
export async function templateMediaFor(id, brand) {
  const media = /^[a-f\d]{24}$/i.test(String(id ?? ''))
    ? await WhatsAppTemplateMedia.findOne({ _id: id, brand, removedAt: null }).lean()
    : null;
  if (!media) throw ApiError.notFound(`That file isn’t in ${brandLabel(brand)}’s header files.`);
  return media;
}

/** A short-lived link to look at one of the brand's files. */
export async function templateMediaLink(id, brand) {
  const media = await templateMediaFor(id, brand);
  return fileLink(media.key, { contentType: media.mimeType });
}

/** Takes a file out of the brand's list (messages already sent keep their copy). */
export async function removeTemplateMedia(id, brand) {
  const media = await templateMediaFor(id, brand);
  await WhatsAppTemplateMedia.updateOne({ _id: media._id }, { $set: { removedAt: new Date() } });
}

/**
 * The WhatsApp media id of this file for the sending number (sending context): uploaded now
 * unless it was uploaded for that number in the last 25 days. Not retried on failure.
 */
export async function whatsappMediaIdFor(media, context) {
  const recent = (media.uploads ?? []).find(
    (upload) =>
      upload.phoneNumberId === String(context.phoneNumberId) &&
      Date.now() - new Date(upload.at).getTime() < REUPLOAD_AFTER_MS,
  );
  if (recent) return recent.waMediaId;
  const buffer = await readStoredFile(media.key);
  const waMediaId = await graph.uploadMedia(context, buffer, {
    mimeType: media.mimeType,
    filename: media.filename,
  });
  await WhatsAppTemplateMedia.updateOne(
    { _id: media._id },
    {
      $pull: { uploads: { phoneNumberId: String(context.phoneNumberId) } },
    },
  );
  await WhatsAppTemplateMedia.updateOne(
    { _id: media._id },
    { $push: { uploads: { phoneNumberId: String(context.phoneNumberId), waMediaId, at: new Date() } } },
  );
  return waMediaId;
}

/** Meta's upload handle of this file, as the sample of a new template's media header. */
export async function sampleHandleFor(media, { appId, credentials }) {
  const buffer = await readStoredFile(media.key);
  return graph.uploadTemplateSample(
    appId,
    buffer,
    { mimeType: media.mimeType, filename: media.filename },
    credentials,
  );
}
