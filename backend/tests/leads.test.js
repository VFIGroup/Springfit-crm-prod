import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Lead;
let LeadActivity;
let ingestLead;
let north;
let south;
let teamA;
let teamC;
let admin;
let marketing;
let salesManager;
let teamLead;
let execA1;
let execA2;
let execC;
let management;

let phoneCounter = 0;
/** A fresh, valid Indian mobile number each call: "+91 98000 00001"… */
const nextPhone = () => `+91 98${String(++phoneCounter).padStart(8, '0')}`;

/** Creates a lead the way an integration would (default: Meta, central queue). */
async function ingest(overrides = {}, placement) {
  const { lead, outcome } = await ingestLead(
    { name: 'Test Lead', phone: nextPhone(), brand: 'springfit', source: 'meta', ...overrides },
    { placement },
  );
  return { lead, outcome, id: String(lead._id) };
}

const placeWith = (user) => ({ assignedTo: user._id, team: user.team, region: user.region });

const idsOf = (res) => res.body.data.leads.map((lead) => lead.id);

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ LeadActivity } = await import('#modules/lead/lead-activity.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  await Lead.init(); // unique indexes ready before the duplicate tests

  north = await server.createRegion('North');
  south = await server.createRegion('South');
  teamA = await server.createTeam('Team A', north);
  teamC = await server.createTeam('Team C', south);

  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  marketing = await server.signedIn({ role: 'marketing', name: 'Mira Marketing' });
  management = await server.signedIn({ role: 'management', name: 'Manu Management' });
  salesManager = await server.signedIn({ role: 'sales-manager', region: north, name: 'Sam North' });
  teamLead = await server.signedIn({ role: 'team-lead', team: teamA, name: 'Tara Lead' });
  execA1 = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Ravi Caller' });
  execA2 = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Sana Caller' });
  execC = await server.signedIn({ role: 'sales-exec', team: teamC, name: 'Arjun South' });
});

after(async () => {
  await server?.stop();
});

describe('Lead intake', () => {
  it('stores contact details encrypted, never in plain text', async () => {
    const { id } = await ingest({
      name: 'Cipher Check',
      phone: '+91 98765 43210',
      email: 'cipher@example.com',
    });
    const raw = await Lead.findById(id).lean();

    const stored = JSON.stringify(raw);
    assert.ok(!stored.includes('98765'), 'no phone digits in the stored document');
    assert.ok(!stored.includes('cipher@example.com'), 'no email in the stored document');
    assert.match(raw.phoneEnc, /^v1\./);
    assert.equal(raw.phoneMasked, '+91 98XXXXXX10');
    assert.equal(raw.emailMasked, 'ci•••@example.com');
  });

  it('ignores an enquiry it has already received (same source id)', async () => {
    const first = await ingest({ sourceRef: 'meta-lead-1' });
    const again = await ingest({ sourceRef: 'meta-lead-1', phone: nextPhone() });
    assert.equal(first.outcome, 'created');
    assert.equal(again.outcome, 'duplicate_ignored');
    assert.equal(again.id, first.id);
  });

  it('merges a repeat enquiry into the open lead for the same phone and brand, keeping the owner', async () => {
    const phone = nextPhone();
    const first = await ingest({ phone, name: 'Repeat Person' }, placeWith(execA1.user));
    // Same number written differently, from another source.
    const digits = phone.replace(/\D/g, '');
    const again = await ingest({
      phone: `0${digits.slice(2)}`,
      source: 'google',
      sourceRef: 'g-1',
      interest: 'King',
    });

    assert.equal(again.outcome, 'merged');
    assert.equal(again.id, first.id);
    const lead = await Lead.findById(first.id).lean();
    assert.equal(lead.enquiryCount, 2);
    assert.equal(String(lead.assignedTo), String(execA1.user._id), 'owner unchanged');
    assert.equal(lead.interest, 'King', 'blank details are filled from the new enquiry');

    const types = (await LeadActivity.find({ lead: first.id }).lean()).map((a) => a.type);
    assert.deepEqual(types.sort(), ['re_enquired', 'received']);

    // A retried webhook for the merged enquiry doesn't count twice.
    const retried = await ingest({ phone, source: 'google', sourceRef: 'g-1' });
    assert.equal(retried.outcome, 'duplicate_ignored');
    assert.equal((await Lead.findById(first.id).lean()).enquiryCount, 2);
  });

  it('creates a separate lead for another brand, and a linked new lead once the old one is closed', async () => {
    const phone = nextPhone();
    const springfit = await ingest({ phone });
    const serta = await ingest({ phone, brand: 'serta' });
    assert.equal(serta.outcome, 'created');
    assert.notEqual(serta.id, springfit.id);

    await Lead.updateOne({ _id: springfit.id }, { status: 'lost', isOpen: false });
    const later = await ingest({ phone });
    assert.equal(later.outcome, 'created');
    assert.equal(String(later.lead.previousLead), springfit.id);
  });

  it('creates exactly one lead when the same person arrives several times at once', async () => {
    const phone = nextPhone();
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => ingest({ phone, sourceRef: `burst-${n}` })));
    assert.equal(new Set(results.map((r) => r.id)).size, 1);
    const lead = await Lead.findById(results[0].id).lean();
    assert.equal(lead.enquiryCount, 5);
  });

  it('rejects an invalid phone number', async () => {
    const res = await admin.api.post('/leads', { name: 'Bad Phone', phone: '12345', brand: 'springfit' });
    assert.equal(res.status, 400);
    assert.equal(res.body.details[0].field, 'phone');
  });
});

