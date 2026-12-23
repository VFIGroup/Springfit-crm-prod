/**
 * WhatsApp sending profiles built from the configuration (sending-profile.js): defaults, the
 * three modes, mistakes that stop only the brand that made them, credentials that never cross
 * brands, and the fingerprint. No server or database: every id and secret here is made up.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

let buildSendingProfiles;

before(async () => {
  // The module reads the app's config on import; give it a valid test environment.
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:9/never-used',
    JWT_ACCESS_SECRET: 'test-only-secret-that-is-long-enough-1234567890',
    LEAD_DATA_KEY: Buffer.alloc(32, 7).toString('base64'),
  });
  ({ buildSendingProfiles } = await import('#modules/whatsapp/sending-profile.js'));
});

const DURFI = '2220002220002';
const SERTA = '4440004440004';
const SPRINGFIT_A = '1110001110001';
const SPRINGFIT_B = '1110001110002';
const LEGACY = '5550005550005';
const NEW_ACCOUNT = '7770007770007';

/** A WhatsApp config like config.whatsapp, with `sending` overrides. */
function whatsapp(sending = {}, overrides = {}) {
  return {
    accessToken: 'main-token-0000000000000',
    numberBrands: new Map([
      [SPRINGFIT_A, 'springfit'],
      [SPRINGFIT_B, 'springfit'],
      [DURFI, 'durfi'],
      [SERTA, 'serta'],
    ]),
    brandTokens: new Map([
      ['durfi', 'durfi-token-0000000000000'],
      ['serta', 'durfi-token-0000000000000'],
    ]),
    brandAppSecrets: new Map([
      ['durfi', 'durfi-secret-000000000000'],
      ['serta', 'durfi-secret-000000000000'],
    ]),
    wabaIds: [LEGACY],
    sending,
    ...overrides,
  };
}
const build = (sending, overrides) =>
  buildSendingProfiles(whatsapp(sending, overrides), { mainAppSecret: 'main-secret-00000000000' });
const codes = (profile) => profile.problems.map((problem) => problem.code);

const independentDurfi = {
  modes: 'durfi=independent',
  outboundNumbers: `durfi=${DURFI}`,
  messagingAccounts: `durfi=${NEW_ACCOUNT}`,
};

