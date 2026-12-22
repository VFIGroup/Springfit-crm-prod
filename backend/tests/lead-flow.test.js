import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Lead;
let LeadActivity;
let ingestLead;
let importUsers;
let admin;
let exec;
let otherExec;

let phoneCounter = 0;
const nextPhone = () => `+91 97${String(++phoneCounter).padStart(8, '0')}`;
const START_PASSWORD = 'Import-test-99';
const inHours = (hours) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

/** A Meta lead assigned to `owner` (or unassigned). */
async function leadFor(owner, overrides = {}) {
  const phone = nextPhone();
  const { lead } = await ingestLead(
    { name: 'Flow Lead', phone, brand: 'springfit', source: 'meta', ...overrides },
    { placement: owner ? { assignedTo: owner.user._id, team: null, region: null } : undefined },
  );
  return { id: String(lead._id), phone };
}

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ LeadActivity } = await import('#modules/lead/lead-activity.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ importUsers } = await import('#modules/user/user.import.js'));
  await Lead.init();

  admin = await server.signedIn({ role: 'admin' });
  exec = await server.signedIn({ role: 'sales-exec', name: 'Exec One' });
  otherExec = await server.signedIn({ role: 'sales-exec', name: 'Exec Two' });
});

after(async () => {
  await server?.stop();
});

describe('Sales exec visibility', () => {
  it('only sees leads assigned to them', async () => {
    const mine = await leadFor(exec);
    const theirs = await leadFor(otherExec);
    const unassigned = await leadFor(null);

    const res = await exec.api.get('/leads?limit=100');
    const ids = res.body.data.leads.map((lead) => lead.id);
    assert.ok(ids.includes(mine.id));
    assert.ok(!ids.includes(theirs.id));
    assert.ok(!ids.includes(unassigned.id));
    assert.equal((await exec.api.post(`/leads/${theirs.id}/calls`, { outcome: 'busy' })).status, 404);
  });
});

describe('Filtering by several values', () => {
  it('source, brand and status take one value or a comma list', async () => {
    const meta = await leadFor(exec, { brand: 'serta', source: 'meta' });
    const google = await leadFor(exec, { brand: 'durfi', source: 'google' });
    const website = await leadFor(exec, { brand: 'amore', source: 'website' });
    const ids = async (query) =>
      (await exec.api.get(`/leads?limit=100&${query}`)).body.data.leads.map((lead) => lead.id);

    const both = await ids('source=meta,google');
    assert.ok(both.includes(meta.id) && both.includes(google.id) && !both.includes(website.id));
    const one = await ids('brand=amore');
    assert.ok(one.includes(website.id) && !one.includes(meta.id));
    const brands = await ids('brand=serta,amore&source=meta,website');
    assert.ok(brands.includes(meta.id) && brands.includes(website.id) && !brands.includes(google.id));
    assert.equal((await exec.api.get('/leads?source=meta,nope')).status, 400);
  });
});