describe('Who sees which leads', () => {
  let central;
  let ownedA1;
  let queueA;
  let ownedC;

  before(async () => {
    central = (await ingest({ name: 'Scope Central' })).id;
    ownedA1 = (await ingest({ name: 'Scope OwnedA1' }, placeWith(execA1.user))).id;
    queueA = (
      await ingest({ name: 'Scope QueueA' }, { assignedTo: null, team: teamA._id, region: north._id })
    ).id;
    ownedC = (await ingest({ name: 'Scope OwnedC' }, placeWith(execC.user))).id;
  });

  const visible = async (who) => idsOf(await who.api.get('/leads?search=scope&limit=100')).sort();

  it('limits every role to its scope', async () => {
    assert.deepEqual(await visible(admin), [central, ownedA1, queueA, ownedC].sort());
    assert.deepEqual(await visible(salesManager), [ownedA1, queueA].sort());
    assert.deepEqual(await visible(teamLead), [ownedA1, queueA].sort());
    assert.deepEqual(await visible(execA1), [ownedA1]);
    assert.deepEqual(await visible(execC), [ownedC]);
  });

  it('answers 404 for a lead outside your scope, exactly like a missing one', async () => {
    const res = await execA1.api.get(`/leads/${ownedC}`);
    assert.equal(res.status, 404);
    assert.equal((await execA1.api.get(`/leads/${ownedC}/activity`)).status, 404);
  });

  it('refuses roles without lead.view', async () => {
    assert.equal((await management.api.get('/leads')).status, 403);
  });

  it('views filter within scope', async () => {
    const mine = idsOf(await execA1.api.get('/leads?view=mine&search=scope'));
    assert.deepEqual(mine, [ownedA1]);
    const unassigned = idsOf(await teamLead.api.get('/leads?view=unassigned&search=scope'));
    assert.deepEqual(unassigned, [queueA]);

    const summary = await teamLead.api.get('/leads/summary');
    assert.equal(summary.status, 200);
    assert.ok(summary.body.data.views.unassigned.count >= 1);
    assert.ok(summary.body.data.waiting.oldestReceivedAt);
  });
});

