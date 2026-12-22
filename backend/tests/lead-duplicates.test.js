import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { startTestServer, waitFor } from './helpers.js';

let server;
let Lead;
let LeadActivity;
let Notification;
let ingestLead;
let refreshFreshStart;
let distributionIdle;
let teamA;
let admin;
let developer;
let ownerA;
let otherA;
let serta;

let phoneCounter = 0;
const nextPhone = () => `+91 97${String(++phoneCounter).padStart(8, '0')}`;

async function ingest(overrides = {}, options = {}) {
  const { lead, outcome } = await ingestLead(
    { name: 'Demo Customer', phone: nextPhone(), brand: 'springfit', source: 'meta', ...overrides },
    options,
  );
  return { lead, outcome, id: String(lead._id) };
}

const giveTo = (id, user) =>
  Lead.updateOne({ _id: id }, { $set: { assignedTo: user._id, team: user.team, assignedAt: new Date() } });
const close = (id, status = 'sale') =>
  Lead.updateOne(
    { _id: id },
    { $set: { status, isOpen: false, closedAt: new Date('2026-11-02T10:00:00Z') } },
  );
const noticesFor = (user, type) => Notification.find({ user: user._id, type }).lean();
const emailsTo = (user) => server.outbox.filter((mail) => mail.type === 'notice' && mail.to === user.email);

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ LeadActivity } = await import('#modules/lead/lead-activity.model.js'));
  ({ Notification } = await import('#modules/notification/notification.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ refreshFreshStart } = await import('#modules/lead/fresh-start.js'));
  ({ distributionIdle } = await import('#modules/distribution/distribution.service.js'));
  await Lead.init();

  const north = await server.createRegion('North');
  teamA = await server.createTeam('Springfit Sales', north);
  await server.models.Team.updateOne({ _id: teamA._id }, { $set: { brand: 'springfit' } });
  serta = await server.createTeam('Serta Sales', north);
  await server.models.Team.updateOne({ _id: serta._id }, { $set: { brand: 'serta' } });

  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  developer = await server.signedIn({ role: 'developer', name: 'Dev Person' });
  ownerA = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Ravi Owner' });
  otherA = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Sana Other' });
});

after(async () => {
  await distributionIdle();
  await server?.stop();
});

beforeEach(() => {
  server.outbox.length = 0;
});

describe('A returning customer', () => {
  it('goes straight to the owner of their closed lead (Sale or Junk), who is told in the CRM and by email', async () => {
    for (const status of ['sale', 'junk']) {
      const phone = nextPhone();
      const first = await ingest({ phone, name: `Back ${status}` });
      await giveTo(first.id, ownerA.user);
      await close(first.id, status);

      const again = await ingest({ phone, name: `Back ${status}`, source: 'website' });
      assert.equal(again.outcome, 'created');
      const lead = await Lead.findById(again.id).lean();
      assert.equal(String(lead.assignedTo), String(ownerA.user._id));
      assert.equal(String(lead.previousLead), first.id);
      const assigned = await LeadActivity.findOne({ lead: again.id, type: 'assigned' }).lean();
      assert.equal(assigned.data.via, 'returning_customer');

      const notices = await noticesFor(ownerA.user, 'lead_returned');
      assert.ok(notices.some((notice) => String(notice.lead) === again.id));
      await waitFor(() => emailsTo(ownerA.user).find((mail) => mail.heading === `Back ${status} is back`));
    }
  });

  it('goes to the rotation instead when the old owner has left or moved to another brand', async () => {
    const leaver = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Gone Soon' });
    const mover = await server.signedIn({ role: 'sales-exec', team: serta, name: 'Moved To Serta' });
    for (const owner of [leaver, mover]) {
      const phone = nextPhone();
      const first = await ingest({ phone });
      await giveTo(first.id, owner.user);
      await close(first.id);
      if (owner === leaver)
        await server.models.User.updateOne({ _id: leaver.user._id }, { $set: { isActive: false } });
      const again = await ingest({ phone });
      assert.equal((await Lead.findById(again.id).lean()).assignedTo, null);
    }
  });

  it('skips the IVR desk when they phone in: handed straight to their owner', async () => {
    const phone = nextPhone();
    const first = await ingest({ phone });
    await giveTo(first.id, ownerA.user);
    await close(first.id);
    const call = await ingest({ phone, source: 'ivr', name: 'Caller' });
    const lead = await Lead.findById(call.id).lean();
    assert.equal(String(lead.assignedTo), String(ownerA.user._id));
    assert.ok(lead.handedOverAt);
    assert.equal(lead.ivrHandover, 'returning');
    const listed = await ownerA.api.get('/leads?view=all');
    assert.ok(listed.body.data.leads.some((item) => item.id === call.id));
  });
});

