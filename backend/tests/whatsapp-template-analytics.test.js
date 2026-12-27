/**
 * Template analytics (template-analytics.js): counts, rates, per template, per day, failure
 * reasons, estimated and recorded costs, brand and date filters, CSV export and permissions.
 * Messages are made-up rows in the test database; nothing calls Meta.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

let server;
let admin;
let exec;

const day = (iso) => new Date(`${iso}T10:00:00.000Z`);

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: 'test-main-app-secret',
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: 'main-system-user-token-000000',
      WHATSAPP_NUMBER_BRANDS: '2220002220002=durfi,9990009990001=amore',
    },
  });
  const { WhatsAppConversation, WhatsAppMessage } = await import('#modules/whatsapp/whatsapp.model.js');
  const { encryptField } = await import('#utils/field-encryption.js');
  const chat = (brand, n) =>
    WhatsAppConversation.create({
      phoneNumberId: brand === 'durfi' ? '2220002220002' : '9990009990001',
      brand,
      phoneEnc: encryptField(`+9198100000${n}0`),
      phoneHash: `hash-${brand}-${n}`,
    });
  const durfi = await chat('durfi', 1);
  const amore = await chat('amore', 2);
  const message = (conversation, at, status, template, { template: more, ...extra } = {}) => ({
    conversation: conversation._id,
    direction: 'out',
    type: 'template',
    status,
    at: day(at),
    template: {
      name: template,
      language: 'en',
      category: template === 'winter_sale' ? 'MARKETING' : 'UTILITY',
      origin: 'chat',
      ...more,
    },
    ...extra,
  });
  const billed = (category) => ({ pricing: { billable: true, category, model: 'PMP', type: 'regular' } });
  await WhatsAppMessage.insertMany([
    message(durfi, '2026-12-20', 'read', 'order_update', {
      ...billed('utility'),
      template: { estimate: 0.115 },
    }),
    message(durfi, '2026-12-20', 'delivered', 'order_update', {
      ...billed('utility'),
      template: { estimate: 0.115 },
    }),
    message(durfi, '2026-12-21', 'delivered', 'order_update', {
      pricing: { billable: false, category: 'service' },
      template: { estimate: 0 },
    }),
    message(durfi, '2026-12-21', 'failed', 'order_update', {
      error: { code: 131026, title: 'Message undeliverable' },
      template: { estimate: 0.115 },
    }),
    message(durfi, '2026-12-22', 'read', 'winter_sale', {
      ...billed('marketing'),
      template: { estimate: 0.7846, origin: 'campaign' },
    }),
    message(durfi, '2026-12-22', 'failed', 'winter_sale', {
      error: { code: 131049, title: 'Not delivered to keep engagement healthy' },
      template: { estimate: 0.7846, origin: 'campaign' },
    }),
    message(durfi, '2026-12-23', 'sent', 'winter_sale', {
      template: { estimate: 0.7846, origin: 'campaign' },
    }),
    // Another app's message copied into the chat: not the CRM's.
    message(durfi, '2026-12-22', 'read', 'convertway_template', { origin: 'other_app' }),
    // Outside the period, and another brand.
    message(durfi, '2026-10-01', 'read', 'order_update'),
    message(amore, '2026-12-21', 'read', 'amore_receipt', billed('utility')),
    // Not a template.
    { conversation: durfi._id, direction: 'out', type: 'text', status: 'read', at: day('2026-12-21') },
  ]);
  admin = await server.signedIn({ role: 'admin', name: 'Report Admin' });
  exec = await server.signedIn({ role: 'sales-exec', name: 'Sales Person' });
});

after(async () => {
  await server?.stop();
});

describe('template analytics', () => {
  const report = (query) =>
    admin.api.get(`/whatsapp/templates/analytics?${new URLSearchParams(query)}`).expect(200);

  it('counts the CRM’s own template messages for one brand and period', async () => {
    const { data } = (await report({ brand: 'durfi', from: '2026-12-20', to: '2026-12-23' })).body;
    assert.deepEqual(data.totals, {
      sent: 7,
      delivered: 4,
      read: 2,
      failed: 2,
      pending: 1,
      deliveredRate: 57.1,
      readRate: 50,
      failedRate: 28.6,
    });
    assert.deepEqual(
      data.templates.map((item) => [
        item.name,
        item.sent,
        item.delivered,
        item.read,
        item.failed,
        item.deliveredRate,
      ]),
      [
        ['order_update', 4, 3, 1, 1, 75],
        ['winter_sale', 3, 1, 1, 1, 33.3],
      ],
    );
    assert.equal(data.days.length, 4);
    assert.deepEqual(data.days[0], { date: '2026-12-20', sent: 2, delivered: 2, read: 1, failed: 0 });
    assert.deepEqual(data.origins, { chat: 4, campaign: 3 });
  });

  it('lists failure reasons and compares estimated with recorded costs', async () => {
    const { data } = (await report({ brand: 'durfi', from: '2026-12-20', to: '2026-12-23' })).body;
    assert.deepEqual(
      data.failures.map((item) => [item.code, item.reason, item.count, item.templates]),
      [
        [131026, 'Message undeliverable', 1, ['order_update']],
        [131049, 'Not delivered to keep engagement healthy', 1, ['winter_sale']],
      ].sort((a, b) => a[0] - b[0]),
    );
    // Estimated, as kept when they were sent: 0.115×3 + 0 + 0.7846×3 = 2.6988. Calculated: two utility
    // and one marketing message at the rate card of their day (0.115×2 + 0.8631).
    assert.equal(data.costs.estimated, 2.7);
    assert.equal(data.costs.recorded, 1.09);
    assert.equal(data.costs.estimatedUnknown, 0);
    assert.equal(data.costs.recordedUnknown, 0);
    assert.equal(data.costs.reported, 4);
    assert.equal(data.costs.unreported, 0, 'every delivered message was reported on');
    const order = data.templates.find((item) => item.name === 'order_update');
    assert.equal(order.recorded, 0.23);
  });

  it('filters by brand, template and origin; all brands together', async () => {
    const all = (await report({ from: '2026-12-20', to: '2026-12-23' })).body.data;
    assert.equal(all.totals.sent, 8);
    assert.equal(all.brandLabel, 'All brands');
    const amore = (await report({ brand: 'amore', from: '2026-12-01', to: '2026-12-31' })).body.data;
    assert.deepEqual(
      amore.templates.map((item) => item.name),
      ['amore_receipt'],
    );
    const campaign = (
      await report({ brand: 'durfi', from: '2026-12-01', to: '2026-12-31', origin: 'campaign' })
    ).body.data;
    assert.equal(campaign.totals.sent, 3);
    const one = (
      await report({ brand: 'durfi', from: '2026-09-01', to: '2026-12-31', template: 'order_update' })
    ).body.data;
    assert.equal(one.totals.sent, 5);
    await admin.api.get('/whatsapp/templates/analytics?from=20-12-2026').expect(400);
  });

  it('exports a CSV without customer data, safe for spreadsheets', async () => {
    const res = await request(server.app)
      .get(`${API}/whatsapp/templates/analytics/export?brand=durfi&from=2026-12-20&to=2026-12-23`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    assert.match(res.headers['content-type'], /text\/csv/);
    assert.match(
      res.headers['content-disposition'],
      /whatsapp-templates-durfi-2026-12-20-to-2026-12-23\.csv/,
    );
    const lines = res.text.replace(/^\uFEFF/, '').split('\r\n');
    assert.match(lines[2], /^Template,Language,Category,Sent,Delivered/);
    assert.match(lines[3], /^order_update,en,UTILITY,4,3,1,1,0,75,/);
    assert.ok(lines.some((line) => line.startsWith('Total,,,7,4,2,2,1,')));
    assert.ok(!/hash-|98100/.test(res.text));
    // The kinds of cost, each named; Meta isn't reachable here, which must not read as ₹0.
    assert.ok(lines.some((line) => line.startsWith('Reported by Meta: Durfi,Not available,')));
    assert.ok(lines.some((line) => line.startsWith('Invoice,Not in the CRM,')));
  });

  it('is for people with whatsapp.templates only', async () => {
    await exec.api.get('/whatsapp/templates/analytics').expect(403);
    await exec.api.get('/whatsapp/templates/analytics/export').expect(403);
    await exec.api.get('/whatsapp/templates/analytics/meta-costs').expect(403);
  });
});
