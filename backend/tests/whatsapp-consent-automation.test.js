/**
 * The consent interface for WhatsApp Automations (audience/marketing-consent.js, contract in
 * docs/whatsapp-audience.md → "Consent for automations"): consent is checked again right before each
 * automated marketing message (abandoned cart, promotional follow-up, re-engagement), STOP and
 * Meta's 131050 win, and other delivery errors never change consent. No network; every number here is
 * made up.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let m;
let cleared;
let mc;
let consentService;
let phoneFields;
let MetaGraphError;

let phones = 0;
const nextPhone = () => `+9197${String(20_000_000 + ++phones)}`;

/** An audience contact for the brand, with no consent yet. */
async function contact(brand, phone = nextPhone()) {
  const { phoneHash, phoneMasked } = phoneFields(phone);
  await m.AudienceContact.create({
    brand,
    phoneHash,
    phoneMasked,
    whatsappCapable: true,
    firstSeenAt: new Date(),
  });
  return phone;
}

/** A valid opt-in (ticked website form with its wording). */
const optIn = (brand, e164) =>
  consentService.recordOptIn({
    brand,
    e164,
    source: 'website_form',
    reference: `website:demo.test:${e164.slice(-6)}`,
    wordingText: 'Yes, send me offers on WhatsApp. Reply STOP to opt out.',
  });

const stop = (brand, e164, id) =>
  consentService.optOutFromMessage({ brand, e164, message: { id, type: 'text', text: { body: 'STOP' } } });

const statusOf = async (brand, e164) =>
  (await m.AudienceContact.findOne({ brand, phoneHash: phoneFields(e164).phoneHash }).lean())?.consent
    ?.status;