describe('A repeat enquiry on an open lead', () => {
  it('tells the owner once per 12 hours (in the CRM and by email), and never makes a second lead', async () => {
    const phone = nextPhone();
    const first = await ingest({ phone, name: 'Keen Customer' });
    await giveTo(first.id, ownerA.user);

    const again = await ingest({ phone, source: 'whatsapp' });
    assert.equal(again.outcome, 'merged');
    assert.equal(again.id, first.id);
    await ingest({ phone, source: 'ivr' });

    const notices = (await noticesFor(ownerA.user, 'lead_re_enquired')).filter(
      (n) => String(n.lead) === first.id,
    );
    assert.equal(notices.length, 1);
    await waitFor(() =>
      emailsTo(ownerA.user).find((mail) => mail.heading === 'Keen Customer enquired again'),
    );
    assert.equal(
      emailsTo(ownerA.user).filter((mail) => mail.heading === 'Keen Customer enquired again').length,
      1,
    );
  });

  it('puts the lead back in the queue when its owner has left', async () => {
    const leaver = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Left Already' });
    const phone = nextPhone();
    const first = await ingest({ phone });
    await giveTo(first.id, leaver.user);
    await server.models.User.updateOne({ _id: leaver.user._id }, { $set: { isActive: false } });
    await ingest({ phone });
    assert.equal((await Lead.findById(first.id).lean()).assignedTo, null);
    const back = await LeadActivity.findOne({ lead: first.id, 'data.via': 'owner_left' }).lean();
    assert.ok(back);
  });
});

describe('Deactivating someone', () => {
  it('sends their open leads back to the queue, and leaves closed ones alone', async () => {
    const leaving = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Leaving Today' });
    const open = await ingest();
    const closed = await ingest();
    await giveTo(open.id, leaving.user);
    await giveTo(closed.id, leaving.user);
    await close(closed.id);

    const res = await admin.api.patch(`/users/${leaving.user._id}`, { isActive: false });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await Lead.findById(open.id).lean()).assignedTo, null);
    assert.equal(String((await Lead.findById(closed.id).lean()).assignedTo), String(leaving.user._id));
  });
});

describe('Same email, another number', () => {
  it('goes to the owner of the open lead, marked a possible duplicate, and the owner is told', async () => {
    const first = await ingest({ email: 'twin@example.com', name: 'Email Twin' });
    await giveTo(first.id, ownerA.user);
    const second = await ingest({ email: 'twin@example.com', name: 'Email Twin' });
    assert.equal(second.outcome, 'created');
    const lead = await Lead.findById(second.id).lean();
    assert.equal(String(lead.duplicateOf), first.id);
    assert.equal(String(lead.assignedTo), String(ownerA.user._id));
    const notices = await noticesFor(ownerA.user, 'lead_possible_duplicate');
    assert.ok(notices.some((notice) => String(notice.lead) === second.id));

    const shown = await ownerA.api.get(`/leads/${first.id}`);
    const twin = shown.body.data.lead.samePerson.find((item) => item.id === second.id);
    assert.equal(twin.match, 'email');
    assert.equal(twin.canMerge, true);
  });
});

describe('Merging two leads', () => {
  it('folds one into the other: timeline moves over, the number is kept, the next enquiry finds the kept lead', async () => {
    const keepPhone = nextPhone();
    const otherPhone = nextPhone();
    const keep = await ingest({ phone: keepPhone, email: 'merge@example.com', name: 'Merge Me' });
    const other = await ingest({
      phone: otherPhone,
      email: 'merge@example.com',
      name: 'Merge Me',
      city: 'Pune',
    });
    await giveTo(keep.id, ownerA.user);
    await giveTo(other.id, ownerA.user);

    const res = await ownerA.api.post(`/leads/${keep.id}/merge`, { otherId: other.id });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(await Lead.countDocuments({ _id: other.id }), 0);
    const kept = await Lead.findById(keep.id).lean();
    assert.equal(kept.enquiryCount, 2);
    assert.equal(kept.city, 'Pune');
    assert.equal(kept.altPhones.length, 1);
    assert.equal(kept.duplicateOf, null);
    assert.ok(await LeadActivity.exists({ lead: keep.id, type: 'merged' }));
    assert.equal(await LeadActivity.countDocuments({ lead: other.id }), 0);
    assert.equal(res.body.data.lead.otherPhones.length, 1);

    const again = await ingest({ phone: otherPhone });
    assert.equal(again.outcome, 'merged');
    assert.equal(again.id, keep.id);
  });

  it('refuses different brands, closed leads, and leads out of reach', async () => {
    const phone = nextPhone();
    const springfit = await ingest({ phone });
    const sertaLead = await ingest({ phone, brand: 'serta' });
    await giveTo(springfit.id, ownerA.user);
    await giveTo(sertaLead.id, ownerA.user);
    const brands = await ownerA.api.post(`/leads/${springfit.id}/merge`, { otherId: sertaLead.id });
    assert.equal(brands.body.code, 'MERGE_BRAND');

    const notMine = await ingest();
    await giveTo(notMine.id, otherA.user);
    assert.equal(
      (await ownerA.api.post(`/leads/${springfit.id}/merge`, { otherId: notMine.id })).status,
      404,
    );

    // The Serta lead shows on the Springfit one as the same person, with its owner, but no Merge.
    const shown = await ownerA.api.get(`/leads/${springfit.id}`);
    const across = shown.body.data.lead.samePerson.find((item) => item.id === sertaLead.id);
    assert.equal(across.brand, 'serta');
    assert.equal(across.owner.name, 'Ravi Owner');
    assert.equal(across.canMerge, false);
  });
});

