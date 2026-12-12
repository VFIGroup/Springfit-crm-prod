import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let runSystemChecks;
let SystemAlert;
let canReceiveEmail;
let superAdmin;

before(async () => {
  server = await startTestServer();
  ({ runSystemChecks } = await import('#modules/system/system-monitor.js'));
  ({ SystemAlert } = await import('#modules/system/system-alert.model.js'));
  ({ canReceiveEmail } = await import('#services/email/email.service.js'));
  superAdmin = await server.createUser({ role: 'super-admin', name: 'Root' });
  await server.createUser({ role: 'sales-exec' }); // not told about system problems
});

after(async () => {
  await server?.stop();
});

const HOUR = 60 * 60 * 1000;
const alertsTo = (email) => server.outbox.filter((mail) => mail.type === 'notice' && mail.to === email);
const problem = {
  key: 'meta-page:1',
  title: 'Facebook page "Serta" needs to be reconnected',
  detail: 'Sign in again.',
};

describe('System alerts', () => {
  it('emails Super Admins once, reminds after 6 hours, and says when it is fixed', async () => {
    const start = new Date('2026-12-14T06:00:00Z');
    const first = await runSystemChecks(start, { problems: [problem] });
    assert.equal(first.emailed, 1);
    const mails = alertsTo(superAdmin.email);
    assert.equal(mails.length, 1);
    assert.match(mails[0].heading, /needs to be reconnected/);
    assert.equal(
      server.outbox.filter((mail) => mail.type === 'notice' && /CRM alert/.test(mail.heading)).length,
      1,
    );

    // Still broken 1 hour later: no new email.
    await runSystemChecks(new Date(start.getTime() + HOUR), { problems: [problem] });
    assert.equal(alertsTo(superAdmin.email).length, 1);

    // Still broken after 6 hours: a reminder.
    await runSystemChecks(new Date(start.getTime() + 6 * HOUR), { problems: [problem] });
    assert.equal(alertsTo(superAdmin.email).length, 2);

    // Fixed.
    const fixed = await runSystemChecks(new Date(start.getTime() + 7 * HOUR), { problems: [] });
    assert.equal(fixed.fixed, 1);
    const last = alertsTo(superAdmin.email).at(-1);
    assert.match(last.heading, /^Fixed:/);
    assert.equal((await SystemAlert.findOne({ key: problem.key })).open, false);
  });

  it('several new problems go in one email', async () => {
    const before = alertsTo(superAdmin.email).length;
    await runSystemChecks(new Date('2026-12-15T06:00:00Z'), {
      problems: [
        { key: 'inbound-failed', title: '2 leads from Meta or Google couldn’t be saved', detail: '' },
        { key: 'ivr-quiet', title: 'No IVR calls for 3 hours', detail: '' },
      ],
    });
    const added = alertsTo(superAdmin.email).slice(before);
    assert.equal(added.length, 1);
    assert.match(added[0].heading, /2 things need attention/);
    assert.equal(added[0].items.length, 2);
  });

  it('never emails placeholder addresses', () => {
    assert.equal(canReceiveEmail('superadmin@vfi.local'), false);
    assert.equal(canReceiveEmail('someone@company.in'), true);
    assert.equal(canReceiveEmail(''), false);
  });
});
