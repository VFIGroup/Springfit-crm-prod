import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer, uniqueEmail } from './helpers.js';

const NEW_PERMISSIONS = [
  'customer.view',
  'customer.manage',
  'customer.contact.view',
  'service.work',
  'service.manage',
  'claim.approve',
  'claim.approve.goodwill',
  'report.export',
];
const GRANT_KEY = 'grant-2026-12-account-management';

let server;
let admin;
let cce;
let otherCce;
let fieldExec;
let roles;
let Migration;
let fileService;

const pad = (head, size = 2000) => Buffer.concat([Buffer.from(head), Buffer.alloc(size - head.length, 32)]);
const fakePdf = () => pad('%PDF-1.4\n');
const fakeJpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 1)]);

function upload(who, bytes, type, query = '') {
  return request(server.app)
    .post(`${API}/service/files${query}`)
    .set('Authorization', `Bearer ${who.accessToken}`)
    .set('Content-Type', type)
    .send(bytes);
}

/** Puts the roles back as they were before the grant (as on the live server before this release). */
async function rolesBeforeGrant() {
  const { Role } = server.models;
  await Migration.deleteMany({});
  // (The test-only CCE role keeps its permissions.)
  await Role.updateMany(
    { isSystem: false, slug: { $ne: 'cce' } },
    { $pull: { permissions: { $in: NEW_PERMISSIONS } } },
  );
  await Role.deleteOne({ slug: 'service-manager' });
}

before(async () => {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'vfi-service-'));
  server = await startTestServer({ env: { UPLOAD_DIR: uploadDir } });
  ({ Migration } = await import('#modules/system/migration.model.js'));
  fileService = await import('#modules/service/service-file.service.js');
  admin = await server.signedIn({ role: 'admin' });
  cce = await server.signedIn({ role: 'cce' });
  otherCce = await server.signedIn({ role: 'cce' });
  fieldExec = await server.signedIn({ role: 'field-exec' });
  roles = async () =>
    Object.fromEntries((await server.models.Role.find().lean()).map((role) => [role.slug, role]));
});

after(async () => {
  await server?.stop();
});