describe('Logging calls', () => {
  it('counts attempts and keeps the status when none is given', async () => {
    const { id } = await leadFor(exec);
    const first = await exec.api.post(`/leads/${id}/calls`, { outcome: 'not_answered' });
    assert.equal(first.status, 200);
    assert.equal(first.body.data.lead.callAttempts, 1);
    assert.equal(first.body.data.lead.status, 'new');
    assert.equal(first.body.data.lead.lastCallOutcome, 'not_answered');

    const second = await exec.api.post(`/leads/${id}/calls`, { outcome: 'busy', note: 'Try evening' });
    assert.equal(second.body.data.lead.callAttempts, 2);

    const calls = await LeadActivity.find({ lead: id, type: 'call_logged' }).sort({ createdAt: 1 }).lean();
    assert.deepEqual(
      calls.map((call) => call.data),
      [
        { attempt: 1, outcome: 'not_answered' },
        { attempt: 2, outcome: 'busy', note: 'Try evening' },
      ],
    );
  });

  it('sets the status from the call, with a callback date for Follow up', async () => {
    const { id } = await leadFor(exec);
    const missingDate = await exec.api.post(`/leads/${id}/calls`, {
      outcome: 'connected',
      status: 'follow_up',
    });
    assert.equal(missingDate.status, 400);
    assert.equal(missingDate.body.code, 'FOLLOW_UP_DATE_REQUIRED');
    assert.equal((await Lead.findById(id)).callAttempts, 0, 'a rejected call is not counted');

    const past = await exec.api.post(`/leads/${id}/calls`, {
      outcome: 'connected',
      status: 'follow_up',
      followUpAt: inHours(-2),
    });
    assert.equal(past.body.code, 'FOLLOW_UP_DATE_PAST');

    const noRemarks = await exec.api.post(`/leads/${id}/calls`, {
      outcome: 'connected',
      status: 'follow_up',
      followUpAt: inHours(3),
    });
    assert.equal(noRemarks.status, 400);
    assert.equal(noRemarks.body.code, 'REMARKS_REQUIRED', 'changing the status needs remarks');

    const res = await exec.api.post(`/leads/${id}/calls`, {
      outcome: 'connected',
      status: 'follow_up',
      followUpAt: inHours(3),
      note: 'Call after Diwali',
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.lead.status, 'follow_up');
    assert.ok(res.body.data.lead.nextFollowUpAt);

    const changed = await LeadActivity.findOne({ lead: id, type: 'status_changed' }).lean();
    assert.equal(changed.data.from, 'new');
    assert.equal(changed.data.to, 'follow_up');

    // Moving on to Contacted clears the callback date.
    const bare = await exec.api.post(`/leads/${id}/status`, { status: 'contacted' });
    assert.equal(bare.body.code, 'REMARKS_REQUIRED');
    const contacted = await exec.api.post(`/leads/${id}/status`, {
      note: 'Spoke to them',
      status: 'contacted',
    });
    assert.equal(contacted.body.data.lead.status, 'contacted');
    assert.equal(contacted.body.data.lead.nextFollowUpAt, null);

    // Interested is retired: it can't be chosen any more, but its label still reads for old records.
    const retired = await exec.api.post(`/leads/${id}/status`, {
      note: 'Spoke to them',
      status: 'interested',
    });
    assert.equal(retired.status, 400);
    const config = (await exec.api.get('/leads/config')).body.data;
    const info = config.statuses.find((status) => status.key === 'interested');
    assert.equal(info.label, 'Interested');
    assert.equal(info.retired, true);
    assert.equal(config.statuses.find((status) => status.key === 'contacted').label, 'Contacted');
  });

  it('works on leads saved before calls were tracked (no callAttempts field)', async () => {
    const { id } = await leadFor(exec);
    await Lead.collection.updateOne(
      { _id: new Lead.base.Types.ObjectId(id) },
      { $unset: { callAttempts: '' } },
    );

    const status = await exec.api.post(`/leads/${id}/status`, {
      note: 'Spoke to them',
      status: 'contacted',
    });
    assert.equal(status.status, 200);
    assert.equal(status.body.data.lead.status, 'contacted');

    const call = await exec.api.post(`/leads/${id}/calls`, { outcome: 'connected' });
    assert.equal(call.status, 200);
    assert.equal(call.body.data.lead.callAttempts, 1);
  });

  it("won't move a lead back to Fresh", async () => {
    const { id } = await leadFor(exec);
    await exec.api.post(`/leads/${id}/status`, { note: 'Spoke to them', status: 'contacted' });
    const res = await exec.api.post(`/leads/${id}/status`, { note: 'Spoke to them', status: 'new' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_STATUS');
  });
});

describe('Closing leads', () => {
  it('needs a reason for Junk, and a note for "Other"', async () => {
    const { id } = await leadFor(exec);
    assert.equal(
      (await exec.api.post(`/leads/${id}/status`, { note: 'Spoke to them', status: 'junk' })).body.code,
      'JUNK_REASON_REQUIRED',
    );
    assert.equal(
      (
        await exec.api.post(`/leads/${id}/status`, {
          note: 'Spoke to them',
          status: 'junk',
          junkReason: 'other',
        })
      ).body.code,
      'JUNK_NOTE_REQUIRED',
    );
    const res = await exec.api.post(`/leads/${id}/status`, {
      note: 'Spoke to them',
      status: 'junk',
      junkReason: 'budget_issue',
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.lead.isOpen, false);
    assert.equal(res.body.data.lead.junkReason, 'budget_issue');
    assert.ok(res.body.data.lead.closedAt);
  });

  it('closed leads are final for sales execs; a manager can reopen them', async () => {
    const { id } = await leadFor(exec);
    await exec.api.post(`/leads/${id}/status`, {
      note: 'Spoke to them',
      status: 'sale',
      sale: { items: [{ name: 'Test mattress', unitPrice: 20000 }] },
    });

    const reopen = await exec.api.post(`/leads/${id}/status`, {
      note: 'Spoke to them',
      status: 'contacted',
    });
    assert.equal(reopen.status, 403);
    assert.equal(reopen.body.code, 'LEAD_CLOSED');
    assert.equal(
      (await exec.api.post(`/leads/${id}/calls`, { outcome: 'connected' })).body.code,
      'LEAD_CLOSED',
    );

    const byAdmin = await admin.api.post(`/leads/${id}/status`, {
      note: 'Spoke to them',
      status: 'contacted',
    });
    assert.equal(byAdmin.status, 200);
    assert.equal(byAdmin.body.data.lead.isOpen, true);
    assert.equal(byAdmin.body.data.lead.closedAt, null);
  });

  it("a new enquiry after a Sale starts a new lead, so the old one can't be reopened next to it", async () => {
    const { id, phone } = await leadFor(exec);
    await exec.api.post(`/leads/${id}/status`, {
      note: 'Spoke to them',
      status: 'sale',
      sale: { items: [{ name: 'Test mattress', unitPrice: 20000 }] },
    });
    await leadFor(null, { phone });

    const res = await admin.api.post(`/leads/${id}/status`, { note: 'Spoke to them', status: 'contacted' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'OPEN_LEAD_EXISTS');
  });
});

describe('Follow-ups and re-enquiries', () => {
  it('the Follow-ups view lists callbacks due today or overdue', async () => {
    const due = await leadFor(exec);
    const later = await leadFor(exec);
    await exec.api.post(`/leads/${due.id}/status`, {
      note: 'Spoke to them',
      status: 'follow_up',
      followUpAt: inHours(1),
    });
    await exec.api.post(`/leads/${later.id}/status`, {
      note: 'Spoke to them',
      status: 'future',
      followUpAt: inHours(24 * 30),
    });
    // Pretend the callback time has passed.
    await Lead.updateOne({ _id: due.id }, { nextFollowUpAt: new Date(Date.now() - 60_000) });

    const res = await exec.api.get('/leads?view=followups');
    const ids = res.body.data.leads.map((lead) => lead.id);
    assert.ok(ids.includes(due.id));
    assert.ok(!ids.includes(later.id));
  });

  it('a waiting lead whose person enquires again moves to Re-enquired', async () => {
    const { id, phone } = await leadFor(exec);
    await exec.api.post(`/leads/${id}/status`, {
      note: 'Spoke to them',
      status: 'future',
      followUpAt: inHours(24 * 10),
    });
    await leadFor(null, { phone, source: 'website' });

    const lead = await Lead.findById(id).lean();
    assert.equal(lead.status, 're_enquired');
    assert.equal(lead.nextFollowUpAt, null);
    assert.equal(lead.enquiryCount, 2);
  });

  it('an Interested lead keeps its status when the person enquires again', async () => {
    const { id, phone } = await leadFor(exec);
    await exec.api.post(`/leads/${id}/status`, { note: 'Spoke to them', status: 'contacted' });
    await leadFor(null, { phone });
    assert.equal((await Lead.findById(id).lean()).status, 'contacted');
  });
});

describe('Importing users', () => {
  it('creates accounts that can sign in, and skips emails that already exist', async () => {
    const result = await importUsers({
      password: START_PASSWORD,
      users: [
        { name: 'Imported One', email: 'imported.one@example.com', title: 'ASM - Pune', role: 'sales-exec' },
        { name: 'Imported Admin', email: 'IMPORTED.ADMIN@example.com', role: 'admin' },
        { name: 'Exec One Again', email: exec.user.email, role: 'sales-exec' },
      ],
    });
    assert.equal(result.created, 2);
    assert.deepEqual(result.skipped, [exec.user.email]);

    const imported = await server.models.User.findOne({ email: 'imported.one@example.com' });
    assert.equal(imported.title, 'ASM - Pune');
    assert.equal(imported.mustChangePassword, true);

    const { res } = await server.login('imported.admin@example.com', START_PASSWORD);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.mustChangePassword, true);

    const again = await importUsers({
      password: START_PASSWORD,
      users: [{ name: 'Imported One', email: 'imported.one@example.com', role: 'sales-exec' }],
    });
    assert.equal(again.created, 0);
  });

  it('imports nothing when a role slug is unknown', async () => {
    const result = await importUsers({
      password: START_PASSWORD,
      users: [{ name: 'Nobody Here', email: 'nobody@example.com', role: 'no-such-role' }],
    });
    assert.deepEqual(result.unknownRoles, ['no-such-role']);
    assert.equal(await server.models.User.exists({ email: 'nobody@example.com' }), null);
  });
});

describe('Future tab', () => {
  it('lists future leads soonest first, with due-date buckets', async () => {
    const owner = await server.signedIn({ role: 'sales-exec', name: 'Future Owner' });
    const soon = await leadFor(owner);
    const later = await leadFor(owner, { brand: 'serta' });
    const overdue = await leadFor(owner);
    await owner.api.post(`/leads/${later.id}/status`, {
      note: 'Spoke to them',
      status: 'future',
      followUpAt: inHours(24 * 60),
    });
    await owner.api.post(`/leads/${soon.id}/status`, {
      note: 'Spoke to them',
      status: 'future',
      followUpAt: inHours(24 * 3),
    });
    await owner.api.post(`/leads/${overdue.id}/status`, {
      note: 'Spoke to them',
      status: 'future',
      followUpAt: inHours(2),
    });
    await Lead.updateOne({ _id: overdue.id }, { nextFollowUpAt: new Date(Date.now() - 60_000) });

    const list = await owner.api.get('/leads?view=future');
    assert.deepEqual(
      list.body.data.leads.map((lead) => lead.id),
      [overdue.id, soon.id, later.id],
    );

    const summary = (await owner.api.get('/leads/future-summary')).body.data;
    assert.equal(summary.total, 3);
    assert.equal(summary.overdue, 1);
    assert.equal(summary.next7, 1);
    assert.equal(summary.next30, 0);
    assert.equal(summary.later, 1);
    assert.deepEqual(summary.byBrand, [
      { brand: 'springfit', count: 2 },
      { brand: 'serta', count: 1 },
    ]);

    // Filters apply to the summary too.
    assert.equal((await owner.api.get('/leads/future-summary?brand=serta')).body.data.total, 1);
  });
});