describe('Phone numbers', () => {
  let leadId;

  before(async () => {
    leadId = (await ingest({ name: 'Phone Person', phone: '+91 91234 56789' }, placeWith(execA1.user))).id;
  });

  it('are masked for roles without lead.phone.view, full for those with it', async () => {
    const masked = await marketing.api.get(`/leads/${leadId}`);
    assert.equal(masked.body.data.lead.phone, '+91 91XXXXXX89');
    assert.equal(masked.body.data.lead.contactMasked, true);
    assert.ok(!JSON.stringify(masked.body).includes('91234 56789'));

    const full = await admin.api.get(`/leads/${leadId}`);
    assert.equal(full.body.data.lead.phone, '+91 91234 56789');
    assert.equal(full.body.data.lead.contactMasked, false);
  });

  it('can be revealed one at a time with reveal permission, logged, within a daily limit (3 in tests)', async () => {
    const caller = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Reveal Tester' });
    const leads = [];
    for (let i = 0; i < 4; i += 1) leads.push((await ingest({}, placeWith(caller.user))).id);

    const first = await caller.api.post(`/leads/${leads[0]}/reveal-phone`);
    assert.equal(first.status, 200);
    assert.match(first.body.data.phone, /^\+91 98/);
    assert.equal(first.body.data.remaining, 2);
    assert.equal(first.headers['cache-control'], 'no-store');

    // Revealing the same lead again doesn't use up another reveal.
    const repeat = await caller.api.post(`/leads/${leads[0]}/reveal-phone`);
    assert.equal(repeat.body.data.remaining, 2);

    assert.equal((await caller.api.post(`/leads/${leads[1]}/reveal-phone`)).status, 200);
    assert.equal((await caller.api.post(`/leads/${leads[2]}/reveal-phone`)).status, 200);
    const blocked = await caller.api.post(`/leads/${leads[3]}/reveal-phone`);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.code, 'REVEAL_LIMIT_REACHED');

    const audits = await server.models.AuditLog.countDocuments({
      actor: caller.user._id,
      action: 'lead.phone_reveal',
    });
    assert.equal(audits, 4);
  });

  it("can't be revealed without permission or outside scope", async () => {
    assert.equal((await marketing.api.post(`/leads/${leadId}/reveal-phone`)).status, 403);
    assert.equal((await execC.api.post(`/leads/${leadId}/reveal-phone`)).status, 404);
  });

  it('are searchable by the full number only', async () => {
    const byFull = await admin.api.get(`/leads?search=${encodeURIComponent('09123456789')}`);
    assert.deepEqual(idsOf(byFull), [leadId]);
    const byPart = await admin.api.get('/leads?search=91234');
    assert.deepEqual(idsOf(byPart), []);
    const byName = await admin.api.get('/leads?search=pho');
    assert.ok(idsOf(byName).includes(leadId));
  });
});

