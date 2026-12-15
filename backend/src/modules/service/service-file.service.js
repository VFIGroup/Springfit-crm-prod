/**
 * Photos and PDFs for tickets, claims and warranties. Files are never public: after an access
 * check the API hands out a short-lived link (services/file-storage.js).
 *
 * Who may open a file follows the record it is attached to. Each module that attaches files
 * registers a check for its record type with registerFileOwner().
 */
import { randomUUID } from 'node:crypto';
import { MAX_SERVICE_FILE_BYTES, SERVICE_FILE_KINDS } from '#constants/service.js';
import { fileLink, saveFile } from '#services/file-storage.js';
import { ApiError } from '#utils/api-error.js';
import { ServiceFile } from './service-file.model.js';

const KINDS = [
  { mime: 'image/jpeg', ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mime: 'image/webp',
    ext: 'webp',
    magic: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP',
  },
  { mime: 'application/pdf', ext: 'pdf', magic: (b) => b.subarray(0, 5).toString() === '%PDF-' },
];

/** Content types the upload route accepts (the bytes are checked as well). */
export const SERVICE_FILE_TYPES = Object.freeze(KINDS.map((kind) => kind.mime));

/** type -> async (actor, recordId) => boolean: may this person see that record? */
const owners = new Map();

export function registerFileOwner(type, canSeeRecord) {
  owners.set(type, canSeeRecord);
}

const cleanName = (name) =>
  String(name ?? '')
    .replace(/[^\w .()-]+/g, '')
    .trim()
    .slice(0, 120);

/** Saves an uploaded photo or PDF (raw bytes). Only real JPEG, WebP and PDF files are kept. */
export async function saveServiceFile(actor, buffer, { kind = 'photo', name = '' } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100) {
    throw ApiError.badRequest('No file received. Choose the file again.', { code: 'FILE_MISSING' });
  }
  if (buffer.length > MAX_SERVICE_FILE_BYTES) {
    throw ApiError.badRequest('That file is too large (950 KB at most)', { code: 'FILE_TOO_LARGE' });
  }
  const type = KINDS.find((candidate) => candidate.magic(buffer));
  if (!type) {
    throw ApiError.badRequest('Only photos (JPEG or WebP) and PDF files can be uploaded', {
      code: 'FILE_TYPE',
    });
  }
  const now = new Date();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const file = `service-files/${now.getUTCFullYear()}/${month}/${randomUUID()}.${type.ext}`;
  await saveFile(file, buffer, { contentType: type.mime });

  const doc = await ServiceFile.create({
    uploadedBy: actor.id,
    kind: SERVICE_FILE_KINDS.includes(kind) ? kind : 'photo',
    name: cleanName(name),
    file,
    bytes: buffer.length,
    mime: type.mime,
  });
  return toServiceFileDTO(doc);
}

export function toServiceFileDTO(doc) {
  return {
    id: String(doc._id),
    kind: doc.kind,
    name: doc.name,
    bytes: doc.bytes,
    mime: doc.mime,
    uploadedAt: doc.createdAt,
  };
}

async function canSee(actor, doc) {
  const { type, id } = doc.attachedTo ?? {};
  if (!type) return String(doc.uploadedBy) === String(actor.id);
  const check = owners.get(type);
  return check ? Boolean(await check(actor, id)) : false;
}

/** A short-lived link to a file, after checking access: { id, url, expiresAt, mime, name }. */
export async function serviceFileLink(actor, id) {
  const doc = await ServiceFile.findById(id).lean();
  if (!doc || !(await canSee(actor, doc))) throw ApiError.notFound('File not found');
  const { url, expiresAt } = await fileLink(doc.file, { contentType: doc.mime });
  return { id: String(doc._id), url, expiresAt, mime: doc.mime, name: doc.name };
}

/**
 * Attaches files the actor uploaded (and that aren't attached yet) to a record. Returns the
 * attached files' DTOs; ids that aren't theirs or are already used are refused.
 */
export async function attachServiceFiles(actor, ids, record) {
  const unique = [...new Set((ids ?? []).map(String))];
  if (unique.length === 0) return [];
  const docs = await ServiceFile.find({
    _id: { $in: unique },
    uploadedBy: actor.id,
    'attachedTo.type': null,
  }).lean();
  if (docs.length !== unique.length) {
    throw ApiError.badRequest('One of the files could not be used. Upload it again.', {
      code: 'FILE_NOT_USABLE',
    });
  }
  const now = new Date();
  const result = await ServiceFile.updateMany(
    { _id: { $in: unique }, 'attachedTo.type': null },
    { $set: { attachedTo: { type: record.type, id: record.id }, attachedAt: now } },
  );
  if (result.modifiedCount !== unique.length) {
    throw ApiError.conflict('One of the files was used somewhere else. Upload it again.', {
      code: 'FILE_NOT_USABLE',
    });
  }
  return docs.map((doc) => toServiceFileDTO(doc));
}

/** Files attached to one record, oldest first. */
export async function filesFor(type, id) {
  const docs = await ServiceFile.find({ 'attachedTo.type': type, 'attachedTo.id': id })
    .sort({ createdAt: 1 })
    .lean();
  return docs.map((doc) => toServiceFileDTO(doc));
}
