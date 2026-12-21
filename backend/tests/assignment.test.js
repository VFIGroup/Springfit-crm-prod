import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { API, startTestServer, waitFor } from './helpers.js';

let server;
let Lead;
let LeadActivity;
let LeadTransfer;
let Notification;
let ingestLead;
let distributionIdle;
let DistributionSettings;
let admin;
let team;
let ravi;
let sana;
let tara;
let outsider;

let phoneCounter = 0;
const nextPhone = () => `+91 96${String(++phoneCounter).padStart(8, '0')}`;

/** A live Meta lead for a brand, as an integration would send it (then distributed). */
async function liveLead(brand = 'springfit', overrides = {}) {
  const { lead } = await ingestLead({
    name: 'Rotation Lead',
    phone: nextPhone(),
    brand,
    source: 'meta',
    ...overrides,
  });
  await distributionIdle();
  return Lead.findById(lead._id).lean();
}

/** A lead given directly to someone. */
async function leadOwnedBy(member) {
  const { lead } = await ingestLead(
    { name: 'Owned Lead', phone: nextPhone(), brand: 'serta', source: 'meta' },
    { placement: { assignedTo: member.user._id, team: member.user.team, region: null } },
  );
  return String(lead._id);
}

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ LeadActivity } = await import('#modules/lead/lead-activity.model.js'));
  ({ LeadTransfer } = await import('#modules/lead/lead-transfer.model.js'));
  ({ Notification } = await import('#modules/notification/notification.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ distributionIdle } = await import('#modules/distribution/distribution.service.js'));
  ({ DistributionSettings } = await import('#modules/distribution/distribution-settings.model.js'));
  await Promise.all([Lead.init(), LeadTransfer.init()]);
  // Distribution on for everything, any time of day (its rules are tested in distribution.test.js).
  await DistributionSettings.create({
    enabled: true,
    startFrom: new Date('2020-01-01'),
    officeHours: { enabled: false },
    onlineOnly: false,
  });

  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  team = await server.models.Team.create({ name: 'Springfit Sales', brand: 'springfit', autoAssign: true });
  ravi = await server.signedIn({ role: 'sales-exec', team, name: 'Ravi' });
  sana = await server.signedIn({ role: 'sales-exec', team, name: 'Sana' });
  tara = await server.signedIn({ role: 'sales-exec', team, name: 'Tara' });
  outsider = await server.signedIn({ role: 'sales-exec', name: 'Olu Outside' });
});

after(async () => {
  await server?.stop();
});

