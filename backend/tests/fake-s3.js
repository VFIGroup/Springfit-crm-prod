/**
 * A small S3 on this machine, for tests and the sandbox: enough of the real one for the backups
 * (docs/backups.md). It checks the SHA-256 of an upload like S3 does, and refuses every request the
 * server's IAM policy doesn't allow, so code that tries to delete a backup fails here too.
 */
import { createHash } from 'node:crypto';
import http from 'node:http';

export async function startFakeS3({ bucket, keep = { daily: 14, weekly: 56, monthly: 372 } }) {
  const state = {
    objects: new Map(), // key -> { body, sha256 }
    refused: [],
    failUploads: 0, // answer this many uploads with 503
    loseAnswers: 0, // store this many uploads, but answer 503
    denyUploads: false,
    protection: { private: true, versioned: true, locked: true, keep: { ...keep } },
  };
  const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://s3');
      const [, name, ...rest] = decodeURIComponent(url.pathname).split('/');
      const key = rest.join('/');
      const xml = (status, body, headers = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/xml', ...headers });
        res.end(req.method === 'HEAD' ? undefined : `<?xml version="1.0" encoding="UTF-8"?>${body}`);
      };
      const refuse = (status, code) =>
        xml(status, `<Error><Code>${code}</Code><Message>${code}</Message></Error>`);
      if (name !== bucket) return refuse(404, 'NoSuchBucket');
      const { protection } = state;

      if (!key && req.method === 'GET') {
        if (url.searchParams.has('publicAccessBlock')) {
          const flags = ['BlockPublicAcls', 'IgnorePublicAcls', 'BlockPublicPolicy', 'RestrictPublicBuckets'];
          return xml(
            200,
            `<PublicAccessBlockConfiguration>${flags.map((flag) => `<${flag}>${protection.private}</${flag}>`).join('')}</PublicAccessBlockConfiguration>`,
          );
        }
        if (url.searchParams.has('versioning'))
          return xml(
            200,
            `<VersioningConfiguration>${protection.versioned ? '<Status>Enabled</Status>' : ''}</VersioningConfiguration>`,
          );
        if (url.searchParams.has('object-lock')) {
          if (!protection.locked) return refuse(404, 'ObjectLockConfigurationNotFoundError');
          return xml(
            200,
            '<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled><Rule><DefaultRetention><Mode>GOVERNANCE</Mode><Days>14</Days></DefaultRetention></Rule></ObjectLockConfiguration>',
          );
        }
        if (url.searchParams.has('lifecycle')) {
          if (!protection.keep) return refuse(404, 'NoSuchLifecycleConfiguration');
          const rules = Object.entries(protection.keep).map(
            ([tier, days]) =>
              `<Rule><ID>${tier}</ID><Status>Enabled</Status><Filter><Prefix>${tier}/</Prefix></Filter><Expiration><Days>${days}</Days></Expiration></Rule>`,
          );
          return xml(200, `<LifecycleConfiguration>${rules.join('')}</LifecycleConfiguration>`);
        }
        if (url.searchParams.get('list-type') === '2') {
          const prefix = url.searchParams.get('prefix') ?? '';
          const all = [...state.objects.keys()].filter((item) => item.startsWith(prefix)).sort();
          // Two per page, so reading only the first page shows up as a bug.
          const from = Number(url.searchParams.get('continuation-token') ?? 0);
          const page = all.slice(from, from + 2);
          const more = from + 2 < all.length;
          const contents = page.map(
            (item) =>
              `<Contents><Key>${escape(item)}</Key><Size>${state.objects.get(item).body.length}</Size></Contents>`,
          );
          return xml(
            200,
            `<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ''}${contents.join('')}</ListBucketResult>`,
          );
        }
      }
      if (key && req.method === 'PUT') {
        if (state.denyUploads) return refuse(403, 'AccessDenied');
        if (state.failUploads > 0) {
          state.failUploads -= 1;
          return refuse(503, 'SlowDown');
        }
        const body = Buffer.concat(chunks);
        const sha256 = createHash('sha256').update(body).digest('base64');
        // Object lock needs a checksum on every upload.
        if (!req.headers['x-amz-checksum-sha256']) return refuse(400, 'InvalidRequest');
        if (req.headers['x-amz-checksum-sha256'] !== sha256) return refuse(400, 'BadDigest');
        // The bucket's policy: an upload must say "only if it isn't there yet".
        if (req.headers['if-none-match'] !== '*') return refuse(403, 'AccessDenied');
        if (state.objects.has(key)) return refuse(412, 'PreconditionFailed');
        state.objects.set(key, { body, sha256 });
        if (state.loseAnswers > 0) {
          state.loseAnswers -= 1;
          return refuse(503, 'SlowDown');
        }
        return xml(200, '', { ETag: '"x"', 'x-amz-checksum-sha256': sha256 });
      }
      if (key && (req.method === 'HEAD' || req.method === 'GET')) {
        const object = state.objects.get(key);
        if (!object) return refuse(404, 'NoSuchKey');
        res.writeHead(200, {
          'Content-Length': String(object.body.length),
          'x-amz-checksum-sha256': object.sha256,
          'x-amz-checksum-type': 'FULL_OBJECT',
        });
        return res.end(req.method === 'HEAD' ? undefined : object.body);
      }
      state.refused.push(`${req.method} ${req.url}`);
      return refuse(403, 'AccessDenied');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    endpoint: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
