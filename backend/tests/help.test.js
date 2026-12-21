/**
 * The Help page (FAQs, help contact, feedback to the Developer) and the welcome guide email.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Feedback;
let Notification;
let User;
let welcome;
let developer;
let admin;
let exec;
let fieldExec;

// The smallest valid PNG header plus padding (the server only checks the type and size).
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200)]);

const waitFor = async (check) => {
  for (let tries = 0; tries < 100; tries += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('timed out');
};

before(async () => {
  server = await startTestServer();
  ({ Feedback } = await import('#modules/help/help.model.js'));
  ({ Notification } = await import('#modules/notification/notification.model.js'));
  ({ User } = server.models);
  welcome = await import('#modules/help/welcome.service.js');
  welcome.welcomeTiming.gapMs = 0;
  developer = await server.signedIn({ role: 'developer', name: 'Dev Demo' });
  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  exec = await server.signedIn({ role: 'sales-exec', name: 'Ravi Help' });
  fieldExec = await server.signedIn({ role: 'field-exec', name: 'Farhan Help' });
});
after(() => server.stop());
beforeEach(() => {
  server.outbox.length = 0;
});

describe('Help page', () => {
  it('shows each person only the FAQs for what they can use', async () => {
    const forExec = (await exec.api.get('/help/faq').expect(200)).body.data.groups;
    const forField = (await fieldExec.api.get('/help/faq').expect(200)).body.data.groups;
    const questions = (groups) => groups.flatMap((group) => group.questions.map((entry) => entry.question));
    assert.ok(questions(forExec).some((q) => /log a call/i.test(q)));
    assert.ok(!questions(forField).some((q) => /log a call/i.test(q)));
    assert.ok(questions(forField).some((q) => /check in/i.test(q)));
    assert.ok(
      questions(forField).some((q) => /suggestion/i.test(q)),
      'getting help is for everyone',
    );
  });

  it('points "Message the developer" at the Developer, or the person chosen', async () => {
    let contact = (await exec.api.get('/help/contact').expect(200)).body.data.contact;
    assert.equal(contact.name, 'Dev Demo');
    await exec.api.patch('/help/contact', { userId: String(admin.user._id) }).expect(403);
    await developer.api.patch('/help/contact', { userId: String(admin.user._id) }).expect(200);
    contact = (await exec.api.get('/help/contact').expect(200)).body.data.contact;
    assert.equal(contact.name, 'Asha Admin');
    await developer.api.patch('/help/contact', { userId: String(developer.user._id) }).expect(200);
  });

  it('sends feedback to the Developer by email, with a screenshot, and tells the sender the answer', async () => {
    const res = await exec.api
      .post('/help/feedback', {
        type: 'suggestion',
        title: 'Bulk WhatsApp',
        details: 'Send offers to many leads',
        page: '/leads',
      })
      .expect(201);
    const id = res.body.data.feedback.id;

    // The Developer gets a notification and an email; Admin doesn't.
    const email = await waitFor(() =>
      server.outbox.find((item) => item.type === 'notice' && /Bulk WhatsApp/.test(item.heading)),
    );
    assert.equal(email.to, developer.user.email);
    assert.equal(email.heading, 'Suggestion: Bulk WhatsApp');
    assert.ok(email.lines.some((line) => /Ravi Help/.test(line)));
    assert.ok(email.lines.includes('Send offers to many leads'));
    assert.ok(!server.outbox.some((item) => item.to === admin.user.email));

    // The screenshot: the sender only, once.
    await developer.api
      .post(`/help/feedback/${id}/screenshot`)
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(404);
    await exec.api
      .post(`/help/feedback/${id}/screenshot`)
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(201);
    await exec.api
      .post(`/help/feedback/${id}/screenshot`)
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(409);
    await exec.api
      .post(`/help/feedback/${id}/screenshot`)
      .set('Content-Type', 'image/png')
      .send(Buffer.alloc(300, 1))
      .expect(400);
    await admin.api.get(`/help/feedback/${id}/screenshot`).expect(404);
    await developer.api.get(`/help/feedback/${id}/screenshot`).expect(200);

    // The inbox is the Developer's.
    await admin.api.get('/help/feedback').expect(403);
    const inbox = (await developer.api.get('/help/feedback').expect(200)).body.data;
    assert.equal(inbox.counts.new, 1);
    assert.equal(inbox.items[0].from.name, 'Ravi Help');
    assert.equal(inbox.items[0].hasScreenshot, true);
    assert.equal((await developer.api.get('/help/feedback/count').expect(200)).body.data.new, 1);

    // "Seen" isn't news; a reply is.
    await developer.api.patch(`/help/feedback/${id}`, { status: 'seen' }).expect(200);
    assert.equal(await Notification.countDocuments({ user: exec.user._id, type: 'feedback_updated' }), 0);
    await developer.api
      .patch(`/help/feedback/${id}`, { status: 'planned', reply: 'Coming next week' })
      .expect(200);
    const told = await waitFor(() =>
      Notification.findOne({ user: exec.user._id, type: 'feedback_updated' }).lean(),
    );
    assert.match(told.title, /Planned/);
    assert.match(told.body, /Coming next week/);

    const mine = (await exec.api.get('/help/feedback/mine').expect(200)).body.data.items;
    assert.equal(mine[0].status, 'planned');
    assert.equal(mine[0].reply, 'Coming next week');
    assert.equal(mine[0].from, undefined, 'no sender block on your own list');
    await Feedback.deleteMany({});
  });

  it('checks feedback input', async () => {
    await exec.api.post('/help/feedback', { type: 'rant', title: 'x' }).expect(400);
    await exec.api.post('/help/feedback', { type: 'problem', title: 'ok' }).expect(400);
  });
});

describe('Welcome email', () => {
  it('is made for each role, and the preview and test are for Developers', async () => {
    await admin.api.get('/help/welcome').expect(403);
    const roles = (await developer.api.get('/help/welcome').expect(200)).body.data.roles;
    const execRole = roles.find((role) => role.id === String(exec.user.role));
    const preview = (await developer.api.get(`/help/welcome/preview?roleId=${execRole.id}`).expect(200)).body
      .data;
    assert.ok(preview.sections.includes('Your leads'));
    assert.ok(preview.sections.includes('Orbi, your helper'));
    assert.ok(!preview.sections.includes('Users and roles'));
    assert.match(preview.html, /Message the developer/);

    await developer.api.post('/help/welcome/test').expect(200);
    const test = server.outbox.find((item) => item.type === 'welcome-guide');
    assert.equal(test.to, developer.user.email);
  });

  it('goes to everyone once, from Fresh start, with only their own sections', async () => {
    await User.updateMany({}, { $set: { welcomeGuideSentAt: null } });
    await User.updateOne({ _id: fieldExec.user._id }, { $set: { email: 'farhan@crm.test' } });
    const res = await developer.api.post('/leads/fresh-start', { sendWelcome: true }).expect(200);
    assert.ok(res.body.data.welcome.total >= 3);
    await welcome.welcomeSendFinished();

    const guides = server.outbox.filter((item) => item.type === 'welcome-guide');
    const forExec = guides.find((item) => item.to === exec.user.email);
    const forAdmin = guides.find((item) => item.to === admin.user.email);
    const titles = (guide) => guide.sections.map((section) => section.title);
    assert.ok(titles(forExec).includes('Your leads'));
    assert.ok(!titles(forExec).includes('Users and roles'));
    assert.ok(titles(forAdmin).includes('Users and roles'));
    assert.equal(forExec.contactName, 'Dev Demo');
    assert.ok(!guides.some((item) => item.to === 'farhan@crm.test'), 'test addresses are skipped');

    // Pressing again only sends to people who haven't had it.
    server.outbox.length = 0;
    const again = await developer.api.post('/help/welcome/send', {}).expect(200);
    assert.equal(again.body.data.total, 0);
    await welcome.welcomeSendFinished();
    const status = (await developer.api.get('/help/welcome').expect(200)).body.data;
    assert.ok(status.sent >= 3);
    assert.equal(status.waiting, 0);
    assert.equal(status.noEmail, 1);
    await developer.api.delete('/leads/fresh-start').expect(200);
  });
});