describe('Assigning leads', () => {
  it('copies the new owner’s team and region and records it on the timeline', async () => {
    const { id } = await ingest({ name: 'Assign Me' });
    const res = await admin.api.post('/leads/assign', { leadIds: [id], assigneeId: String(execC.user._id) });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.assigned, 1);

    const lead = await Lead.findById(id).lean();
    assert.equal(String(lead.assignedTo), String(execC.user._id));
    assert.equal(String(lead.team), String(teamC._id));
    assert.equal(String(lead.region), String(south._id));
    const activity = await LeadActivity.findOne({ lead: id, type: 'assigned' }).lean();
    assert.equal(activity.data.to.user.name, 'Arjun South');
  });

  it('only to active people inside your scope who can view leads', async () => {
    const { id } = await ingest(
      { name: 'Queue Lead' },
      { assignedTo: null, team: teamA._id, region: north._id },
    );
    const outside = await teamLead.api.post('/leads/assign', {
      leadIds: [id],
      assigneeId: String(execC.user._id),
    });
    assert.equal(outside.status, 400);
    assert.equal(outside.body.code, 'INVALID_ASSIGNEE');

    const noLeadAccess = await admin.api.post('/leads/assign', {
      leadIds: [id],
      assigneeId: String(management.user._id),
    });
    assert.equal(noLeadAccess.body.code, 'INVALID_ASSIGNEE');

    // Marketing can view leads but not work on them (read-only), so it can't be given leads.
    const readOnly = await admin.api.post('/leads/assign', {
      leadIds: [id],
      assigneeId: String(marketing.user._id),
    });
    assert.equal(readOnly.body.code, 'INVALID_ASSIGNEE');

    const otherTeam = await teamLead.api.post('/leads/assign', { leadIds: [id], teamId: String(teamC._id) });
    assert.equal(otherTeam.body.code, 'INVALID_TEAM');

    assert.equal(
      (await execA1.api.post('/leads/assign', { leadIds: [id], assigneeId: String(execA1.user._id) })).status,
      403,
    );
  });

  it('skips leads outside your scope in a bulk assign, and audits it', async () => {
    const mine = (await ingest({}, { assignedTo: null, team: teamA._id, region: north._id })).id;
    const theirs = (await ingest({}, placeWith(execC.user))).id;
    const res = await teamLead.api.post('/leads/assign', {
      leadIds: [mine, theirs],
      assigneeId: String(execA2.user._id),
    });
    assert.deepEqual(res.body.data, {
      assigned: 1,
      unchanged: 0,
      skipped: 1,
      fromHistory: 0,
      toTeamQueue: 0,
      people: 1,
    });
    assert.equal(String((await Lead.findById(theirs).lean()).assignedTo), String(execC.user._id));
    assert.ok(await server.models.AuditLog.exists({ actor: teamLead.user._id, action: 'lead.bulk_assign' }));
  });

  it('sends leads to a team by round robin (queue when nobody is available), or shares them evenly', async () => {
    // Team C's only member is Arjun: the team's lead goes to him.
    const toTeam = (await ingest({})).id;
    await admin.api.post('/leads/assign', { leadIds: [toTeam], teamId: String(teamC._id) });
    const routed = await Lead.findById(toTeam).lean();
    assert.equal(String(routed.assignedTo), String(execC.user._id));
    assert.equal(String(routed.team), String(teamC._id));

    // A team with nobody in it keeps the lead in its queue.
    const empty = await server.createTeam('Empty Team', south);
    const queuedId = (await ingest({})).id;
    const queuedRes = await admin.api.post('/leads/assign', {
      leadIds: [queuedId],
      teamId: String(empty._id),
    });
    assert.equal(queuedRes.body.data.toTeamQueue, 1);
    const queued = await Lead.findById(queuedId).lean();
    assert.equal(queued.assignedTo, null);
    assert.equal(String(queued.team), String(empty._id));

    const pairA = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Even One' });
    const pairB = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Even Two' });
    const ids = [];
    for (let i = 0; i < 4; i += 1) ids.push((await ingest({})).id);
    const res = await admin.api.post('/leads/assign', {
      leadIds: ids,
      distributeTo: [String(pairA.user._id), String(pairB.user._id)],
    });
    assert.equal(res.body.data.assigned, 4);
    assert.equal(await Lead.countDocuments({ assignedTo: pairA.user._id }), 2);
    assert.equal(await Lead.countDocuments({ assignedTo: pairB.user._id }), 2);
  });

  it('lists assignable people with their open-lead counts', async () => {
    const res = await teamLead.api.get('/leads/assignees');
    assert.equal(res.status, 200);
    const names = res.body.data.users.map((user) => user.name);
    assert.ok(names.includes('Ravi Caller'));
    assert.ok(!names.includes('Arjun South'), 'people outside the team are not offered');
    const adminView = await admin.api.get('/leads/assignees');
    assert.ok(
      !adminView.body.data.users.some((user) => user.name === 'Mira Marketing'),
      'read-only roles are not offered',
    );
    assert.deepEqual(
      res.body.data.teams.map((team) => team.name),
      ['Team A'],
    );
  });
});

describe('Adding leads by hand', () => {
  // Sales Execs can't add leads (since 2026-12-21); a role with lead.create can (here the test CCE).
  let adder;
  before(async () => {
    adder = await server.signedIn({ role: 'cce', team: teamA, name: 'Care Adder' });
  });

  it("isn't open to Sales Execs", async () => {
    const res = await execA1.api.post('/leads', { name: 'Walk In', phone: nextPhone(), brand: 'serta' });
    assert.equal(res.status, 403);
  });

  it('places the lead where its creator can see it', async () => {
    const exec = await adder.api.post('/leads', { name: 'Walk In', phone: nextPhone(), brand: 'serta' });
    assert.equal(exec.status, 201);
    assert.equal(exec.body.data.outcome, 'created');
    assert.equal(exec.body.data.lead.assignedTo.id, String(adder.user._id));
    assert.equal(exec.body.data.lead.source, 'manual');

    const lead = await teamLead.api.post('/leads', { name: 'Phone In', phone: nextPhone(), brand: 'serta' });
    assert.equal(lead.body.data.lead.assignedTo, null);
    assert.equal(lead.body.data.lead.team.id, String(teamA._id));
  });

  it("merges into someone else's open lead without revealing it", async () => {
    const phone = nextPhone();
    await ingest({ phone, brand: 'simmons' }, placeWith(execC.user));
    const res = await adder.api.post('/leads', {
      name: 'Same Person',
      phone,
      brand: 'simmons',
      note: 'Called the store',
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.outcome, 'merged');
    assert.equal(res.body.data.lead, null);
    assert.match(res.body.message, /another team/);
  });

  it('rejects unknown fields (e.g. trying to set the owner)', async () => {
    const res = await adder.api.post('/leads', {
      name: 'Sneaky',
      phone: nextPhone(),
      brand: 'serta',
      assignedTo: String(execA2.user._id),
    });
    assert.equal(res.status, 400);
  });
});

describe('Notes and timeline', () => {
  it('lets people with lead.update add notes to leads in scope', async () => {
    const { id } = await ingest({}, placeWith(execA1.user));
    const res = await execA1.api.post(`/leads/${id}/notes`, { text: 'Wants a store visit on Sunday' });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.activity.actor.name, 'Ravi Caller');

    const timeline = await execA1.api.get(`/leads/${id}/activity`);
    assert.deepEqual(
      timeline.body.data.activities.map((a) => a.type),
      ['note', 'received'],
    );

    assert.equal((await marketing.api.post(`/leads/${id}/notes`, { text: 'hi' })).status, 403);
    assert.equal((await execC.api.post(`/leads/${id}/notes`, { text: 'hi' })).status, 404);
  });
});

