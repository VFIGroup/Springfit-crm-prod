import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

// Made-up people, customers and addresses only.
let server;
let uploadDir;
let manager; // Service Manager (scope all)
let cce; // Sales Exec who works the ticket
let exec; // Field Sales Executive
let otherExec; // another Field Sales Executive
let models;
let days;

let phoneCounter = 0;
const nextPhone = () => `+91 98765 7${String((phoneCounter += 1)).padStart(4, '0')}`;
const NEAR = { lat: 18.5204, lng: 73.8567, accuracyM: 12 };
const fakeJpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);

const raw = (who, url, bytes = fakeJpeg()) =>
  request(server.app)
    .post(`${API}${url}`)
    .set('Authorization', `Bearer ${who.accessToken}`)
    .set('Content-Type', 'image/jpeg')
    .send(bytes);

async function logTicket(phone = nextPhone()) {
  const res = await cce.api.post('/tickets', {
    customer: { name: 'Ravi Demo', phone, city: 'Pune', address: '12 Demo Lane, Kothrud' },
    brand: 'springfit',
    category: 'product',
    channel: 'phone',
    subject: 'Mattress sagging in the middle',
    description: 'Dip of about two inches on one side',
    item: { quantity: 1, purchaseDay: '2026-11-01', size: '72x36x6' },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.ticket;
}

async function sendForVisit(ticket, body = {}) {
  return manager.api.post(`/tickets/${ticket.id}/visit`, {
    assignedTo: String(exec.user._id),
    plannedDate: days.istDay(),
    note: 'Customer is home after 4 pm',
    ...body,
  });
}

async function checkIn(who, visitId) {
  const photo = await raw(who, '/visits/photos');
  assert.equal(photo.status, 201, JSON.stringify(photo.body));
  return who.api.post(`/visits/${visitId}/check-in`, { ...NEAR, photoId: photo.body.data.photo.id });
}

const notificationsOf = (user, type) => models.Notification.find({ user: user._id, type }).lean();
const noContacts = (value) => {
  const text = JSON.stringify(value);
  assert.ok(!text.includes('98765'), 'no phone');
  assert.ok(!text.includes('Demo Lane'), 'no address');
};

before(async () => {
  uploadDir = await mkdtemp(path.join(os.tmpdir(), 'vfi-ticket-visits-'));
  server = await startTestServer({ env: { UPLOAD_DIR: uploadDir } });
  const region = await server.createRegion('West');
  const team = await server.models.Team.create({
    name: 'Springfit CCE',
    region: region._id,
    brand: 'springfit',
  });
  const field = await server.models.Team.create({ name: 'Pune Field', region: region._id });
  manager = await server.signedIn({ role: 'service-manager', name: 'Sam Service' });
  cce = await server.signedIn({ role: 'sales-exec', team, name: 'Asha CCE' });
  exec = await server.signedIn({ role: 'field-exec', team: field, name: 'Farhan Field' });
  otherExec = await server.signedIn({ role: 'field-exec', team: field, name: 'Gita Field' });
  const { Notification } = await import('#modules/notification/notification.model.js');
  const { ServiceEvent } = await import('#modules/service/service-event.model.js');
  const { Visit } = await import('#modules/visit/visit.model.js');
  const { AuditLog } = server.models;
  models = { Notification, ServiceEvent, Visit, AuditLog };
  days = await import('#utils/days.js');
});

after(async () => {
  await server?.stop();
  if (uploadDir) await rm(uploadDir, { recursive: true, force: true });
});

beforeEach(() => {
  server.outbox.length = 0;
});

describe('Sending a ticket for an inspection visit', () => {
  it('only service managers can send it, to an active field executive', async () => {
    const ticket = await logTicket();
    assert.equal(
      (
        await cce.api.post(`/tickets/${ticket.id}/visit`, {
          assignedTo: String(exec.user._id),
          plannedDate: days.istDay(),
        })
      ).status,
      403,
    );
    const people = await manager.api.get('/service/field-people');
    assert.equal(people.status, 200);
    assert.deepEqual(people.body.data.people.map((person) => person.name).sort(), [
      'Farhan Field',
      'Gita Field',
    ]);
    const notField = await sendForVisit(ticket, { assignedTo: String(cce.user._id) });
    assert.equal(notField.status, 400);
    assert.equal(notField.body.code ?? notField.body.error?.code, 'NOT_FIELD_PERSON');
    const past = await sendForVisit(ticket, { plannedDate: days.addDays(days.istDay(), -1) });
    assert.equal(past.status, 400);
  });

  it('plans the visit, notes it on the ticket and tells the executive without contacts', async () => {
    const ticket = await logTicket();
    const res = await sendForVisit(ticket);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { visit, events } = res.body.data;
    assert.equal(visit.status, 'planned');
    assert.equal(visit.assignedTo.name, 'Farhan Field');
    assert.ok(events.some((event) => event.type === 'visit_scheduled'));
    assert.equal(res.body.data.ticket.actions.inspect, true);
    assert.equal(res.body.data.ticket.status, 'assigned', 'booking a visit moves the ticket to Assigned');

    const [notice] = await notificationsOf(exec.user, 'ticket_visit_assigned');
    assert.match(notice.title, new RegExp(ticket.number));
    assert.equal(notice.data.link, `/field/tickets/${visit.id}`);
    noContacts(notice);
    const email = server.outbox.find((mail) => mail.to === exec.user.email);
    assert.ok(email, 'emailed');
    noContacts(email);

    const again = await sendForVisit(ticket);
    assert.equal(again.status, 409, 'one open visit per ticket');
  });
});

describe('The field executive', () => {
  it('sees the visit in My day and Ticket visits, but still can’t open tickets', async () => {
    const ticket = await logTicket();
    const visitId = (await sendForVisit(ticket)).body.data.visit.id;
    const day = await exec.api.get('/visits/my-day');
    const mine = day.body.data.visits.find((visit) => visit.id === visitId);
    assert.ok(mine);
    assert.equal(mine.kind, 'ticket');
    assert.equal(mine.ticket.number, ticket.number);
    assert.equal(mine.dealer.name, 'Ravi Demo');
    noContacts(mine);

    const list = await exec.api.get('/visits/ticket-visits');
    assert.ok(list.body.data.today.some((visit) => visit.id === visitId));
    assert.equal((await exec.api.get(`/tickets/${ticket.id}`)).status, 403);
    assert.equal(
      (await otherExec.api.get(`/visits/${visitId}/ticket`)).status,
      404,
      'only the assigned person',
    );

    const detail = await exec.api.get(`/visits/${visitId}/ticket`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.customer.address, '12 Demo Lane, Kothrud');
    assert.equal(detail.body.data.ticket.subject, 'Mattress sagging in the middle');
    assert.ok(!JSON.stringify(detail.body.data).includes('98765'), 'phone only on request');
  });

  it('reveals the phone on request, audited on the ticket', async () => {
    const phone = nextPhone();
    const ticket = await logTicket(phone);
    const visitId = (await sendForVisit(ticket)).body.data.visit.id;
    const res = await exec.api.post(`/visits/${visitId}/contact`);
    assert.equal(res.status, 200);
    assert.equal(
      res.body.data.contact.phoneDial.replace(/\D/g, '').slice(-10),
      phone.replace(/\D/g, '').slice(-10),
    );
    assert.ok(await models.ServiceEvent.exists({ ticket: ticket.id, type: 'contact_revealed' }));
    assert.ok(await models.AuditLog.exists({ action: 'customer.contact_reveal', actor: exec.user._id }));
  });

  it('checks in, reports with a photo and finishes; the ticket gets the report', async () => {
    const ticket = await logTicket();
    const visitId = (await sendForVisit(ticket)).body.data.visit.id;
    assert.equal(
      (await exec.api.patch(`/visits/${visitId}/inspection`, { outcome: 'confirmed' })).status,
      409,
      'check in first',
    );
    const checkedIn = await checkIn(exec, visitId);
    assert.equal(checkedIn.status, 200, JSON.stringify(checkedIn.body));
    assert.equal(checkedIn.body.data.visit.checkIn.distanceM, null, 'no saved location for a home');

    await exec.api.patch(`/visits/${visitId}/inspection`, {
      outcome: 'confirmed',
      findings: 'Sag of 2 inches near the edge',
    });
    const tooEarly = await exec.api.post(`/visits/${visitId}/check-out`, NEAR);
    assert.equal(tooEarly.status, 400, 'a confirmed issue needs a photo');
    assert.equal((await tooEarly.body.code) ?? tooEarly.body.error?.code, 'INSPECTION_PHOTO');

    const photo = await raw(exec, `/visits/${visitId}/inspection/photos`);
    assert.equal(photo.status, 201, JSON.stringify(photo.body));
    const fileId = photo.body.data.inspection.files[0].id;
    assert.equal((await exec.api.get(`/visits/${visitId}/inspection/photos/${fileId}`)).status, 200);

    const done = await exec.api.post(`/visits/${visitId}/check-out`, NEAR);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.data.visit.status, 'completed');
    assert.equal(
      (await exec.api.patch(`/visits/${visitId}/inspection`, { findings: 'changed later' })).status,
      409,
    );

    const page = (await manager.api.get(`/tickets/${ticket.id}`)).body.data;
    assert.equal(page.visit.outcome, 'confirmed');
    assert.equal(page.ticket.status, 'visited', 'the report moves the ticket to Visited');
    assert.equal(page.visit.findings, 'Sag of 2 inches near the edge');
    assert.ok(
      page.files.some((file) => file.id === fileId),
      'the photo is a file of the ticket',
    );
    const types = page.events.map((event) => event.type);
    assert.ok(types.includes('visit_checked_in') && types.includes('visit_reported'));

    const reported = await notificationsOf(cce.user, 'ticket_visit_reported');
    assert.equal(reported.length, 1);
    assert.match(reported[0].title, /Issue confirmed/);
    noContacts(reported);
  });

  it('can’t move or cancel a ticket visit as if it were a shop', async () => {
    const ticket = await logTicket();
    const visitId = (await sendForVisit(ticket)).body.data.visit.id;
    const res = await exec.api.post(`/visits/${visitId}/cancel`, { reason: 'Busy today' });
    assert.equal(res.status, 409);
  });
});

describe('Keeping the executive and the ticket in step', () => {
  it('a note on the ticket reaches the executive while the visit is open', async () => {
    const ticket = await logTicket();
    await sendForVisit(ticket);
    await cce.api.post(`/tickets/${ticket.id}/notes`, {
      kind: 'note',
      text: 'Customer asked for a morning visit',
    });
    const updates = await notificationsOf(exec.user, 'ticket_visit_update');
    assert.ok(updates.some((note) => note.title.includes(ticket.number)));
    noContacts(updates);
  });

  it('moving it to another executive tells both; cancelling tells the executive', async () => {
    const ticket = await logTicket();
    await sendForVisit(ticket);
    const moved = await manager.api.patch(`/tickets/${ticket.id}/visit`, {
      assignedTo: String(otherExec.user._id),
      plannedDate: days.addDays(days.istDay(), 2),
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.data.visit.assignedTo.name, 'Gita Field');
    assert.equal((await notificationsOf(otherExec.user, 'ticket_visit_assigned')).length >= 1, true);
    const cancelled = await manager.api.post(`/tickets/${ticket.id}/visit/cancel`, {
      reason: 'Fixed on the phone',
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.data.visit.status, 'cancelled');
    const changed = await notificationsOf(otherExec.user, 'ticket_visit_changed');
    assert.ok(changed.some((note) => note.title.includes('cancelled')));
  });

  it('closing the ticket cancels a visit that hasn’t started', async () => {
    const ticket = await logTicket();
    const visitId = (await sendForVisit(ticket, { plannedDate: days.addDays(days.istDay(), 1) })).body.data
      .visit.id;
    const closed = await cce.api.post(`/tickets/${ticket.id}/close`, {
      resolution: 'resolved',
      note: 'Sorted on the call',
      customerMessage: 'Glad we could help.',
    });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal((await models.Visit.findById(visitId).lean()).status, 'cancelled');
  });

  it('a missed visit is noted on the ticket and its people hear about it', async () => {
    const ticket = await logTicket();
    const visitId = (await sendForVisit(ticket)).body.data.visit.id;
    const jobs = await import('#modules/visit/visit-jobs.js');
    await jobs.closePastDays(days.addDays(days.istDay(), 1));
    assert.equal((await models.Visit.findById(visitId).lean()).status, 'missed');
    assert.ok(await models.ServiceEvent.exists({ ticket: ticket.id, type: 'visit_missed' }));
    assert.ok((await notificationsOf(manager.user, 'ticket_visit_missed')).length >= 1);
  });
});

describe('Emails and shop visits stay right', () => {
  it('the morning email lists a ticket visit by its number and the customer’s city only', async () => {
    const { emailRow } = await import('#modules/visit/visit-emails.js');
    const row = emailRow({
      plannedDate: '2026-12-16',
      kind: 'ticket',
      ticket: { number: 'T-000042' },
      customer: { name: 'Ravi Demo', city: 'Pune' },
    });
    assert.equal(row.tag, 'Ticket T-000042');
    assert.equal(row.place, 'Pune');
    const shop = emailRow({
      plannedDate: '2026-12-16',
      dealer: null,
      store: { name: 'New Shop', city: 'Pune' },
    });
    assert.equal(shop.tag, 'New store');
  });
});
