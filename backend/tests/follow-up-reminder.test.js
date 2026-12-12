import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Lead;
let ingestLead;
let sendFollowUpReminders;
let isReminderTime;
let buildReminder;
let team;

let phoneCounter = 0;
const nextPhone = () => `+91 97${String(++phoneCounter).padStart(8, '0')}`;

// 9:05 am IST on 14 Dec 2026.
const NOW = new Date('2026-12-14T03:35:00Z');
const at = (iso) => new Date(iso);

/** A lead held by `user`, with a callback at `followUpAt`. */
async function dueLead(user, followUpAt, { name = 'Due Lead', status = 'follow_up', isOpen = true } = {}) {
  const { lead } = await ingestLead(
    { name, phone: nextPhone(), brand: 'serta', source: 'meta' },
    { placement: { assignedTo: user._id, team: user.team, region: null } },
  );
  await Lead.updateOne(
    { _id: lead._id },
    { $set: { nextFollowUpAt: followUpAt, status, isOpen, callAttempts: 2 } },
  );
  return lead;
}

const remindersTo = (email) =>
  server.outbox.filter((mail) => mail.type === 'follow-ups' && mail.to === email);

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ sendFollowUpReminders, isReminderTime, buildReminder } =
    await import('#modules/lead/follow-up-reminder.js'));
  team = await server.models.Team.create({ name: 'Serta Sales', brand: 'serta' });
});

after(async () => {
  await server?.stop();
});

describe('Morning follow-up reminder', () => {
  it('goes out between 9 am and noon IST', () => {
    assert.equal(isReminderTime(at('2026-12-14T03:29:00Z')), false); // 8:59 am
    assert.equal(isReminderTime(at('2026-12-14T03:30:00Z')), true); // 9:00 am
    assert.equal(isReminderTime(at('2026-12-14T06:29:00Z')), true); // 11:59 am
    assert.equal(isReminderTime(at('2026-12-14T06:30:00Z')), false); // noon
  });

  it('emails each person their callbacks due today and overdue, once a day', async () => {
    const asha = await server.createUser({ role: 'sales-exec', team, name: 'Asha' });
    const bilal = await server.createUser({ role: 'sales-exec', team, name: 'Bilal' });
    const nobody = await server.createUser({ role: 'sales-exec', team, name: 'Free Today' });
    const gone = await server.createUser({ role: 'sales-exec', team, name: 'Gone', isActive: false });

    await dueLead(asha, at('2026-12-14T08:30:00Z'), { name: 'Afternoon Call' }); // 2:00 pm today
    await dueLead(asha, at('2026-12-14T05:00:00Z'), { name: 'Morning Call', status: 'future' }); // 10:30 am
    await dueLead(asha, at('2026-12-12T06:00:00Z'), { name: 'Missed Call' }); // 2 days ago
    await dueLead(asha, at('2026-12-15T05:00:00Z'), { name: 'Tomorrow Call' }); // not yet
    await dueLead(asha, at('2026-12-14T05:00:00Z'), { name: 'Closed Call', status: 'sale', isOpen: false });
    await dueLead(bilal, at('2026-12-10T06:00:00Z'), { name: 'Old Call' }); // only overdue
    await dueLead(nobody, at('2026-12-16T06:00:00Z'), { name: 'Later Call' });
    await dueLead(gone, at('2026-12-14T05:00:00Z'), { name: 'Orphan Call' });

    const result = await sendFollowUpReminders(NOW);
    assert.equal(result.skipped, false);
    assert.equal(result.sent, 2);

    const [toAsha] = remindersTo(asha.email);
    assert.equal(toAsha.heading, 'You have 2 follow-ups today (+1 overdue)');
    assert.deepEqual(
      toAsha.today.map((row) => [row.when, row.name, row.status, row.brand]),
      [
        ['10:30 am', 'Morning Call', 'Future', 'Serta'],
        ['2:00 pm', 'Afternoon Call', 'Follow up', 'Serta'],
      ],
    );
    assert.deepEqual(
      toAsha.overdue.map((row) => [row.when, row.name, row.overdue]),
      [['12 Dec', 'Missed Call', true]],
    );
    assert.match(toAsha.today[0].link, /\/leads\?lead=[a-f0-9]{24}$/);
    assert.match(toAsha.link, /\/leads\?view=followups$/);
    // Names only: no phone numbers in the email.
    assert.doesNotMatch(
      JSON.stringify([toAsha.heading, toAsha.today, toAsha.overdue]),
      /\+?91\s?97\d{8}|97\d{8}/,
    );

    const [toBilal] = remindersTo(bilal.email);
    assert.equal(toBilal.heading, 'You have 1 overdue follow-up');
    assert.equal(toBilal.today.length, 0);

    assert.equal(remindersTo(nobody.email).length, 0);
    assert.equal(remindersTo(gone.email).length, 0);

    // A restart later the same morning doesn't send it again.
    const again = await sendFollowUpReminders(at('2026-12-14T04:30:00Z'));
    assert.equal(again.skipped, true);
    assert.equal(remindersTo(asha.email).length, 1);

    // The next morning it goes out again.
    const nextDay = await sendFollowUpReminders(at('2026-12-15T03:35:00Z'));
    assert.equal(nextDay.skipped, false);
    assert.equal(remindersTo(asha.email).length, 2);
    assert.equal(remindersTo(asha.email)[1].heading, 'You have 1 follow-up today (+3 overdue)');
  });

  it('keeps long lists short', () => {
    const lead = (i, iso) => ({
      _id: `${'a'.repeat(22)}${String(i).padStart(2, '0')}`,
      name: `Lead ${i}`,
      brand: 'serta',
      status: 'follow_up',
      nextFollowUpAt: at(iso),
    });
    const leads = [
      ...Array.from({ length: 20 }, (_, i) => lead(i, '2026-12-01T06:00:00Z')),
      ...Array.from({ length: 45 }, (_, i) => lead(20 + i, '2026-12-14T06:00:00Z')),
    ];
    const reminder = buildReminder(leads, NOW);
    assert.equal(reminder.heading, 'You have 45 follow-ups today (+20 overdue)');
    assert.equal(reminder.today.length, 40);
    assert.equal(reminder.overdue.length, 15);
    assert.equal(reminder.more, 10);
  });
});