describe('Live updates', () => {
  it('counts leads that arrived since a given time, within scope', async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    await ingest({}, placeWith(execC.user));
    const forAdmin = await admin.api.get(`/leads/updates?since=${encodeURIComponent(since)}`);
    assert.ok(forAdmin.body.data.count >= 1);
    const forExec = await execA2.api.get(
      `/leads/updates?since=${encodeURIComponent(new Date().toISOString())}`,
    );
    assert.equal(forExec.body.data.count, 0);
  });
});

describe('History leads', () => {
  const OLD = new Date('2026-10-12T10:00:00Z');
  const OCTOBER = 'from=2026-10-01T00:00:00Z&to=2026-10-31T00:00:00Z';

  /** An older enquiry imported as History (as `npm run meta -- history` does). */
  async function historyLead(overrides = {}) {
    const { lead, outcome } = await ingestLead(
      {
        name: 'History Person',
        phone: nextPhone(),
        brand: 'springfit',
        source: 'meta',
        receivedAt: OLD,
        ...overrides,
      },
      { history: true },
    );
    return { lead, outcome, id: String(lead._id) };
  }

  it('stay out of the working views and waiting alerts, and show in the History view', async () => {
    const { id, lead } = await historyLead();
    assert.equal(lead.isHistory, true);

    for (const view of ['all', 'unassigned', 'new']) {
      const res = await admin.api.get(`/leads?view=${view}&${OCTOBER}`);
      assert.equal(res.status, 200);
      assert.ok(!idsOf(res).includes(id), `${view} leaves History out`);
    }
    const history = await admin.api.get(`/leads?view=history&${OCTOBER}`);
    assert.ok(idsOf(history).includes(id));
    assert.equal(history.body.data.leads.find((item) => item.id === id).isHistory, true);

    const summary = (await admin.api.get('/leads/summary')).body.data;
    assert.ok(summary.views.history.count >= 1);
    assert.ok(new Date(summary.waiting.oldestReceivedAt) > OLD, 'History leads are not "waiting"');
  });

  it('never count as new arrivals in the live banner, even while an import adds them', async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    await historyLead();
    for (const view of ['history', 'all']) {
      const res = await admin.api.get(
        `/leads/updates?view=${view}&since=${encodeURIComponent(since)}&${OCTOBER}`,
      );
      assert.equal(res.status, 200);
      assert.equal(res.body.data.count, 0, view);
    }
  });

  it('are found by a search in All, so a caller can be looked up either way', async () => {
    const phone = nextPhone();
    const { id } = await historyLead({ phone });
    const inAll = await admin.api.get(`/leads?view=all&search=${encodeURIComponent(phone)}`);
    assert.deepEqual(idsOf(inAll), [id]);
    const inNew = await admin.api.get(`/leads?view=new&search=${encodeURIComponent(phone)}`);
    assert.deepEqual(idsOf(inNew), []);
  });

  it('come back as a fresh lead when the person enquires again, keeping the old timeline', async () => {
    const phone = nextPhone();
    const { id } = await historyLead({ phone });

    const { lead, outcome } = await ingestLead({
      name: 'History Person',
      phone,
      brand: 'springfit',
      source: 'google',
    });
    assert.equal(outcome, 'merged');
    assert.equal(String(lead._id), id);
    assert.equal(lead.isHistory, false);
    assert.equal(lead.enquiryCount, 2);
    assert.ok(Date.now() - lead.receivedAt.getTime() < 60_000, 'treated as just received');

    const unassigned = await admin.api.get(`/leads?view=unassigned&search=${encodeURIComponent(phone)}`);
    assert.deepEqual(idsOf(unassigned), [id]);

    const timeline = await LeadActivity.find({ lead: id }).sort({ createdAt: 1 }).lean();
    assert.deepEqual(
      timeline.map((activity) => activity.type),
      ['received', 're_enquired'],
    );
    assert.equal(timeline[0].createdAt.toISOString(), OLD.toISOString(), 'the old enquiry keeps its date');
  });

  it("add an older enquiry to a person's active lead without making it look older", async () => {
    const phone = nextPhone();
    const active = await ingest({ phone });
    const { lead, outcome } = await historyLead({ phone });

    assert.equal(outcome, 'merged');
    assert.equal(String(lead._id), active.id);
    assert.notEqual(lead.isHistory, true);
    assert.equal(lead.enquiryCount, 2);
    assert.equal(lead.lastEnquiryAt.toISOString(), active.lead.lastEnquiryAt.toISOString());
    assert.equal(lead.receivedAt.toISOString(), active.lead.receivedAt.toISOString());
  });

  it("leave History when given to a person, but stay when waiting in a team's queue", async () => {
    const toPerson = await historyLead();
    const toTeam = await historyLead();

    const personRes = await admin.api.post('/leads/assign', {
      leadIds: [toPerson.id],
      assigneeId: String(execA1.user._id),
    });
    assert.equal(personRes.body.data.fromHistory, 1);
    assert.equal((await Lead.findById(toPerson.id).lean()).isHistory, false);

    // Nobody in the rotation: the lead waits in the team's queue and stays in History.
    await server.models.User.updateMany({ team: teamA._id }, { inRotation: false });
    const teamRes = await admin.api.post('/leads/assign', {
      leadIds: [toTeam.id],
      teamId: String(teamA._id),
    });
    await server.models.User.updateMany({ team: teamA._id }, { inRotation: true });
    assert.equal(teamRes.body.data.fromHistory, 0);
    assert.equal(teamRes.body.data.toTeamQueue, 1);
    assert.equal((await Lead.findById(toTeam.id).lean()).isHistory, true);

    // The team lead finds the queued History lead in their History view.
    assert.ok(idsOf(await teamLead.api.get(`/leads?view=history&${OCTOBER}`)).includes(toTeam.id));
    assert.ok(idsOf(await execA1.api.get(`/leads?view=mine&${OCTOBER}`)).includes(toPerson.id));
  });
});

