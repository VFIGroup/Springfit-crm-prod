/**
 * Where uploaded files (visit photos, service photos and PDFs) are kept. FILE_STORAGE picks one of two places:
 *   - disk: config.uploads.dir. Local development and tests.
 *   - s3:   a private S3 bucket. Production. The server's IAM role gives access, so no keys in .env.
 * Keys look the same in both: "visit-photos/2026/12/<uuid>.jpg".
 *
 * Files are never public. Callers check who may see a file, then hand out a short-lived link
 * (fileLink): a signed S3 link, or for disk a signed /files link that this module serves.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { API_PREFIX } from '#constants/api.js';
import { ApiError } from '#utils/api-error.js';

// Links are the same for 10 minutes, so the browser can cache the file, and each works for 20:
// whoever gets one has at least 10 minutes to use it.
const LINK_WINDOW_MS = 10 * 60_000;
const LINK_LIFETIME_S = 20 * 60;
const CACHE_SECONDS = 600;
const PEEK_TIMEOUT_MS = 10_000;

const TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
  // WhatsApp files (voice notes, videos, documents customers send).
  ogg: 'audio/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  amr: 'audio/amr',
  mp4: 'video/mp4',
  '3gp': 'video/3gpp',
  txt: 'text/plain',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** The file extension stored files of this type get ("image/png" -> "png"), or "bin". */
export function extensionFor(contentType) {
  const type = String(contentType ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  return Object.keys(TYPES).find((extension) => TYPES[extension] === type) ?? 'bin';
}

let client = null;
const isS3 = () => config.uploads.driver === 's3';
const bucket = () => config.uploads.s3.bucket;

function s3() {
  client ??= new S3Client({ region: config.uploads.s3.region });
  return client;
}

/** Absolute path of a key in the upload folder (keys can't climb out of it). */
function diskPath(key) {
  const root = path.resolve(config.uploads.dir);
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw ApiError.notFound('File not found');
  return full;
}

// Disk links are signed with a key derived from the JWT secret (never the secret itself).
const linkKey = () => createHmac('sha256', config.jwt.accessSecret).update('file-links').digest();
const signDiskLink = (key, expires, { type = '', download = '' } = {}) =>
  createHmac('sha256', linkKey())
    .update([key, expires, ...(type || download ? [type, download] : [])].join('\n'))
    .digest('hex');

/** "attachment" with the name the file gets on the person's computer, whatever letters it has. */
const attachment = (name) =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\%]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`;

/** Stores a file under `key`. */
export async function saveFile(key, buffer, { contentType }) {
  if (isS3()) {
    await s3().send(
      new PutObjectCommand({ Bucket: bucket(), Key: key, Body: buffer, ContentType: contentType }),
    );
    return;
  }
  const full = diskPath(key);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, buffer, { flag: 'wx' });
}

/** A stored file's bytes (for sending it on, e.g. to WhatsApp). Only after checking access. */
export async function readStoredFile(key) {
  if (isS3()) {
    const result = await s3().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
    return Buffer.from(await result.Body.transformToByteArray());
  }
  return readFile(diskPath(key));
}

/**
 * A stored file's size and first bytes ({ size, head }), or null when there is no such file.
 * Throws when the storage itself can't be reached.
 */
export async function peekStoredFile(key, bytes = 64) {
  if (isS3()) {
    try {
      const result = await s3().send(
        new GetObjectCommand({ Bucket: bucket(), Key: key, Range: `bytes=0-${bytes - 1}` }),
        { abortSignal: AbortSignal.timeout(PEEK_TIMEOUT_MS) },
      );
      const head = Buffer.from(await result.Body.transformToByteArray());
      // "bytes 0-63/48213"
      return { size: Number(result.ContentRange?.split('/')[1] ?? head.length), head };
    } catch (error) {
      if (error.name === 'NoSuchKey' || error.name === 'NotFound') return null;
      if (error.name === 'InvalidRange') return { size: 0, head: Buffer.alloc(0) }; // an empty file
      throw error;
    }
  }
  let file;
  try {
    file = await open(diskPath(key));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(bytes), 0, bytes, 0);
    return { size: (await file.stat()).size, head: buffer.subarray(0, bytesRead) };
  } finally {
    await file.close();
  }
}

/**
 * A link that shows the file to whoever has it, for a limited time. Only call this after
 * checking that the person may see the file. With `download` (a file name) the browser saves the
 * file instead of showing it. Returns { url, expiresAt }.
 */
export async function fileLink(key, { contentType, download } = {}) {
  const windowStart = Math.floor(Date.now() / LINK_WINDOW_MS) * LINK_WINDOW_MS;
  const expiresAt = new Date(windowStart + LINK_LIFETIME_S * 1000);
  if (isS3()) {
    const command = new GetObjectCommand({
      Bucket: bucket(),
      Key: key,
      ResponseContentType: contentType,
      ...(download && { ResponseContentDisposition: attachment(download) }),
      ResponseCacheControl: `private, max-age=${CACHE_SECONDS}`,
    });
    const url = await getSignedUrl(s3(), command, {
      expiresIn: LINK_LIFETIME_S,
      signingDate: new Date(windowStart),
    });
    return { url, expiresAt };
  }
  const expires = Math.floor(expiresAt.getTime() / 1000);
  // The type and name only go in the link when a download was asked for: other links stay as they were.
  const extra = download ? { type: contentType ?? '', download } : {};
  const query = new URLSearchParams({
    key,
    expires: String(expires),
    ...extra,
    signature: signDiskLink(key, expires, extra),
  });
  return { url: `${API_PREFIX}/files?${query}`, expiresAt };
}

/** GET /files: serves a disk file to anyone holding a valid, unexpired link from fileLink(). */
export async function sendDiskFile(req, res) {
  const { key, expires, signature, type = '', download = '' } = req.query;
  const expected =
    [key, type, download].every((value) => typeof value === 'string') && /^\d+$/.test(String(expires))
      ? signDiskLink(key, expires, { type, download })
      : null;
  const valid =
    !isS3() &&
    expected &&
    typeof signature === 'string' &&
    signature.length === expected.length &&
    timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) &&
    Number(expires) * 1000 > Date.now();
  if (!valid) throw ApiError.notFound('This link has expired. Open the photo again.');

  const full = diskPath(key);
  const info = await stat(full).catch(() => null);
  if (!info) throw ApiError.notFound('File not found');
  res.set({
    'Content-Type': type || (TYPES[path.extname(full).slice(1).toLowerCase()] ?? 'application/octet-stream'),
    ...(download && { 'Content-Disposition': attachment(download) }),
    'Content-Length': String(info.size),
    'Cache-Control': `private, max-age=${CACHE_SECONDS}`,
  });
  await new Promise((resolve, reject) => {
    createReadStream(full).on('error', reject).on('end', resolve).pipe(res);
  });
}

/** One line at startup saying where files go, and (for S3) whether the bucket can be reached. */
export async function logStorageSetup() {
  if (!isS3()) {
    logger.info(`File storage: disk (${config.uploads.dir})`);
    return;
  }
  try {
    await s3().send(new HeadBucketCommand({ Bucket: bucket() }));
    logger.info(`File storage: S3 bucket ${bucket()} (${config.uploads.s3.region})`);
  } catch (error) {
    logger.error(
      `File storage: can't reach S3 bucket ${bucket()} (${error.name}). Photo uploads will fail until the server's IAM role can use it.`,
    );
  }
}
