/**
 * Photos and files of imported chats, from our own private copies (docs/whatsapp-history-media.md):
 * who may open them, the signed links, what each file really is, and files that aren't there.
 * S3 is a made-up one in memory; signing happens locally with dummy keys. Nothing leaves this machine.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import mongoose from 'mongoose';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const HOST = 'https://convertway-378311506727.s3.ap-south-1.amazonaws.com/conversation/user-media/';
const ASHA = '+919876500001';
const BINA = '+919876500002';
const AT = new Date('2026-12-24T04:40:00Z');
const bytes = (start, size = 400) => Buffer.concat([Buffer.from(start, 'latin1'), Buffer.alloc(size, 7)]);
const MP4 = '\0\0\0\x18ftypmp42';

let server;
let admin;
let owner;
let other;
let models;
let store;
let copyKey;
let fileTypeOf;
let calls = []; // commands sent to the made-up S3
let down = null; // an error every S3 call gives
const objects = new Map();
let counter = 0;

async function person(phone) {
  const { phoneFields } = await import('#utils/contact.js');
  const { phoneEnc, phoneHash } = phoneFields(phone);
  return { phoneEnc, phoneHash };
}
async function makeLead(phone, rest = {}) {
  const { phoneFields } = await import('#utils/contact.js');
  return models.Lead.create({
    name: 'Asha Test',
    nameKeys: ['asha test'],
    brand: 'springfit',
    source: 'website',
    status: 'new',
    receivedAt: AT,
    lastEnquiryAt: AT,
    ...phoneFields(phone),
    ...rest,
  });
}
/** An imported message with these files ([[kind, link, name]]); `stored`: the bytes of each copy. */
async function makeMessage(files, { phone = ASHA, brand = 'springfit', stored = [] } = {}) {
  const { phoneEnc, phoneHash } = await person(phone);
  const chat = await models.HistoryChat.findOneAndUpdate(
    { brand, phoneHash },
    { $setOnInsert: { phoneEnc }, $set: { lastAt: AT, messages: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  const message = await models.HistoryMessage.create({
    _id: new mongoose.Types.ObjectId(),
    chat: chat._id,
    batch: new mongoose.Types.ObjectId(),
    at: AT,
    seq: ++counter,
    dir: 'in',
    cat: 'chat',
    st: 'received',
    body: store.packBody({ text: '', files, kind: files[0]?.[0] }),
  });
  stored.forEach((content, index) => {
    if (content) objects.set(copyKey(brand, files[index][1]), content);
  });
  return String(message._id);
}
const link = (name) => `${HOST}${++counter}-${name}`;
const open = (id, index = 0, as = admin) => as.api.get(`/whatsapp/messages/${id}/history-files/${index}`);
async function opened(id, index, as) {
  const res = await open(id, index, as);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data.file;
}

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
  mock.method(S3Client.prototype, 'send', async (command) => {
    calls.push(command);
    if (down) throw Object.assign(new Error('made-up problem'), { name: down });
    assert.equal(command.constructor.name, 'GetObjectCommand', 'files are only ever read');
    const { Key, Range } = command.input;
    const content = objects.get(Key);
    if (!content) throw Object.assign(new Error('gone'), { name: 'NoSuchKey' });
    if (!content.length) throw Object.assign(new Error('empty'), { name: 'InvalidRange' });
    const [, end] = /^bytes=0-(\d+)$/.exec(Range);
    const part = content.subarray(0, Number(end) + 1);
    return {
      ContentRange: `bytes 0-${part.length - 1}/${content.length}`,
      Body: { transformToByteArray: async () => new Uint8Array(part) },
    };
  });
  mock.method(globalThis, 'fetch', async (url) => assert.fail(`nothing may be fetched: ${url}`));
  const { Lead } = await import('#modules/lead/lead.model.js');
  models = { Lead, ...(await import('#modules/whatsapp/history/history.model.js')) };
  store = await import('#modules/whatsapp/history/history.store.js');
  ({ copyKey, fileTypeOf } = await import('#modules/whatsapp/history/history.media.js'));
  admin = await server.signedIn({ role: 'super-admin', name: 'Super Admin' });
  owner = await server.signedIn({ role: 'sales-exec', name: 'Chat owner' });
  other = await server.signedIn({ role: 'sales-exec', name: 'Someone else' });
});
after(async () => {
  mock.restoreAll();
  await server?.stop();
});

describe('Who can open a file', () => {
  let id;
  before(async () => {
    const { User } = await import('#modules/user/user.model.js');
    const ownerId = (await User.findOne({ name: 'Chat owner' }).lean())._id;
    await makeLead(ASHA, { assignedTo: ownerId });
    id = await makeMessage([['image', link('a.jpeg')]], { stored: [bytes('\xff\xd8\xff\xe0')] });
  });

  it('whoever can open the lead’s chat, and nobody else', async () => {
    assert.equal((await opened(id, 0, owner)).kind, 'image');
    calls = [];
    const refused = await open(id, 0, other);
    assert.equal(refused.status, 404);
    assert.doesNotMatch(JSON.stringify(refused.body), /amazonaws|convertway/i);
    assert.equal(
      (await request(server.app).get(`${API}/whatsapp/messages/${id}/history-files/0`)).status,
      401,
    );
    assert.equal(calls.length, 0, 'the storage isn’t asked before access is checked');
  });

  it('not with a lead of the same person for another brand', async () => {
    const durfi = await makeMessage([['image', link('b.jpeg')]], {
      brand: 'durfi',
      stored: [bytes('\xff\xd8\xff\xe0')],
    });
    assert.equal((await open(durfi, 0, owner)).status, 404);
    assert.equal((await open(durfi, 0, admin)).status, 200);
  });

  it('files of people without a lead: only who can open Imported chats', async () => {
    const stranger = await makeMessage([['image', link('c.jpeg')]], {
      phone: BINA,
      stored: [bytes('\xff\xd8\xff\xe0')],
    });
    const developer = await server.signedIn({ role: 'developer', name: 'Dev' });
    const manager = await server.signedIn({ role: 'admin', name: 'Admin' });
    assert.equal((await open(stranger, 0, admin)).status, 200);
    assert.equal((await open(stranger, 0, developer)).status, 200);
    assert.equal((await open(stranger, 0, manager)).status, 404);
    assert.equal((await open(stranger, 0, owner)).status, 404);
  });

  it('stops as soon as the lead goes to someone else', async () => {
    const { User } = await import('#modules/user/user.model.js');
    const otherId = (await User.findOne({ name: 'Someone else' }).lean())._id;
    const before = await models.Lead.findOne({ name: 'Asha Test' }).lean();
    await models.Lead.updateOne({ _id: before._id }, { assignedTo: otherId });
    assert.equal((await open(id, 0, owner)).status, 404);
    assert.equal((await open(id, 0, other)).status, 200);
    await models.Lead.updateOne({ _id: before._id }, { assignedTo: before.assignedTo });
  });
});

describe('The links', () => {
  it('are signed, for our private bucket, for 20 minutes, to show and to download', async () => {
    const original = link('x.pdf');
    const id = await makeMessage([['document', original, 'Price “list”; 2026.pdf']], {
      stored: [bytes('%PDF-1.7')],
    });
    const res = await open(id);
    assert.equal(res.headers['cache-control'], 'no-store');
    const { file } = res.body.data;
    const view = new URL(file.url);
    const download = new URL(file.downloadUrl);
    for (const url of [view, download]) {
      assert.equal(url.hostname, 'test-uploads-bucket.s3.ap-south-1.amazonaws.com');
      assert.equal(url.pathname, `/${copyKey('springfit', original)}`);
      assert.equal(url.searchParams.get('X-Amz-Expires'), '1200');
      assert.ok(url.searchParams.get('X-Amz-Signature'));
      assert.equal(url.searchParams.get('response-content-type'), 'application/pdf');
    }
    assert.equal(view.searchParams.get('response-content-disposition'), null);
    const disposition = download.searchParams.get('response-content-disposition');
    assert.match(disposition, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
    assert.ok(disposition.endsWith(encodeURIComponent(file.filename)));
    assert.equal(file.size, 408);
    assert.ok(new Date(file.expiresAt) - Date.now() <= 20 * 60_000);
    assert.doesNotMatch(JSON.stringify(file), /convertway-378311506727/);
  });

  it('chats don’t give ConvertWay’s links to the browser, only other people’s', async () => {
    const lead = await makeLead('+919876500003');
    await makeMessage(
      [
        ['image', link('d.jpeg'), 'Bed.jpeg'],
        ['image', 'https://cdn.example.com/e.jpg'],
      ],
      {
        phone: '+919876500003',
      },
    );
    const res = await admin.api.get(`/whatsapp/leads/${lead._id}`);
    assert.deepEqual(res.body.data.messages[0].history.files, [
      { kind: 'image', name: 'Bed.jpeg', url: null },
      { kind: 'image', name: null, url: 'https://cdn.example.com/e.jpg' },
    ]);
  });
});

describe('What a file is', () => {
  const typed = async (content, said, name, original = name) => {
    const id = await makeMessage([[said, link(original), name]], { stored: [content] });
    const { kind, mimeType, filename, url } = await opened(id);
    return [kind, mimeType, filename, Boolean(url)];
  };

  it('comes from its content, not from its name', async () => {
    assert.deepEqual(await typed(bytes('OggS\0\x02'), 'audio', 'voice.mp3'), [
      'audio',
      'audio/ogg',
      'voice.ogg',
      true,
    ]);
    assert.deepEqual(await typed(bytes(MP4), 'audio', 'voice.mp3'), [
      'audio',
      'audio/mp4',
      'voice.m4a',
      true,
    ]);
    assert.deepEqual(await typed(bytes(MP4), 'video', 'room.mp4'), ['video', 'video/mp4', 'room.mp4', true]);
    assert.deepEqual(await typed(bytes('\x89PNG\r\n\x1a\n'), 'image', 'a.jpeg'), [
      'image',
      'image/png',
      'a.png',
      true,
    ]);
    assert.deepEqual(await typed(bytes('\xff\xd8\xff\xe1'), 'image', 'A.JPEG'), [
      'image',
      'image/jpeg',
      'A.JPEG',
      true,
    ]);
  });

  it('office files and unknown ones can only be downloaded', async () => {
    const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    assert.deepEqual(await typed(bytes('PK\x03\x04'), 'document', 'Offer.docx'), [
      'document',
      docx,
      'Offer.docx',
      false,
    ]);
    assert.deepEqual(await typed(bytes('<html><script>'), 'document', 'page.pdf'), [
      'document',
      'application/octet-stream',
      'page.pdf.bin',
      false,
    ]);
    assert.deepEqual(await typed(bytes('<svg onload='), 'image', 'x.png'), [
      'document',
      'application/octet-stream',
      'x.png.bin',
      false,
    ]);
  });

  it('gets a name when it has none, and never a dangerous one', async () => {
    assert.equal((await typed(bytes('OggS'), 'audio', null, 'v.mp3'))[2], 'WhatsApp audio 2026-12-24.ogg');
    assert.equal(
      (await typed(bytes('%PDF'), 'document', '../../etc/a\r\nb"\u202e.pdf', 'a.pdf'))[2],
      '.. .. etc a b .pdf',
    );
  });

  it('knows the other kinds WhatsApp sends', () => {
    const is = (start, options) => fileTypeOf(bytes(start), options).mimeType;
    assert.equal(is('RIFF\0\0\0\0WEBP'), 'image/webp');
    assert.equal(is('#!AMR\n'), 'audio/amr');
    assert.equal(is('\xff\xf1\x50'), 'audio/aac');
    assert.equal(is('\xff\xfb\x90'), 'audio/mpeg');
    assert.equal(is('\0\0\0\x14ftyp3gp4'), 'video/3gpp');
    assert.equal(is('\xd0\xcf\x11\xe0', { names: ['old.xls'] }), 'application/vnd.ms-excel');
    assert.equal(is('\xd0\xcf\x11\xe0', { names: ['old.xlsx'] }), 'application/octet-stream');
  });
});

describe('Files that can’t be shown', () => {
  const refused = async (id, index, status, code) => {
    const res = await open(id, index);
    assert.equal(res.status, status, JSON.stringify(res.body));
    if (code) assert.equal(res.body.code, code);
    assert.doesNotMatch(JSON.stringify(res.body), /amazonaws|convertway-/i);
    return res.body.message;
  };

  it('says so when there is no copy, or when it is empty', async () => {
    const id = await makeMessage(
      [
        ['image', link('gone.jpeg')],
        ['document', link('empty')],
      ],
      {
        stored: [null, Buffer.alloc(0)],
      },
    );
    assert.match(await refused(id, 0, 404, 'HISTORY_FILE_MISSING'), /no copy/);
    assert.match(await refused(id, 1, 404, 'HISTORY_FILE_EMPTY'), /empty/);
  });

  it('asks to try again when the storage doesn’t answer, without saying the file is gone', async () => {
    const id = await makeMessage([['image', link('f.jpeg')]], { stored: [bytes('\xff\xd8\xff\xe0')] });
    for (const problem of ['TimeoutError', 'AccessDenied', 'CredentialsProviderError']) {
      down = problem;
      await refused(id, 0, 503, 'HISTORY_FILE_STORAGE');
    }
    down = null;
    assert.equal((await open(id)).status, 200);
  });

  it('refuses files that don’t exist or aren’t ConvertWay’s', async () => {
    const id = await makeMessage([['image', 'https://cdn.example.com/a.jpg']]);
    calls = [];
    await refused(id, 0, 404);
    await refused(id, 5, 404);
    await refused(id, 'x', 400);
    await refused(String(new mongoose.Types.ObjectId()), 0, 404);
    assert.equal(calls.length, 0);
  });
});

describe('Messages waiting for a decision', () => {
  it('can be looked at by the people who decide, until it is decided', async () => {
    const { phoneEnc, phoneHash } = await person(ASHA);
    const batch = await models.HistoryImport.create({
      brand: 'springfit',
      fileName: 'a.csv',
      size: 1,
      parts: 1,
      status: 'completed',
      createdBy: new mongoose.Types.ObjectId(),
    });
    const original = link('r.jpeg');
    objects.set(copyKey('springfit', original), bytes('\xff\xd8\xff\xe0'));
    const item = await models.HistoryReview.create({
      batch: batch._id,
      message: new mongoose.Types.ObjectId(),
      phoneHash,
      phoneEnc,
      row: 2,
      reason: 'no_text',
      live: new mongoose.Types.ObjectId(),
      fields: {
        at: AT,
        seq: 1,
        dir: 'in',
        cat: 'chat',
        st: 'received',
        body: store.packBody({ text: '', files: [['image', original]] }),
      },
    });
    const list = await admin.api.get(`/whatsapp/history/imports/${batch._id}/review`);
    assert.deepEqual(list.body.data.items[0].files, [{ kind: 'image', name: null, url: null }]);
    const path = `/whatsapp/history/review/${item._id}/files/0`;
    assert.equal((await admin.api.get(path)).body.data.file.kind, 'image');
    assert.equal((await owner.api.get(path)).status, 403);
    await admin.api
      .post(`/whatsapp/history/imports/${batch._id}/review`)
      .send({ all: true, decision: 'skip' });
    assert.equal((await admin.api.get(path)).status, 404);
  });
});