describe('Account management roles', () => {
  it('new installs get the permissions in the default roles', async () => {
    const bySlug = await roles();
    assert.deepEqual(
      NEW_PERMISSIONS.filter((key) => !bySlug.admin.permissions.includes(key)),
      [],
    );
    // Since 2026-12-21 Sales Execs have no Tickets / Customers and can't add leads by hand.
    for (const key of ['service.work', 'customer.view', 'customer.contact.view', 'lead.create']) {
      assert.ok(!bySlug['sales-exec'].permissions.includes(key), key);
    }
    const manager = bySlug['service-manager'];
    assert.equal(manager.scope, 'all');
    assert.ok(manager.permissions.includes('claim.approve'));
    assert.ok(!manager.permissions.includes('claim.approve.goodwill'), 'goodwill stays with Admin');
  });

  it('gives existing roles the new permissions once, and logs it', async () => {
    const { ensureDefaultRoles } = await import('#modules/role/role.service.js');
    await rolesBeforeGrant();
    const before = await roles();
    assert.ok(!before.admin.permissions.includes('service.work'));
    assert.equal(before['service-manager'], undefined);

    await ensureDefaultRoles();
    const after = await roles();
    assert.deepEqual(
      NEW_PERMISSIONS.filter((key) => !after.admin.permissions.includes(key)),
      [],
    );
    // The account-management grant gave Sales Execs ticket work; the 2026-12-21 grant takes it away.
    assert.deepEqual(
      after['sales-exec'].permissions.filter((key) => NEW_PERMISSIONS.includes(key)),
      [],
    );
    assert.ok(after['service-manager'], 'Service Manager role created');
    // Roles that weren't in the grant are left alone.
    assert.ok(!after['field-exec'].permissions.some((key) => NEW_PERMISSIONS.includes(key)));
    assert.ok(!after.management.permissions.some((key) => NEW_PERMISSIONS.includes(key)));

    const logged = await server.models.AuditLog.find({ 'changes.grant': GRANT_KEY }).lean();
    // At the test server's first start the grant already gave Sales Exec ticket work once (and the
    // 2026-12-21 grant took it away), so that start logged one entry; this run logs three more.
    assert.equal(logged.length, 4, 'sales-exec at first start, then admin, sales-exec and the new role');
    assert.ok(logged.every((entry) => entry.actor === null));
  });

  it('never puts back a permission an admin removed later', async () => {
    const { ensureDefaultRoles } = await import('#modules/role/role.service.js');
    const superAdmin = await server.signedIn({ role: 'super-admin' });
    const adminRole = (await roles()).admin;
    const res = await superAdmin.api.patch(`/roles/${adminRole._id}`, {
      permissions: adminRole.permissions.filter((key) => key !== 'service.work'),
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    await ensureDefaultRoles(); // a restart
    await ensureDefaultRoles();
    assert.ok(!(await roles()).admin.permissions.includes('service.work'));
    assert.equal(await Migration.countDocuments({ key: GRANT_KEY }), 1);

    // Put it back for the tests below.
    await server.models.Role.updateOne({ slug: 'admin' }, { $addToSet: { permissions: 'service.work' } });
  });

  it("doesn't create Service Manager when a role already has that name", async () => {
    const { ensureDefaultRoles } = await import('#modules/role/role.service.js');
    await rolesBeforeGrant();
    const { Role } = server.models;
    await Role.create({ name: 'service manager', slug: 'our-service-team', scope: 'team', permissions: [] });
    await ensureDefaultRoles();
    assert.equal(await Role.countDocuments({ slug: 'service-manager' }), 0);
    assert.equal(await Role.countDocuments({ name: /service manager/i }), 1);
    // Back to the normal state.
    await Role.deleteOne({ slug: 'our-service-team' });
    await rolesBeforeGrant();
    await ensureDefaultRoles();
    await Role.updateOne({ slug: 'sales-exec' }, { $addToSet: { permissions: 'service.work' } });
  });

  it('Admin can give someone the Service Manager role', async () => {
    const serviceManager = (await roles())['service-manager'];
    const res = await admin.api.post('/users', {
      name: 'Service Lead',
      email: uniqueEmail(),
      password: 'Temporary-Pass-1',
      roleId: String(serviceManager._id),
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.user.role.slug, 'service-manager');
  });
});

describe('Shared helpers', () => {
  it('dealer codes carry on from the same counter', async () => {
    const counter = await import('#modules/system/counter.model.js');
    const dealer = await import('#modules/visit/dealer.model.js');
    const start = await counter.nextSequence('dealer');
    assert.equal(await dealer.nextSequence('dealer'), start + 1);
    assert.equal(dealer.dealerCode(42), 'D-0042');
    assert.equal(counter.formatCode('C', 7), 'C-000007');
    assert.equal(await counter.nextSequence('customer', 3), 1);
    assert.equal(await counter.nextSequence('customer'), 4);
  });

  it('customers and leads hash phones and emails the same way', async () => {
    const contact = await import('#utils/contact.js');
    const { phoneHashFor } = await import('#modules/lead/lead-intake.service.js');
    const phone = contact.phoneFields('+919800000001');
    assert.equal(phone.phoneHash, phoneHashFor('+919800000001'));
    assert.notEqual(phone.phoneEnc, '+919800000001');
    assert.match(phone.phoneMasked, /X/);
    const alt = contact.phoneFields(null, 'altPhone');
    assert.deepEqual(alt, { altPhoneEnc: null, altPhoneHash: null, altPhoneMasked: null });
    const email = contact.emailFields('  Buyer@Example.COM ');
    assert.equal(email.emailHash, contact.emailHashFor('buyer@example.com'));
    assert.equal(email.emailMasked, 'bu•••@example.com');
  });

  it('counts warranty days and months in calendar terms', async () => {
    const days = await import('#utils/days.js');
    assert.equal(days.addMonthsDay('2024-01-31', 1), '2024-02-29');
    assert.equal(days.addMonthsDay('2025-01-31', 1), '2025-02-28');
    assert.equal(days.addMonthsDay('2026-11-15', 3), '2027-02-15');
    assert.equal(days.termEndDay('2026-01-15', 12), '2027-01-14');
    assert.equal(days.termEndDay('2024-02-29', 12), '2025-02-28');
    assert.equal(days.termEndDay('2026-01-31', 1), '2026-02-28');
    assert.equal(days.termEndDay('2026-03-01', 1), '2026-03-31');
    assert.equal(days.monthsUsed('2026-01-15', '2026-01-15'), 0);
    assert.equal(days.monthsUsed('2026-01-15', '2026-01-16'), 1);
    assert.equal(days.monthsUsed('2026-01-15', '2026-02-15'), 1);
    assert.equal(days.monthsUsed('2026-01-15', '2026-02-16'), 2);
    assert.equal(days.monthsUsed('2026-01-31', '2026-02-28'), 1);
    assert.equal(days.monthsUsed('2026-01-15', '2027-01-14'), 12);
    assert.ok(days.isDay('2024-02-29'));
    assert.ok(!days.isDay('2026-02-30'));
    assert.equal(days.istDay(new Date('2026-12-14T19:00:00Z')), '2026-12-15');
    assert.equal(days.startOfIstDay('2026-12-15').toISOString(), '2026-12-14T18:30:00.000Z');
  });
});

describe('Service config and files', () => {
  it('serves the service vocabulary to service staff only', async () => {
    const res = await cce.api.get('/service/config');
    assert.equal(res.status, 200);
    assert.ok(res.body.data.ticketCategories.some((category) => category.key === 'product'));
    assert.equal(res.body.data.limits.maxFileBytes, 950 * 1024);
    assert.equal((await fieldExec.api.get('/service/config')).status, 403);
  });

  it('keeps photos and PDFs, refuses anything else', async () => {
    const pdf = await upload(cce, fakePdf(), 'application/pdf', '?kind=invoice&name=Bill%20<1>.pdf');
    assert.equal(pdf.status, 201, JSON.stringify(pdf.body));
    assert.equal(pdf.body.data.file.mime, 'application/pdf');
    assert.equal(pdf.body.data.file.name, 'Bill 1.pdf');
    assert.equal(pdf.body.data.file.kind, 'invoice');

    const photo = await upload(cce, fakeJpeg(), 'image/jpeg');
    assert.equal(photo.status, 201);

    // Says it's a PDF, isn't one.
    const fake = await upload(cce, pad('<html><script>alert(1)</script>'), 'application/pdf');
    assert.equal(fake.status, 400);
    assert.equal(fake.body.code, 'FILE_TYPE');
    // Too big.
    const big = await upload(cce, pad('%PDF-1.4\n', 950 * 1024 + 1), 'application/pdf');
    assert.equal(big.status, 413);
    // Other types aren't read at all.
    const html = await upload(cce, pad('<html>'), 'text/html');
    assert.equal(html.status, 400);
    // Field executives don't upload service files.
    assert.equal((await upload(fieldExec, fakeJpeg(), 'image/jpeg')).status, 403);
  });

  it('a file is private to its uploader until attached, then follows its record', async () => {
    const res = await upload(cce, fakePdf(), 'application/pdf');
    const { id } = res.body.data.file;
    assert.equal((await cce.api.get(`/service/files/${id}`)).status, 200);
    assert.equal((await otherCce.api.get(`/service/files/${id}`)).status, 404);
    assert.equal((await admin.api.get(`/service/files/${id}`)).status, 404, 'not attached yet');

    // A record type whose rule lets the other CCE see record "allowed" only.
    const allowedId = '6750a0000000000000000001';
    fileService.registerFileOwner('test-record', async (actor, recordId) => {
      return String(actor.id) === String(otherCce.user._id) && String(recordId) === allowedId;
    });
    // Someone else can't attach my file.
    await assert.rejects(
      fileService.attachServiceFiles({ id: String(otherCce.user._id) }, [id], {
        type: 'test-record',
        id: allowedId,
      }),
      (error) => error.code === 'FILE_NOT_USABLE',
    );
    const attached = await fileService.attachServiceFiles({ id: String(cce.user._id) }, [id], {
      type: 'test-record',
      id: allowedId,
    });
    assert.equal(attached.length, 1);

    const link = await otherCce.api.get(`/service/files/${id}`);
    assert.equal(link.status, 200);
    const file = await request(server.app).get(link.body.data.file.url);
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-type'], 'application/pdf');
    // Now the record decides: the uploader no longer sees it unless the record allows them.
    assert.equal((await cce.api.get(`/service/files/${id}`)).status, 404);

    // A file can't be attached twice.
    await assert.rejects(
      fileService.attachServiceFiles({ id: String(cce.user._id) }, [id], {
        type: 'test-record',
        id: allowedId,
      }),
      (error) => error.code === 'FILE_NOT_USABLE',
    );
    assert.equal((await fileService.filesFor('test-record', allowedId)).length, 1);
  });
});

describe('Shops for service forms', () => {
  it('finds dealer shops by name for service staff, without contact details', async () => {
    const { Dealer } = await import('#modules/visit/dealer.model.js');
    await Dealer.create({ code: 'D-9001', name: 'Comfort Corner', city: 'Surat', phone: '+919876500000' });
    const res = await cce.api.get('/service/dealers?q=comfort');
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body.data.dealers[0]).sort(), ['city', 'code', 'id', 'name']);
    assert.equal((await fieldExec.api.get('/service/dealers?q=comfort')).status, 403);
  });
});
