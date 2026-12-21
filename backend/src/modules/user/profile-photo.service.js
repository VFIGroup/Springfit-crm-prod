/**
 * Profile photos. Each person sets, changes or removes their own; people who manage users can
 * remove someone's photo (for example one that isn't suitable). The browser crops and shrinks the
 * picture before sending it, so stored photos are small squares.
 *
 * Photos are private files like visit photos: everyone signed in gets short-lived links for all
 * of them at once (`GET /users/photos`), and the screen shows them wherever a person's initials were.
 */
import { randomUUID } from 'node:crypto';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { publishAll } from '#modules/notification/notification.bus.js';
import { fileLink, saveFile } from '#services/file-storage.js';
import { ApiError } from '#utils/api-error.js';
import { User } from './user.model.js';
import { assertCanManageUser } from './user.service.js';

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;

const KINDS = [
  { mime: 'image/jpeg', ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mime: 'image/png',
    ext: 'png',
    magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  {
    mime: 'image/webp',
    ext: 'webp',
    magic: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
  },
];
export const PHOTO_TYPES = KINDS.map((kind) => kind.mime);

// Everyone's screens fetch the photo links again (someone's photo changed).
const announce = () => publishAll({ type: 'photos_changed' });

/** Saves a new photo for the person asking. The old file stays in storage but is no longer used. */
export async function setOwnPhoto(actor, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100) {
    throw ApiError.badRequest('No picture received.', { code: 'PHOTO_MISSING' });
  }
  if (buffer.length > PHOTO_MAX_BYTES) {
    throw ApiError.badRequest('The picture is too large (2 MB at most).', { code: 'PHOTO_TOO_LARGE' });
  }
  const kind = KINDS.find((candidate) => candidate.magic(buffer));
  if (!kind) throw ApiError.badRequest('Only JPEG, PNG or WebP pictures.', { code: 'PHOTO_TYPE' });

  const now = new Date();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const file = `profile-photos/${now.getUTCFullYear()}/${month}/${randomUUID()}.${kind.ext}`;
  await saveFile(file, buffer, { contentType: kind.mime });
  const updated = await User.updateOne(
    { _id: actor.id },
    { $set: { photo: { file, mime: kind.mime, at: now } } },
  );
  if (!updated.matchedCount) throw ApiError.notFound('User not found');
  announce();
  return { photo: await fileLink(file, { contentType: kind.mime }) };
}

export async function removeOwnPhoto(actor) {
  await User.updateOne({ _id: actor.id }, { $set: { photo: null } });
  announce();
  return { photo: null };
}

/** Removes someone else's photo (people who manage users, within their scope). */
export async function removeUserPhoto(actor, userId, requestInfo) {
  const user = await assertCanManageUser(actor, userId);
  if (!user.photo?.file) return { photo: null };
  await User.updateOne({ _id: user._id }, { $set: { photo: null } });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.USER_UPDATE,
    target: { type: 'user', id: user._id },
    changes: { photo: { from: 'set', to: null } },
    requestInfo,
  });
  announce();
  return { photo: null };
}

/** { [userId]: link } for every active person with a photo. Links last about 20 minutes. */
export async function photoLinks() {
  const people = await User.find({ isActive: true, 'photo.file': { $type: 'string' } })
    .select('photo')
    .lean();
  const entries = await Promise.all(
    people.map(async (person) => [
      String(person._id),
      (await fileLink(person.photo.file, { contentType: person.photo.mime })).url,
    ]),
  );
  return { photos: Object.fromEntries(entries) };
}
