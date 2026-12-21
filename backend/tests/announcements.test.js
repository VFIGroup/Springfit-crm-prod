/**
 * Developer → Emails → Announcements: an email about an update or a rollout to everyone or chosen
 * roles, with a preview, a test to yourself and a history.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let announcements;
let developer;
let admin;
let exec;
let fieldExec;

const draft = (overrides = {}) => ({
  subject: 'New: record what was sold',
  body: 'Marking a lead **Sale** now asks for the product and price.\n\n- See your sales in My customers\n- Managers see their team',
  buttonLabel: 'Open My customers',
  buttonUrl: '/my-customers',
  ...overrides,
});

before(async () => {
  server = await startTestServer();
  announcements = await import('#modules/help/announcement.service.js');
  announcements.announcementTiming.gapMs = 0;
  developer = await server.signedIn({ role: 'developer', name: 'Dev Demo' });
  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  exec = await server.signedIn({ role: 'sales-exec', name: 'Ravi Seller' });
  fieldExec = await server.signedIn({ role: 'field-exec', name: 'Farhan Field' });
  await server.createUser({ role: 'sales-exec', name: 'No Mail', email: 'nomail@example.invalid' });
});
after(() => server.stop());
beforeEach(() => {
  server.outbox.length = 0;
});

describe('Announcement emails', () => {
  it('only the Developer can write them', async () => {
    await admin.api.get('/help/announcements').expect(403);
    await exec.api.post('/help/announcements', draft()).expect(403);
  });

  it('previews the email with bold, bullets and the button, and counts who gets it', async () => {
    const res = await developer.api.post('/help/announcements/preview', draft()).expect(200);
    const { html, subject, recipients } = res.body.data;
    assert.equal(subject, 'New: record what was sold');
    assert.match(html, /<strong[^>]*>Sale<\/strong>/);
    assert.match(html, /<li[^>]*>See your sales in My customers<\/li>/);
    assert.match(html, /\/my-customers/);
    assert.ok(recipients >= 4);

    const escaped = await developer.api
      .post('/help/announcements/preview', draft({ body: '<script>alert(1)</script> hello' }))
      .expect(200);
    assert.ok(!escaped.body.data.html.includes('<script>'));
  });

  it('checks the button link', async () => {
    const bad = await developer.api.post(
      '/help/announcements/preview',
      draft({ buttonUrl: 'javascript:alert(1)' }),
    );
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'BAD_LINK');
    await developer.api
      .post('/help/announcements/preview', draft({ buttonUrl: 'https://example.com/guide' }))
      .expect(200);
  });

  it('sends a test to yourself only', async () => {
    await developer.api.post('/help/announcements/test', draft()).expect(200);
    assert.deepEqual(
      server.outbox.map((item) => item.to),
      [developer.user.email],
    );
    assert.equal(server.outbox[0].type, 'announcement');
    assert.match(server.outbox[0].html, /Hi Dev Demo/);
  });

  it('sends to everyone with a real address, in the background, and keeps a history', async () => {
    const res = await developer.api.post('/help/announcements', draft()).expect(201);
    const { announcement } = res.body.data;
    assert.equal(announcement.status, 'sending');
    await announcements.announcementFinished();

    const sentTo = server.outbox.filter((item) => item.type === 'announcement').map((item) => item.to);
    assert.ok(sentTo.includes(exec.user.email) && sentTo.includes(fieldExec.user.email));
    assert.ok(!sentTo.includes('nomail@example.invalid'));
    assert.equal(new Set(sentTo).size, sentTo.length, 'one email each');
    const mine = server.outbox.find((item) => item.to === exec.user.email);
    assert.match(mine.html, /Hi Ravi Seller/);

    const history = (await developer.api.get('/help/announcements').expect(200)).body.data;
    const item = history.items.find((entry) => entry.id === announcement.id);
    assert.equal(item.status, 'sent');
    assert.equal(item.sent, sentTo.length);
    assert.equal(item.sentBy, 'Dev Demo');
    assert.ok(history.roles.length > 0);
  });

  it('can go to chosen roles only', async () => {
    const roles = (await developer.api.get('/help/announcements').expect(200)).body.data.roles;
    const fieldRole = roles.find((role) => role.name === 'Field Sales Exec' || /field/i.test(role.name));
    await developer.api
      .post('/help/announcements', draft({ roleIds: [fieldRole.id], subject: 'Beat plans this week' }))
      .expect(201);
    await announcements.announcementFinished();
    const sentTo = server.outbox.map((item) => item.to);
    assert.ok(sentTo.includes(fieldExec.user.email));
    assert.ok(!sentTo.includes(exec.user.email));

    // What's new is for everyone, so it can't be added to a roles-only email.
    const refused = await developer.api.post(
      '/help/announcements',
      draft({ roleIds: [fieldRole.id], whatsNew: true }),
    );
    assert.equal(refused.body.code, 'WHATS_NEW_EVERYONE');
  });

  it('can also add it to What’s new on the Help page', async () => {
    await developer.api
      .post('/help/announcements', draft({ subject: 'Sales tracking is live', whatsNew: true }))
      .expect(201);
    await announcements.announcementFinished();
    const notes = (await exec.api.get('/help/whats-new').expect(200)).body.data;
    const titles = (notes.items ?? notes.notes ?? []).map((note) => note.title);
    assert.ok(titles.includes('Sales tracking is live'), JSON.stringify(notes).slice(0, 300));
  });
});
