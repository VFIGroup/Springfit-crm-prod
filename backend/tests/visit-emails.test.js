import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Visit;
let Dealer;
let helpers;
let emails;
let team;

const at = (iso) => new Date(iso);
const mailsTo = (email) =>
  server.outbox.filter((mail) => mail.type === 'visit-schedule' && mail.to === email);

before(async () => {
  server = await startTestServer();
  ({ Visit } = await import('#modules/visit/visit.model.js'));
  ({ Dealer } = await import('#modules/visit/dealer.model.js'));
  helpers = await import('#modules/visit/visit.helpers.js');
  emails = await import('#modules/visit/visit-emails.js');
  team = await server.createTeam('Pune Field', await server.createRegion('West'));
});

after(async () => {
  await server?.stop();
});

describe('Morning visit email', () => {
  it('goes out between 8 and 11 am IST', () => {
    assert.equal(emails.isVisitEmailTime(at('2026-12-14T02:29:00Z')), false); // 7:59 am
    assert.equal(emails.isVisitEmailTime(at('2026-12-14T02:30:00Z')), true); // 8:00 am
    assert.equal(emails.isVisitEmailTime(at('2026-12-14T05:29:00Z')), true); // 10:59 am
    assert.equal(emails.isVisitEmailTime(at('2026-12-14T05:30:00Z')), false); // 11:00 am
  });

  it('emails each executive their planned visits today, in route order, once a day', async () => {
    const now = new Date();
    const today = helpers.istDay(now);
    const asha = await server.createUser({ role: 'field-exec', team, name: 'Asha Field' });
    const away = await server.createUser({ role: 'field-exec', team, name: 'Left Company', isActive: false });
    const free = await server.createUser({ role: 'field-exec', team, name: 'Free Today' });
    const shop = await Dealer.create({
      code: 'PUN-1',
      name: 'Demo Sleep Centre',
      area: 'Kothrud',
      city: 'Pune',
    });
    const base = { assignedTo: asha._id, team: team._id, plannedDate: today };
    await Visit.create([
      { ...base, dealer: shop._id, order: 2, purpose: 'order' },
      {
        ...base,
        store: { name: 'Example Mattress Mart', city: 'Pune', key: 'EXAMPLE MATTRESS MART|PUNE' },
        order: 1,
        purpose: 'new_shop',
      },
      { ...base, dealer: shop._id, status: 'cancelled', order: 3 },
      { ...base, dealer: shop._id, plannedDate: helpers.addDays(today, 1) },
      { ...base, assignedTo: away._id, dealer: shop._id },
    ]);

    const result = await emails.sendMorningVisitEmails(now);
    assert.equal(result.skipped, false);
    assert.equal(result.sent, 1);

    const [mail] = mailsTo(asha.email);
    assert.equal(mail.heading, 'You have 2 visits today');
    assert.match(mail.link, /\/field$/);
    assert.equal(mail.days.length, 1);
    assert.equal(mail.days[0].label, 'Today');
    assert.deepEqual(mail.days[0].visits, [
      { name: 'Example Mattress Mart', place: 'Pune', tag: 'New store', purpose: '' },
      { name: 'Demo Sleep Centre', place: 'Kothrud, Pune', tag: '', purpose: 'Collect an order' },
    ]);
    assert.equal(mailsTo(away.email).length, 0); // inactive
    assert.equal(mailsTo(free.email).length, 0); // nothing planned

    // A restart or the next check the same day sends nothing more.
    const again = await emails.sendMorningVisitEmails(now);
    assert.equal(again.skipped, true);
    assert.equal(mailsTo(asha.email).length, 1);
  });

  it('cuts a very long schedule short and says how many more', () => {
    const rows = Array.from({ length: 205 }, (_, index) =>
      emails.emailRow({
        plannedDate: `2026-12-${String(15 + (index % 10)).padStart(2, '0')}`,
        dealer: { name: `Shop ${index}`, city: 'Pune' },
        purpose: 'routine',
        order: index,
      }),
    );
    const { days, more } = emails.scheduleEmail(rows);
    assert.equal(more, 5);
    assert.equal(days.length, 10);
    assert.equal(
      days.reduce((sum, day) => sum + day.visits.length, 0),
      200,
    );
    assert.equal(days[0].label, 'Tuesday 15 December');
  });
});
