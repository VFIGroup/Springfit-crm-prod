import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

// FILE_STORAGE=s3 with the AWS client stubbed: nothing leaves this machine. The keys are dummies
// that only let the SDK sign links locally.
let server;
let exec;
let sent;

const fakeJpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);

before(async () => {
  server = await startTestServer({
    env: {
      FILE_STORAGE: 's3',
      S3_BUCKET: 'test-uploads-bucket',
      AWS_REGION: 'ap-south-1',
      AWS_ACCESS_KEY_ID: 'AKIATESTONLY00000000',
      AWS_SECRET_ACCESS_KEY: 'test-only-not-a-real-secret',
    },
  });
  const { S3Client } = await import('@aws-sdk/client-s3');
  sent = [];
  mock.method(S3Client.prototype, 'send', async (command) => {
    sent.push(command);
    return {};
  });
  exec = await server.signedIn({ role: 'field-exec', name: 'Ravi Field' });
});

after(async () => {
  await server?.stop();
});

describe('File storage on S3', () => {
  let photoId;

  it('a check-in photo is put in the private bucket', async () => {
    const res = await request(server.app)
      .post(`${API}/visits/photos`)
      .set('Authorization', `Bearer ${exec.accessToken}`)
      .set('Content-Type', 'image/jpeg')
      .send(fakeJpeg());
    assert.equal(res.status, 201, JSON.stringify(res.body));
    photoId = res.body.data.photo.id;

    assert.equal(sent.length, 1);
    const { input } = sent[0];
    assert.equal(sent[0].constructor.name, 'PutObjectCommand');
    assert.equal(input.Bucket, 'test-uploads-bucket');
    assert.match(input.Key, /^visit-photos\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.jpg$/);
    assert.equal(input.ContentType, 'image/jpeg');
    assert.equal(input.Body.length, fakeJpeg().length);
    assert.equal(input.ACL, undefined);
  });

  it('viewing it gives a signed S3 link that stays the same for a while (so it caches)', async () => {
    const first = await exec.api.get(`/visits/photos/${photoId}`);
    assert.equal(first.status, 200);
    const link = new URL(first.body.data.photo.url);
    assert.equal(link.hostname, 'test-uploads-bucket.s3.ap-south-1.amazonaws.com');
    assert.match(link.pathname, /^\/visit-photos\//);
    assert.equal(link.searchParams.get('X-Amz-Expires'), '1200');
    assert.ok(link.searchParams.get('X-Amz-Signature'));
    assert.equal(link.searchParams.get('response-content-type'), 'image/jpeg');

    const second = await exec.api.get(`/visits/photos/${photoId}`);
    assert.equal(second.body.data.photo.url, first.body.data.photo.url);
    assert.equal(sent.length, 1, 'signing a link makes no call to AWS');
  });

  it('the disk link route is off', async () => {
    const res = await request(server.app).get(
      `${API}/files?key=visit-photos/x.jpg&expires=9999999999&signature=00`,
    );
    assert.equal(res.status, 404);
  });
});