describe('Round robin', () => {
  it('gives new leads to each member in turn, then starts again', async () => {
    const owners = [];
    for (let i = 0; i < 6; i += 1) owners.push(String((await liveLead()).assignedTo));
    const ids = [ravi, sana, tara].map((member) => String(member.user._id));
    assert.deepEqual(new Set(owners.slice(0, 3)), new Set(ids), 'everyone gets one before anyone gets two');
    assert.deepEqual(owners.slice(3), owners.slice(0, 3), 'then the same order again');
  });

  it('never gives leads arriving together to the same person', async () => {
    const created = await Promise.all(
      [1, 2, 3].map((i) =>
        ingestLead({ name: `Together ${i}`, phone: nextPhone(), brand: 'springfit', source: 'meta' }),
      ),
    );
    await distributionIdle();
    const leads = await Lead.find({ _id: { $in: created.map(({ lead }) => lead._id) } }).lean();
    assert.equal(new Set(leads.map((lead) => String(lead.assignedTo))).size, 3);
  });

  it('skips paused and deactivated people, and keeps the lead waiting when nobody is left', async () => {
    try {
      await server.models.User.updateOne({ _id: sana.user._id }, { inRotation: false });
      await server.models.User.updateOne({ _id: tara.user._id }, { isActive: false });
      const owners = new Set();
      for (let i = 0; i < 3; i += 1) owners.add(String((await liveLead()).assignedTo));
      assert.deepEqual([...owners], [String(ravi.user._id)]);

      await server.models.User.updateOne({ _id: ravi.user._id }, { inRotation: false });
      const queued = await liveLead();
      assert.equal(queued.assignedTo, null);
      assert.equal(queued.queuedReason, 'no_members');
    } finally {
      await server.models.User.updateMany({ team: team._id }, { inRotation: true, isActive: true });
    }
  });

  it('routes only brands with a team, and records it on the timeline', async () => {
    const serta = await liveLead('serta');
    assert.equal(serta.assignedTo, null);
    assert.equal(serta.queuedReason, 'no_team');

    const routed = await liveLead('springfit');
    const assigned = await LeadActivity.findOne({ lead: routed._id, type: 'assigned' }).lean();
    assert.equal(assigned.data.via, 'auto_distribution');
    assert.ok(assigned.data.to.user.name);
  });

  it('notifies the person who got the lead', async () => {
    const lead = await liveLead();
    const note = await Notification.findOne({ user: lead.assignedTo, lead: lead._id }).lean();
    assert.equal(note.type, 'lead_assigned');
    assert.match(note.title, /New lead assigned/);
  });

  it("doesn't take a turn for repeat enquiries or History imports", async () => {
    const first = await liveLead();
    const before = (await server.models.User.findById(first.assignedTo).lean()).lastAutoAssignedAt;
    const { outcome } = await ingestLead({
      name: 'Again',
      phone: '+91 9600000001',
      brand: 'springfit',
      source: 'website',
    });
    assert.equal(outcome, 'merged');
    const { lead: history } = await ingestLead(
      { name: 'Old', phone: nextPhone(), brand: 'springfit', source: 'meta' },
      { history: true },
    );
    await distributionIdle();
    assert.equal((await Lead.findById(history._id).lean()).assignedTo, null);
    const afterStamp = (await server.models.User.findById(first.assignedTo).lean()).lastAutoAssignedAt;
    assert.equal(afterStamp.getTime(), before.getTime());
  });

  it('team member rotation can be paused from the Teams API, by org managers only', async () => {
    const path = `/org/teams/${team._id}/members/${sana.user._id}`;
    assert.equal((await ravi.api.patch(path, { inRotation: false })).status, 403);
    const res = await admin.api.patch(path, { inRotation: false });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.member.inRotation, false);
    const listed = (await admin.api.get('/org/teams')).body.data.teams.find((t) => t.id === String(team._id));
    assert.equal(listed.autoAssign, true);
    assert.equal(listed.members.find((m) => m.name === 'Sana').inRotation, false);
    await admin.api.patch(path, { inRotation: true });
  });
});

describe('Assigning to a team by hand', () => {
  it('uses the rotation and sends one notification per person', async () => {
    const ids = [];
    for (let i = 0; i < 6; i += 1) {
      const { lead } = await ingestLead(
        { name: `Bulk ${i}`, phone: nextPhone(), brand: 'durfi', source: 'meta' },
        { placement: { assignedTo: null, team: null, region: null } },
      );
      ids.push(String(lead._id));
    }
    const before = await Notification.countDocuments({ type: 'lead_assigned' });
    const res = await admin.api.post('/leads/assign', { leadIds: ids, teamId: String(team._id) });
    assert.equal(res.body.data.assigned, 6);
    assert.equal(res.body.data.people, 3);
    for (const member of [ravi, sana, tara]) {
      assert.equal(await Lead.countDocuments({ _id: { $in: ids }, assignedTo: member.user._id }), 2);
    }
    assert.equal((await Notification.countDocuments({ type: 'lead_assigned' })) - before, 3);
  });
});