/** A fake sender that counts its calls. */
function sender(answer = { waMessageId: 'wamid.auto.1' }) {
  const calls = [];
  const send = async () => {
    calls.push(Date.now());
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { send, calls };
}

before(async () => {
  server = await startTestServer();
  const modules = await Promise.all([import('#modules/audience/audience.model.js')]);
  m = Object.assign({}, ...modules);
  cleared = modules.flatMap((module) => Object.values(module).filter((item) => item?.modelName));
  mc = await import('#modules/audience/marketing-consent.js');
  consentService = await import('#modules/audience/consent.service.js');
  ({ phoneFields } = await import('#utils/contact.js'));
  ({ MetaGraphError } = await import('#modules/integration/meta/meta.graph.js'));
  await Promise.all(cleared.map((model) => model.init()));
});

beforeEach(async () => {
  await Promise.all(cleared.map((model) => model.collection.deleteMany({})));
});

after(async () => {
  await server?.stop();
});

describe('Marketing consent for automations', () => {
  it('sends only to people with a valid opt-in for that brand, for every automation purpose', async () => {
    const phone = await contact('durfi');
    await contact('serta', phone);
    await optIn('durfi', phone);

    for (const purpose of Object.values(mc.MARKETING_PURPOSES)) {
      const allowed = sender();
      const sent = await mc.sendMarketingWithConsent({
        brand: 'durfi',
        e164: phone,
        purpose,
        send: allowed.send,
      });
      assert.equal(sent.status, 'sent', purpose);
      assert.deepEqual(sent.result, { waMessageId: 'wamid.auto.1' });
      assert.equal(sent.consent.source, 'website_form');
      assert.ok(sent.consent.givenAt);
      assert.equal(allowed.calls.length, 1);

      // The same number has no consent for another brand.
      const other = sender();
      const skipped = await mc.sendMarketingWithConsent({
        brand: 'serta',
        e164: phone,
        purpose,
        send: other.send,
      });
      assert.deepEqual(
        { status: skipped.status, reason: skipped.reason },
        { status: 'skipped', reason: 'no_consent' },
      );
      assert.equal(other.calls.length, 0, 'nothing is sent without consent');
    }
  });

  it('blocks unknown people, opt-ins without accepted evidence, invalid numbers and the do-not-contact list', async () => {
    const unknown = await mc.checkMarketingConsent({ brand: 'serta', e164: nextPhone() });
    assert.deepEqual([unknown.allowed, unknown.reason, unknown.contactId], [false, 'no_consent', null]);

    // An old-style opt-in (no accepted source) doesn't count.
    const legacy = await contact('serta');
    await m.AudienceContact.updateOne(
      { phoneHash: phoneFields(legacy).phoneHash },
      { $set: { 'consent.status': 'opted_in', 'consent.source': 'staff' } },
    );
    assert.equal((await mc.checkMarketingConsent({ brand: 'serta', e164: legacy })).reason, 'no_consent');

    assert.equal((await mc.checkMarketingConsent({ brand: 'serta', e164: '12' })).reason, 'invalid_number');

    const listed = await contact('serta');
    await optIn('serta', listed);
    await m.AudienceContact.updateOne(
      { phoneHash: phoneFields(listed).phoneHash },
      { $set: { 'suppression.active': true, 'suppression.reason': 'customer_request' } },
    );
    const check = await mc.checkMarketingConsent({
      brand: 'serta',
      phoneHash: phoneFields(listed).phoneHash,
    });
    assert.deepEqual([check.allowed, check.reason], [false, 'suppressed']);
  });

  it('checks again at send time: a STOP after the reminder was planned wins', async () => {
    const phone = await contact('springfit');
    await optIn('springfit', phone);
    // The automation planned an abandoned-cart reminder while the person was opted in...
    assert.equal((await mc.checkMarketingConsent({ brand: 'springfit', e164: phone })).allowed, true);
    // ...then the person wrote STOP.
    await stop('springfit', phone, 'wamid.stop.planned');
    const reminder = sender();
    const result = await mc.sendMarketingWithConsent({
      brand: 'springfit',
      e164: phone,
      purpose: mc.MARKETING_PURPOSES.ABANDONED_CART,
      send: reminder.send,
    });
    assert.deepEqual(
      { status: result.status, reason: result.reason },
      { status: 'skipped', reason: 'opted_out' },
    );
    assert.equal(reminder.calls.length, 0);
    // A later website opt-in can't undo the STOP either.
    const again = await optIn('springfit', phone);
    assert.equal(again.outcome, 'kept_opted_out');
    assert.equal((await mc.checkMarketingConsent({ brand: 'springfit', e164: phone })).reason, 'opted_out');
  });

  it('a send refused with 131050 opts the person out once; other errors are thrown and change nothing', async () => {
    const phone = await contact('simmons');
    await optIn('simmons', phone);

    const refusal = new MetaGraphError('Unable to deliver', { code: 131050 });
    refusal.waMessageId = 'wamid.auto.refused';
    const result = await mc.sendMarketingWithConsent({
      brand: 'simmons',
      e164: phone,
      purpose: mc.MARKETING_PURPOSES.RE_ENGAGEMENT,
      ref: 'automation:demo-flow',
      send: sender(refusal).send,
    });
    assert.equal(result.status, 'opted_out');
    assert.equal(await statusOf('simmons', phone), 'opted_out');
    // The same refusal reported again by the status webhook counts once.
    assert.equal(
      await mc.handleMarketingRefusal({
        brand: 'simmons',
        e164: phone,
        code: 131050,
        waMessageId: 'wamid.auto.refused',
      }),
      true,
    );
    const events = await m.AudienceConsentEvent.find({ kind: 'consent', to: 'opted_out' }).lean();
    assert.equal(events.length, 1);
    assert.equal(events[0].source, 'whatsapp_preference');

    const other = await contact('simmons');
    await optIn('simmons', other);
    for (const code of [131049, 130472, 131026, 130403, 131066]) {
      await assert.rejects(
        mc.sendMarketingWithConsent({
          brand: 'simmons',
          e164: other,
          purpose: mc.MARKETING_PURPOSES.PROMOTIONAL_FOLLOW_UP,
          send: sender(new MetaGraphError('Failed', { code })).send,
        }),
        (error) => error.code === code,
      );
      assert.equal(await mc.handleMarketingRefusal({ brand: 'simmons', e164: other, code }), false);
    }
    assert.equal(await statusOf('simmons', other), 'opted_in');
  });

  it('refuses programming mistakes instead of guessing', async () => {
    await assert.rejects(mc.checkMarketingConsent({ brand: 'nobrand', e164: nextPhone() }), TypeError);
    await assert.rejects(
      mc.sendMarketingWithConsent({
        brand: 'amore',
        e164: nextPhone(),
        purpose: 'order_update',
        send: async () => {},
      }),
      TypeError,
    );
    await assert.rejects(
      mc.sendMarketingWithConsent({ brand: 'amore', e164: nextPhone(), purpose: 're_engagement' }),
      TypeError,
    );
  });
});
