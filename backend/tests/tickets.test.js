import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer, waitFor } from './helpers.js';

const HOUR = 60 * 60 * 1000;

let server;
let admin;
let manager; // Service Manager (scope all)
let cceA; // Sales Exec in the Springfit team
let cceB; // Sales Exec in the Springfit team
let cceSerta; // Sales Exec in the Serta team
let fieldExec;
let models;
let jobs;

let phoneCounter = 0;
const nextPhone = () => `+91 98765 5${String((phoneCounter += 1)).padStart(4, '0')}`;

async function logTicket(who, body = {}) {
  const res = await who.api.post('/tickets', {
    customer: { name: 'Ravi Demo', phone: nextPhone(), city: 'Pune' },
    brand: 'springfit',
    category: 'product',
    channel: 'phone',
    subject: 'Mattress sagging in the middle',
    item: { quantity: 1, purchaseDay: '2026-11-01' },
    ...body,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

const setSettings = (body) => manager.api.patch('/service/settings', body);

before(async () => {
  server = await startTestServer();
  const region = await server.createRegion('West');
  const springfit = await server.models.Team.create({
    name: 'Springfit CCE',
    region: region._id,
    brand: 'springfit',
  });
  const serta = await server.models.Team.create({ name: 'Serta CCE', region: region._id, brand: 'serta' });
  admin = await server.signedIn({ role: 'admin' });
  manager = await server.signedIn({ role: 'service-manager', name: 'Sam Service' });
  cceA = await server.signedIn({ role: 'sales-exec', team: springfit, name: 'Asha CCE' });
  cceB = await server.signedIn({ role: 'sales-exec', team: springfit, name: 'Bala CCE' });
  cceSerta = await server.signedIn({ role: 'sales-exec', team: serta, name: 'Chitra CCE' });
  fieldExec = await server.signedIn({ role: 'field-exec' });
  const { Ticket } = await import('#modules/service/ticket.model.js');
  const { Customer } = await import('#modules/customer/customer.model.js');
  const { Notification } = await import('#modules/notification/notification.model.js');
  const { ServiceEvent } = await import('#modules/service/service-event.model.js');
  models = { Ticket, Customer, Notification, ServiceEvent };
  jobs = await import('#modules/service/ticket-jobs.js');
});

after(async () => {
  await server?.stop();
});

beforeEach(() => {
  server.outbox.length = 0;
});

describe('Logging tickets', () => {
  it('a CCE on a call logs a ticket for a new customer, assigned to themselves', async () => {
    const before = Date.now();
    const { ticket, customer, events } = await logTicket(cceA, {
      customer: { name: 'New Caller', phone: '+91 98765 59990' },
    });
    assert.match(ticket.number, /^T-\d{6}$/);
    assert.equal(ticket.assignedTo.id, String(cceA.user._id));
    assert.equal(ticket.status, 'in_progress');
    // On the phone: the customer was spoken to, so the first response is done.
    assert.ok(ticket.sla.firstResponseAt);
    const due = new Date(ticket.sla.dueAt).getTime();
    assert.ok(due >= before + 72 * HOUR - 1000 && due <= Date.now() + 72 * HOUR + 1000, 'defect = 72 hours');
    assert.equal(customer.name, 'New Caller');
    assert.equal(customer.contactMasked, true);
    assert.ok(events.some((event) => event.type === 'ticket_created'));
    const stored = await models.Customer.findById(customer.id).lean();
    assert.equal(stored.source, 'ticket');
    assert.deepEqual(stored.brands, ['springfit']);
  });

  it("refuses a phone number that isn't real, on the phone field", async () => {
    for (const phone of ['12345', '1234567890', '52345 67890', '98765 432111']) {
      const res = await cceA.api.post('/tickets', {
        customer: { name: 'Typo Caller', phone },
        brand: 'springfit',
        category: 'product',
        channel: 'phone',
        subject: 'Mattress sagging in the middle',
        item: { quantity: 1, purchaseDay: '2026-11-01' },
      });
      assert.equal(res.status, 400, phone);
      assert.equal(res.body.details[0].field, 'customer.phone');
    }
    // Landlines with their area code are fine.
    const landline = await logTicket(cceA, { customer: { name: 'Office Caller', phone: '022 2345 6789' } });
    assert.ok(landline.ticket.number);
    // Area codes can start with 1 (Delhi, Chandigarh).
    const delhi = await logTicket(cceA, { customer: { name: 'Delhi Caller', phone: '011 2345 6789' } });
    assert.ok(delhi.ticket.number);
    const chandigarh = await logTicket(cceA, { customer: { name: 'Mohali Caller', phone: '0172 234 5678' } });
    assert.ok(chandigarh.ticket.number);
  });

  it('uses the existing customer when the number is already known', async () => {
    const phone = nextPhone();
    const first = await logTicket(cceA, { customer: { name: 'Known Buyer', phone } });
    const second = await logTicket(cceA, {
      customer: { name: 'Different Spelling', phone },
      category: 'misc',
    });
    assert.equal(second.customer.id, first.customer.id);
    assert.equal(second.otherOpen.length, 1, 'shows the other open ticket');
  });

  it('field executives and people without service permissions cannot use tickets', async () => {
    assert.equal((await fieldExec.api.get('/tickets')).status, 403);
    assert.equal((await fieldExec.api.post('/tickets', {})).status, 403);
  });

  it('checks the warranty belongs to the customer', async () => {
    const res = await cceA.api.post('/tickets', {
      customer: { name: 'X', phone: nextPhone() },
      brand: 'springfit',
      warrantyId: '000000000000000000000000',
      category: 'product',
      channel: 'phone',
      subject: 'Something wrong',
      item: { quantity: 1, purchaseDay: '2026-11-01' },
    });
    assert.equal(res.status, 400);
  });
});

describe('Queue and visibility', () => {
  it('an unassigned ticket waits in its brand team queue; only that team sees and takes it', async () => {
    const { ticket } = await logTicket(cceA, { assign: 'queue', channel: 'email' });
    assert.equal(ticket.assignedTo, null);
    assert.equal(ticket.status, 'new');
    assert.equal(ticket.sla.firstResponseAt, null, 'email: nobody spoke to the customer yet');

    const queue = (await cceB.api.get('/tickets?view=queue')).body.data;
    assert.ok(queue.tickets.some((item) => item.id === ticket.id));
    assert.ok(queue.counts.queue >= 1);
    assert.equal((await cceSerta.api.get(`/tickets/${ticket.id}`)).status, 404, 'another brand team');
    const sertaQueue = (await cceSerta.api.get('/tickets?view=queue')).body.data;
    assert.ok(!sertaQueue.tickets.some((item) => item.id === ticket.id));

    const detail = (await cceB.api.get(`/tickets/${ticket.id}`)).body.data;
    assert.equal(detail.ticket.actions.take, true);
    assert.equal(detail.ticket.actions.close, false, 'not theirs yet');
  });

  it('two people taking the same ticket: one wins, the other is told', async () => {
    const { ticket } = await logTicket(cceA, { assign: 'queue', channel: 'whatsapp' });
    const [one, two] = await Promise.all([
      cceA.api.post(`/tickets/${ticket.id}/take`),
      cceB.api.post(`/tickets/${ticket.id}/take`),
    ]);
    const statuses = [one.status, two.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const loser = one.status === 409 ? one : two;
    assert.equal(loser.body.code ?? loser.body.error?.code, 'TICKET_TAKEN');
    const stored = await models.Ticket.findById(ticket.id).lean();
    assert.equal(stored.status, 'in_progress');
  });

  it('a CCE sees their own tickets and their team queue, not other people’s; a manager sees all', async () => {
    const { ticket } = await logTicket(cceA);
    assert.equal((await cceB.api.get(`/tickets/${ticket.id}`)).status, 404, 'assigned to someone else');
    assert.equal((await manager.api.get(`/tickets/${ticket.id}`)).status, 200);
    assert.equal((await admin.api.get(`/tickets/${ticket.id}`)).status, 200);
    const mine = (await cceA.api.get('/tickets?view=mine')).body.data;
    assert.ok(mine.tickets.every((item) => item.assignedTo?.id === String(cceA.user._id)));
  });

  it('auto-assign gives the ticket to the team member with the fewest open tickets', async () => {
    // cceA already has several open tickets from the tests above; cceB fewer.
    const open = async (who) => models.Ticket.countDocuments({ assignedTo: who.user._id, isOpen: true });
    while ((await open(cceB)) >= (await open(cceA))) await logTicket(cceA);
    const { ticket } = await logTicket(manager, { assign: 'auto' });
    assert.equal(ticket.assignedTo.id, String(cceB.user._id));
    await waitFor(async () => models.Notification.findOne({ user: cceB.user._id, type: 'ticket_assigned' }));
    const email = await waitFor(() =>
      server.outbox.find((item) => item.type === 'notice' && item.to === cceB.user.email),
    );
    assert.match(email.heading, /T-\d{6}/);
    assert.ok(!JSON.stringify(email).includes('98765'), 'no phone numbers in staff emails');
  });

  it('only managers give a ticket to someone else', async () => {
    const { ticket } = await logTicket(cceA);
    const denied = await cceA.api.post('/tickets', {
      customer: { name: 'Y', phone: nextPhone() },
      brand: 'springfit',
      category: 'misc',
      channel: 'phone',
      subject: 'Question',
      item: { quantity: 1, purchaseDay: '2026-11-01' },
      assign: String(cceB.user._id),
    });
    assert.equal(denied.status, 403);
    assert.equal(
      (await cceA.api.post(`/tickets/${ticket.id}/assign`, { userId: String(cceB.user._id) })).status,
      403,
    );
    const moved = await manager.api.post(`/tickets/${ticket.id}/assign`, { userId: String(cceB.user._id) });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.data.ticket.assignedTo.id, String(cceB.user._id));
    // Back to the queue.
    const queued = await manager.api.post(`/tickets/${ticket.id}/assign`, { userId: null });
    assert.equal(queued.body.data.ticket.assignedTo, null);
    assert.equal(queued.body.data.ticket.team.name, 'Springfit CCE');
  });

  it('counts for the menu', async () => {
    const counts = (await cceB.api.get('/service/counts')).body.data.tickets;
    assert.ok(counts.mine >= 1);
    assert.equal(typeof counts.queue, 'number');
    assert.equal(typeof counts.overdue, 'number');
  });
});

describe('Working a ticket', () => {
  it('a call log is the first response and moves a new ticket on', async () => {
    const { ticket } = await logTicket(cceA, { assign: 'queue', channel: 'email' });
    await cceA.api.post(`/tickets/${ticket.id}/take`);
    await models.Ticket.updateOne({ _id: ticket.id }, { $set: { status: 'new' } });
    const res = await cceA.api.post(`/tickets/${ticket.id}/notes`, {
      kind: 'call',
      outcome: 'reached',
      text: 'Explained the process',
    });
    assert.equal(res.status, 200);
    assert.ok(res.body.data.ticket.sla.firstResponseAt);
    assert.equal(res.body.data.ticket.status, 'in_progress');
    assert.ok(
      res.body.data.events.some((event) => event.type === 'ticket_call' && event.data.outcome === 'reached'),
    );
    assert.equal(
      (await cceA.api.post(`/tickets/${ticket.id}/notes`, { kind: 'call' })).status,
      400,
      'needs an outcome',
    );
  });

  it('a waiting-on-others stage pauses the time to resolve; moving on moves the due time forward', async () => {
    const { ticket } = await logTicket(cceA);
    const due = new Date(ticket.sla.dueAt).getTime();
    const waiting = await cceA.api.post(`/tickets/${ticket.id}/status`, {
      status: 'packed_images_pending',
      note: 'Dealer sending photos of the packed mattress',
    });
    assert.equal(waiting.status, 200, JSON.stringify(waiting.body));
    assert.equal(waiting.body.data.ticket.status, 'packed_images_pending');
    assert.equal(waiting.body.data.ticket.sla.paused, true);
    // Another waiting stage keeps the clock paused.
    const still = await cceA.api.post(`/tickets/${ticket.id}/status`, { status: 'pending_customer' });
    assert.equal(still.body.data.ticket.sla.paused, true);
    // Two hours pass while waiting.
    await models.Ticket.updateOne(
      { _id: ticket.id },
      { $set: { 'sla.pausedAt': new Date(Date.now() - 2 * HOUR) } },
    );
    const moved = (await cceA.api.post(`/tickets/${ticket.id}/status`, { status: 'follow_up' })).body.data;
    assert.equal(moved.ticket.status, 'follow_up');
    assert.equal(moved.ticket.sla.paused, false);
    const shift = new Date(moved.ticket.sla.dueAt).getTime() - due;
    assert.ok(Math.abs(shift - 2 * HOUR) < 60 * 1000, `moved by ${shift / HOUR} h`);
    const stageEvent = moved.events.find(
      (item) => item.type === 'ticket_status' && item.data.to === 'follow_up',
    );
    assert.equal(stageEvent.data.from, 'pending_customer');
    assert.equal(stageEvent.data.pausedMinutes, 120);

    const pending = (await cceA.api.get('/tickets?view=pending')).body.data;
    assert.ok(!pending.tickets.some((item) => item.id === ticket.id));
  });

  it('a paused ticket is not overdue and is not escalated, and shows under Pending', async () => {
    const { ticket } = await logTicket(cceA);
    await cceA.api.post(`/tickets/${ticket.id}/status`, {
      status: 'pending_customer',
      note: 'Sending photos',
    });
    await models.Ticket.updateOne({ _id: ticket.id }, { $set: { 'sla.dueAt': new Date(Date.now() - HOUR) } });
    const overdue = (await cceA.api.get('/tickets?view=overdue')).body.data.tickets;
    assert.ok(!overdue.some((item) => item.id === ticket.id));
    await jobs.escalateOverdueTickets();
    assert.equal((await models.Ticket.findById(ticket.id).lean()).escalated, false);
    const pending = (await cceA.api.get('/tickets?view=pending')).body.data;
    assert.ok(pending.tickets.some((item) => item.id === ticket.id));
    const byStatus = (await cceA.api.get('/tickets?view=all&status=pending_customer')).body.data;
    assert.ok(byStatus.tickets.every((item) => item.status === 'pending_customer'));
    assert.ok(byStatus.tickets.some((item) => item.id === ticket.id));
  });

  it('pick-up stages need the pick-up partner; New, Closed and Reopened are not picked by hand', async () => {
    const { ticket } = await logTicket(cceA);
    const noPartner = await cceA.api.post(`/tickets/${ticket.id}/status`, { status: 'pickup_initiated' });
    assert.equal(noPartner.status, 400);
    assert.equal(noPartner.body.details[0].field, 'pickupPartner');
    const booked = await cceA.api.post(`/tickets/${ticket.id}/status`, {
      status: 'pickup_initiated',
      pickupPartner: 'pikall',
      pickupDetails: 'Docket 12345, pick-up Friday',
    });
    assert.equal(booked.status, 200);
    assert.equal(booked.body.data.ticket.fulfilment.pickupPartner, 'pikall');
    assert.equal(booked.body.data.ticket.fulfilment.pickupDetails, 'Docket 12345, pick-up Friday');
    // The partner is remembered for the next pick-up stage.
    const reverse = await cceA.api.post(`/tickets/${ticket.id}/status`, { status: 'reverse_pickup' });
    assert.equal(reverse.body.data.ticket.status, 'reverse_pickup');
    for (const status of ['new', 'closed', 'reopened', 'waiting']) {
      assert.equal((await cceA.api.post(`/tickets/${ticket.id}/status`, { status })).status, 400, status);
    }
    // Someone else's ticket: not theirs to move.
    assert.equal((await cceB.api.post(`/tickets/${ticket.id}/status`, { status: 'follow_up' })).status, 404);
    assert.equal(
      (await manager.api.post(`/tickets/${ticket.id}/status`, { status: 'credit_note' })).status,
      200,
    );
  });

  it('an overdue ticket is escalated once, to the assignee and the service manager', async () => {
    const phone = nextPhone();
    const { ticket } = await logTicket(cceA, {
      customer: { name: 'Late Case', phone, city: 'Nashik' },
    });
    await models.Ticket.updateOne({ _id: ticket.id }, { $set: { 'sla.dueAt': new Date(Date.now() - HOUR) } });
    await jobs.escalateOverdueTickets();
    await jobs.escalateOverdueTickets();
    const stored = await models.Ticket.findById(ticket.id).lean();
    assert.equal(stored.escalated, true);
    assert.equal(stored.sla.escalationCount, 1, 'running the job again changes nothing');
    assert.ok(stored.sla.breachedAt);
    const notices = await waitFor(async () => {
      const found = await models.Notification.find({
        type: 'ticket_escalated',
        'data.ticketId': ticket.id,
      }).lean();
      return found.length >= 2 ? found : null;
    });
    const recipients = notices.map((notice) => String(notice.user));
    assert.ok(recipients.includes(String(cceA.user._id)));
    assert.ok(recipients.includes(String(manager.user._id)));
    assert.match(notices[0].body, /Late Case, Nashik/);
    const digits = phone.replace(/\D/g, '').slice(-10);
    assert.ok(!JSON.stringify(notices).replace(/\D/g, '').includes(digits));
    const staffMail = await waitFor(() =>
      server.outbox.find((item) => item.type === 'notice' && item.to === manager.user.email),
    );
    assert.ok(!JSON.stringify(staffMail).replace(/\D/g, '').includes(digits), 'no phone in staff emails');
  });

  it('editing the category recalculates the due time', async () => {
    const { ticket } = await logTicket(cceA);
    const res = await cceA.api.patch(`/tickets/${ticket.id}`, { category: 'misc' });
    const shift = new Date(ticket.sla.dueAt).getTime() - new Date(res.body.data.ticket.sla.dueAt).getTime();
    assert.ok(Math.abs(shift - 48 * HOUR) < 60 * 1000, '72 h -> 24 h');
  });
});

describe('Ticket details', () => {
  it('needs the purchase date and quantity, and checks the dates and the factory', async () => {
    const base = {
      customer: { name: 'Detail Caller', phone: nextPhone() },
      brand: 'springfit',
      category: 'product',
      channel: 'phone',
      subject: 'Sagging',
    };
    const missing = await cceA.api.post('/tickets', base);
    assert.equal(missing.status, 400);
    const noDate = await cceA.api.post('/tickets', { ...base, item: { quantity: 1 } });
    assert.equal(noDate.status, 400);
    assert.ok(noDate.body.details.some((detail) => detail.field === 'item.purchaseDay'));
    const zero = await cceA.api.post('/tickets', {
      ...base,
      item: { quantity: 0, purchaseDay: '2026-11-01' },
    });
    assert.ok(zero.body.details.some((detail) => detail.field === 'item.quantity'));
    const future = await cceA.api.post('/tickets', {
      ...base,
      item: { quantity: 1, purchaseDay: '2099-01-01' },
    });
    assert.equal(future.body.details[0].field, 'item.purchaseDay');
    const madeLater = await cceA.api.post('/tickets', {
      ...base,
      item: { quantity: 1, purchaseDay: '2026-10-28', manufactureDay: '2026-11-02' },
    });
    assert.equal(madeLater.body.details[0].field, 'item.manufactureDay');
    const factory = await cceA.api.post('/tickets', {
      ...base,
      item: { quantity: 1, purchaseDay: '2026-10-28', factory: 'Somewhere Else' },
    });
    assert.equal(factory.body.details[0].field, 'item.factory');

    const { ticket } = await logTicket(cceA, {
      source: 'dealer',
      product: 'Proactive Back',
      item: {
        size: '75 x 35 x 5"',
        quantity: 2,
        purchaseDay: '2026-10-28',
        manufactureDay: '2026-10-27',
        invoiceValue: 24000,
        serialNo: 'SN-0001',
        dealerName: 'Demo Mattress House',
        factory: 'VFI - Haridwar',
      },
    });
    assert.equal(ticket.source, 'dealer');
    assert.equal(ticket.product, 'Proactive Back');
    assert.deepEqual(ticket.item, {
      size: '75 x 35 x 5"',
      quantity: 2,
      purchaseDay: '2026-10-28',
      manufactureDay: '2026-10-27',
      invoiceValue: 24000,
      serialNo: 'SN-0001',
      dealerName: 'Demo Mattress House',
      factory: 'VFI - Haridwar',
    });
    assert.ok(ticket.assignedAt, 'logged to themselves: assigned now');
  });

  it('edits the product, replacement and pick-up, and payment, with checks', async () => {
    const { ticket } = await logTicket(cceA);
    const res = await cceA.api.patch(`/tickets/${ticket.id}`, {
      item: { size: '78 x 60 x 8"', quantity: 3 },
      fulfilment: { solution: 'replacement', pickupPartner: 'bluedart', newSoNumber: 'SO/26/001' },
      payment: { paidOn: '2026-12-01', mode: 'upi', amount: 1500 },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const saved = res.body.data.ticket;
    assert.equal(saved.item.size, '78 x 60 x 8"');
    assert.equal(saved.item.quantity, 3);
    assert.equal(saved.item.purchaseDay, '2026-11-01', 'untouched fields stay');
    assert.equal(saved.fulfilment.solution, 'replacement');
    assert.equal(saved.payment.mode, 'upi');
    assert.equal(saved.payment.amount, 1500);
    const updated = res.body.data.events.find((event) => event.type === 'ticket_updated');
    assert.ok(updated.data.fields.includes('item.size'));
    assert.ok(updated.data.fields.includes('fulfilment.solution'));

    // Clearing a choice.
    const cleared = await cceA.api.patch(`/tickets/${ticket.id}`, { fulfilment: { solution: '' } });
    assert.equal(cleared.body.data.ticket.fulfilment.solution, null);
    // Bad values.
    assert.equal(
      (await cceA.api.patch(`/tickets/${ticket.id}`, { fulfilment: { pickupPartner: 'nobody' } })).status,
      400,
    );
    assert.equal(
      (await cceA.api.patch(`/tickets/${ticket.id}`, { item: { manufactureDay: '2026-12-01' } })).status,
      400,
      'made after it was bought',
    );
    assert.equal(
      (await cceA.api.patch(`/tickets/${ticket.id}`, { payment: { paidOn: '2099-01-01' } })).status,
      400,
    );
  });

  it('fills the product details from the linked warranty', async () => {
    const { Warranty } = await import('#modules/customer/warranty.model.js');
    const first = await logTicket(cceA);
    const warranty = await Warranty.create({
      code: `W-T${Date.now()}`,
      customer: first.customer.id,
      brand: 'springfit',
      productSnapshot: { name: 'Ortho Plus', size: '72x36x6', warrantyMonths: 60, fullCoverMonths: 12 },
      serialNo: 'SF-123',
      purchaseDay: '2026-09-15',
      startDay: '2026-09-15',
      endDay: '2031-09-15',
      fullCoverEndDay: '2027-09-15',
      purchasedFrom: 'Comfort Corner',
      price: 18000,
      registeredVia: 'manual',
    });
    const res = await cceA.api.post('/tickets', {
      customerId: first.customer.id,
      warrantyId: String(warranty._id),
      category: 'product',
      channel: 'phone',
      subject: 'Spring noise',
      item: { quantity: 1 },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { ticket } = res.body.data;
    assert.equal(ticket.product, 'Ortho Plus');
    assert.equal(ticket.item.size, '72x36x6');
    assert.equal(ticket.item.purchaseDay, '2026-09-15');
    assert.equal(ticket.item.serialNo, 'SF-123');
    assert.equal(ticket.item.dealerName, 'Comfort Corner');
    assert.equal(ticket.item.invoiceValue, 18000);
  });

  it('service managers keep the list of factories', async () => {
    const config = (await cceA.api.get('/service/config')).body.data;
    assert.deepEqual(config.factories, ['VFI - Haridwar']);
    assert.ok(config.pickupPartners.some((partner) => partner.label === 'Pikall'));
    assert.ok(config.ticketSolutions.some((solution) => solution.label === 'Pro-Replacement'));
    const saved = await setSettings({ factories: ['VFI - Haridwar', 'VFI - Demo Unit'] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual((await cceA.api.get('/service/config')).body.data.factories, [
      'VFI - Haridwar',
      'VFI - Demo Unit',
    ]);
    assert.equal((await setSettings({ factories: ['A1', 'a1'] })).status, 400, 'each factory once');
    assert.equal((await setSettings({ factories: [] })).status, 400);
    await setSettings({ factories: ['VFI - Haridwar'] });
  });
});

describe('Closing, reopening and customer emails', () => {
  it('closing needs a resolution and a note; met is recorded', async () => {
    const { ticket } = await logTicket(cceA);
    assert.equal(
      (await cceA.api.post(`/tickets/${ticket.id}/close`, { resolution: 'resolved' })).status,
      400,
    );
    const closed = (
      await cceA.api.post(`/tickets/${ticket.id}/close`, {
        resolution: 'resolved',
        note: 'Replaced the cover',
      })
    ).body.data.ticket;
    assert.equal(closed.status, 'closed');
    assert.equal(closed.isOpen, false);
    assert.equal(closed.sla.met, true);
    assert.equal(closed.actions.reopen, true);
    assert.equal((await cceA.api.post(`/tickets/${ticket.id}/status`, { status: 'follow_up' })).status, 409);
  });

  it('customer emails go out only when switched on, and never include the internal note', async () => {
    const email = 'ravi.customer@example.com';
    // Off by default.
    const off = await logTicket(cceA, { customer: { name: 'Ravi Mail', phone: nextPhone(), email } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(server.outbox.filter((item) => item.type === 'customer-email').length, 0);

    assert.equal(
      (
        await setSettings({
          customerEmails: true,
          careLines: { springfit: { phone: '1800 000 000', email: 'care@example.com' } },
        })
      ).status,
      200,
    );
    const on = await logTicket(cceA, { customerId: off.customer.id });
    const logged = await waitFor(() =>
      server.outbox.find((item) => item.type === 'customer-email' && item.kind === 'ticket_logged'),
    );
    assert.equal(logged.to, email);
    assert.equal(logged.number, on.ticket.number);
    assert.equal(logged.brandName, 'Springfit');
    assert.equal(logged.care.phone, '1800 000 000');
    assert.match(logged.unsubscribeLink, /\/email-preferences\?token=/);

    server.outbox.length = 0;
    await cceA.api.post(`/tickets/${on.ticket.id}/close`, {
      resolution: 'resolved',
      note: 'INTERNAL: dealer was rude, gave goodwill',
      customerMessage: 'We have replaced the mattress cover. Thank you for your patience.',
    });
    const closedMail = await waitFor(() => server.outbox.find((item) => item.kind === 'ticket_closed'));
    assert.ok(!JSON.stringify(closedMail).includes('INTERNAL'));
    assert.match(closedMail.message, /replaced the mattress cover/);
    const sent = await models.ServiceEvent.find({ ticket: on.ticket.id, type: 'email_sent' }).lean();
    assert.equal(sent.length, 2);
    assert.ok(!JSON.stringify(sent).includes(email), 'address masked in the timeline');

    // The unsubscribe link turns them off.
    const token = new URL(logged.unsubscribeLink).searchParams.get('token');
    assert.equal(
      (
        await request(server.app)
          .post(`${API}/customer-emails/unsubscribe`)
          .send({ token: `${token}x` })
      ).status,
      400,
    );
    const unsub = await request(server.app).post(`${API}/customer-emails/unsubscribe`).send({ token });
    assert.equal(unsub.status, 200);
    assert.equal((await models.Customer.findById(off.customer.id).lean()).emailUpdates, false);
    server.outbox.length = 0;
    await logTicket(cceA, { customerId: off.customer.id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(server.outbox.filter((item) => item.type === 'customer-email').length, 0);
    await setSettings({ customerEmails: false });
  });

  it('reopens within the window; after it, a new linked ticket is offered instead', async () => {
    const { ticket } = await logTicket(cceA);
    await cceA.api.post(`/tickets/${ticket.id}/close`, { resolution: 'resolved', note: 'Fixed' });
    assert.equal((await cceA.api.post(`/tickets/${ticket.id}/reopen`, {})).status, 400, 'needs a reason');
    const reopened = (await cceA.api.post(`/tickets/${ticket.id}/reopen`, { reason: 'Still sagging' })).body
      .data.ticket;
    assert.equal(reopened.isOpen, true);
    assert.equal(reopened.reopenCount, 1);
    assert.equal(reopened.sla.met, null);

    await cceA.api.post(`/tickets/${ticket.id}/close`, { resolution: 'resolved', note: 'Fixed again' });
    await models.Ticket.updateOne(
      { _id: ticket.id },
      { $set: { 'resolution.closedAt': new Date(Date.now() - 10 * 24 * HOUR) } },
    );
    const late = await cceA.api.post(`/tickets/${ticket.id}/reopen`, { reason: 'Again' });
    assert.equal(late.status, 409);
    assert.equal(late.body.code ?? late.body.error?.code, 'REOPEN_WINDOW_PASSED');
    const detail = (await cceA.api.get(`/tickets/${ticket.id}`)).body.data;
    assert.equal(detail.ticket.actions.followUp, true);
    const follow = await logTicket(cceA, { customerId: detail.customer.id, previousTicketId: ticket.id });
    assert.equal(follow.ticket.previousTicket.number, ticket.number);
  });
});

describe('Service settings', () => {
  it('only service managers change them; the change is audited and used for new tickets', async () => {
    assert.equal((await cceA.api.patch('/service/settings', { reopenWindowDays: 3 })).status, 403);
    const res = await setSettings({ slaHours: { product: 10 } });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.settings.slaHours.product, 10);
    assert.equal(res.body.data.settings.slaHours.misc, 24, 'other categories kept');
    const before = Date.now();
    const { ticket } = await logTicket(cceA);
    const due = new Date(ticket.sla.dueAt).getTime();
    assert.ok(due >= before + 10 * HOUR - 1000 && due <= Date.now() + 10 * HOUR + 1000);
    const audit = await server.models.AuditLog.findOne({ action: 'service.settings_update' }).lean();
    assert.ok(audit);
    await setSettings({ slaHours: { product: 72 } });
  });
});
