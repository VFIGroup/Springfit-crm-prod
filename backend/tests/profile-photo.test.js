/**
 * Profile photos: set, change and remove your own; everyone gets links; managers can remove one.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let User;
let AuditLog;
let admin;
let exec;
let other;

// A tiny JPEG header plus padding (the server only checks the type and size).
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300)]);

before(async () => {
  server = await startTestServer();
  ({ User } = server.models);
  ({ AuditLog } = await import('#modules/audit/audit-log.model.js'));
  admin = await server.signedIn({ role: 'admin', name: 'Asha Photo' });
  exec = await server.signedIn({ role: 'sales-exec', name: 'Ravi Photo' });
  other = await server.signedIn({ role: 'sales-exec', name: 'Meera Photo' });
});
after(() => server.stop());

const photos = async (who) => (await who.api.get('/users/photos').expect(200)).body.data.photos;

describe('Profile photos', () => {
  it('lets a person set, change and remove their own photo, and shows it to everyone', async () => {
    const execId = String(exec.user._id);
    assert.equal((await photos(other))[execId], undefined);

    const saved = await exec.api
      .post('/users/me/photo')
      .set('Content-Type', 'image/jpeg')
      .send(JPEG)
      .expect(200);
    assert.ok(saved.body.data.photo.url);
    const first = (await User.findById(execId).lean()).photo;
    assert.equal(first.mime, 'image/jpeg');
    assert.match(first.file, /^profile-photos\/\d{4}\/\d{2}\/.+\.jpg$/);
    assert.ok((await photos(other))[execId], 'colleagues get a link');

    // The file key never goes out with the user.
    const me = (await exec.api.get('/users/me').expect(200)).body.data.user;
    assert.equal(me.photo, undefined);

    await exec.api.post('/users/me/photo').set('Content-Type', 'image/png').send(PNG).expect(200);
    const second = (await User.findById(execId).lean()).photo;
    assert.notEqual(second.file, first.file);
    assert.equal(second.mime, 'image/png');

    await exec.api.delete('/users/me/photo').expect(200);
    assert.equal((await User.findById(execId).lean()).photo, null);
    assert.equal((await photos(other))[execId], undefined);
  });

  it('refuses things that are not pictures, and pictures that are too large', async () => {
    await exec.api
      .post('/users/me/photo')
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.alloc(300, 1))
      .expect(400);
    await exec.api
      .post('/users/me/photo')
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.alloc(10))
      .expect(400);
    const huge = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2 * 1024 * 1024 + 10)]);
    const tooBig = await exec.api.post('/users/me/photo').set('Content-Type', 'image/jpeg').send(huge);
    assert.ok([400, 413].includes(tooBig.status), String(tooBig.status));
  });

  it('lets people who manage users remove someone’s photo (logged), but not sales staff', async () => {
    const otherId = String(other.user._id);
    await other.api.post('/users/me/photo').set('Content-Type', 'image/jpeg').send(JPEG).expect(200);
    await exec.api.delete(`/users/${otherId}/photo`).expect(403);
    assert.ok((await photos(exec))[otherId]);

    await admin.api.delete(`/users/${otherId}/photo`).expect(200);
    assert.equal((await User.findById(otherId).lean()).photo, null);
    const logged = await AuditLog.findOne({
      targetId: other.user._id,
      'changes.photo': { $exists: true },
    }).lean();
    assert.ok(logged);
  });

  it('leaves out people whose account is switched off', async () => {
    const execId = String(exec.user._id);
    await exec.api.post('/users/me/photo').set('Content-Type', 'image/jpeg').send(JPEG).expect(200);
    await User.updateOne({ _id: execId }, { $set: { isActive: false } });
    assert.equal((await photos(admin))[execId], undefined);
    await User.updateOne({ _id: execId }, { $set: { isActive: true } });
  });
});