describe('WhatsApp sending profiles', () => {
  it('leaves every brand on legacy when nothing new is configured (today’s behaviour)', () => {
    const { profiles, problems } = build({});
    assert.deepEqual(problems, []);
    for (const profile of profiles.values()) {
      assert.equal(profile.mode, 'legacy');
      assert.equal(profile.modeSource, 'default');
      assert.equal(profile.valid, true);
      assert.equal(profile.messagingAccountId, null);
      assert.deepEqual(profile.accountIdOperations, []);
    }
    assert.equal(profiles.get('durfi').phoneNumberId, DURFI);
    assert.equal(profiles.get('durfi').numberSource, 'only_number');
    assert.equal(profiles.get('durfi').credentialSource, 'brand');
    assert.equal(profiles.get('springfit').credentialSource, 'main');
    // Several numbers and none chosen: no "first one"; replies still go from each chat's number.
    assert.equal(profiles.get('springfit').phoneNumberId, null);
    assert.deepEqual(profiles.get('springfit').sendingNumbers, [SPRINGFIT_A, SPRINGFIT_B]);
    assert.equal(profiles.get('durfi').templateSource, 'discovery');
  });

  it('builds a valid independent profile only from explicit settings', () => {
    const durfi = build(independentDurfi).profiles.get('durfi');
    assert.equal(durfi.valid, true, JSON.stringify(durfi.problems));
    assert.equal(durfi.mode, 'independent');
    assert.equal(durfi.phoneNumberId, DURFI);
    assert.equal(durfi.messagingAccountId, NEW_ACCOUNT);
    assert.equal(durfi.templateAccountId, NEW_ACCOUNT);
    assert.equal(durfi.templateSource, 'messaging_account');
    assert.deepEqual(durfi.sendingNumbers, [DURFI]);
    assert.deepEqual(durfi.accountIdOperations, ['text', 'media', 'template', 'interactive']);
    assert.ok(!JSON.stringify(durfi).includes('durfi-token'), 'no secret on the profile');
  });

  it('refuses an independent profile without its Messaging account, outbound number or own credentials', () => {
    assert.deepEqual(
      codes(build({ modes: 'durfi=independent', outboundNumbers: `durfi=${DURFI}` }).profiles.get('durfi')),
      ['messaging_account_missing'],
    );
    assert.ok(
      codes(
        build({ modes: 'durfi=independent', messagingAccounts: `durfi=${NEW_ACCOUNT}` }).profiles.get(
          'durfi',
        ),
      ).includes('outbound_number_missing'),
    );
    // Springfit has no brand credentials: independent needs them, or main said out loud.
    const springfit = {
      modes: 'springfit=independent',
      outboundNumbers: `springfit=${SPRINGFIT_A}`,
      messagingAccounts: `springfit=${NEW_ACCOUNT}`,
    };
    assert.ok(codes(build(springfit).profiles.get('springfit')).includes('credential_source_unclear'));
    const explicit = build({ ...springfit, credentialSources: 'springfit=main' }).profiles.get('springfit');
    assert.equal(explicit.valid, true);
    assert.equal(explicit.credentialSource, 'main');
  });

  it('stops a legacy brand that still has a Messaging account, but not a disabled one', () => {
    const legacy = build({ messagingAccounts: `durfi=${NEW_ACCOUNT}` }).profiles.get('durfi');
    assert.equal(legacy.mode, 'legacy');
    assert.equal(legacy.valid, false, 'legacy would name no account: Meta could bill the partner');
    assert.ok(codes(legacy).includes('legacy_with_messaging_account'));
    const disabled = build({
      modes: 'durfi=disabled',
      messagingAccounts: `durfi=${NEW_ACCOUNT}`,
    }).profiles.get('durfi');
    assert.equal(codes(disabled).length, 0);
    assert.ok(disabled.warnings.some((warning) => warning.code === 'messaging_account_unused'));
  });

  it('never accepts an existing (legacy) account as the independent Messaging or template account', () => {
    const asLegacy = build({ ...independentDurfi, messagingAccounts: `durfi=${LEGACY}` }).profiles.get(
      'durfi',
    );
    assert.equal(asLegacy.valid, false);
    assert.ok(codes(asLegacy).includes('messaging_account_is_legacy'));
    const templates = build({ ...independentDurfi, templateAccounts: `durfi=${LEGACY}` }).profiles.get(
      'durfi',
    );
    assert.ok(codes(templates).includes('template_account_is_legacy'));
  });

  it('stops only the brand with a mistake, and never turns a typo into legacy', () => {
    const { profiles } = build({
      modes: 'durfi:independent, serta=legacy',
      outboundNumbers: `durfi=${DURFI}`,
      messagingAccounts: `durfi=${NEW_ACCOUNT}`,
    });
    assert.equal(profiles.get('durfi').valid, false);
    assert.equal(profiles.get('durfi').mode, 'disabled', 'an unreadable mode is safe, not legacy');
    assert.ok(codes(profiles.get('durfi')).includes('bad_entry'));
    assert.equal(profiles.get('serta').valid, true);
    assert.equal(profiles.get('springfit').valid, true);

    const badMode = build({ modes: 'durfi=independant' }).profiles.get('durfi');
    assert.equal(badMode.mode, 'disabled');
    assert.equal(badMode.modeSource, 'invalid');
    const badId = build({ ...independentDurfi, messagingAccounts: 'durfi=abc' }).profiles.get('durfi');
    assert.equal(badId.valid, false);
    // An entry for a brand that doesn't exist is a global problem; no brand changes.
    const unknown = build({ modes: 'durfy=disabled' });
    assert.ok(unknown.problems.some((problem) => problem.code === 'unknown_brand'));
    assert.equal(unknown.profiles.get('durfi').mode, 'legacy');
  });

  it('refuses an outbound number of another brand, an unmapped one, or a denied one', () => {
    assert.ok(
      codes(build({ ...independentDurfi, outboundNumbers: `durfi=${SERTA}` }).profiles.get('durfi')).includes(
        'outbound_number_not_mapped',
      ),
    );
    assert.ok(
      codes(
        build({ ...independentDurfi, outboundNumbers: 'durfi=9090909090' }).profiles.get('durfi'),
      ).includes('outbound_number_not_mapped'),
    );
    const denied = build({ ...independentDurfi, deniedNumberIds: DURFI }).profiles.get('durfi');
    assert.ok(codes(denied).includes('outbound_number_denied'));
    // A denied number is never among the numbers a legacy brand sends from.
    const legacy = build({ deniedNumberIds: SPRINGFIT_B }).profiles.get('springfit');
    assert.deepEqual(legacy.sendingNumbers, [SPRINGFIT_A]);
    assert.equal(legacy.phoneNumberId, SPRINGFIT_A);
  });

  it('never mixes credentials: half a brand’s credentials stop that brand instead of borrowing the main app’s', () => {
    const { profiles, secrets } = build(
      {},
      { brandAppSecrets: new Map([['serta', 'durfi-secret-000000000000']]) },
    );
    assert.ok(codes(profiles.get('durfi')).includes('brand_credentials_incomplete'));
    assert.equal(profiles.get('durfi').valid, false);
    assert.equal(secrets.get('durfi'), undefined, 'no credentials for it at all');
    assert.equal(secrets.get('springfit').token, 'main-token-0000000000000');
    // Serta still has both of its own: unaffected by Durfi's mistake.
    assert.equal(profiles.get('serta').valid, true);
    assert.equal(secrets.get('serta').token, 'durfi-token-0000000000000');
  });

  it('gives an account to one brand only', () => {
    const { profiles, conflictingAccounts, problems } = build({
      ...independentDurfi,
      accountBrands: `${NEW_ACCOUNT}=serta`,
    });
    assert.ok(conflictingAccounts.has(NEW_ACCOUNT));
    assert.ok(problems.some((problem) => problem.code === 'account_conflict'));
    assert.ok(codes(profiles.get('durfi')).includes('messaging_account_conflict'));
  });

  it('changes the fingerprint when anything that decides a send changes', () => {
    const base = build(independentDurfi).profiles.get('durfi').fingerprint;
    assert.equal(build(independentDurfi).profiles.get('durfi').fingerprint, base, 'stable');
    const other = (sending, overrides) =>
      build({ ...independentDurfi, ...sending }, overrides).profiles.get('durfi').fingerprint;
    assert.notEqual(other({ messagingAccounts: 'durfi=7770007770008' }), base);
    assert.notEqual(other({ templateAccounts: 'durfi=7770007770009' }), base);
    assert.notEqual(other({ appIds: 'durfi=1230001230001' }), base);
    assert.notEqual(
      other(
        {},
        {
          brandTokens: new Map([
            ['durfi', 'a-rotated-token-00000000'],
            ['serta', 'durfi-token-0000000000000'],
          ]),
        },
      ),
      base,
      'a rotated token means verifying again',
    );
    assert.notEqual(build({}).profiles.get('durfi').fingerprint, base, 'legacy and independent differ');
  });

  it('adds messaging_account_id to reactions or read receipts only when a server asks for it', () => {
    const durfi = build({ ...independentDurfi, accountIdOperations: 'reaction, read, upload' });
    assert.deepEqual(durfi.profiles.get('durfi').accountIdOperations, [
      'text',
      'media',
      'template',
      'interactive',
      'reaction',
      'read',
    ]);
    assert.ok(
      durfi.warnings.some((warning) => warning.code === 'unknown_operation'),
      'uploads are never allowed',
    );
  });

  it('keeps a disabled brand from sending however the rest is set', () => {
    const simmons = build({ modes: 'durfi=disabled' }).profiles.get('durfi');
    assert.equal(simmons.mode, 'disabled');
    assert.equal(simmons.valid, false);
  });
});