describe('Transfer requests', () => {
  it('moves the lead only once the teammate accepts', async () => {
    const leadId = await leadOwnedBy(ravi);
    const sent = await ravi.api.post(`/leads/${leadId}/transfers`, {
      toUserId: String(sana.user._id),
      note: 'She speaks Tamil',
    });
    assert.equal(sent.status, 201);
    const transferId = sent.body.data.transfer.id;
    assert.equal(
      String((await Lead.findById(leadId).lean()).assignedTo),
      String(ravi.user._id),
      'not moved yet',
    );

    // Sana is told, and sees it in her incoming requests with a masked phone.
    const incoming = (await sana.api.get('/transfers?box=incoming&status=pending')).body.data.transfers;
    const request = incoming.find((t) => t.id === transferId);
    assert.equal(request.from.name, 'Ravi');
    assert.match(request.lead.phone, /X/);
    const notifications = (await sana.api.get('/notifications')).body.data;
    assert.ok(
      notifications.notifications.some(
        (n) => n.type === 'transfer_requested' && n.transfer.status === 'pending',
      ),
    );

    // Only Sana can accept.
    assert.equal((await tara.api.post(`/transfers/${transferId}/accept`)).status, 404);
    const accepted = await sana.api.post(`/transfers/${transferId}/accept`);
    assert.equal(accepted.status, 200);
    assert.equal(String((await Lead.findById(leadId).lean()).assignedTo), String(sana.user._id));

    assert.ok(await LeadActivity.exists({ lead: leadId, type: 'transferred' }));
    assert.ok(
      await Notification.exists({ user: ravi.user._id, type: 'transfer_accepted', transfer: transferId }),
    );
    assert.equal((await sana.api.post(`/transfers/${transferId}/accept`)).body.code, 'TRANSFER_NOT_PENDING');
    // Sana's request notification is marked read once answered.
    assert.ok((await Notification.findOne({ user: sana.user._id, transfer: transferId })).readAt);

    // Both steps also went by email: the request to Sana, the acceptance to Ravi.
    const asked = await waitFor(() =>
      server.outbox.find(
        (mail) =>
          mail.type === 'notice' && mail.to === sana.user.email && /wants to transfer/.test(mail.heading),
      ),
    );
    assert.match(asked.link, /\/notifications$/);
    const done = await waitFor(() =>
      server.outbox.find(
        (mail) => mail.type === 'notice' && mail.to === ravi.user.email && /accepted/.test(mail.heading),
      ),
    );
    assert.match(done.link, new RegExp(`lead=${leadId}`));
  });

  it('only the owner can ask, only for teammates, one request at a time', async () => {
    const leadId = await leadOwnedBy(ravi);
    assert.equal(
      (await admin.api.post(`/leads/${leadId}/transfers`, { toUserId: String(sana.user._id) })).body.code,
      'NOT_LEAD_OWNER',
    );
    assert.equal(
      (await ravi.api.post(`/leads/${leadId}/transfers`, { toUserId: String(outsider.user._id) })).body.code,
      'INVALID_TRANSFER_TARGET',
    );
    assert.equal(
      (await ravi.api.post(`/leads/${leadId}/transfers`, { toUserId: String(ravi.user._id) })).body.code,
      'INVALID_TRANSFER_TARGET',
    );
    assert.equal(
      (await ravi.api.post(`/leads/${leadId}/transfers`, { toUserId: String(sana.user._id) })).status,
      201,
    );
    assert.equal(
      (await ravi.api.post(`/leads/${leadId}/transfers`, { toUserId: String(tara.user._id) })).body.code,
      'TRANSFER_PENDING',
    );
    const targets = (await ravi.api.get('/leads/transfer-targets')).body.data.users.map((user) => user.name);
    assert.deepEqual(targets, ['Sana', 'Tara']);
  });

  it('can be declined or withdrawn, and the lead stays put', async () => {
    const leadId = await leadOwnedBy(ravi);
    const first = (await ravi.api.post(`/leads/${leadId}/transfers`, { toUserId: String(tara.user._id) }))
      .body.data.transfer;
    assert.equal((await tara.api.post(`/transfers/${first.id}/decline`)).status, 200);
    assert.ok(await Notification.exists({ user: ravi.user._id, type: 'transfer_declined' }));

    const second = (await ravi.api.post(`/leads/${leadId}/transfers`, { toUserId: String(tara.user._id) }))
      .body.data.transfer;
    assert.equal(
      (await tara.api.post(`/transfers/${second.id}/cancel`)).status,
      404,
      'only the sender withdraws',
    );
    assert.equal((await ravi.api.post(`/transfers/${second.id}/cancel`)).status, 200);
    assert.equal((await tara.api.post(`/transfers/${second.id}/accept`)).body.code, 'TRANSFER_NOT_PENDING');
    assert.equal(String((await Lead.findById(leadId).lean()).assignedTo), String(ravi.user._id));
  });

  it('expires after 48 hours', async () => {
    const leadId = await leadOwnedBy(ravi);
    const transfer = (await ravi.api.post(`/leads/${leadId}/transfers`, { toUserId: String(sana.user._id) }))
      .body.data.transfer;
    await LeadTransfer.updateOne({ _id: transfer.id }, { expiresAt: new Date(Date.now() - 1000) });
    const res = await sana.api.post(`/transfers/${transfer.id}/accept`);
    assert.equal(res.body.code, 'TRANSFER_NOT_PENDING');
    assert.equal((await LeadTransfer.findById(transfer.id)).status, 'expired');
    assert.ok(await Notification.exists({ user: ravi.user._id, type: 'transfer_expired' }));
  });

  it('is cancelled when a manager reassigns the lead, or it is closed', async () => {
    const reassigned = await leadOwnedBy(ravi);
    const t1 = (await ravi.api.post(`/leads/${reassigned}/transfers`, { toUserId: String(sana.user._id) }))
      .body.data.transfer;
    await admin.api.post('/leads/assign', { leadIds: [reassigned], assigneeId: String(tara.user._id) });
    assert.equal((await LeadTransfer.findById(t1.id)).cancelReason, 'reassigned');

    const closed = await leadOwnedBy(ravi);
    const t2 = (await ravi.api.post(`/leads/${closed}/transfers`, { toUserId: String(sana.user._id) })).body
      .data.transfer;
    await ravi.api.post(`/leads/${closed}/status`, {
      note: 'Spoke to them',
      status: 'sale',
      sale: { items: [{ name: 'Test mattress', unitPrice: 20000 }] },
    });
    assert.equal((await LeadTransfer.findById(t2.id)).cancelReason, 'closed');
  });

  it("can't be accepted if the lead moved in the meantime", async () => {
    const leadId = await leadOwnedBy(ravi);
    const transfer = (await ravi.api.post(`/leads/${leadId}/transfers`, { toUserId: String(sana.user._id) }))
      .body.data.transfer;
    // Moved behind the transfer's back (e.g. a direct database fix).
    await Lead.updateOne({ _id: leadId }, { assignedTo: tara.user._id });
    const res = await sana.api.post(`/transfers/${transfer.id}/accept`);
    assert.equal(res.body.code, 'TRANSFER_LEAD_CHANGED');
    assert.equal(String((await Lead.findById(leadId).lean()).assignedTo), String(tara.user._id));
  });

  it("shows the pending request in the lead's details", async () => {
    const leadId = await leadOwnedBy(ravi);
    await ravi.api.post(`/leads/${leadId}/transfers`, { toUserId: String(tara.user._id) });
    const lead = (await ravi.api.get(`/leads/${leadId}`)).body.data.lead;
    assert.equal(lead.pendingTransfer.to.name, 'Tara');
  });
});

