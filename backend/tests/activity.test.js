import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import mongoose from 'mongoose';
import request from 'supertest';
import { API, PASSWORD, getRefreshCookie, startTestServer, waitFor } from './helpers.js';

let server;
let app;
let models;

before(async () => {
  server = await startTestServer();
  app = server.app;
  const { LeadActivity } = await import('#modules/lead/lead-activity.model.js');
  const { ServiceEvent } = await import('#modules/service/service-event.model.js');
  const { Visit } = await import('#modules/visit/visit.model.js');
  models = { ...server.models, LeadActivity, ServiceEvent, Visit };
});

after(async () => {
  await server?.stop();
});

const askForCode = (email) => request(app).post(`${API}/auth/login/code`).send({ email });
const signInWithCode = (email, code, remember = false) =>
  request(app).post(`${API}/auth/login/code/verify`).send({ email, code, remember });

/** The newest sign-in code emailed to this address (waits for the background send). */
async function latestCode(email, since = 0) {
  const mail = await waitFor(() =>
    server.outbox.slice(since).findLast((item) => item.type === 'login-code' && item.to === email),
  );
  return mail.code;
}

const otherCode = (code) => (code === '000000' ? '111111' : '000000');

describe('Sign in with an email code', () => {
  it('is offered on the login screen and signs in with the emailed code, once', async () => {
    const options = await request(app).get(`${API}/auth/options`);
    assert.equal(options.body.data.emailSignIn, true);

    const user = await server.createUser();
    const sent = await askForCode(user.email);
    assert.equal(sent.status, 200);
    assert.equal(sent.body.data.expiresInMinutes, 10);
    const code = await latestCode(user.email);
    assert.match(code, /^\d{6}$/);

    const wrong = await signInWithCode(user.email, otherCode(code));
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.code, 'INVALID_LOGIN_CODE');

    const ok = await signInWithCode(user.email, code, true);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.user.email, user.email);
    assert.equal(ok.body.data.signedInWith, 'email_code');
    assert.ok(ok.body.data.accessToken);
    assert.ok(getRefreshCookie(ok));

    // Used up.
    assert.equal((await signInWithCode(user.email, code)).body.code, 'INVALID_LOGIN_CODE');

    // The refreshed session still knows how it signed in.
    const refreshed = await request(app).post(`${API}/auth/refresh`).set('Cookie', getRefreshCookie(ok));
    assert.equal(refreshed.body.data.signedInWith, 'email_code');

    const session = await models.Session.findOne({ user: user._id }).lean();
    assert.equal(session.method, 'email_code');
    assert.equal(session.persistent, true);
  });

  it('answers the same for unknown and deactivated emails, and sends them nothing', async () => {
    const before = server.outbox.length;
    const off = await server.createUser({ isActive: false });
    const unknown = await askForCode('nobody-here@example.com');
    const inactive = await askForCode(off.email);
    assert.equal(unknown.status, 200);
    assert.equal(inactive.status, 200);
    assert.equal(unknown.body.message, inactive.body.message);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(server.outbox.slice(before).filter((item) => item.type === 'login-code').length, 0);

    const res = await signInWithCode('nobody-here@example.com', '123456');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'INVALID_LOGIN_CODE');
  });

  it('a code dies after five wrong tries', async () => {
    const user = await server.createUser();
    await askForCode(user.email);
    const code = await latestCode(user.email);
    for (let i = 0; i < 5; i += 1) await signInWithCode(user.email, otherCode(code));
    assert.equal((await signInWithCode(user.email, code)).body.code, 'INVALID_LOGIN_CODE');
  });

  it('lets someone on a temporary password set a new one without knowing it', async () => {
    const user = await server.createUser({ mustChangePassword: true });
    await askForCode(user.email);
    const ok = await signInWithCode(user.email, await latestCode(user.email));
    const api = server.authedApi(ok.body.data.accessToken, getRefreshCookie(ok));

    const changed = await api.patch('/auth/change-password', { newPassword: 'MyOwnPass123' });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.data.user.mustChangePassword, false);
    assert.equal(changed.body.data.signedInWith, 'email_code');
    assert.equal((await server.login(user.email, 'MyOwnPass123')).res.status, 200);

    // With their own password set, the current one is needed again.
    const next = await server.signedIn();
    const res = await next.api.patch('/auth/change-password', { newPassword: 'AnotherPass123' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_CURRENT_PASSWORD');
  });

  it('can be switched off by a Super Admin', async (t) => {
    const { emailService } = await import('#services/email/email.service.js');
    const status = mock.method(emailService, 'status', () => ({
      enabled: true,
      provider: 'AWS SES',
      from: 'x',
    }));
    t.after(() => status.mock.restore());
    t.after(() => models.AuditLog.db.collection('securitysettings').deleteMany({}));

    const superAdmin = await server.signedIn({ role: 'super-admin' });
    const toggle = await superAdmin.api.patch('/integrations/email/security', { emailSignIn: false });
    assert.equal(toggle.status, 200);
    assert.equal(toggle.body.data.security.emailSignIn, false);
    assert.equal((await request(app).get(`${API}/auth/options`)).body.data.emailSignIn, false);
    assert.equal((await askForCode('someone@example.com')).body.code, 'EMAIL_SIGN_IN_OFF');

    const logged = await models.AuditLog.findOne({ action: 'security.settings_update' }).sort({
      createdAt: -1,
    });
    assert.deepEqual(logged.changes, { emailSignIn: { from: true, to: false } });
    await superAdmin.api.patch('/integrations/email/security', { emailSignIn: true });
  });

  it('records sign-ins, failed tries and sign-outs in the audit log', async () => {
    const user = await server.createUser();
    await server.login(user.email, 'WrongPassword1');
    const { refreshCookie } = await server.login(user.email);
    await server.login('ghost-user@example.com', 'WrongPassword1');
    await request(app).post(`${API}/auth/logout`).set('Cookie', refreshCookie);

    const logs = await models.AuditLog.find({ $or: [{ targetId: user._id }, { 'changes.email': /^g/ }] })
      .sort({ createdAt: 1 })
      .lean();
    const failed = logs.find(
      (log) => log.action === 'auth.login_failed' && String(log.targetId) === String(user._id),
    );
    assert.equal(failed.changes.reason, 'wrong_password');
    assert.equal(failed.actor, null);
    const login = logs.find((log) => log.action === 'auth.login');
    assert.equal(String(login.actor), String(user._id));
    assert.equal(login.changes.method, 'password');
    assert.ok(logs.some((log) => log.action === 'auth.logout'));
    const ghost = logs.find((log) => log.changes?.reason === 'unknown_email');
    assert.ok(ghost, 'unknown email recorded');
    assert.doesNotMatch(ghost.changes.email, /ghost-user@/); // masked
    assert.ok(logs.every((log) => !JSON.stringify(log.changes ?? {}).includes('WrongPassword1')));
  });
});

