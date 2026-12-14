/**
 * Photos taken in the field app (check-ins, new shops). The file goes to file storage (disk or a
 * private S3 bucket, see services/file-storage.js); a VisitPhoto record says who may see it.
 * Photos are never public: after a scope check the API hands out a short-lived link.
 */
import { randomUUID } from 'node:crypto';
import { PERMISSIONS } from '#constants/permissions.js';
import { MAX_PHOTO_BYTES } from '#constants/visits.js';
import { User } from '#modules/user/user.model.js';
import { fileLink, saveFile } from '#services/file-storage.js';
import { hasPermission, isInScope } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { VISIT_SCOPE_FIELDS } from './visit.helpers.js';
import { VisitPhoto } from './visit.model.js';

const KINDS = [
  { mime: 'image/jpeg', ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mime: 'image/webp',
    ext: 'webp',
    magic: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP',
  },
];

/** Saves an uploaded photo (raw bytes) and returns its id. Only real JPEG/WebP files are kept. */
export async function savePhoto(actor, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100) {
    throw ApiError.badRequest('No photo received. Take the photo again.', { code: 'PHOTO_MISSING' });
  }
  if (buffer.length > MAX_PHOTO_BYTES)
    throw ApiError.badRequest('That photo is too large', { code: 'PHOTO_TOO_LARGE' });
  const kind = KINDS.find((candidate) => candidate.magic(buffer));
  if (!kind) throw ApiError.badRequest('Only camera photos (JPEG) can be uploaded', { code: 'PHOTO_TYPE' });

  const me = await User.findById(actor.id).select('team region').lean();
  const now = new Date();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const file = `visit-photos/${now.getUTCFullYear()}/${month}/${randomUUID()}.${kind.ext}`;
  await saveFile(file, buffer, { contentType: kind.mime });

  const photo = await VisitPhoto.create({
    uploadedBy: actor.id,
    assignedTo: actor.id,
    team: me?.team ?? null,
    region: me?.region ?? null,
    file,
    bytes: buffer.length,
    mime: kind.mime,
  });
  return { id: String(photo._id), bytes: photo.bytes };
}

/** Who may see a photo: whoever took it, or anyone with visit access whose scope covers them. */
function canSee(actor, photo) {
  if (String(photo.uploadedBy) === String(actor.id)) return true;
  const visitAccess = [PERMISSIONS.VISIT_VIEW, PERMISSIONS.VISIT_MANAGE].some((key) =>
    hasPermission(actor, key),
  );
  return visitAccess && isInScope(actor, photo, VISIT_SCOPE_FIELDS);
}

/** A short-lived link to a photo, after checking access: { id, url, expiresAt }. */
export async function photoLink(actor, id) {
  const photo = await VisitPhoto.findById(id).lean();
  if (!photo || !canSee(actor, photo)) throw ApiError.notFound('Photo not found');
  const { url, expiresAt } = await fileLink(photo.file, { contentType: photo.mime });
  return { id: String(photo._id), url, expiresAt };
}