describe('Notifications inbox', () => {
  it('counts unread, marks read (own only) and marks all read', async () => {
    const mine = (await sana.api.get('/notifications?unread=true')).body.data;
    assert.ok(mine.unreadCount > 0);
    const first = mine.notifications[0];

    assert.equal(
      (await ravi.api.post(`/notifications/${first.id}/read`)).status,
      404,
      "can't touch someone else's",
    );
    const read = await sana.api.post(`/notifications/${first.id}/read`);
    assert.equal(read.body.data.unreadCount, mine.unreadCount - 1);

    await sana.api.post('/notifications/read-all');
    assert.equal((await sana.api.get('/notifications/unread-count')).body.data.unreadCount, 0);
  });

  it('streams new notifications live', async () => {
    const http = server.app.listen(0);
    const { port } = http.address();
    const controller = new AbortController();
    try {
      const res = await fetch(`http://127.0.0.1:${port}${API}/notifications/stream`, {
        headers: { Authorization: `Bearer ${tara.accessToken}` },
        signal: controller.signal,
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /text\/event-stream/);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const readUntil = async (pattern) => {
        while (!pattern.test(text)) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
      };
      await readUntil(/"type":"ready"/);

      // Something happens: Ravi asks Tara to take a lead.
      const leadId = await leadOwnedBy(ravi);
      await ravi.api.post(`/leads/${leadId}/transfers`, { toUserId: String(tara.user._id) });
      await readUntil(/transfer_requested/);
      assert.match(text, /"type":"notification"/);
      assert.match(text, /"unreadCount":\d+/);
    } finally {
      controller.abort();
      http.close();
    }
  });
});

describe('Person profile', () => {
  it('shows today, the pipeline and the period numbers for one person', async () => {
    const leadId = await leadOwnedBy(tara);
    await leadOwnedBy(tara);
    assert.equal(
      (await tara.api.post(`/leads/${leadId}/calls`, { outcome: 'busy', note: 'Busy, call later' })).status,
      200,
    );
    await tara.api.post(`/leads/${leadId}/status`, {
      status: 'sale',
      note: 'Bought a mattress',
      sale: { items: [{ name: 'Test mattress', unitPrice: 20000 }] },
    });

    const res = await tara.api.get(`/leads/people/${tara.user._id}/profile?period=month`);
    assert.equal(res.status, 200);
    const profile = res.body.data;
    assert.equal(profile.person.name, 'Tara');
    assert.equal(profile.person.isMe, true);
    assert.equal(profile.person.avatarUrl, null);
    assert.equal(profile.today.handled, 1);
    assert.equal(profile.today.calls, 1);
    assert.equal(profile.today.sales, 1);
    assert.ok(profile.today.received >= 2);
    assert.ok(profile.pipeline.open >= 1, JSON.stringify(profile.pipeline));
    assert.equal(profile.period.series.length, 30);
    assert.equal(profile.period.totals.sales, 1);
    assert.equal(profile.period.totals.conversion, 100);
    assert.equal(profile.lists.handledToday[0].id, leadId);
    assert.ok(profile.activity.some((entry) => entry.kind === 'call'));

    const year = (await tara.api.get(`/leads/people/${tara.user._id}/profile?period=year`)).body.data;
    assert.equal(year.period.series.length, 12);
    assert.equal(year.period.unit, 'month');
  });

  it('managers see their people; others only themselves', async () => {
    assert.equal((await admin.api.get(`/leads/people/${tara.user._id}/profile`)).status, 200);
    assert.equal((await ravi.api.get(`/leads/people/${tara.user._id}/profile`)).status, 404);
    assert.equal((await outsider.api.get(`/leads/people/${tara.user._id}/profile`)).status, 404);
    assert.equal((await tara.api.get(`/leads/people/${tara.user._id}/profile?period=decade`)).status, 400);
  });
});

describe('Assigning to sales people only', () => {
  it('lists sales people from every team with their team, and never admins or people without a team', async () => {
    const serta = await server.models.Team.create({
      name: 'Serta Sales Test',
      brand: 'serta',
      autoAssign: false,
    });
    await server.signedIn({ role: 'sales-exec', team: serta, name: 'Seema Serta' });
    const res = await admin.api.get('/leads/assignees');
    assert.equal(res.status, 200);
    const names = res.body.data.users.map((person) => person.name);
    assert.ok(names.includes('Ravi') && names.includes('Seema Serta'));
    assert.ok(!names.includes('Asha Admin'), 'admin is not a sales person');
    assert.ok(!names.includes('Olu Outside'), 'people without a team are not listed');
    const seema = res.body.data.users.find((person) => person.name === 'Seema Serta');
    assert.equal(seema.team.name, 'Serta Sales Test');
    assert.equal(seema.team.brand, 'serta');
  });

  it('refuses to give leads to someone outside a sales team', async () => {
    const leadId = await leadOwnedBy(ravi);
    for (const person of [admin, outsider]) {
      const res = await admin.api.post('/leads/assign', { leadIds: [leadId], assigneeId: person.user._id });
      assert.equal(res.status, 400);
      assert.equal(res.body.code, 'INVALID_ASSIGNEE');
    }
  });

  it('splits leads equally between people from different teams', async () => {
    const durfi = await server.models.Team.create({
      name: 'Durfi Sales Test',
      brand: 'durfi',
      autoAssign: false,
    });
    const dev = await server.signedIn({ role: 'sales-exec', team: durfi, name: 'Dev Durfi' });
    const leadIds = [];
    for (let i = 0; i < 7; i += 1) leadIds.push(await leadOwnedBy(tara));
    const people = [ravi, sana, dev];
    const res = await admin.api.post('/leads/assign', {
      leadIds,
      distributeTo: people.map((p) => p.user._id),
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.assigned, 7);
    const counts = await Promise.all(
      people.map((p) => Lead.countDocuments({ _id: { $in: leadIds }, assignedTo: p.user._id })),
    );
    assert.deepEqual([...counts].sort(), [2, 2, 3]);
    // Each lead moves to its new owner's team.
    assert.equal(
      await Lead.countDocuments({ _id: { $in: leadIds }, assignedTo: dev.user._id, team: durfi._id }),
      counts[2],
    );
  });
});

describe('Lead counts for one team or person', () => {
  it('counts only the picked team / person when asked', async () => {
    const all = (await admin.api.get('/leads/summary')).body.data.views.all.count;
    const teamOnly = (await admin.api.get(`/leads/summary?teamId=${team._id}`)).body.data.views.all.count;
    const raviOnly = (await admin.api.get(`/leads/summary?ownerId=${ravi.user._id}`)).body.data.views.all
      .count;
    assert.ok(teamOnly <= all && raviOnly <= teamOnly);
    assert.equal(
      teamOnly,
      await Lead.countDocuments({ team: team._id, isHistory: { $ne: true }, source: { $ne: 'ivr' } }),
    );
    assert.equal(
      raviOnly,
      await Lead.countDocuments({
        assignedTo: ravi.user._id,
        isHistory: { $ne: true },
        source: { $ne: 'ivr' },
      }),
    );
    assert.equal((await admin.api.get('/leads/summary?teamId=nope')).status, 400);
  });
});