describe('Activity logs', () => {
  it('names devices from their user-agent', async () => {
    const { describeDevice } = await import('#utils/user-agent.js');
    const chromeWindows =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
    const safariIphone =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
    const edgeMac =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0';
    assert.equal(describeDevice(chromeWindows), 'Chrome on Windows');
    assert.equal(describeDevice(safariIphone), 'Safari on iPhone');
    assert.equal(describeDevice(edgeMac), 'Edge on Mac');
    assert.equal(describeDevice('curl/8.4.0'), 'curl');
    assert.equal(describeDevice(''), '');
  });

  it('needs audit.view', async () => {
    const exec = await server.signedIn({ role: 'sales-exec' });
    assert.equal((await exec.api.get('/activity')).status, 403);
    const admin = await server.signedIn({ role: 'admin' });
    const res = await admin.api.get('/activity/catalog');
    assert.equal(res.status, 200);
    const people = await admin.api.get('/activity/people');
    assert.ok(people.body.data.people.some((person) => person.id === String(admin.user._id)));
    const signIns = res.body.data.categories.find((category) => category.key === 'sign_in');
    assert.ok(signIns.actions.some((action) => action.key === 'auth.login_failed'));
  });

  it("shows one person's sign-ins, lead work, tickets and visits newest first, paged without gaps", async () => {
    const admin = await server.signedIn({ role: 'admin' });
    const person = await server.createUser({ name: 'Demo Caller' });
    await server.login(person.email); // auth.login
    const leadId = new mongoose.Types.ObjectId();
    const customerId = new mongoose.Types.ObjectId();
    const at = new Date(Date.now() - 60 * 1000);
    // Two records with the same time, to prove the cursor doesn't skip one.
    await models.LeadActivity.create([
      {
        lead: leadId,
        type: 'call_logged',
        actor: person._id,
        data: { attempt: 1, outcome: 'busy' },
        createdAt: at,
      },
      {
        lead: leadId,
        type: 'status_changed',
        actor: person._id,
        data: { from: 'new', to: 'interested' },
        createdAt: at,
      },
    ]);
    await models.ServiceEvent.create({
      customer: customerId,
      type: 'ticket_note',
      actor: person._id,
      note: 'Checked the base',
      at: new Date(Date.now() - 120 * 1000),
    });
    await models.Visit.collection.insertOne({
      assignedTo: person._id,
      kind: 'shop',
      store: { name: 'Demo Store' },
      status: 'completed',
      plannedDate: '2026-12-16',
      checkIn: { at: new Date(Date.now() - 180 * 1000), lat: 12.9, lng: 77.6 },
      checkOut: { at: new Date(Date.now() - 170 * 1000), auto: false },
    });
    // Someone else's work stays out of this person's log.
    await models.LeadActivity.create({
      lead: leadId,
      type: 'note',
      actor: admin.user._id,
      data: { text: 'Other' },
    });

    const all = await admin.api.get(`/activity?userId=${person._id}&limit=50`);
    assert.equal(all.status, 200);
    const actions = all.body.data.entries.map((entry) => entry.action);
    assert.deepEqual(actions.slice(0, 6), [
      'auth.login',
      'lead.status_changed',
      'lead.call_logged',
      'service.ticket_note',
      'visit.check_out',
      'visit.check_in',
    ]);
    assert.ok(actions.includes('user.create') === false);
    assert.equal(all.body.data.total, all.body.data.entries.length);
    const status = all.body.data.entries.find((entry) => entry.action === 'lead.status_changed');
    assert.equal(status.detail, 'Fresh → Interested');
    assert.equal(status.actor.name, 'Demo Caller');
    const login = all.body.data.entries[0];
    assert.equal(login.detail, 'With password');
    assert.equal(login.device, ''); // supertest sends no user-agent
    const checkIn = all.body.data.entries.find((entry) => entry.action === 'visit.check_in');
    assert.equal(checkIn.target.label, 'Demo Store');

    // Two at a time: same entries, same order, nothing twice.
    const seen = [];
    let cursor = '';
    do {
      const page = await admin.api.get(
        `/activity?userId=${person._id}&limit=2${cursor ? `&cursor=${cursor}` : ''}`,
      );
      assert.equal(page.status, 200);
      seen.push(...page.body.data.entries.map((entry) => entry.id));
      cursor = page.body.data.nextCursor;
    } while (cursor);
    assert.deepEqual(
      seen,
      all.body.data.entries.map((entry) => entry.id),
    );

    const leadsOnly = await admin.api.get(`/activity?userId=${person._id}&category=leads`);
    assert.deepEqual(
      leadsOnly.body.data.entries.map((entry) => entry.action),
      ['lead.status_changed', 'lead.call_logged'],
    );
    const callsOnly = await admin.api.get(`/activity?userId=${person._id}&action=lead.call_logged`);
    assert.equal(callsOnly.body.data.entries.length, 1);
    assert.equal(callsOnly.body.data.entries[0].detail, 'Call 1 · Busy');
  });

  it('counts sign-ins, failed tries and the busiest people', async () => {
    const admin = await server.signedIn({ role: 'admin' });
    const person = await server.createUser();
    await server.login(person.email, 'WrongPassword1');
    await server.login(person.email);
    const res = await admin.api.get(`/activity/summary?userId=${person._id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.totals.signIns, 1);
    assert.equal(res.body.data.totals.failedSignIns, 1);
    assert.equal(res.body.data.topPeople[0].id, String(person._id));
    assert.equal(res.body.data.failedSignInsByIp.length, 1);
    const failed = await admin.api.get(`/activity?action=auth.login_failed&userId=${person._id}`);
    assert.equal(failed.body.data.entries.length, 1);
    assert.equal(failed.body.data.entries[0].tone, 'rose');
  });

  it('lists devices and lets an admin sign one, or all, out', async () => {
    const admin = await server.signedIn({ role: 'admin' });
    const person = await server.createUser();
    const phone = await server.login(person.email);
    const laptop = await server.login(person.email, PASSWORD, { remember: true });

    const view = await admin.api.get(`/activity/people/${person._id}`);
    assert.equal(view.status, 200);
    assert.equal(view.body.data.sessions.length, 2);
    assert.equal(view.body.data.canManage, true);
    assert.ok(view.body.data.sessions.every((session) => session.online));
    assert.ok(view.body.data.lastSignIn);

    const live = await admin.api.get('/activity/sessions');
    assert.ok(live.body.data.sessions.some((session) => session.user.id === String(person._id)));
    assert.ok(live.body.data.onlineNow >= 1);

    // Sign the phone out: its refresh stops working, the laptop carries on after a refresh.
    const phoneSession = await models.Session.findOne({ user: person._id, persistent: false }).lean();
    const revoked = await admin.api.delete(`/activity/sessions/${phoneSession._id}`);
    assert.equal(revoked.status, 200);
    assert.equal(
      (await request(app).post(`${API}/auth/refresh`).set('Cookie', phone.refreshCookie)).status,
      401,
    );
    assert.equal(
      (await request(app).get(`${API}/users/me`).set('Authorization', `Bearer ${laptop.accessToken}`)).status,
      401,
    );
    const again = await request(app).post(`${API}/auth/refresh`).set('Cookie', laptop.refreshCookie);
    assert.equal(again.status, 200);

    const all = await admin.api.post(`/activity/people/${person._id}/sign-out`);
    assert.equal(all.status, 200);
    assert.equal(all.body.data.devices, 1);
    assert.equal(await models.Session.countDocuments({ user: person._id }), 0);

    const logs = await models.AuditLog.find({ action: 'auth.session_revoke', targetId: person._id }).lean();
    assert.equal(logs.length, 2);
    assert.equal(String(logs[0].actor), String(admin.user._id));
  });

  it("won't sign out yourself or someone with more access, and needs user.manage", async () => {
    const admin = await server.signedIn({ role: 'admin' });
    const boss = await server.createUser({ role: 'super-admin' });
    await server.login(boss.email);
    assert.equal(
      (await admin.api.post(`/activity/people/${boss._id}/sign-out`)).body.code,
      'USER_NOT_MANAGEABLE',
    );
    assert.equal(
      (await admin.api.post(`/activity/people/${admin.user._id}/sign-out`)).body.code,
      'CANNOT_MODIFY_SELF',
    );
    const bossView = await admin.api.get(`/activity/people/${boss._id}`);
    assert.equal(bossView.body.data.canManage, false);
  });

  it('downloads the filtered log as a spreadsheet, and logs the download', async () => {
    const admin = await server.signedIn({ role: 'admin' });
    const person = await server.createUser({ name: 'Export Person' });
    await server.login(person.email);
    const res = await admin.api.post('/activity/export', { userId: String(person._id), category: 'sign_in' });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/csv/);
    const lines = res.text.slice(1).trim().split('\r\n');
    assert.match(lines[0], /^"Time \(UTC\)","Person"/);
    assert.equal(lines.length, 2);
    assert.match(lines[1], /"Export Person"/);
    assert.match(lines[1], /"Signed in"/);
    assert.equal(res.headers['x-export-rows'], '1');

    const logged = await models.AuditLog.findOne({ action: 'audit.export', actor: admin.user._id }).lean();
    assert.equal(logged.changes.rowCount, 1);
    assert.equal(logged.changes.filters.category, 'sign_in');
  });
});
