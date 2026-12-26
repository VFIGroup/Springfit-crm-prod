/**
 * The backup bucket. The server may add and read backups, and nothing else: it has no permission to
 * delete them or to change the bucket (deploy/aws/backup-bucket.yaml), and this file has no delete.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import {
  GetBucketLifecycleConfigurationCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  GetObjectLockConfigurationCommand,
  GetPublicAccessBlockCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { config } from '#config/env.js';
import { BackupError } from './backup.errors.js';
import { retentionMatches } from './retention.js';

const UPLOAD_TRIES = 3;
let client = null;

function s3() {
  client ??= new S3Client({ region: config.backup.region });
  return client;
}
const Bucket = () => config.backup.bucket;
const base64 = (hex) => Buffer.from(hex, 'hex').toString('base64');
const failed = (code) => (error) => {
  throw new BackupError(code, `${error.name}: ${error.message}`);
};

/**
 * Uploads a file and proves it arrived whole: S3 refuses it unless the bytes match the SHA-256 we
 * send, and afterwards we ask S3 for the size and checksum it stored. It never replaces a backup that
 * is already there; the bucket refuses that too.
 */
export async function upload(file, key, { bytes, sha256 }) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await s3().send(
        new PutObjectCommand({
          Bucket: Bucket(),
          Key: key,
          Body: createReadStream(file), // a new stream each try: a used one can't be sent again
          ContentLength: bytes,
          ContentType: 'application/octet-stream',
          ChecksumSHA256: base64(sha256),
          IfNoneMatch: '*',
        }),
      );
      break;
    } catch (error) {
      const status = error.$metadata?.httpStatusCode;
      // Already there: an earlier try arrived but its answer got lost. The check below tells whether it's ours.
      if (status === 412) break;
      const refused = status >= 400 && status < 500 && ![408, 429].includes(status);
      if (refused || attempt >= UPLOAD_TRIES) failed('UPLOAD_FAILED')(error);
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
  const stored = await s3()
    .send(new HeadObjectCommand({ Bucket: Bucket(), Key: key, ChecksumMode: 'ENABLED' }))
    .catch(failed('UPLOAD_CHECK_FAILED'));
  if (stored.ContentLength !== bytes || stored.ChecksumSHA256 !== base64(sha256))
    throw new BackupError('UPLOAD_MISMATCH', `${key}: S3 holds something else than was sent`);
}

/** Every key under `prefix`, in order. */
export async function list(prefix) {
  const keys = [];
  let ContinuationToken;
  do {
    const page = await s3()
      .send(new ListObjectsV2Command({ Bucket: Bucket(), Prefix: prefix, ContinuationToken }))
      .catch(failed('BUCKET_UNREACHABLE'));
    keys.push(...(page.Contents ?? []).map((item) => item.Key));
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return keys.sort();
}

export async function download(key, file) {
  try {
    const result = await s3().send(new GetObjectCommand({ Bucket: Bucket(), Key: key }));
    await pipeline(result.Body, createWriteStream(file, { mode: 0o600 }));
  } catch (error) {
    failed('DOWNLOAD_FAILED')(error);
  }
}

/** The bucket's own protections. Each is null when the server isn't allowed to look. */
export async function bucketProtection() {
  const ask = (command, read) =>
    s3()
      .send(command)
      .then(read, (error) => {
        // "None is set" is an answer; "not allowed" or "can't reach" is not.
        if (error.$metadata?.httpStatusCode === 404 && error.name !== 'NoSuchBucket') return false;
        return null;
      });
  const [isPrivate, versioned, locked, retention] = await Promise.all([
    ask(new GetPublicAccessBlockCommand({ Bucket: Bucket() }), ({ PublicAccessBlockConfiguration: block }) =>
      ['BlockPublicAcls', 'IgnorePublicAcls', 'BlockPublicPolicy', 'RestrictPublicBuckets'].every(
        (key) => block?.[key] === true,
      ),
    ),
    ask(new GetBucketVersioningCommand({ Bucket: Bucket() }), ({ Status }) => Status === 'Enabled'),
    ask(new GetObjectLockConfigurationCommand({ Bucket: Bucket() }), ({ ObjectLockConfiguration: lock }) =>
      Boolean(lock?.Rule?.DefaultRetention),
    ),
    ask(new GetBucketLifecycleConfigurationCommand({ Bucket: Bucket() }), ({ Rules }) =>
      retentionMatches(Rules ?? [], config.backup.keep),
    ),
  ]);
  return { private: isPrivate, versioned, locked, retentionMatches: retention };
}
