import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

let server;
let manager;
let cceA;
let cceB;
let fieldExec;
let created;

before(async () => {
  server = await startTestServer();
  const region = await server.createRegion('West');
  const team = await server.models.Team.create({
    name: 'Springfit CCE',
    region: region._id,
    brand: 'springfit',
  });
  manager = await server.signedIn({ role: 'service-manager', name: 'Sam Service' });
  cceA = await server.signedIn({ role: 'sales-exec', team, name: 'Asha CCE' });
  cceB = await server.signedIn({ role: 'sales-exec', team, name: 'Bala CCE' });
  fieldExec = await server.signedIn({ role: 'field-exec', name: 'Fay Field' });
  const res = await cceA.api.post('/tickets', {
    customer: { name: 'Ravi Demo', phone: '+91 98765 50001', city: 'Pune' },
    brand: 'springfit',
    category: 'product',
    channel: 'phone',
    subject: 'Mattress sagging in the middle',
    item: { quantity: 1, purchaseDay: '2026-11-01' },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  created = res.body.data;
});
after(() => server.stop());

const preview = (who, type, id) => who.api.get(`/chat/link-preview?type=${type}&id=${id}`);

describe('link previews', () => {
  it('shows a ticket card to people who can open the ticket, with no contact details', async () => {
    const res = await preview(cceA, 'ticket', created.ticket.id);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const card = res.body.data.preview;
    assert.equal(card.type, 'ticket');
    assert.equal(card.path, `/tickets/${created.ticket.id}`);
    assert.equal(card.title, `${created.ticket.number} · Mattress sagging in the middle`);
    assert.equal(card.subtitle, 'Ravi Demo');
    assert.ok(card.badge.label);
    assert.deepEqual(Object.keys(card).sort(), ['badge', 'id', 'kind', 'path', 'subtitle', 'title', 'type']);
    assert.ok(!JSON.stringify(card).includes('98765'));
    assert.equal((await preview(manager, 'ticket', created.ticket.id)).status, 200);
  });

  it('answers "nothing to preview" the same way for hidden, missing and malformed links', async () => {
    // Another CCE (ticket belongs to Asha, not in a team queue) and someone outside service.
    const hidden = await preview(cceB, 'ticket', created.ticket.id);
    const outsider = await preview(fieldExec, 'ticket', created.ticket.id);
    const missing = await preview(manager, 'ticket', '64b000000000000000000000');
    for (const res of [hidden, outsider, missing]) {
      assert.equal(res.status, 404);
      assert.equal(res.body.code, 'LINK_NOT_AVAILABLE');
    }
    assert.equal(hidden.body.message, missing.body.message);
    assert.equal((await preview(manager, 'ticket', 'not-an-id')).status, 400);
    assert.equal((await preview(manager, 'lead', created.ticket.id)).status, 400);
  });

  it('shows a customer card without phone, email or address, and not to people outside Account management', async () => {
    const id = created.customer.id;
    const res = await preview(manager, 'customer', id);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const card = res.body.data.preview;
    assert.equal(card.title, 'Ravi Demo');
    assert.match(card.subtitle, /Pune/);
    assert.match(card.subtitle, /Springfit/);
    assert.ok(!JSON.stringify(card).includes('98765'));
    assert.equal((await preview(fieldExec, 'customer', id)).status, 404);
    assert.equal((await preview(manager, 'customer', '64b000000000000000000000')).status, 404);
  });

  it('needs a login', async () => {
    const res = await request(server.app).get(`${API}/chat/link-preview?type=ticket&id=${created.ticket.id}`);
    assert.equal(res.status, 401);
  });
});