describe('Exporting leads', () => {
  it('requires lead.export and a reason', async () => {
    assert.equal((await execA1.api.post('/leads/export', { reason: 'Weekly report' })).status, 403);
    assert.equal((await admin.api.post('/leads/export', {})).status, 400);
  });

  it('streams a capped CSV, escapes formulas, and is audited before any data is sent', async () => {
    await ingest({ name: '=HYPERLINK("http://evil")' });
    const res = await admin.api
      .post('/leads/export', { reason: 'Monthly review with sales head', filters: {} })
      .buffer(true)
      .parse((response, done) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () => done(null, text));
      });

    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/csv/);
    assert.match(res.headers['content-disposition'], /attachment; filename="leads-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = res.body.trim().split('\r\n');
    assert.equal(lines.length, 1 + 5, 'header + LEAD_EXPORT_MAX_ROWS (5 in tests)');
    assert.equal(res.headers['x-export-truncated'], 'true');
    assert.ok(lines[1].startsWith(`"'=HYPERLINK(""http://evil"")"`), 'formula neutralised');

    const audit = await server.models.AuditLog.findOne({
      actor: admin.user._id,
      action: 'lead.export',
    }).lean();
    assert.equal(audit.changes.reason, 'Monthly review with sales head');
    assert.equal(audit.changes.rowCount, 5);
    assert.equal(audit.changes.truncated, true);
  });
});