describe('Fresh start', () => {
  it('only a Developer can see or press it', async () => {
    assert.equal((await admin.api.get('/leads/fresh-start')).status, 403);
    assert.equal((await ownerA.api.post('/leads/fresh-start')).status, 403);
  });

  it('moves every lead to History, brings an old customer back when they enquire, and can be undone', async () => {
    const oldPhone = nextPhone();
    const old = await ingest({ phone: oldPhone, name: 'Old Lead' });
    await giveTo(old.id, ownerA.user);
    const other = await ingest({ name: 'Other Old Lead' });
    // Make them look older than the fresh start.
    const longAgo = new Date(Date.now() - 86_400_000);
    await Lead.updateMany(
      { _id: { $in: [old.id, other.id] } },
      { $set: { lastEnquiryAt: longAgo, assignedAt: longAgo, receivedAt: longAgo } },
    );
    const imported = await ingest({ name: 'Imported Long Ago' });
    await Lead.updateOne({ _id: imported.id }, { $set: { isHistory: true } });
    // Unread things from before: they shouldn't keep counting after the start.
    await Lead.updateOne({ _id: old.id }, { $set: { whatsappUnread: 3 } });
    await Notification.create({ user: ownerA.user._id, type: 'lead_assigned', title: 'Old notice' });

    const preview = await developer.api.get('/leads/fresh-start');
    assert.equal(preview.status, 200);
    assert.equal(preview.body.data.startedAt, null);
    const working = await Lead.countDocuments({ isHistory: { $ne: true } });
    assert.equal(preview.body.data.preview.total, working);
    assert.ok(preview.body.data.preview.history >= 1);

    const started = await developer.api.post('/leads/fresh-start');
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.ok(started.body.data.startedAt);
    assert.equal(started.body.data.movedAtStart, working);
    // Every lead is in History now; the import was already there and isn't tagged.
    assert.equal(await Lead.countDocuments({ isHistory: { $ne: true } }), 0);
    assert.equal((await Lead.findById(imported.id).lean()).freshStartMovedAt, null);
    // The bell and the WhatsApp badge start from zero too.
    assert.equal((await ownerA.api.get('/notifications/unread-count')).body.data.unreadCount, 0);
    assert.equal((await Lead.findById(old.id).lean()).whatsappUnread, 0);

    const list = async (who, view = 'all') =>
      (await who.api.get(`/leads?view=${view}`)).body.data.leads.map((lead) => lead.id);
    assert.ok(!(await list(ownerA)).includes(old.id));
    assert.equal((await ownerA.api.get(`/leads/${old.id}`)).status, 404);
    // Admin finds them under History, not in the working lists.
    assert.ok(!(await list(admin)).includes(old.id));
    assert.ok((await list(admin, 'history')).includes(old.id));

    const fresh = await ingest({ name: 'After Start' });
    await giveTo(fresh.id, ownerA.user);
    assert.ok((await list(ownerA)).includes(fresh.id));

    // The old customer enquires again: out of History, theirs to work again.
    await ingest({ phone: oldPhone });
    assert.equal((await Lead.findById(old.id).lean()).isHistory, false);
    assert.ok((await list(ownerA)).includes(old.id));

    const counts = (await developer.api.get('/leads/fresh-start')).body.data;
    assert.equal(counts.moved.total, working);
    assert.equal(counts.moved.back, 1);
    assert.equal(counts.moved.stillInHistory, working - 1);

    // Undo brings back what it moved; the import stays in History.
    const undone = await developer.api.delete('/leads/fresh-start');
    assert.equal(undone.status, 200);
    assert.equal(undone.body.data.startedAt, null);
    assert.equal((await Lead.findById(other.id).lean()).isHistory, false);
    assert.equal((await Lead.findById(imported.id).lean()).isHistory, true);
    assert.equal(await Lead.countDocuments({ freshStartMovedAt: { $ne: null } }), 0);
    await refreshFreshStart();
  });
});
